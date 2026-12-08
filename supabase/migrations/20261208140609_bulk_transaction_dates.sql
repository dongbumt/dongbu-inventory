-- The transaction list sends row identities and their observed dates, never
-- full client snapshots. Only retime records that are editable in this menu.
create function erp_ledger_private.update_transaction_dates(p_token text, p_rows jsonb, p_date date)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
declare
  actor uuid := public.dbmt_erp_authorize_legacy(p_token, 'transactions', 'update');
  entry record;
  seen integer := 0;
  ordinary_ids text[] := '{}';
  raw_shipments jsonb := '[]';
  changes jsonb := '[]';
  saved jsonb;
begin
  if public.dbmt_erp_has_permission(p_token,'transactions','view') is not true then
    return public.dbmt_erp_permission_denied(actor,'transactions','view');
  end if;
  if p_date is null or p_date not between date '0001-01-01' and date '9999-12-31' then
    raise exception '변경할 거래일을 확인해주세요.';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception '변경할 거래 목록을 확인해주세요.';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 500 then
    raise exception '거래내역은 한 번에 1~500건까지 날짜를 수정할 수 있습니다.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_rows) r
    where jsonb_typeof(r->'id') is distinct from 'string'
       or length(btrim(r->>'id')) not between 1 and 120
       or jsonb_typeof(r->'date') is distinct from 'string'
       or r->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or not pg_input_is_valid(r->>'date','date')
  ) or exists (
    select 1 from jsonb_array_elements(p_rows) r group by r->>'id' having count(*) > 1
  ) then
    raise exception '거래 선택이 변경됐습니다. 다시 조회해주세요.';
  end if;

  -- Barcode posting and inventory writes acquire this lock before row locks.
  perform pg_advisory_xact_lock(36100910);
  for entry in
    select t.*, r->>'date' as expected_date
    from jsonb_array_elements(p_rows) r join public.transactions t on t.id = r->>'id'
    where t.deleted_at is null order by t.id for update of t
  loop
    seen := seen + 1;
    if entry.is_user is not true or not public.dbmt_safe_bool(entry.raw->>'_isUser', false)
       or entry.type is null or entry.type not in ('입고','출고','사용','재고이동')
       or entry.is_prod_use or entry.is_prod_out or entry.is_stock_adjust
       or nullif(entry.prod_id,'') is not null or nullif(entry.raw->>'_prodId','') is not null
       or public.dbmt_safe_bool(entry.raw->>'_isProdUse', false)
       or public.dbmt_safe_bool(entry.raw->>'_isProdOut', false)
       or public.dbmt_safe_bool(entry.raw->>'_isStockAdjust', false)
       or public.dbmt_safe_bool(entry.raw->>'_isBoxBaseline', false)
       or entry.raw ?| array['_pdaRequestId','_pdaRawRequestId','_pdaLabelId','_pdaRawPackageId',
                             '_pdaRawBoxes','_pdaCode','_pdaProvisional','_pdaAction',
                             '_manualSplitLabels','_labelWeightSplitId'] then
      raise exception '선택한 목록에 거래일을 직접 수정할 수 없는 내역이 있습니다.';
    end if;
    if entry.date = p_date then continue; end if;
    if entry.date is distinct from entry.expected_date::date then
      raise exception '다른 사용자가 거래일을 변경했습니다. 다시 조회한 뒤 수정해주세요.';
    end if;
    changes := changes || jsonb_build_object('id',entry.id,'date',entry.date);
    if entry.raw ?| array['_erpRawOutbound','_erpRawOutboundRevision','_erpRawOutboundHash','_erpRawOutboundPostedAt']
       or entry.raw->>'erpRawOutbound' = 'true' or
       (entry.type = '출고' and pda_private.is_erp_raw_outbound_source(entry.raw->>'stockRowId')) then
      -- The existing writer also moves the linked cartons' work dates and
      -- rejects shipments preceding their receipt or last physical movement.
      raw_shipments := raw_shipments || (entry.raw || jsonb_build_object('id',entry.id,'date',p_date));
    else
      ordinary_ids := array_append(ordinary_ids,entry.id);
    end if;
  end loop;
  if seen <> jsonb_array_length(p_rows) then
    raise exception '선택한 거래가 삭제되었거나 변경됐습니다. 다시 조회해주세요.';
  end if;

  update public.transactions
  set date = p_date, raw = raw || jsonb_build_object('date',p_date), updated_at = clock_timestamp()
  where id = any(ordinary_ids);
  if jsonb_array_length(raw_shipments) > 0 then
    saved := public.dbmt_erp_save_transactions(p_token,raw_shipments,'[]'::jsonb);
    if saved->>'ok' is distinct from 'true' then
      raise exception '%', coalesce(saved->>'message','원료육 출고일을 변경할 수 없습니다.');
    end if;
  end if;
  if jsonb_array_length(changes) > 0 then
    insert into public.change_logs(entity,action,summary,payload)
    values ('거래내역','거래일 일괄 수정',format('%s건의 거래일을 %s로 변경',jsonb_array_length(changes),p_date),
      jsonb_build_object('userId',actor,'date',p_date,'previousDates',changes));
  end if;
  select jsonb_agg(t.raw || jsonb_build_object('id',t.id,'date',t.date) order by r.n)
    into saved
    from jsonb_array_elements(p_rows) with ordinality r(item,n)
    join public.transactions t on t.id = r.item->>'id';
  return jsonb_build_object('ok',true,'updatedCount',jsonb_array_length(changes),'transactions',saved);
end;
$fn$;

create function public.dbmt_erp_update_transaction_dates(p_token text, p_rows jsonb, p_date date)
returns jsonb language sql security invoker set search_path = '' as $fn$
  select erp_ledger_private.update_transaction_dates(p_token,p_rows,p_date);
$fn$;
revoke all on function erp_ledger_private.update_transaction_dates(text,jsonb,date),
  public.dbmt_erp_update_transaction_dates(text,jsonb,date) from public,anon,authenticated;
grant execute on function erp_ledger_private.update_transaction_dates(text,jsonb,date),
  public.dbmt_erp_update_transaction_dates(text,jsonb,date) to anon,authenticated;
notify pgrst,'reload schema';
