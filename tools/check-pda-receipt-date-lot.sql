-- Exercise the production RPCs using only synthetic scans. Never commit this fixture.
begin;
set local lock_timeout='1s';
set local plpgsql.check_asserts=on;
do $test$
declare
  actor uuid:=gen_random_uuid();
  qa_role uuid:=gen_random_uuid();
  partner uuid:=gen_random_uuid();
  key_id text:='qa_'||left(actor::text,8);
  token text:=gen_random_uuid()::text;
  batch uuid:=gen_random_uuid();
  shipment uuid:=gen_random_uuid();
  items jsonb;
  result jsonb;
  grouped jsonb;
  single_box jsonb;
  original_boxes jsonb;
  original_packages jsonb;
  scanned jsonb;
  queued jsonb;
  stock jsonb;
  work_order jsonb;
  rejected boolean;
begin
  insert into public.erp_roles(id,code,name) values(qa_role,key_id,'Receipt edit QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,key_id,'Receipt edit QA','unused',qa_role);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    values(qa_role,'pda',true,true,true),(qa_role,'transactions',true,true,true),(qa_role,'workorders',true,true,true);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '10 minutes');
  insert into public.business_partners(id,code,name,trade_type)
    values(partner,'QA'||upper(left(actor::text,8)),key_id,'매입/매출');
  update public.app_data set payload=payload||jsonb_build_array(jsonb_build_object(
    'id',key_id,'name',key_id,'kind','원료육','origin','미국산','storage','냉동','packunit',''))
    where key='labelProducts';

  -- A different manufacturing date keeps the third box in a separate receipt.
  select jsonb_agg(jsonb_build_object('barcode','0102000000000008320100049911'||
    to_char(current_date-case when i=3 then 8 else 7 end,'YYMMDD')||'21'||lpad(i::text,10,'0'),
    'rule','gs1','revision',0,'labelWeight',22.63,'checked',true) order by i)
    into items from generate_series(1,3) i;
  result:=public.dbmt_pda_raw_commit(token,batch,'inbound','가공장',partner,current_date-2,
    items,key_id,'QA-OLD',null,5300,'');
  assert (result->>'count')::int=3,result::text;
  select raw into strict grouped from public.transactions
    where raw->>'_pdaRawRequestId'=batch::text and deleted_at is null and (raw->>'boxCount')::int=2;
  select raw into strict single_box from public.transactions
    where raw->>'_pdaRawRequestId'=batch::text and deleted_at is null and (raw->>'boxCount')::int=1;
  original_boxes:=grouped->'_pdaRawBoxes';
  assert jsonb_array_length(original_boxes)=2 and single_box->>'_pdaCode'=items#>>'{2,barcode}';
  select jsonb_agg(jsonb_build_array(id,barcode,parsed,source_id,weight) order by id)
    into original_packages from pda_private.raw_packages where product_id=key_id;
  assert jsonb_array_length(original_packages)=3;
  queued:=public.dbmt_pda_raw_resolve(token,items#>>'{0,barcode}','outbound')->'item';
  assert queued->>'lot'='QA-OLD';

  -- A conflict on the second receipt must roll back the first one too.
  rejected:=false;
  begin
    result:=public.dbmt_erp_update_transaction_dates(token,jsonb_build_array(
      jsonb_build_object('id',grouped->>'id','date',grouped->>'date','revision',0),
      jsonb_build_object('id',single_box->>'id','date',single_box->>'date','revision',99)),current_date-1);
    rejected:=result->>'ok'='false';
  exception when raise_exception then rejected:=true; end;
  assert rejected and (select count(*)=3 from pda_private.raw_packages where product_id=key_id and work_date=current_date-2);

  result:=public.dbmt_erp_update_transaction_dates(token,jsonb_build_array(
    jsonb_build_object('id',grouped->>'id','date',grouped->>'date','revision',0),
    jsonb_build_object('id',single_box->>'id','date',single_box->>'date','revision',0)),current_date-1);
  assert result->>'ok'='true' and (result->>'updatedCount')::int=2,result::text;
  assert (select count(*)=2 from public.transactions where id in (grouped->>'id',single_box->>'id')
    and date=current_date-1 and raw->>'date'=date::text and raw->>'_pdaRawEditRevision'='1');
  assert (select count(*)=3 from pda_private.raw_packages where product_id=key_id and work_date=current_date-1);
  grouped:=result#>'{transactions,0}';
  single_box:=result#>'{transactions,1}';

  -- An unprinted order referencing only the single box must follow its corrected LOT.
  stock:=jsonb_build_object('stockRowId',single_box->>'stockRowId','key',single_box->>'stockRowId',
    'product',key_id,'lot','QA-OLD','date',current_date-1);
  work_order:=jsonb_build_object('id',key_id,'date',current_date,'product',key_id,'inputWeight',10,
    'sourceStock',stock,'sourceStockKey',stock->>'key','sourceInputs',jsonb_build_array(jsonb_build_object(
      'sourceStock',stock,'sourceStockKey',stock->>'key','inputWeight',10)),
    'outputLotSelectionVersion',1,'outputLots',jsonb_build_array('QA-OLD'),'defaultOutputLot','QA-OLD','lot','QA-OLD');
  update public.app_data set payload=payload||jsonb_build_array(work_order) where key='workOrders';
  -- Two edited sources and a different receipt with the same original LOT, as in a mixed order.
  work_order:=work_order||jsonb_build_object('id',key_id||'_mixed','sourceInputs',
    (work_order->'sourceInputs')||jsonb_build_array(
      jsonb_build_object('inputWeight',5,'sourceStock',stock||jsonb_build_object('stockRowId',grouped->>'stockRowId')),
      jsonb_build_object('inputWeight',2,'sourceStock',stock||jsonb_build_object('stockRowId',key_id||'_other'))));
  update public.app_data set payload=payload||jsonb_build_array(work_order) where key='workOrders';

  -- Changing two matching receipts together must leave a third source and its option intact.
  begin
    result:=public.dbmt_erp_save_transactions_checked(token,jsonb_build_array(
      grouped||jsonb_build_object('lot','QA-SHARED'),
      single_box||jsonb_build_object('lot','QA-SHARED')),'[]',pda_private.erp_inventory_revision());
    assert result->>'ok'='true',result::text;
    select w into strict work_order from public.app_data a cross join lateral jsonb_array_elements(a.payload) w
      where a.key='workOrders' and w->>'id'=key_id||'_mixed';
    assert work_order#>>'{sourceInputs,0,sourceStock,lot}'='QA-SHARED'
      and work_order#>>'{sourceInputs,1,sourceStock,lot}'='QA-SHARED'
      and work_order#>>'{sourceInputs,2,sourceStock,lot}'='QA-OLD'
      and work_order->'outputLots'='["QA-OLD","QA-SHARED"]'::jsonb, work_order::text;
    raise sqlstate 'QA001';
  exception when sqlstate 'QA001' then null; end;

  result:=public.dbmt_erp_save_transactions_checked(token,jsonb_build_array(
    grouped||jsonb_build_object('lot','QA-NEW'),
    single_box||jsonb_build_object('lot','QA-SINGLE','date',current_date-3)),'[]',pda_private.erp_inventory_revision());
  assert result->>'ok'='true' and jsonb_array_length(result->'updatedRawReceipts')=2,result::text;
  assert exists(select 1 from public.transactions where id=grouped->>'id' and date=current_date-1
    and lot='QA-NEW' and raw->>'lot'=lot and raw->'_pdaRawBoxes'=original_boxes and weight=45.26
    and raw->>'_pdaRawEditRevision'='2' and raw->>'stockRowId'=grouped->>'stockRowId');
  assert exists(select 1 from public.transactions where id=single_box->>'id' and date=current_date-3
    and raw->>'date'=date::text and lot='QA-SINGLE' and raw->>'lot'=lot and raw->>'_pdaCode'=single_box->>'_pdaCode'
    and raw->>'_pdaRawPackageId'=single_box->>'_pdaRawPackageId' and weight=22.63);
  assert (select jsonb_agg(jsonb_build_array(id,barcode,parsed,source_id,weight) order by id)=original_packages
    from pda_private.raw_packages where product_id=key_id);
  assert (select count(*)=3 from pda_private.raw_packages p join public.transactions t on t.raw->>'stockRowId'=p.source_id
    where p.product_id=key_id and t.deleted_at is null and p.snapshot->>'lot'=t.lot and p.work_date=t.date
      and p.state='in_stock' and p.revision>1);
  assert pda_private.balance(grouped->>'stockRowId','가공장')=45.26;
  select w into strict work_order from public.app_data a cross join lateral jsonb_array_elements(a.payload) w
    where a.key='workOrders' and w->>'id'=key_id;
  assert work_order#>>'{sourceStock,lot}'='QA-SINGLE' and work_order#>>'{sourceInputs,0,sourceStock,lot}'='QA-SINGLE'
    and work_order#>>'{outputLots,0}'='QA-SINGLE' and work_order->>'defaultOutputLot'='QA-SINGLE'
    and work_order->>'lot'='QA-SINGLE',work_order::text;
  assert work_order#>>'{sourceInputs,0,sourceStock,inboundDate}'=(current_date-3)::text;
  select w into strict work_order from public.app_data a cross join lateral jsonb_array_elements(a.payload) w
    where a.key='workOrders' and w->>'id'=key_id||'_mixed';
  assert work_order#>>'{sourceInputs,0,sourceStock,lot}'='QA-SINGLE'
    and work_order#>>'{sourceInputs,1,sourceStock,lot}'='QA-NEW'
    and work_order#>>'{sourceInputs,2,sourceStock,lot}'='QA-OLD'
    and work_order->>'defaultOutputLot'='QA-OLD'
    and work_order->'outputLots' ?& array['QA-OLD','QA-SINGLE','QA-NEW'],work_order::text;

  -- The date still matches, but an intervening LOT edit invalidates both stale editors.
  rejected:=false;
  begin
    result:=public.dbmt_erp_update_transaction_dates(token,jsonb_build_array(
      jsonb_build_object('id',grouped->>'id','date',grouped->>'date','revision',1)),current_date-2);
    rejected:=result->>'ok'='false';
  exception when raise_exception then rejected:=true; end;
  assert rejected,'Bulk update accepted a stale revision';
  rejected:=false;
  begin
    result:=public.dbmt_erp_save_transactions_checked(token,jsonb_build_array(
      grouped||jsonb_build_object('lot','QA-STALE')),'[]',pda_private.erp_inventory_revision());
    rejected:=result->>'ok'='false';
  exception when raise_exception then rejected:=true; end;
  assert rejected,'Correction accepted a stale revision';

  -- Do not ship an already queued scan against a stale receipt.
  rejected:=false;
  begin
    result:=public.dbmt_pda_raw_commit(token,gen_random_uuid(),'outbound','가공장',partner,current_date,
      jsonb_build_array(jsonb_build_object('barcode',queued->>'code','rule',queued->>'ruleKey',
        'revision',queued->'revision','labelWeight',queued->'weight','checked',true)),key_id,'',null,5300,'');
    rejected:=result->>'ok'='false';
  exception when raise_exception then rejected:=true; end;
  assert rejected and pda_private.balance(grouped->>'stockRowId','가공장')=45.26;

  -- Re-scan the unchanged label and ship it without supplying the corrected LOT.
  scanned:=public.dbmt_pda_raw_resolve(token,items#>>'{0,barcode}','outbound')->'item';
  assert scanned->>'code'=items#>>'{0,barcode}' and scanned->>'lot'='QA-NEW'
    and scanned->>'stockRowId'=grouped->>'stockRowId' and scanned->>'state'='in_stock',scanned::text;
  result:=public.dbmt_pda_raw_commit(token,shipment,'outbound','가공장',partner,current_date,
    jsonb_build_array(jsonb_build_object('barcode',scanned->>'code','rule',scanned->>'ruleKey',
      'revision',scanned->'revision','labelWeight',scanned->'weight','checked',true)),key_id,'',null,5300,'');
  assert (result->>'count')::int=1,result::text;
  assert exists(select 1 from public.transactions where raw->>'_pdaRawRequestId'=shipment::text and type='출고'
    and lot='QA-NEW' and raw->>'lot'=lot and raw->>'stockRowId'=grouped->>'stockRowId' and weight=22.63);
  assert pda_private.balance(grouped->>'stockRowId','가공장')=22.63;

  select raw into strict grouped from public.transactions where id=grouped->>'id';
  rejected:=false;
  begin
    result:=public.dbmt_erp_update_transaction_dates(token,jsonb_build_array(
      jsonb_build_object('id',grouped->>'id','date',grouped->>'date','revision',2)),current_date+1);
    rejected:=result->>'ok'='false';
  exception when raise_exception then rejected:=true; end;
  assert rejected,'Receipt moved past an existing shipment';
  rejected:=false;
  begin
    result:=public.dbmt_erp_save_transactions_checked(token,jsonb_build_array(
      grouped||jsonb_build_object('lot','QA-SHIPPED')),'[]',pda_private.erp_inventory_revision());
    rejected:=result->>'ok'='false';
  exception when raise_exception then rejected:=true; end;
  assert rejected,'LOT changed after shipment';
  assert (select raw=grouped from public.transactions where id=grouped->>'id');
  assert (select count(*)=2 from pda_private.raw_packages where source_id=grouped->>'stockRowId' and snapshot->>'lot'='QA-NEW');
end;
$test$;
select 'PDA receipt dates, LOTs, linked boxes, work order, rescan, shipment and guards passed' as result;
rollback;
