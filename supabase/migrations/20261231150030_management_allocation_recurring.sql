set local lock_timeout='3s';
-- Store only explicit changes decided in this month. Nothing is copied to the
-- expense ledger. A JSON null stops inheritance starting the following month.
alter table erp_ledger_private.management_allocations
  add column category_rules jsonb not null default '{}'::jsonb
  check (jsonb_typeof(category_rules)='object');

create function erp_ledger_private.allocation_category_rules(p_month date)
returns jsonb language sql stable security invoker set search_path='' as $$
  with latest as (
    select distinct on (r.key) r.key,r.value
    from erp_ledger_private.management_allocations m
    cross join lateral jsonb_each(m.category_rules) r
    where m.month_start<p_month
    order by r.key,m.month_start desc
  )
  select coalesce(jsonb_object_agg(key,value),'{}'::jsonb)
  from latest where value<>'null'::jsonb
$$;

-- Feed provisional decisions through the same matching and masking code as saved
-- decisions. A changed source with an existing decision still requires review.
create function erp_ledger_private.allocation_default_items(p_sources jsonb,p_items jsonb,p_rules jsonb)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select p_items || coalesce(jsonb_agg(jsonb_build_object(
      'source','expense','id',e->>'id','fingerprint',e->>'fingerprint','note','','autoApplied',true,
      'kind',r.value->>'kind','basis',r.value->>'basis',
      'traderKey',r.value->>'traderKey','productKey',r.value->>'productKey'
    ) order by n),'[]'::jsonb)
  from jsonb_array_elements(p_sources) with ordinality as s(e,n)
  join jsonb_each(p_rules) r on r.key=btrim(e->>'category') and r.value<>'null'::jsonb
  where e->>'source'='expense' and e->'unsafe'='false'::jsonb
    and r.key not in ('','전체','미분류','__keep','__new')
    and not exists(select from jsonb_array_elements(p_items) i
      where i->>'source'='expense' and i->>'id'=e->>'id')
$$;

revoke all on function erp_ledger_private.allocation_category_rules(date),
  erp_ledger_private.allocation_default_items(jsonb,jsonb,jsonb) from public,anon,authenticated;

create or replace function erp_ledger_private.management_allocation(p_token text,p_month date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  can_edit boolean;
  base jsonb;
  saved record;
  decisions jsonb;
  enriched jsonb;
begin
  if public.dbmt_erp_has_permission(p_token,'management_profit','view') is not true then
    raise exception using errcode='42501',message='경영통계 조회 권한과 로그인 상태를 확인해주세요.';
  end if;
  if p_month is null or not isfinite(p_month) or extract(day from p_month)<>1 then
    raise exception using errcode='22023',message='조회할 달의 첫날을 선택해주세요.';
  end if;
  can_edit:=public.dbmt_erp_has_permission(p_token,'management_profit','update')
        and public.dbmt_erp_has_permission(p_token,'expenses','view');
  -- One snapshot for this month's entries, previous rules and original expenses.
  select a.revision,coalesce(a.items,'[]'::jsonb) items,coalesce(a.category_rules,'{}'::jsonb) changes,
    erp_ledger_private.allocation_expenses(p_month) sources,
    erp_ledger_private.allocation_category_rules(p_month) inherited
  into saved
  from (values (p_month)) as m(d)
  left join erp_ledger_private.management_allocations a on a.month_start=m.d;
  decisions:=erp_ledger_private.allocation_default_items(saved.sources,saved.items,saved.inherited);
  base:=erp_ledger_private.management_profit(p_token,p_month,(p_month+interval '1 month')::date-1)::jsonb;

  -- Keep phase-one sales and historical costs unchanged. Only explicit product
  -- metadata, production postings, or a PDA production record identify processing.
  with catalog as (
    select p->>'id' id,case when count(distinct p->>'kind')=1 then min(p->>'kind') end kind
    from public.app_data a cross join lateral jsonb_array_elements(
      case when jsonb_typeof(a.payload)='array' then a.payload else '[]'::jsonb end
    ) p where a.key='labelProducts' group by p->>'id'
  ), receipts as (
    select t.raw->>'stockRowId' source_id
    from public.transactions t
    where t.deleted_at is null and t.type in ('입고','생산입고')
      and t.raw->>'stockRowId' in (
        select nullif(s->>'stockRowId','') from jsonb_array_elements(base->'transactions') s
      )
    group by t.raw->>'stockRowId' having bool_and(t.type='생산입고')
  )
  select jsonb_build_object(
    'products',coalesce((select jsonb_agg(p||jsonb_build_object('kind',coalesce(c.kind,'')) order by n)
      from jsonb_array_elements(base->'products') with ordinality as a(p,n)
      left join catalog c on c.id=p->>'id'),'[]'::jsonb),
    'transactions',coalesce((select jsonb_agg(s||jsonb_build_object(
        'businessPartnerId',coalesce(t.business_partner_id::text,t.raw->>'businessPartnerId',''),
        'processed',coalesce(s->>'_productionCostStatus' in ('pending','final'),false)
                     or r.source_id is not null or coalesce(c.kind='제품',false)
      ) order by n)
      from jsonb_array_elements(base->'transactions') with ordinality as a(s,n)
      left join public.transactions t on t.id=s->>'id'
      left join receipts r on r.source_id=s->>'stockRowId'
      left join catalog c on c.id=s->>'labelProductId'),'[]'::jsonb)
  ) into enriched;
  return base||enriched||jsonb_build_object(
    'canEdit',can_edit,'revision',erp_ledger_private.allocation_revision(
      p_month,saved.revision,jsonb_build_array(saved.sources,saved.inherited)),
    'expenses',erp_ledger_private.allocation_rows(saved.sources,decisions,can_edit))
    || case when can_edit then jsonb_build_object('categoryRules',saved.inherited,'ruleChanges',saved.changes)
       else '{}'::jsonb end;
end;
$$;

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
  inherited jsonb;
  changes jsonb;
  previous_rules jsonb;
  category_name text;
  rule jsonb;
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
  -- The original array-only request must not clear rules set by a newer client.
  if jsonb_typeof(p_items)='object' then
    changes:=p_items->'ruleChanges';
    if jsonb_typeof(changes) is distinct from 'object'
       or p_items - array['items','ruleChanges'] <> '{}'::jsonb then
      raise exception using errcode='22023',message='카테고리별 배분 기준을 확인해주세요.';
    end if;
    p_items:=p_items->'items';
    for category_name,rule in select key,value from jsonb_each(changes) loop
      if category_name<>btrim(category_name) or length(category_name)>40
        or category_name ~ '[[:cntrl:]]' or category_name in ('','__keep','__new','전체','미분류') then
        raise exception using errcode='22023',message='배분 기준을 지정할 카테고리명을 확인해주세요.';
      end if;
      if rule='null'::jsonb then continue; end if;
      if jsonb_typeof(rule)<>'object'
        or rule - array['kind','basis','traderKey','productKey'] <> '{}'::jsonb
        or coalesce(rule->>'kind','') not in ('exclude','delivery','commission','processing','admin','other')
        or coalesce(rule->>'basis','') not in ('sales','kg','processedKg')
        or jsonb_typeof(rule->'traderKey') is distinct from 'string'
        or jsonb_typeof(rule->'productKey') is distinct from 'string'
        or rule->>'traderKey' !~ '^(|(?:id|name):[^[:cntrl:]]+)$'
        or rule->>'productKey' !~ '^(|(?:id|name):[^[:cntrl:]]+)$'
        or greatest(length(rule->>'traderKey'),length(rule->>'productKey'))>1000 then
        raise exception using errcode='22023',message='카테고리별 비용 종류·배분 기준·대상을 확인해주세요.';
      end if;
    end loop;
  end if;
  if p_month is null or not isfinite(p_month) or extract(day from p_month)<>1
    or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception using errcode='22023',message='배분 월과 비용 목록을 확인해주세요.';
  end if;
  -- A decision for an earlier month can change a later month's defaults.
  perform pg_advisory_xact_lock(hashtextextended('management_allocation:category_rules',0));
  perform pg_advisory_xact_lock(hashtextextended('management_allocation:'||to_char(p_month,'YYYY-MM'),0));
  perform 1 from public.app_data where key='expenseList' for share;
  select m.revision,m.category_rules,(
    select jsonb_object_agg(i->>'id',i) from jsonb_array_elements(m.items) i where i ?| array['allocationCategory','autoApplied']
  ) into current_version,previous_rules,previous_by_id
  from erp_ledger_private.management_allocations m where m.month_start=p_month for update;
  changes:=coalesce(changes,previous_rules,'{}'::jsonb);
  select erp_ledger_private.allocation_expenses(p_month),erp_ledger_private.allocation_category_rules(p_month)
  into sources,inherited;
  if p_revision is distinct from erp_ledger_private.allocation_revision(
     p_month,current_version,jsonb_build_array(sources,inherited)) then
    raise exception using errcode='40001',message='지출 내역 또는 비용 배분이 변경되었습니다. 다시 조회해주세요.';
  end if;
  if exists(select from jsonb_array_elements(sources) e where (e->>'unsafe')::boolean) then
    raise exception using errcode='22023',message='지출 ID가 중복·누락되었거나 금액이 잘못되었습니다. 지출 내역을 확인해주세요.';
  end if;
  select coalesce(jsonb_object_agg(e->>'id',e),'{}'::jsonb) into source_by_id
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
      entry:=entry||jsonb_build_object('fingerprint',source_by_id->ref->>'fingerprint');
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
    -- The automatic label is informational. Retain it only for a matching
    -- effective category and the exact four fields inherited by this month.
    if item->'autoApplied'='true'::jsonb or (
        not (item ? 'autoApplied') and previous_by_id->ref->'autoApplied'='true'::jsonb
        and previous_by_id->ref->>'source'=entry->>'source'
        and (previous_by_id->ref->>'fingerprint') is not distinct from (entry->>'fingerprint')) then
      category_name:=coalesce(nullif(category_override,''),btrim(source_by_id->ref->>'category'));
      if entry @> (inherited->category_name) then
        entry:=entry||'{"autoApplied":true}'::jsonb;
      end if;
    end if;
    new_items:=array_append(new_items,entry);
  end loop;
  if jsonb_array_length(p_items)-manual_total<>jsonb_array_length(sources) then
    raise exception using errcode='22023',message='해당 월의 지출 내역이 누락되었습니다. 다시 조회해주세요.';
  end if;
  insert into erp_ledger_private.management_allocations(month_start,items,category_rules,updated_by)
  values (p_month,to_jsonb(new_items),changes,actor)
  on conflict(month_start) do update set items=excluded.items,category_rules=excluded.category_rules,updated_by=excluded.updated_by,
    revision=erp_ledger_private.management_allocations.revision+1,updated_at=clock_timestamp()
  returning revision into next_version;
  insert into public.change_logs(entity,action,entity_id,summary,payload)
  values('경영통계','비용 배분 저장',to_char(p_month,'YYYY-MM'),'월별 비용 배분 저장',
    jsonb_build_object('userId',actor,'authMode','personal_session','revision',next_version,
      'expenseCount',jsonb_array_length(sources),'manualCount',manual_total,
      'rulesChanged',changes<>coalesce(previous_rules,'{}'::jsonb)));
  return erp_ledger_private.management_allocation(p_token,p_month);
end;
$$;
