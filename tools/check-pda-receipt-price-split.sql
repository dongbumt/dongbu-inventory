-- Synthetic GS1 receipts only. Run the complete script, including ROLLBACK.
begin;
set local lock_timeout='1s';
set local plpgsql.check_asserts=on;
do $test$
declare
  actor uuid:=gen_random_uuid(); qa_role uuid:=gen_random_uuid(); partner uuid:=gen_random_uuid();
  label text:='qa_'||left(actor::text,8); token text:=gen_random_uuid()::text; batch uuid:=gen_random_uuid();
  items jsonb; grouped jsonb; single_box jsonb; boxes jsonb; picked jsonb; args jsonb; result jsonb;
  stock jsonb; rev text; rejected boolean; scenario int; old_packages jsonb; scanned jsonb;
begin
  insert into public.erp_roles(id,code,name) values(qa_role,label,'Receipt split QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,label,'Receipt split QA','unused',qa_role);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    values(qa_role,'pda',true,true,true),(qa_role,'transactions',true,true,true),(qa_role,'workorders',true,true,true);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '10 minutes');
  insert into public.business_partners(id,code,name,trade_type)
    values(partner,'QA'||upper(left(actor::text,8)),label,'매입/매출');
  update public.app_data set payload=payload||jsonb_build_array(jsonb_build_object(
    'id',label,'name',label,'kind','원료육','origin','미국산','storage','냉장','packunit',''))
    where key='labelProducts';
  -- Different manufacturing date on the fourth box, same displayed receipt group.
  select jsonb_agg(jsonb_build_object('barcode','01020000000000083102'||lpad(g::text,6,'0')||'11'||
    to_char(current_date-case when i=4 then 8 else 7 end,'YYMMDD')||'21'||lpad(i::text,10,'0'),
    'rule','gs1','revision',0,'labelWeight',g/100.0,'checked',true) order by i)
    into items from unnest(array[1873,1864,1819,2000]) with ordinality a(g,i);
  result:=public.dbmt_pda_raw_commit(token,batch,'inbound','가공장',partner,current_date-2,items,label,'QA-SPLIT',null,0,'');
  assert (result->>'count')::int=4,result::text;
  select raw into strict grouped from public.transactions where raw->>'_pdaRawRequestId'=batch::text
    and deleted_at is null and weight=55.56 and (raw->>'boxCount')::int=3;
  select raw into strict single_box from public.transactions where raw->>'_pdaRawRequestId'=batch::text
    and deleted_at is null and weight=20 and (raw->>'boxCount')::int=1;
  boxes:=grouped->'_pdaRawBoxes';
  picked:=boxes->1;
  select jsonb_agg(jsonb_build_array(id,barcode,weight,parsed) order by id) into old_packages
    from pda_private.raw_packages where product_id=label;
  rev:=pda_private.erp_inventory_revision();
  args:=jsonb_build_array(
    jsonb_build_object('id',grouped->>'id','revision',0,'selected',jsonb_build_array(picked->>'id')),
    jsonb_build_object('id',single_box->>'id','revision',0,'selected','[]'::jsonb));
  result:=public.dbmt_erp_split_pda_receipt_prices(token,args,38000,37000,(rev::bigint-1)::text);
  assert result->>'ok'='false','Stale inventory accepted';
  for scenario in 1..3 loop
    rejected:=false;
    begin
      if scenario=3 then
        stock:=jsonb_build_object('stockRowId',single_box->>'stockRowId','key',single_box->>'stockRowId',
          'product',label,'lot','QA-SPLIT','date',current_date-2);
        update public.app_data set payload=payload||jsonb_build_array(jsonb_build_object('id',label,'date',current_date,
          'product',label,'inputWeight',10,'sourceStock',stock,'sourceStockKey',stock->>'key',
          'sourceInputs',jsonb_build_array(jsonb_build_object('sourceStock',stock,'sourceStockKey',stock->>'key','inputWeight',10)),
          'outputLotSelectionVersion',1,'outputLots',jsonb_build_array('QA-SPLIT'),'defaultOutputLot','QA-SPLIT','lot','QA-SPLIT'))
          where key='workOrders';
      end if;
      begin
        result:=public.dbmt_erp_split_pda_receipt_prices(token,case scenario
          when 1 then jsonb_set(args,'{1,revision}','99')
          when 2 then jsonb_set(args,'{0,selected}',jsonb_build_array(picked->>'id',picked->>'id'))
          else args end,38000,37000,pda_private.erp_inventory_revision());
        rejected:=result->>'ok'='false';
      exception when raise_exception then rejected:=true; end;
      assert rejected,'Expected rejection for scenario '||scenario;
      assert (select raw=grouped from public.transactions where id=grouped->>'id');
      assert (select count(*)=3 from pda_private.raw_packages where source_id=grouped->>'stockRowId');
      raise sqlstate 'QA001';
    exception when sqlstate 'QA001' then null; end;
  end loop;
  result:=public.dbmt_erp_split_pda_receipt_prices(token,args,38000,37000,pda_private.erp_inventory_revision());
  assert result->>'ok'='true' and jsonb_array_length(result->'rows')=3,result::text;
  assert (select count(*)=3 and count(distinct raw->>'stockRowId')=3 and sum(weight)=75.56
    and sum((raw->>'boxCount')::int)=4 and bool_and(price=stock_unit_price and amount=round(price*weight)
      and price=(raw->>'price')::numeric and amount=(raw->>'amount')::numeric and weight=(raw->>'weight')::numeric
      and pda_private.balance(raw->>'stockRowId','가공장')=weight)
    from public.transactions where raw->>'_pdaRawRequestId'=batch::text and deleted_at is null);
  assert exists(select 1 from public.transactions where id=grouped->>'id' and price=37000
    and weight=55.56-(picked->>'weight')::numeric and raw->'_pdaRawBoxes'=(boxes-1));
  assert exists(select 1 from public.transactions where id=picked->>'originalTransactionId' and deleted_at is null
    and price=38000 and weight=(picked->>'weight')::numeric and raw->'_pdaRawBoxes'=jsonb_build_array(picked));
  assert exists(select 1 from public.transactions where id=single_box->>'id' and price=37000 and weight=20);
  assert (select jsonb_agg(jsonb_build_array(id,barcode,weight,parsed) order by id)=old_packages
    from pda_private.raw_packages where product_id=label);
  assert (select count(*)=4 and count(distinct p.id)=4 from pda_private.raw_packages p
    join public.transactions t on t.raw->>'stockRowId'=p.source_id and t.deleted_at is null
    join pda_private.raw_events e on e.package_id=p.id and e.batch_id=batch and e.action='receive'
    where p.product_id=label and p.state='in_stock' and p.snapshot->>'lot'=t.lot and p.work_date=t.date
      and (p.id=t.raw->>'_pdaRawPackageId' or t.raw->'_pdaRawBoxes' @> jsonb_build_array(jsonb_build_object('id',p.id))));
  scanned:=public.dbmt_pda_raw_resolve(token,picked->>'barcode','outbound')->'item';
  assert scanned->>'state'='in_stock' and scanned->>'stockRowId'=(select raw->>'stockRowId'
    from public.transactions where id=picked->>'originalTransactionId'),scanned::text;

  -- For three prices, the user can split the remaining pair again, this time
  -- selecting the original representative. Both earlier and new scans must resolve.
  select raw into strict grouped from public.transactions where id=grouped->>'id' and deleted_at is null;
  args:=jsonb_build_array(jsonb_build_object('id',grouped->>'id','revision',grouped->>'_pdaRawEditRevision',
    'selected',jsonb_build_array(grouped#>>'{_pdaRawBoxes,0,id}')));
  result:=public.dbmt_erp_split_pda_receipt_prices(token,args,39000,37000,pda_private.erp_inventory_revision());
  assert result->>'ok'='true' and jsonb_array_length(result->'rows')=2,result::text;
  assert (select count(*)=4 and sum(weight)=75.56 and count(distinct raw->>'stockRowId')=4
      and bool_and((raw->>'boxCount')::int=1 and price=case id when grouped->>'id' then 39000
        when picked->>'originalTransactionId' then 38000 else 37000 end)
    from public.transactions where raw->>'_pdaRawRequestId'=batch::text and deleted_at is null);
  assert (select count(*)=3 and bool_and((public.dbmt_pda_raw_resolve(token,b->>'barcode','outbound')
      #>>'{item,stockRowId}')=t.raw->>'stockRowId')
    from jsonb_array_elements(boxes) b join public.transactions t on t.id=b->>'originalTransactionId'
    where t.deleted_at is null and t.weight=(b->>'weight')::numeric);
end;
$test$;
select 'PDA raw receipt price split, guards, carton identities and rescan passed' as result;
rollback;
