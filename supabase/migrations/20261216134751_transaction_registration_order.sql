-- Batch/label transaction IDs contain random UUIDs. Read their original event
-- times separately so no derived field is written back into a stock or PDA row.
create function erp_ledger_private.transaction_registration_times()
returns json language sql stable security invoker set search_path = '' as $$
  select coalesce(json_object_agg(t.id,
    floor(extract(epoch from coalesce(p.created_at, r.created_at, c.completed_at, s.created_at))*1000)::bigint
  ) filter (where coalesce(p.created_at, r.created_at, c.completed_at, s.created_at) is not null), '{}'::json)
  from public.transactions t
  left join public.pda_batches p on t.id like 'tx\_pda\_%' and p.id::text = t.raw->>'_pdaRequestId'
  left join pda_private.raw_batches r on t.id like 'tx\_raw\_%' and r.id::text = t.raw->>'_pdaRawRequestId'
  left join public.label_production_completions c on t.id like 'tx\_prod\_label\_%' and c.production_id = t.prod_id
  left join pda_private.weight_splits s on t.id like 'tx\_label\_split\_%' and s.id::text = t.raw->>'_labelWeightSplitId'
  where t.deleted_at is null and t.id ~ '^tx_(pda|raw|prod_label|label_split)_'
$$;
revoke all on function erp_ledger_private.transaction_registration_times() from public, anon, authenticated;

-- Only send the time index alongside a full, authorized set of transactions.
-- The five-second unchanged-inventory poll skips it.
CREATE OR REPLACE FUNCTION erp_ledger_private.check_inventory(p_token text, p_menu text, p_revision text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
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
  -- Use one statement for both the version and the arrays. PostgreSQL skips
  -- the aggregate subqueries in the unchanged case, including on a busy ERP.
  can_read_production:=p_menu='production' or public.dbmt_erp_has_permission(p_token,'production','view') is true;
  return (
    with current_revision as materialized (select pda_private.erp_inventory_revision() as value)
    select json_build_object(
      'ok',true, 'revision',r.value, 'unchanged',r.value is not distinct from p_revision,
      'transactionRegistrationTimes',case when r.value is distinct from p_revision and can_read_stock
        and (p_menu='transactions' or public.dbmt_erp_has_permission(p_token,'transactions','view')) then
        erp_ledger_private.transaction_registration_times() end,
      'transactions',case when r.value is distinct from p_revision and can_read_stock then
        coalesce((select json_agg(t.raw||jsonb_build_object('id',t.id) order by t.date nulls last,t.id)
          from public.transactions t where t.deleted_at is null),'[]'::json) end,
      'prod',case when r.value is distinct from p_revision and can_read_production then
        coalesce((select json_agg(p.raw||jsonb_build_object('id',p.id) order by p.work_date nulls last,p.id)
          from public.production_entries p where p.deleted_at is null),'[]'::json) end,
      'loadedAt',clock_timestamp())
    from current_revision r
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.dbmt_erp_get_all(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform public.dbmt_erp_authorize_legacy(p_token,null,'view');
  return jsonb_build_object(
    'transactionRegistrationTimes',case when public.dbmt_erp_has_permission(p_token,'transactions','view') then
      erp_ledger_private.transaction_registration_times() end,
    'transactions',coalesce((select jsonb_agg(raw||jsonb_build_object('id',id) order by date nulls last,id)
      from public.transactions where deleted_at is null),'[]'::jsonb),
    'prod',coalesce((select jsonb_agg(raw||jsonb_build_object('id',id) order by work_date nulls last,id)
      from public.production_entries where deleted_at is null),'[]'::jsonb),
    'prices',coalesce((select jsonb_agg(raw||jsonb_build_object('id',id) order by product nulls last,trader nulls last,id)
      from public.prices where deleted_at is null),'[]'::jsonb),
    'appData',coalesce((select jsonb_object_agg(key,payload) from public.app_data where key<>'labelPrintLogs'),'{}'::jsonb),
    'deferredAppData',jsonb_build_array('labelPrintLogs')
  );
end;
$function$;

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
$function$;

CREATE OR REPLACE FUNCTION public.dbmt_erp_get_inventory_snapshot(p_token text, p_menu text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  can_read_stock boolean;
begin
  if p_menu is null or p_menu not in ('transactions','stock','production') then
    raise exception '거래내역, 재고현황 또는 생산일보 메뉴를 선택해주세요.';
  end if;
  perform public.dbmt_erp_authorize_legacy(p_token,p_menu,'view');
  can_read_stock:=p_menu<>'production'
    or public.dbmt_erp_has_permission(p_token,'transactions','view') is true
    or public.dbmt_erp_has_permission(p_token,'stock','view') is true;
  -- Read both ledgers in one statement when the role can also read stock or transactions.
  return (select jsonb_build_object('ok',true,
    'transactionRegistrationTimes',case when can_read_stock
      and (p_menu='transactions' or public.dbmt_erp_has_permission(p_token,'transactions','view')) then
      erp_ledger_private.transaction_registration_times() end,
    'transactions',case when can_read_stock then
        coalesce((select jsonb_agg(t.raw||jsonb_build_object('id',t.id) order by t.date nulls last,t.id)
          from public.transactions t where t.deleted_at is null),'[]'::jsonb)
      else null end,
    'prod',case when p_menu='production' or public.dbmt_erp_has_permission(p_token,'production','view') is true then
      coalesce((select jsonb_agg(p.raw||jsonb_build_object('id',p.id) order by p.work_date nulls last,p.id)
        from public.production_entries p where p.deleted_at is null),'[]'::jsonb) else null end,
    'loadedAt',clock_timestamp()));
end;
$function$;
