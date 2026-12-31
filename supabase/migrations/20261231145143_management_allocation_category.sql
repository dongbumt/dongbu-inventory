-- Keep the optional cost allocation category separate from the original
-- expenseList category. Existing allocation_rows merges matched overrides for
-- editors only and masks them for read-only users and changed sources.
create or replace function erp_ledger_private.save_management_allocation(p_token text,p_month date,p_revision text,p_items jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  current_version bigint;
  next_version bigint;
  sources jsonb;
  source_by_id jsonb;
  previous_by_id jsonb;
  category_override text;
  item jsonb;
  entry jsonb;
  new_items jsonb[]:='{}'::jsonb[];
  manual_total integer:=0;
  ref text;
begin
  if actor is null or public.dbmt_erp_has_permission(p_token,'management_profit','view') is not true
    or public.dbmt_erp_has_permission(p_token,'management_profit','update') is not true
    or public.dbmt_erp_has_permission(p_token,'expenses','view') is not true then
    raise exception using errcode='42501',message='경영통계 조회·수정 및 지출관리 조회 권한이 필요합니다.';
  end if;
  if p_month is null or not isfinite(p_month) or extract(day from p_month)<>1
    or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception using errcode='22023',message='배분 월과 비용 목록을 확인해주세요.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('management_allocation:'||to_char(p_month,'YYYY-MM'),0));
  perform 1 from public.app_data where key='expenseList' for share;
  select m.revision,(
    select jsonb_object_agg(i->>'id',i) from jsonb_array_elements(m.items) i where i ? 'allocationCategory'
  ) into current_version,previous_by_id
  from erp_ledger_private.management_allocations m where m.month_start=p_month for update;
  sources:=erp_ledger_private.allocation_expenses(p_month);
  if p_revision is distinct from erp_ledger_private.allocation_revision(p_month,current_version,sources) then
    raise exception using errcode='40001',message='지출 내역 또는 비용 배분이 변경되었습니다. 다시 조회해주세요.';
  end if;
  if exists(select from jsonb_array_elements(sources) e where (e->>'unsafe')::boolean) then
    raise exception using errcode='22023',message='지출 ID가 중복·누락되었거나 금액이 잘못되었습니다. 지출 내역을 확인해주세요.';
  end if;
  select coalesce(jsonb_object_agg(e->>'id',e->>'fingerprint'),'{}'::jsonb) into source_by_id
    from jsonb_array_elements(sources) e;
  if exists(select from jsonb_array_elements(p_items) i group by lower(i->>'id') having count(*)>1) then
    raise exception using errcode='22023',message='동일한 비용이 여러 번 포함되었습니다. 다시 조회해주세요.';
  end if;
  for item in select value from jsonb_array_elements(p_items) loop
    ref:=item->>'id';
    if nullif(btrim(ref),'') is null or coalesce(item->>'source','') not in ('expense','manual')
      or coalesce(item->>'kind','') not in ('review','exclude','delivery','commission','processing','admin','other')
      or coalesce(item->>'basis','') not in ('sales','kg','processedKg')
      or coalesce(item->>'traderKey','') !~ '^(|(?:id|name):[^[:cntrl:]]+)$'
      or coalesce(item->>'productKey','') !~ '^(|(?:id|name):[^[:cntrl:]]+)$'
      or greatest(length(item->>'traderKey'),length(item->>'productKey'),length(item->>'note'))>1000 then
      raise exception using errcode='22023',message='비용 분류·배분 기준·대상 및 비고를 확인해주세요.';
    end if;
    entry:=jsonb_build_object('id',ref,'source',item->>'source','kind',item->>'kind','basis',item->>'basis',
      'traderKey',coalesce(item->>'traderKey',''),'productKey',coalesce(item->>'productKey',''),'note',coalesce(item->>'note',''));
    if item->>'source'='expense' then
      if not (source_by_id ? ref) then
        raise exception using errcode='22023',message='지출 내역에 없는 비용이 있습니다. 다시 조회해주세요.';
      end if;
      -- Never trust an expense amount or item description posted by a browser.
      entry:=entry||jsonb_build_object('fingerprint',source_by_id->>ref);
    else
      if ref !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' or source_by_id ? ref
        or jsonb_typeof(item->'item') is distinct from 'string' or nullif(btrim(item->>'item'),'') is null
        or length(item->>'item')>200
        or jsonb_typeof(item->'amount') is distinct from 'number' or item->>'amount' !~ '^-?[1-9][0-9]{0,12}$' then
        raise exception using errcode='22023',message='수기 비용명과 0원이 아닌 정수 금액을 확인해주세요.';
      end if;
      entry:=entry||jsonb_build_object('date',p_month,'item',btrim(item->>'item'),'amount',item->'amount',
        'store','','category','');
      manual_total:=manual_total+1;
    end if;
    -- An explicit blank returns to the original category. Older clients omit
    -- the field, so keep an override only for the same unchanged source.
    if item ? 'allocationCategory' then
      category_override:=btrim(item->>'allocationCategory');
      if jsonb_typeof(item->'allocationCategory') is distinct from 'string'
        or length(category_override)>40 or category_override ~ '[[:cntrl:]]'
        or category_override in ('__keep','__new','전체','미분류') then
        raise exception using errcode='22023',message='지출 카테고리는 기본 표시와 겹치지 않는 이름으로 40자 이내로 입력해주세요.';
      end if;
    elsif previous_by_id->ref->>'source'=entry->>'source'
      and (previous_by_id->ref->>'fingerprint') is not distinct from (entry->>'fingerprint') then
      category_override:=previous_by_id->ref->>'allocationCategory';
    else
      category_override:=null;
    end if;
    if nullif(category_override,'') is not null then
      entry:=entry||jsonb_build_object('allocationCategory',category_override);
    end if;
    new_items:=array_append(new_items,entry);
  end loop;
  if jsonb_array_length(p_items)-manual_total<>jsonb_array_length(sources) then
    raise exception using errcode='22023',message='해당 월의 지출 내역이 누락되었습니다. 다시 조회해주세요.';
  end if;
  insert into erp_ledger_private.management_allocations(month_start,items,updated_by)
  values (p_month,to_jsonb(new_items),actor)
  on conflict(month_start) do update set items=excluded.items,updated_by=excluded.updated_by,
    revision=erp_ledger_private.management_allocations.revision+1,updated_at=clock_timestamp()
  returning revision into next_version;
  insert into public.change_logs(entity,action,entity_id,summary,payload)
  values('경영통계','비용 배분 저장',to_char(p_month,'YYYY-MM'),'월별 비용 배분 저장',
    jsonb_build_object('userId',actor,'authMode','personal_session','revision',next_version,
      'expenseCount',jsonb_array_length(sources),'manualCount',manual_total));
  return erp_ledger_private.management_allocation(p_token,p_month);
end;
$$;
