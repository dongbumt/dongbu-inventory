-- A barcode identifies a physical box. Only its current receipt snapshot changes.
-- Never rewrite the scan payload, posted consumption, or printed labels.
set local lock_timeout='3s';

create or replace function pda_private.sync_raw_receipt_orders(
  p_user uuid, p_source text, p_old_lot text, p_lot text, p_date date
) returns void language plpgsql security invoker set search_path='' as $fn$
declare
  orders jsonb; entry record; original jsonb; revised jsonb; inputs jsonb; src jsonb;
  old_key text:=public.dbmt_label_lot_key(p_old_lot);
  new_key text:=public.dbmt_label_lot_key(p_lot);
  keep_old boolean; output_lots jsonb; selected_lot text; idx integer;
  patch jsonb:=jsonb_build_object('lot',p_lot,'inboundDate',p_date);
begin
  select payload into orders from public.app_data where key='workOrders' for update;
  for entry in
    select w, n from jsonb_array_elements(orders) with ordinality o(w,n)
    where jsonb_path_query_array(w,'$.**.stockRowId[*]') ? p_source
  loop
    original:=entry.w;
    if not exists(select 1 from public.erp_users u join public.erp_role_permissions rp on rp.role_id=u.role_id
      where u.id=p_user and rp.menu_code='workorders' and rp.can_view and rp.can_update) then
      raise exception '연결된 작업지시의 조회·수정 권한도 필요합니다.';
    end if;
    if exists(select 1 from label_print_private.inner_print_logs where work_order_id=original->>'id')
      or exists(select 1 from label_print_private.outer_print_logs where work_order_id=original->>'id')
      or exists(select 1 from public.app_data a where a.key='labelPrintLogs'
        and jsonb_path_query_array(a.payload,'$.**.workOrderId[*]') ? (original->>'id')) then
      raise exception '이미 라벨을 출력한 작업지시가 있어 입고일·이력번호를 변경할 수 없습니다.';
    end if;
    if original ?| array['_carryoverFrom','_carryoverTo'] or
      (p_old_lot<>p_lot and original ?| array['slaughterhouseLot','porkSlaughterhouses']) then
      raise exception '이월 또는 도축장 정보가 연결되어 있습니다. 먼저 작업지시의 원료 연결을 확인해주세요.';
    end if;
    if nullif(original->>'date','') is null or p_date>(original->>'date')::date then
      raise exception '입고일은 연결된 작업일(%)보다 늦을 수 없습니다.',original->>'date';
    end if;
    revised:=original;
    inputs:=public.dbmt_work_order_source_inputs(original);
    if not exists(select 1 from jsonb_array_elements(inputs) i where i#>>'{sourceStock,stockRowId}'=p_source) then
      raise exception '작업지시의 원료 연결을 확인해주세요.';
    end if;
    for idx in 0..jsonb_array_length(inputs)-1 loop
      src:=inputs->idx->'sourceStock';
      if src->>'stockRowId' is distinct from p_source then continue; end if;
      if src->>'lot' is distinct from p_old_lot or coalesce(src->>'stockArrivalDate','')<>'' then
        raise exception '연결된 작업지시의 이력번호 또는 재고이동 내역을 확인해주세요.';
      end if;
      inputs:=jsonb_set(inputs,array[idx::text,'sourceStock'],src||patch);
    end loop;
    if original ? 'sourceInputs' then revised:=revised||jsonb_build_object('sourceInputs',inputs); end if;
    if original#>>'{sourceStock,stockRowId}'=p_source then
      revised:=jsonb_set(revised,'{sourceStock}',(original->'sourceStock')||patch);
    end if;

    if p_old_lot<>p_lot then
      -- Distinct receipts can share the old LOT. Keep that option while it is still in use.
      select exists(select 1 from jsonb_array_elements(inputs) i
        where public.dbmt_label_lot_key(i#>>'{sourceStock,lot}')=old_key and old_key<>new_key) into keep_old;
      if original ? 'outputLotSelectionVersion' then
        output_lots:='[]'::jsonb;
        for selected_lot in select value from jsonb_array_elements_text(original->'outputLots') loop
          if public.dbmt_label_lot_key(selected_lot)=old_key then
            if keep_old then output_lots:=output_lots||to_jsonb(selected_lot); end if;
            selected_lot:=p_lot;
          end if;
          if not exists(select 1 from jsonb_array_elements_text(output_lots) l
            where public.dbmt_label_lot_key(l)=public.dbmt_label_lot_key(selected_lot)) then
            output_lots:=output_lots||to_jsonb(selected_lot);
          end if;
        end loop;
        if jsonb_array_length(output_lots)>3 then
          raise exception '수정 후 작업지시의 출력 이력번호가 3개를 초과합니다. 먼저 출력 번호를 조정해주세요.';
        end if;
        revised:=jsonb_set(revised,'{outputLots}',output_lots);
      end if;
      if not keep_old and public.dbmt_label_lot_key(original->>'lot')=old_key then
        revised:=revised||jsonb_build_object('lot',p_lot);
        if original ? 'defaultOutputLot' then revised:=revised||jsonb_build_object('defaultOutputLot',p_lot); end if;
      end if;
    end if;
    perform public.dbmt_validate_work_order_output_lots(revised,original);
    revised:=revised||jsonb_build_object('updatedAt',clock_timestamp());
    orders:=jsonb_set(orders,array[(entry.n-1)::text],revised);
    insert into public.change_logs(entity,action,entity_id,summary,payload)
      values('작업지시','입고 수정 연동',original->>'id','PDA 입고일·이력번호 연동',
        jsonb_build_object('userId',p_user,'stockRowId',p_source,'before',original,'after',revised));
  end loop;
  if found then update public.app_data set payload=orders,updated_at=clock_timestamp() where key='workOrders'; end if;
end;
$fn$;
revoke all on function pda_private.sync_raw_receipt_orders(uuid,text,text,text,date) from public,anon,authenticated;

create or replace function pda_private.correct_raw_receipt(p_user uuid,p_row jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
  receipt public.transactions%rowtype; partner public.business_partners%rowtype;
  kg numeric; unit_price numeric; scanned numeric; packages jsonb; updated jsonb; audit jsonb;
  new_lot text; new_date date; source text; relink boolean; boxes jsonb; total numeric;
  editable text[]:=array['date','lot','weight','price','amount','trader','traderId','note','_serverAudit','_pdaRawEditRevision'];
begin
  perform pg_advisory_xact_lock(36100910);
  select * into receipt from public.transactions where id=p_row->>'id' and deleted_at is null
    and type='입고' and raw ? '_pdaRawRequestId' and raw->>'_pdaAction'='receive' for update;
  if not found then raise exception '수정할 PDA 원료육 입고를 찾을 수 없습니다. 새로고침해주세요.';end if;
  if coalesce(p_row->>'_pdaRawEditRevision','0')!~'^[0-9]{1,9}$'
    or coalesce(p_row->>'_pdaRawEditRevision','0')<>coalesce(receipt.raw->>'_pdaRawEditRevision','0') then
    raise exception '다른 사용자가 입고를 수정했습니다. 새로고침한 뒤 다시 수정해주세요.';end if;
  if (p_row-editable) is distinct from (receipt.raw-editable) then
    raise exception 'PDA 입고의 품목·박스수·바코드·지점은 변경할 수 없습니다.';end if;
  if jsonb_typeof(p_row->'date') is distinct from 'string' or p_row->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or not pg_input_is_valid(p_row->>'date','date') then raise exception '올바른 입고일을 선택해주세요.'; end if;
  new_date:=(p_row->>'date')::date;
  new_lot:=btrim(p_row->>'lot');
  if jsonb_typeof(p_row->'lot') is distinct from 'string' or length(new_lot) not between 1 and 100
    or new_lot ~ '[[:cntrl:]]' or public.dbmt_label_lot_key(new_lot)='' then
    raise exception '이력번호는 제어문자 없이 1~100자로 입력해주세요.';
  end if;
  source:=receipt.raw->>'stockRowId';
  relink:=receipt.date is distinct from new_date or receipt.lot is distinct from new_lot;
  if relink then
    if new_date>(now() at time zone 'Asia/Seoul')::date or new_date<receipt.proddate then
      raise exception '입고일은 제조일 이후부터 오늘까지 선택해주세요.';
    end if;
    if nullif(source,'') is null or receipt.raw->>'lot' is distinct from receipt.lot
      or receipt.raw->>'date' is distinct from receipt.date::text then
      raise exception '입고 원본의 날짜·이력번호 또는 재고 연결을 확인해주세요.';
    end if;
    -- Only the original, still available cartons may be relinked. Match both identifiers,
    -- including all cartons grouped from multiple scan transactions.
    perform 1 from pda_private.raw_packages p where p.source_id=source order by p.id for update;
    boxes:=coalesce(receipt.raw->'_pdaRawBoxes',jsonb_build_array(jsonb_build_object(
      'id',receipt.raw->>'_pdaRawPackageId','barcode',receipt.raw->>'_pdaCode')));
    if jsonb_array_length(boxes) is distinct from (receipt.raw->>'boxCount')::int
      or (select count(*) from pda_private.raw_packages p where p.source_id=source)<>jsonb_array_length(boxes)
      or exists(select 1 from pda_private.raw_packages p where p.source_id=source
        and (p.state is distinct from 'in_stock' or p.work_date is distinct from receipt.date
          or p.location is distinct from receipt.stock_location or p.snapshot->>'lot' is distinct from receipt.lot
          or not exists(select 1 from jsonb_array_elements(boxes) b where b->>'id'=p.id and b->>'barcode'=p.barcode))) then
      raise exception '이미 출고·사용·이동된 박스이거나 입고 연결이 다릅니다. 박스별 내역을 확인해주세요.';
    end if;
    if exists(select 1 from pda_private.raw_packages p where p.source_id=source
      and pda_private.raw_date(coalesce(p.parsed#>>'{fields,11}',p.parsed#>>'{fields,13}'))::date>new_date) then
      raise exception '입고일은 박스의 제조·포장일보다 빠를 수 없습니다.';
    end if;
    if exists(select 1 from public.transactions t where t.id<>receipt.id and t.deleted_at is null
      and t.raw->>'stockRowId'=source)
      or exists(select 1 from public.production_entries p where p.deleted_at is null
        and exists(select 1 from jsonb_array_elements(p.raw->'inputs') i where i->>'stockRowId'=source))
      or (select count(*)>0 from label_print_private.outer_print_logs l
        where jsonb_path_query_array(l.data,'$.**.stockRowId[*]') ?| array[source])
      or exists(select 1 from public.transactions t where t.deleted_at is null and t.type in ('출고','사용','재고이동','재고조정')
        and coalesce(t.raw->>'stockRowId','')='' and t.product=receipt.product
        and t.lot in (receipt.lot,new_lot) and (t.date is null or t.date>=least(receipt.date,new_date))) then
      raise exception '출고·생산·재고이동·조정 또는 라벨 기록이 연결된 입고는 입고일·이력번호를 변경할 수 없습니다.';
    end if;
    perform pda_private.sync_raw_receipt_orders(p_user,source,receipt.lot,new_lot,new_date);
  end if;
  kg:=(p_row->>'weight')::numeric;unit_price:=(p_row->>'price')::numeric;
  if kg is null or kg not between 0.01 and 10000000 or kg<>round(kg,2)
    or unit_price is null or unit_price not between 0 and 1000000000 or length(coalesce(p_row->>'note',''))>500 then
    raise exception '합계중량은 0 초과 소수 둘째 자리까지, 단가는 0 이상의 숫자로 입력해주세요.';end if;
  -- Original totals may be the sum of rounded per-box amounts.
  total:=case when (kg,unit_price)=(receipt.weight,receipt.price) then receipt.amount else round(kg*unit_price) end;
  if btrim(p_row->>'trader')=receipt.trader and receipt.raw->>'traderId' is not null then
    partner.id:=(receipt.raw->>'traderId')::uuid;
    partner.name:=receipt.trader;
  else
    select * into partner from public.business_partners where name=btrim(p_row->>'trader')
      and active and trade_type in ('매입','매입/매출');
    if not found then raise exception '등록된 매입 또는 매입/매출 입고처를 선택해주세요.';end if;
    if (select count(*) from public.business_partners where name=partner.name and active and trade_type in ('매입','매입/매출'))>1 then
      raise exception '동일한 이름의 입고처가 여러 개입니다. 거래처 정보를 확인해주세요.';end if;
  end if;
  select sum(p.weight),jsonb_agg(to_jsonb(p) order by p.id) into scanned,packages
    from pda_private.raw_packages p where p.source_id=receipt.raw->>'stockRowId';
  if scanned is null then raise exception '입고 바코드 연결을 확인할 수 없어 수정하지 않았습니다.';end if;
  select jsonb_build_object('authMode','personal_session','userId',p_user,'displayName',u.display_name,
    'loginId',u.login_id,'savedAt',clock_timestamp()) into audit from public.erp_users u where u.id=p_user;
  insert into pda_private.raw_receipt_changes(action,source_id,user_id,before_rows,packages)
    values('correct',receipt.raw->>'stockRowId',p_user,jsonb_build_array(to_jsonb(receipt)),packages);
  insert into pda_private.raw_receipt_context values(txid_current(),receipt.id);
  if relink then
    update pda_private.raw_packages set snapshot=jsonb_set(snapshot,'{lot}',to_jsonb(new_lot)),
      work_date=new_date,revision=revision+1,updated_at=clock_timestamp() where source_id=source;
  end if;
  update public.transactions set date=new_date,lot=new_lot,weight=kg,price=unit_price,amount=total,trader=partner.name,
    note=coalesce(p_row->>'note',''),stock_unit_price=unit_price,updated_at=clock_timestamp(),
    raw=raw||jsonb_build_object('date',new_date,'lot',new_lot,'weight',kg,'price',unit_price,'amount',total,
      'trader',partner.name,'traderId',partner.id,'note',coalesce(p_row->>'note',''),'stockUnitPrice',unit_price,
      '_pdaRawScannedWeight',scanned,'_pdaRawWeightDelta',kg-scanned,
      '_pdaRawEditRevision',coalesce((raw->>'_pdaRawEditRevision')::integer,0)+1,'_serverAudit',audit)
    where id=receipt.id returning raw into updated;
  delete from pda_private.raw_receipt_context where transaction_xid=txid_current() and transaction_id=receipt.id;
  insert into public.change_logs(entity,action,entity_id,summary,payload) values('PDA 원료육','입고 수정',receipt.id,
    format('%s → %s %s / 이력번호 %s → %s / 입고처 %s → %s / 중량 %s → %sKG / 단가 %s → %s원',
      receipt.date,new_date,receipt.product,receipt.lot,new_lot,receipt.trader,partner.name,receipt.weight,kg,receipt.price,unit_price),
    audit||jsonb_build_object('before',receipt.raw,'after',updated,'scannedWeight',scanned));
  return updated;
end;
$fn$;
revoke all on function pda_private.correct_raw_receipt(uuid,jsonb) from public,anon,authenticated;

-- Use the same receipt correction and revision checks for the date toolbar.
create or replace function erp_ledger_private.update_transaction_dates(p_token text, p_rows jsonb, p_date date)
returns jsonb language plpgsql security definer set search_path='' as $fn$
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
    select t.*, r->>'date' as expected_date, r->>'revision' as expected_revision
    from jsonb_array_elements(p_rows) r join public.transactions t on t.id = r->>'id'
    where t.deleted_at is null order by t.id for update of t
  loop
    seen := seen + 1;
    if entry.type='입고' and entry.is_user and entry.raw ? '_pdaRawRequestId'
      and entry.raw->>'_pdaAction'='receive' and public.dbmt_safe_bool(entry.raw->>'_isUser',false) then
      if entry.date is distinct from entry.expected_date::date
        or entry.expected_revision is distinct from coalesce(entry.raw->>'_pdaRawEditRevision','0') then
        raise exception '다른 사용자가 입고를 수정했습니다. 다시 조회해주세요.';
      end if;
      if entry.date=p_date then continue; end if;
      perform pda_private.correct_raw_receipt(actor,entry.raw||jsonb_build_object('id',entry.id,'date',p_date));
      changes:=changes||jsonb_build_object('id',entry.id,'date',entry.date);
      continue;
    end if;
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
