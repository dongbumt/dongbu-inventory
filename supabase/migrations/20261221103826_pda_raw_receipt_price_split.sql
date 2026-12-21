-- A scan has one immutable receive event per carton. Partition only its active
-- receipt, retaining the original representative of each side and the batch audit.
set local lock_timeout='3s';

create function erp_ledger_private.split_pda_receipt_prices(
  p_token text, p_rows jsonb, p_selected_price numeric, p_remaining_price numeric, p_expected_revision text
) returns jsonb language plpgsql security definer set search_path='' as $split$
declare
  actor uuid:=public.dbmt_erp_authorize_legacy(p_token,'transactions','update');
  item jsonb; receipt public.transactions%rowtype; anchor public.transactions%rowtype;
  group_key jsonb; this_key jsonb; audit jsonb; v_source text; batch uuid;
  boxes jsonb; ids text[]; selected text[]; sources text[]; original_rows jsonb; packages jsonb;
  selected_count integer:=0; total_count integer:=0; part record;
  kg numeric; unit_price numeric; value_after jsonb; result_rows jsonb:='[]'; batch_result jsonb;
begin
  if not coalesce(public.dbmt_erp_has_permission(p_token,'transactions','view'),false) then
    raise exception '거래내역 조회 권한이 없습니다.';
  end if;
  if p_selected_price is null or p_remaining_price is null
      or p_selected_price not between 0 and 1000000000 or p_remaining_price not between 0 and 1000000000
      or p_selected_price=p_remaining_price then
    raise exception '선택 박스와 나머지 박스에 서로 다른 단가를 입력해주세요.';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 500
      or (select count(distinct r->>'id') from jsonb_array_elements(p_rows) r)<>jsonb_array_length(p_rows) then
    raise exception '분리할 원본 입고 내역을 다시 확인해주세요.';
  end if;

  -- Same order as the checked inventory writers. A lost reply cannot replay
  -- the split because the receipt revision and the inventory revision change.
  perform pg_advisory_xact_lock(36100910);
  begin
    lock table public.transactions,public.production_entries in share row exclusive mode nowait;
    perform 1 from public.app_data where key='workOrders' for share nowait;
  exception when lock_not_available then
    return jsonb_build_object('ok',false,'code','inventory_changed','message','다른 사용자가 저장 중입니다. 잠시 후 다시 시도해주세요.');
  end;
  if p_expected_revision is null or p_expected_revision is distinct from pda_private.erp_inventory_revision() then
    return jsonb_build_object('ok',false,'code','inventory_changed','message','재고가 변경되었습니다. 새로고침 후 다시 선택해주세요.');
  end if;
  select jsonb_build_object('authMode','personal_session','userId',actor,'displayName',u.display_name,
      'loginId',u.login_id,'savedAt',clock_timestamp()) into strict audit from public.erp_users u where u.id=actor;

  for item in select * from jsonb_array_elements(p_rows) loop
    select * into receipt from public.transactions t where t.id=item->>'id' and t.deleted_at is null
      and t.type='입고' and t.raw->>'_pdaAction'='receive' and t.raw->>'_pdaRawRequestId' is not null for update;
    if not found or receipt.raw->>'id' is distinct from receipt.id or nullif(receipt.raw->>'stockRowId','') is null
      or (item->>'revision') is distinct from coalesce(receipt.raw->>'_pdaRawEditRevision','0') then
      raise exception '원본 입고가 변경되었습니다. 거래 목록에서 다시 열어주세요.';
    end if;
    -- Match the display grouping used by pda-transaction-summary.js.
    this_key:=jsonb_build_array(receipt.date,coalesce(receipt.raw->>'traderId',''),receipt.trader,
      coalesce(nullif(receipt.raw->>'labelProductId',''),receipt.raw->>'productId',''),receipt.product,receipt.lot,receipt.price);
    if group_key is not null and this_key<>group_key then raise exception '같은 입고 묶음에서만 단가를 분리할 수 있습니다.';end if;
    group_key:=this_key;
    v_source:=receipt.raw->>'stockRowId';
    batch:=(receipt.raw->>'_pdaRawRequestId')::uuid;
    boxes:=coalesce(receipt.raw->'_pdaRawBoxes',jsonb_build_array(jsonb_build_object(
      'id',receipt.raw->>'_pdaRawPackageId','barcode',receipt.raw->>'_pdaCode','originalTransactionId',receipt.id,
      'weight',coalesce((receipt.raw->>'_pdaRawScannedWeight')::numeric,receipt.weight))));
    if jsonb_typeof(item->'selected') is distinct from 'array' or jsonb_array_length(boxes)<1
      or jsonb_array_length(boxes) is distinct from (receipt.raw->>'boxCount')::int then
      raise exception '박스별 입고 정보가 올바르지 않습니다.';
    end if;
    selected:=array(select jsonb_array_elements_text(item->'selected'));
    if (select count(distinct b->>'id') from jsonb_array_elements(boxes) b where b->>'id'=any(selected))<>cardinality(selected) then
      raise exception '다른 입고의 박스이거나 중복 선택된 박스입니다.';
    end if;
    selected_count:=selected_count+cardinality(selected);
    total_count:=total_count+jsonb_array_length(boxes);
    -- An entire original receipt needs only a normal price edit.
    if cardinality(selected) in (0,jsonb_array_length(boxes)) then
      unit_price:=case when cardinality(selected)=0 then p_remaining_price else p_selected_price end;
      value_after:=receipt.raw;
      if receipt.price is distinct from unit_price then
        if pda_private.raw_receipt_has_dependencies(array[v_source],array[receipt.id])
           or exists(select 1 from work_pick_private.picks pk where pk.source=v_source) then
          raise exception '출고·이동·생산·작업지시 등에 연결된 입고는 단가 분리할 수 없습니다.';
        end if;
        value_after:=pda_private.correct_raw_receipt(actor,receipt.raw||jsonb_build_object('price',unit_price));
      end if;
      result_rows:=result_rows||jsonb_build_array(value_after);
      continue;
    end if;

    -- Resolve membership only from the saved box list and the original receive events.
    ids:=array(select b->>'originalTransactionId' from jsonb_array_elements(boxes) b);
    if ids[1] is distinct from receipt.id or (select count(distinct id) from unnest(ids) id)<>cardinality(ids)
       or (select sum((b->>'weight')::numeric) from jsonb_array_elements(boxes) b) is distinct from receipt.weight then
      raise exception '스캔 중량과 장부 중량 또는 박스 연결이 다릅니다. 입고 내역을 확인해주세요.';
    end if;
    perform 1 from public.transactions t where t.id=any(ids) order by t.id for update;
    select jsonb_agg(to_jsonb(t) order by t.id),array_agg(t.raw->>'stockRowId') into original_rows,sources
      from public.transactions t where t.id=any(ids);
    if (select count(distinct nullif(s,'')) from unnest(sources) s)<>cardinality(ids)
       or pda_private.raw_receipt_has_dependencies(sources,array[receipt.id])
       or exists(select 1 from work_pick_private.picks p where p.source=any(sources)) then
      raise exception '출고·이동·생산·작업지시 등에 연결된 입고는 단가 분리할 수 없습니다.';
    end if;
    perform 1 from pda_private.raw_packages p where p.source_id=any(sources) order by p.id for update;
    select jsonb_agg(to_jsonb(p) order by p.id) into packages from pda_private.raw_packages p where p.source_id=any(sources);
    select r.result into strict batch_result from pda_private.raw_batches r where r.id=batch for update;
    if jsonb_array_length(packages) is distinct from cardinality(ids)
      or (select count(distinct p.id) from jsonb_array_elements(boxes) b
        join pda_private.raw_packages p on p.id=b->>'id' and p.barcode=b->>'barcode' and p.weight=(b->>'weight')::numeric
        join pda_private.raw_events e on e.batch_id=batch and e.package_id=p.id and e.action='receive'
          and e.transaction_id=b->>'originalTransactionId'
        join public.transactions t on t.id=e.transaction_id and t.type='입고'
          and t.raw->>'_pdaRawPackageId'=p.id and t.raw->>'_pdaCode'=p.barcode
          and t.raw->>'_pdaRawRequestId'=batch::text and t.raw->>'_pdaAction'='receive'
        join jsonb_array_elements(batch_result->'items') i on i->>'id'=p.id and i->>'originalTransactionId'=t.id
          and i->>'transactionId'=receipt.id
        where p.source_id=v_source and p.state='in_stock' and p.work_date=receipt.date
          and p.location=receipt.stock_location and p.snapshot->>'lot'=receipt.lot
          and (t.id=receipt.id or (t.deleted_at is not null and t.raw->>'_pdaRawMergedInto'=receipt.id)))<>cardinality(ids) then
      raise exception '박스가 이미 사용되었거나 원본 스캔과 입고 정보가 일치하지 않습니다.';
    end if;

    insert into pda_private.raw_receipt_changes(action,source_id,user_id,before_rows,packages)
      values('split_price',v_source,actor,original_rows,packages);
    insert into pda_private.raw_receipt_context select txid_current(),unnest(ids);
    for part in
      select (b->>'id'=any(selected)) as chosen, jsonb_agg(b order by n) as cartons,
        array_agg(b->>'originalTransactionId' order by n) as members, sum((b->>'weight')::numeric) as weight
      from jsonb_array_elements(boxes) with ordinality a(b,n) group by 1
    loop
      select * into strict anchor from public.transactions t where t.id=part.members[1];
      kg:=part.weight;
      unit_price:=case when part.chosen then p_selected_price else p_remaining_price end;
      -- Current business data (including corrected dates and lot) comes from the
      -- active receipt. Only per-carton identity comes from the archived row.
      value_after:=(receipt.raw-array['_barcodeRule','_barcodeCalculatedWeight'])
        || (select coalesce(jsonb_object_agg(k,v),'{}'::jsonb) from jsonb_each(anchor.raw) e(k,v)
            where k in ('id','stockRowId','_pdaRawPackageId','_pdaCode','_barcodeRule','_barcodeCalculatedWeight'))
        || jsonb_build_object('weight',kg,'price',unit_price,'stockUnitPrice',unit_price,'amount',round(kg*unit_price),
            'boxCount',cardinality(part.members),'_pdaRawBoxes',part.cartons,
            '_pdaRawMergedIds',to_jsonb(part.members[2:cardinality(part.members)]),
            '_pdaRawScannedWeight',kg,'_pdaRawWeightDelta',0,'_serverAudit',audit,
            '_pdaRawEditRevision',coalesce((receipt.raw->>'_pdaRawEditRevision')::int,0)+1);
      update public.transactions set deleted_at=null,date=receipt.date,lot=receipt.lot,trader=receipt.trader,
        business_partner_id=receipt.business_partner_id,note=receipt.note,weight=kg,price=unit_price,stock_unit_price=unit_price,
        amount=round(kg*unit_price),raw=value_after,updated_at=clock_timestamp()
        where id=anchor.id returning raw into strict value_after;
      update public.transactions set raw=raw||jsonb_build_object('_pdaRawMergedInto',anchor.id),updated_at=clock_timestamp()
        where id=any(part.members) and id<>anchor.id and raw->>'_pdaRawMergedInto'<>anchor.id;
      update pda_private.raw_packages p set source_id=anchor.raw->>'stockRowId',revision=p.revision+1,updated_at=clock_timestamp()
        where p.source_id=v_source and p.id in (select b->>'id' from jsonb_array_elements(part.cartons) b);
      if anchor.id<>receipt.id then
        update pda_private.raw_batches set result=jsonb_set(batch_result,'{items}',
          (select jsonb_agg(case when i->>'originalTransactionId'=any(part.members)
             then i||jsonb_build_object('transactionId',anchor.id,'stockRowId',anchor.raw->>'stockRowId')
             else i end order by n) from jsonb_array_elements(batch_result->'items') with ordinality a(i,n)))
          where id=batch;
      end if;
      result_rows:=result_rows||jsonb_build_array(value_after);
    end loop;
    delete from pda_private.raw_receipt_context where transaction_xid=txid_current() and transaction_id=any(ids);
  end loop;
  if selected_count=0 or selected_count=total_count then raise exception '일부 박스만 선택해주세요.'; end if;
  insert into public.change_logs(entity,action,entity_id,summary,payload) values('PDA 원료육','입고 단가 분리',p_rows#>>'{0,id}',
    format('%s %s / 이력번호 %s / 선택 %s박스 %s원, 나머지 %s박스 %s원',receipt.date,receipt.product,receipt.lot,
      selected_count,p_selected_price,total_count-selected_count,p_remaining_price),
    audit||jsonb_build_object('selection',p_rows,'selectedPrice',p_selected_price,'remainingPrice',p_remaining_price));
  return jsonb_build_object('ok',true,'rows',result_rows);
end;
$split$;

create function public.dbmt_erp_split_pda_receipt_prices(
  p_token text,p_rows jsonb,p_selected_price numeric,p_remaining_price numeric,p_expected_revision text
) returns jsonb language sql security invoker set search_path='' as $$
  select erp_ledger_private.split_pda_receipt_prices(p_token,p_rows,p_selected_price,p_remaining_price,p_expected_revision)
$$;
revoke all on function erp_ledger_private.split_pda_receipt_prices(text,jsonb,numeric,numeric,text),
  public.dbmt_erp_split_pda_receipt_prices(text,jsonb,numeric,numeric,text) from public;
grant execute on function erp_ledger_private.split_pda_receipt_prices(text,jsonb,numeric,numeric,text),
  public.dbmt_erp_split_pda_receipt_prices(text,jsonb,numeric,numeric,text) to anon,authenticated;
notify pgrst,'reload schema';
