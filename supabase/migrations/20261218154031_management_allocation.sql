-- Keep allocation decisions out of app_data. Only the expense form owns expenseList.
update public.erp_role_permissions p set can_update=true,updated_at=clock_timestamp()
from public.erp_roles r
where r.id=p.role_id and r.code='system_admin' and p.menu_code='management_profit' and not p.can_update;

create table erp_ledger_private.management_allocations (
  month_start date primary key check(isfinite(month_start) and extract(day from month_start)=1),
  revision bigint not null default 1 check(revision>0),
  items jsonb not null check(jsonb_typeof(items)='array'),
  updated_by uuid not null,
  updated_at timestamptz not null default clock_timestamp()
);
alter table erp_ledger_private.management_allocations enable row level security;
revoke all on erp_ledger_private.management_allocations from public,anon,authenticated;
create policy no_direct_client_access on erp_ledger_private.management_allocations
  as restrictive for all to anon,authenticated using(false) with check(false);
create trigger dbmt_collect_write_session after insert or update or delete on erp_ledger_private.management_allocations
  for each row execute function erp_session_private.collect_write_session();
create constraint trigger dbmt_commit_write_sessions after insert or update or delete on erp_ledger_private.management_allocations
  deferrable initially deferred for each row execute function erp_session_private.commit_write_sessions();

-- Include the signed expense amount (refunds are negative). A duplicated ID is
-- ambiguous even if the two entries were posted in different months.
create function erp_ledger_private.allocation_expenses(p_month date)
returns jsonb language sql stable security invoker set search_path='' as $$
  with source as (
    select e,coalesce(btrim(e->>'id'),'') id,
      count(*) over(partition by btrim(e->>'id')) copies
    from public.app_data a cross join lateral jsonb_array_elements(a.payload) e
    where a.key='expenseList'
  ), monthly as (
    select e,id,copies,
      case when btrim(e->>'amount') ~ '^[+-]?([0-9]+|[0-9]{1,3}(,[0-9]{3})+)$'
        then replace(e->>'amount',',','')::numeric end amount
    from source where left(e->>'date',7)=to_char(p_month,'YYYY-MM')
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'source','expense','id',id,'date',e->>'date','store',coalesce(e->>'store',''),
    'category',case when e->>'category'='위생용품' then '위생안전관리' else coalesce(e->>'category','') end,
    'item',coalesce(e->>'item',''),'amount',coalesce(amount,0),
    'unsafe',id='' or copies<>1 or amount is null or abs(amount)>9007199254740991,
    'fingerprint',encode(extensions.digest(e::text,'sha256'),'hex')
  ) order by e->>'date',id,e::text),'[]'::jsonb) from monthly
$$;

-- Optimistic concurrency covers both pending classification edits and changes
-- made separately by the expense form, without invalidating unrelated months.
create function erp_ledger_private.allocation_revision(p_month date,p_version bigint,p_expenses jsonb)
returns text language sql stable security invoker set search_path='' as $$
  select encode(extensions.digest(jsonb_build_array(p_month,coalesce(p_version,0),p_expenses)::text,'sha256'),'hex')
$$;

create function erp_ledger_private.allocation_rows(p_sources jsonb,p_items jsonb,p_edit boolean)
returns jsonb language sql stable security invoker set search_path='' as $$
  with assignments as (
    select i from jsonb_array_elements(p_items) i
  ), matched as (
    select e,i,((e->>'unsafe')::boolean or (i is not null and i->>'fingerprint' is distinct from e->>'fingerprint')) stale
    from jsonb_array_elements(p_sources) e
    left join assignments on i->>'source'='expense' and i->>'id'=e->>'id'
  ), visible as (
    select (e-'fingerprint'-'unsafe') || case when i is null or stale then
      jsonb_build_object('kind','review','basis','sales','traderKey','','productKey','','note','','stale',stale)
      else i-'fingerprint' end as entry
    from matched
    union all
    select i from assignments where i->>'source'='manual'
  ), numbered as (
    select entry,row_number() over(order by entry->>'date',entry->>'id') n from visible
  )
  -- Retain individual amounts so won rounding is identical for each role.
  select coalesce(jsonb_agg(case when p_edit then entry else jsonb_build_object(
      'id','line:'||n,'source','expense','kind',entry->>'kind','basis',entry->>'basis',
      'traderKey',entry->>'traderKey','productKey',entry->>'productKey','amount',entry->'amount',
      'stale',coalesce((entry->>'stale')::boolean,false)
    ) end order by n),'[]'::jsonb) from numbered
$$;

create function erp_ledger_private.management_allocation(p_token text,p_month date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  can_edit boolean;
  base jsonb;
  sources jsonb;
  saved erp_ledger_private.management_allocations%rowtype;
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
  select * into saved from erp_ledger_private.management_allocations where month_start=p_month;
  sources:=erp_ledger_private.allocation_expenses(p_month);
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
    'canEdit',can_edit,'revision',erp_ledger_private.allocation_revision(p_month,saved.revision,sources),
    'expenses',erp_ledger_private.allocation_rows(sources,coalesce(saved.items,'[]'::jsonb),can_edit));
end;
$$;

create function erp_ledger_private.save_management_allocation(p_token text,p_month date,p_revision text,p_items jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  current_version bigint;
  next_version bigint;
  sources jsonb;
  source_by_id jsonb;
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
  select revision into current_version from erp_ledger_private.management_allocations where month_start=p_month for update;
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

create function public.dbmt_erp_management_allocation(p_token text,p_month date)
returns jsonb language sql security invoker set search_path='' as $$
  select erp_ledger_private.management_allocation(p_token,p_month)
$$;
create function public.dbmt_erp_save_management_allocation(p_token text,p_month date,p_revision text,p_items jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select erp_ledger_private.save_management_allocation(p_token,p_month,p_revision,p_items)
$$;
revoke all on function erp_ledger_private.allocation_expenses(date),
  erp_ledger_private.allocation_revision(date,bigint,jsonb),
  erp_ledger_private.allocation_rows(jsonb,jsonb,boolean),
  erp_ledger_private.management_allocation(text,date),
  erp_ledger_private.save_management_allocation(text,date,text,jsonb),
  public.dbmt_erp_management_allocation(text,date),
  public.dbmt_erp_save_management_allocation(text,date,text,jsonb) from public,anon,authenticated;
grant execute on function erp_ledger_private.management_allocation(text,date),
  erp_ledger_private.save_management_allocation(text,date,text,jsonb),
  public.dbmt_erp_management_allocation(text,date),
  public.dbmt_erp_save_management_allocation(text,date,text,jsonb) to anon,authenticated;
notify pgrst,'reload schema';
