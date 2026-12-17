-- Only IDs are retained. The existing deferred trigger serializes commits through
-- inventory_revision, so every ID and its revision become visible together.
set local lock_timeout = '3s';
create table pda_private.inventory_changes (
  revision bigint not null,
  kind text not null check (kind in ('transactions','production_entries','reset')),
  row_id text not null,
  primary key(revision,kind,row_id)
);
alter table pda_private.inventory_changes enable row level security;
revoke all on table pda_private.inventory_changes from public, anon, authenticated;

create or replace function pda_private.commit_inventory_revision()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  rev bigint;
begin
  update pda_private.inventory_revision
     set revision=revision+1, last_writer=txid_current()
   where singleton and last_writer is distinct from txid_current()
   returning revision into rev;
  if found then
    delete from pda_private.inventory_changes where revision<=rev-128;
  else
    select revision into strict rev from pda_private.inventory_revision where singleton;
  end if;
  if tg_op='TRUNCATE' then
    insert into pda_private.inventory_changes values(rev,'reset','') on conflict do nothing;
  else
    if tg_op in ('DELETE','UPDATE') then
      insert into pda_private.inventory_changes values(rev,tg_table_name,old.id) on conflict do nothing;
    end if;
    if tg_op='INSERT' or (tg_op='UPDATE' and old.id is distinct from new.id) then
      insert into pda_private.inventory_changes values(rev,tg_table_name,new.id) on conflict do nothing;
    end if;
  end if;
  return null;
end;
$$;

-- Restrict the PDA/label registration lookup to the affected transactions.
CREATE OR REPLACE FUNCTION erp_ledger_private.transaction_registration_times(p_ids text[])
 RETURNS json
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select coalesce(json_object_agg(t.id,
    floor(extract(epoch from coalesce(p.created_at, r.created_at, c.completed_at, s.created_at))*1000)::bigint
  ) filter (where coalesce(p.created_at, r.created_at, c.completed_at, s.created_at) is not null), '{}'::json)
  from public.transactions t
  left join public.pda_batches p on t.id like 'tx\_pda\_%' and p.id::text = t.raw->>'_pdaRequestId'
  left join pda_private.raw_batches r on t.id like 'tx\_raw\_%' and r.id::text = t.raw->>'_pdaRawRequestId'
  left join public.label_production_completions c on t.id like 'tx\_prod\_label\_%' and c.production_id = t.prod_id
  left join pda_private.weight_splits s on t.id like 'tx\_label\_split\_%' and s.id::text = t.raw->>'_labelWeightSplitId'
  where t.id=any(p_ids) and t.deleted_at is null and t.id ~ '^tx_(pda|raw|prod_label|label_split)_'
$function$
;
revoke all on function erp_ledger_private.transaction_registration_times(text[]) from public, anon, authenticated;

-- STABLE pins the entire read to one snapshot. Old clients still use the original
-- check_inventory endpoint. Missing history, truncation and bulk loads get a
-- complete authoritative snapshot using that same, permission-checked reader.
CREATE OR REPLACE FUNCTION erp_ledger_private.check_inventory_changes(p_token text, p_menu text, p_revision text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  rev bigint;
  prior_rev bigint;
  tx_ids text[];
  prod_ids text[];
  can_read_stock boolean;
  can_read_production boolean;
begin
  if p_menu is null or p_menu not in ('stock','transactions','production','workorders') then
    raise exception '재고현황, 거래내역, 생산일보 또는 작업지시 메뉴를 선택해주세요.';
  end if;
  perform public.dbmt_erp_authorize_legacy(p_token,p_menu,'view');
  can_read_stock:=p_menu in ('stock','transactions')
    or public.dbmt_erp_has_permission(p_token,'stock','view') is true
    or public.dbmt_erp_has_permission(p_token,'transactions','view') is true;
  if p_menu='workorders' and not can_read_stock then
    raise exception '작업지시의 재고 확인에는 재고현황 또는 거래내역 조회 권한이 필요합니다.';
  end if;
  can_read_production:=p_menu='production' or public.dbmt_erp_has_permission(p_token,'production','view') is true;
  rev:=pda_private.erp_inventory_revision()::bigint;
  if rev::text=p_revision then
    return json_build_object('ok',true,'revision',rev::text,'unchanged',true);
  end if;
  if p_revision ~ '^[0-9]{1,18}$' then prior_rev:=p_revision::bigint; end if;
  if prior_rev is null or prior_rev>=rev or rev-prior_rev>128 or
     (select count(distinct revision) from pda_private.inventory_changes where revision>prior_rev)<>rev-prior_rev or
     exists (select 1 from pda_private.inventory_changes where revision>prior_rev and kind='reset') or
     exists (select 1 from pda_private.inventory_changes where revision>prior_rev offset 500) then
    return erp_ledger_private.check_inventory(p_token,p_menu,null);
  end if;
  if can_read_stock then
    tx_ids:=array(select distinct row_id from pda_private.inventory_changes
      where revision>prior_rev and kind='transactions');
  end if;
  if can_read_production then
    prod_ids:=array(select distinct row_id from pda_private.inventory_changes
      where revision>prior_rev and kind='production_entries');
  end if;
  -- IDs without a matching live row represent a soft or physical deletion.
  return json_build_object(
    'ok',true,'revision',rev::text,'baseRevision',p_revision,'unchanged',false,'delta',true,
    'transactionIds',tx_ids,'productionIds',prod_ids,
    -- Same-day stock allocation can depend on row order. Rank narrow keys in
    -- the database's own collation, and send positions only for replaced rows.
    'transactionPositions',case when cardinality(tx_ids)>0 then (
      select json_object_agg(id,pos) from (
        select id,row_number() over(order by date nulls last,id)-1 as pos
        from public.transactions where deleted_at is null
      ) ranked where id=any(tx_ids)) end,
    'productionPositions',case when cardinality(prod_ids)>0 then (
      select json_object_agg(id,pos) from (
        select id,row_number() over(order by work_date nulls last,id)-1 as pos
        from public.production_entries where deleted_at is null
      ) ranked where id=any(prod_ids)) end,
    'transactionRegistrationTimes',case when cardinality(tx_ids)>0 and
      (p_menu='transactions' or public.dbmt_erp_has_permission(p_token,'transactions','view')) then
      erp_ledger_private.transaction_registration_times(tx_ids) end,
    'transactions',case when can_read_stock then
      coalesce((select json_agg(t.raw||jsonb_build_object('id',t.id))
        from public.transactions t where t.id=any(tx_ids) and t.deleted_at is null),'[]'::json) end,
    'prod',case when can_read_production then
      coalesce((select json_agg(p.raw||jsonb_build_object('id',p.id))
        from public.production_entries p where p.id=any(prod_ids) and p.deleted_at is null),'[]'::json) end
  );
end;
$function$;

create function public.dbmt_erp_check_inventory_changes(p_token text,p_menu text,p_revision text)
returns json language sql stable security invoker set search_path='' as $$
  select erp_ledger_private.check_inventory_changes(p_token,p_menu,p_revision)
$$;
revoke all on function public.dbmt_erp_check_inventory_changes(text,text,text),
  erp_ledger_private.check_inventory_changes(text,text,text) from public, anon, authenticated;
grant execute on function public.dbmt_erp_check_inventory_changes(text,text,text),
  erp_ledger_private.check_inventory_changes(text,text,text) to anon, authenticated;

-- Return both revisions from the same SQL statement as the login arrays.
CREATE OR REPLACE FUNCTION public.dbmt_erp_get_all(p_token text, p_defer_change_logs boolean)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '5s'
AS $function$
begin
  if p_defer_change_logs is not true then
    return public.dbmt_erp_get_all(p_token)::json;
  end if;

  perform public.dbmt_erp_authorize_legacy(p_token, null, 'view');

  -- Return JSON to avoid rebuilding the large response as JSONB before serialization.
  return json_build_object(
    'inventoryRevision',pda_private.erp_inventory_revision(),
    'productCatalogRevision',(select updated_at::text from public.app_data where key='labelProducts'),
    'transactionRegistrationTimes',case when public.dbmt_erp_has_permission(p_token,'transactions','view') then
      erp_ledger_private.transaction_registration_times() end,
    'transactions', coalesce((
      select json_agg(raw || jsonb_build_object('id', id) order by date nulls last, id)
      from public.transactions where deleted_at is null
    ), '[]'::json),
    'prod', coalesce((
      select json_agg(raw || jsonb_build_object('id', id) order by work_date nulls last, id)
      from public.production_entries where deleted_at is null
    ), '[]'::json),
    'prices', coalesce((
      select json_agg(raw || jsonb_build_object('id', id) order by product nulls last, trader nulls last, id)
      from public.prices where deleted_at is null
    ), '[]'::json),
    'appData', coalesce((
      select json_object_agg(key, payload) from public.app_data
      where key not in ('labelPrintLogs', 'dataChangeLogs')
    ), '{}'::json),
    'deferredAppData', json_build_array('labelPrintLogs', 'dataChangeLogs')
  );
end;
$function$
;

notify pgrst,'reload schema';
