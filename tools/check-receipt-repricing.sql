-- Run on a fresh local ERP test database with tools/check-receipt-repricing.py.
-- Use public RPCs as the ERP client. The caller rolls back the entire test.
do $qa$
declare
  rid uuid:=gen_random_uuid(); uid uuid:=gen_random_uuid(); tok text:=gen_random_uuid()::text;
  a jsonb; b jsonb; mid jsonb; product jsonb; journal jsonb; postings jsonb;
  sale jsonb; work jsonb; saved jsonb; rev text;
  prices numeric[]:=array[4501,3100,0,4203]; cost numeric; m numeric; p numeric; child text;
  before_qty jsonb; before_sales jsonb; before_other jsonb;
begin
  if inet_server_addr() is distinct from '127.0.0.1'::inet or current_database() !~ '^receiptqa[0-9a-f]*$' then
    raise exception 'Local receipt QA database required';
  end if;
  insert into public.erp_roles(id,code,name) values(rid,'costqa','QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(uid,'costqa','QA','unused',rid);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    select rid,k,true,true,true from unnest(array['transactions','production','workorders','stock','pda']) k;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(tok,'sha256'),'hex'),uid,now()+interval '10 minutes');

  a:='{"id":"in-a","date":"2026-12-01","type":"입고","stockRowId":"raw-a","stockTrackingVersion":"1",
       "stockLocation":"가공장","product":"QA 원료","origin":"미국산","lot":"QA-LOT","weight":100,
       "price":0,"amount":0,"boxCount":10,"_isUser":true}';
  b:=a||'{"id":"in-b","stockRowId":"raw-b","price":3200,"amount":320000}';
  set local role anon;
  saved:=public.dbmt_erp_save_transactions(tok,jsonb_build_array(a,b),'[]');
  assert saved->>'ok'='true',saved::text;

  -- The second job consumes BOTH the intermediate product and the original raw material.
  -- The work order also keeps a legacy copy of the first stock in sourceStock.
  mid:='{"product":"QA 반제품","origin":"미국산","lot":"QA-M","qty":75,"boxCount":15,
         "price":0,"amount":0,"stockRowId":"mid","note":"전용 반제품"}';
  product:='[{"product":"QA 완제품","origin":"미국산","lot":"QA-P","qty":40,"boxCount":8,
             "price":120,"amount":4800,"stockRowId":"final","note":"전용 완제품"},
             {"product":"QA 부산물","origin":"미국산","lot":"QA-P","qty":5,"boxCount":1,
             "price":320,"amount":1600,"stockRowId":"extra","note":"별도 생산품"}]';
  journal:='{"id":"qa-p1","date":"2026/12/02","job_no":1,"job_type":"생산","_isUser":true,
             "inputs":[{"product":"QA 원료","lot":"QA-LOT","stockRowId":"raw-a","qty":90,
             "price":0,"amount":0,"stockUnitPrice":0,"boxCount":9}]}';
  journal:=journal||jsonb_build_object('outputs',jsonb_build_array(mid));
  reset role;
  postings:=public.dbmt_label_production_transactions(journal);
  set local role anon;
  saved:=public.dbmt_erp_save_production(tok,journal,postings,null);
  assert saved->>'ok'='true',saved::text;

  journal:='{"id":"qa-p2","date":"2026/12/03","job_no":1,"job_type":"생산","_isUser":true,
      "inputs":[{"product":"QA 반제품","lot":"QA-M","stockRowId":"mid","qty":40,"price":0,"amount":0,"stockUnitPrice":0,"boxCount":8},
        {"product":"QA 원료","lot":"QA-LOT","stockRowId":"raw-a","qty":5,"price":0,"amount":0,"stockUnitPrice":0},
        {"product":"QA 원료","lot":"QA-LOT","stockRowId":"raw-b","qty":2,"price":3200,"amount":6400,"stockUnitPrice":3200}]}';
  journal:=journal||jsonb_build_object('outputs',product);
  reset role;
  postings:=public.dbmt_label_production_transactions(journal);
  set local role anon;
  saved:=public.dbmt_erp_save_production(tok,journal,postings,null);
  assert saved->>'ok'='true',saved::text;

  work:='{"id":"qa-work","date":"2026-12-04","product":"QA 다음 작업","inputWeight":3,"sourceInputs":[
     {"inputWeight":1,"sourceStock":{"key":"row|raw-a","stockRowId":"raw-a","product":"QA 원료","lot":"QA-LOT","price":0}},
     {"inputWeight":1,"sourceStock":{"key":"row|raw-b","stockRowId":"raw-b","product":"QA 원료","lot":"QA-LOT","price":3200}},
     {"inputWeight":1,"sourceStock":{"key":"row|mid","stockRowId":"mid","product":"QA 반제품","lot":"QA-M","price":0}}]}';
  work:=work||jsonb_build_object('sourceStock',work#>'{sourceInputs,0,sourceStock}');
  saved:=public.dbmt_erp_write_work_order(tok,work);
  assert saved->>'ok'='true',saved::text;
  saved:=public.dbmt_erp_get_work_order_carryover(tok,'qa-work');
  saved:=public.dbmt_erp_carry_work_order(tok,'qa-work','2026-12-05',
    '[{"index":0,"qty":1,"boxCount":null}]',saved->>'stateVersion',gen_random_uuid());
  child:=saved->>'childId';
  assert child is not null,saved::text;
  sale:='{"type":"출고","date":"2026-12-04","price":8500,"weight":3,"boxCount":1,"amount":25500,
          "trader":"QA 매출처","stockLocation":"가공장","origin":"미국산","_isUser":true,"stockUnitPrice":0}';
  saved:=public.dbmt_erp_save_transactions(tok,jsonb_build_array(
    sale||'{"type":"재고이동","id":"move-a","product":"QA 원료","lot":"QA-LOT","stockRowId":"raw-a",
      "fromLocation":"가공장","toLocation":"물류창고","weight":1,"price":0,"amount":0,"trader":""}',
    sale||'{"type":"재고이동","id":"move-p","product":"QA 완제품","lot":"QA-P","stockRowId":"final",
      "fromLocation":"가공장","toLocation":"물류창고","weight":1,"price":120,"stockUnitPrice":120,"amount":120,"trader":""}',
    sale||'{"id":"sale-a","product":"QA 원료","lot":"QA-LOT","stockRowId":"raw-a"}',
    sale||'{"id":"sale-b","product":"QA 원료","lot":"QA-LOT","stockRowId":"raw-b","stockUnitPrice":3200}',
    sale||'{"id":"sale-m","product":"QA 반제품","lot":"QA-M","stockRowId":"mid","price":0,"amount":0}',
    sale||'{"id":"sale-p","product":"QA 완제품","lot":"QA-P","stockRowId":"final","stockUnitPrice":120}'
  ),'[]');
  assert saved->>'ok'='true',saved::text;
  reset role;
  select jsonb_agg(jsonb_build_array(id,stock_location,weight,raw->'boxCount',raw->'stockRowId') order by id)
    into before_qty from public.transactions;
  select jsonb_agg(jsonb_build_array(id,price,amount,trader,raw->'price',raw->'amount') order by id)
    into before_sales from public.transactions where type='출고';
  select jsonb_agg(raw order by id) into before_other from public.transactions where id in ('sale-b','in-b');

  -- The existing stale revision and permission checks must also gate cost cascades.
  a:=a||'{"price":1000,"amount":100000}';
  set local role anon;
  saved:=public.dbmt_erp_save_transactions_checked(tok,jsonb_build_array(a),'[]','stale');
  reset role;
  assert saved->>'code'='inventory_changed',saved::text;
  update public.erp_role_permissions set can_update=false where role_id=rid and menu_code='transactions';
  begin
    set local role anon;
    perform public.dbmt_erp_save_transactions(tok,jsonb_build_array(a),'[]');
    assert false,'Read-only user could edit a receipt';
  exception when raise_exception then
    if strpos(sqlerrm,'권한')=0 then raise; end if;
  end;
  reset role;
  update public.erp_role_permissions set can_update=true where role_id=rid and menu_code='transactions';
  assert (select price=0 from public.transactions where id='in-a'),'Rejected receipt edit persisted';
  assert not exists(select 1 from public.change_logs where action='매입단가 연동'),'Rejected edit triggered repricing';

  -- Simulate a late failure on the downstream product sale. No part of the receipt,
  -- stock or production chain may survive an exception in a dependent row.
  create function pg_temp.reject_sale() returns trigger language plpgsql as $fail$
    begin raise exception 'QA rejected final sale cost' using errcode='P9010'; end;
  $fail$;
  create trigger qa_reject_sale before update on public.transactions
    for each row when (old.id='sale-p') execute function pg_temp.reject_sale();
  begin
    set local role anon;
    perform public.dbmt_erp_save_transactions(tok,jsonb_build_array(a),'[]');
    assert false,'Expected a sale cost change';
  exception when sqlstate 'P9010' then null;
  end;
  reset role;
  drop trigger qa_reject_sale on public.transactions;
  assert (select price=0 from public.transactions where id='in-a'),'Partial receipt correction';
  assert (select stock_unit_price=0 from public.transactions where id='sale-a'),'Partial shipment correction';
  assert (select (raw#>>'{outputs,0,price}')::numeric=0 from public.production_entries where id='qa-p1'),'Partial job correction';

  foreach cost in array prices loop
    m:=ceil(90*cost/75);
    p:=ceil((40*m+5*cost+6400)/45);
    select raw||jsonb_build_object('price',cost,'amount',100*cost) into a from public.transactions where id='in-a';
    set local role anon;
    rev:=public.dbmt_erp_check_inventory(tok,'transactions',null)->>'revision';
    saved:=public.dbmt_erp_save_transactions_checked(tok,jsonb_build_array(a),'[]',rev);
    reset role;
    assert saved->>'ok'='true',saved::text;
    assert (saved#>>'{costRecalculated,productions}')::int=2,saved::text;
    select raw into strict journal from public.production_entries where id='qa-p1';
    assert (journal#>>'{inputs,0,price}')::numeric=cost and (journal#>>'{inputs,0,amount}')::numeric=90*cost,journal::text;
    assert (journal#>>'{outputs,0,price}')::numeric=m and (journal#>>'{outputs,0,amount}')::numeric=75*m,journal::text;
    select raw into strict journal from public.production_entries where id='qa-p2';
    assert (journal#>>'{inputs,0,price}')::numeric=m and (journal#>>'{inputs,0,amount}')::numeric=40*m,journal::text;
    assert (journal#>>'{inputs,1,price}')::numeric=cost and (journal#>>'{inputs,2,price}')::numeric=3200,journal::text;
    assert (journal#>>'{outputs,0,price}')::numeric=p and (journal#>>'{outputs,0,amount}')::numeric=40*p,journal::text;
    assert (journal#>>'{outputs,1,price}')::numeric=p and (journal#>>'{outputs,1,amount}')::numeric=5*p,journal::text;
    select e into strict work from public.app_data a1 cross join lateral jsonb_array_elements(a1.payload) e
      where a1.key='workOrders' and e->>'id'='qa-work';
    assert (work#>>'{sourceStock,price}')::numeric=cost and (work#>>'{sourceInputs,0,sourceStock,price}')::numeric=cost
      and (work#>>'{sourceInputs,1,sourceStock,price}')::numeric=3200
      and (work#>>'{sourceInputs,2,sourceStock,price}')::numeric=m,work::text;
    assert work#>>'{_carryoverTo,id}'=child,work::text;
    select e into strict work from public.app_data a1 cross join lateral jsonb_array_elements(a1.payload) e
      where a1.key='workOrders' and e->>'id'=child;
    assert (work#>>'{sourceInputs,0,sourceStock,price}')::numeric=cost and work#>>'{_carryoverFrom,id}'='qa-work'
      and (work->>'inputWeight')::numeric=1,work::text;
    assert (select count(*)=11 from public.transactions t
      join (values ('raw-a',cost),('mid',m),('final',p),('extra',p)) v(src,expected) on t.raw->>'stockRowId'=v.src
      where t.type in ('사용','생산입고','출고','재고이동') and t.stock_unit_price=v.expected
        and (t.raw->>'stockUnitPrice')::numeric=v.expected
        and (t.type='출고' or (t.price=v.expected and t.amount=round(t.weight*v.expected)))),
      'Check production and sale cost postings';
    assert (select jsonb_agg(jsonb_build_array(id,stock_location,weight,raw->'boxCount',raw->'stockRowId') order by id)
      from public.transactions)=before_qty,'Quantities or links changed';
    assert (select jsonb_agg(jsonb_build_array(id,price,amount,trader,raw->'price',raw->'amount') order by id)
      from public.transactions where type='출고')=before_sales,'Sale prices or amounts changed';
    assert (select jsonb_agg(raw order by id) from public.transactions where id in ('sale-b','in-b'))=before_other,
      'Different receipt of the same LOT was changed';
  end loop;

  -- Replaying an unchanged price is a no-op unless the client requests a catch-up.
  select raw into strict a from public.transactions where id='in-a';
  set local role anon;
  saved:=public.dbmt_erp_save_transactions(tok,jsonb_build_array(a),'[]');
  assert saved->>'ok'='true' and not (saved?'costRecalculated'),saved::text;
  saved:=public.dbmt_erp_save_transactions(tok,jsonb_build_array(a||'{"_recalculateReceiptCost":true}'),'[]');
  reset role;
  assert (saved#>>'{costRecalculated,productions}')::int=2,saved::text;
  assert (select not (raw?'_recalculateReceiptCost') from public.transactions where id='in-a'),'Control flag persisted';
  set constraints all immediate;
  set constraints all deferred;

  -- Both parents can change in the same PDA group. The second job must run once,
  -- after all of its corrected inputs are known.
  set local role anon;
  saved:=public.dbmt_erp_save_transactions(tok,jsonb_build_array(a||'{"price":4000,"amount":400000}',
    b||'{"price":3500,"amount":350000}'),'[]');
  reset role;
  assert (saved#>>'{costRecalculated,productions}')::int=2 and (saved#>>'{costRecalculated,sources}')::int=2,saved::text;
  assert (select stock_unit_price=ceil((40*4800+5*4000+2*3500)/45.0) from public.transactions where id='sale-p'),
    'The final cost did not include both corrected inputs';

  -- A malformed link from the first job back to the last must fail atomically.
  begin
    update public.production_entries set raw=jsonb_set(raw,'{inputs}',(raw->'inputs')||
      '[{"stockRowId":"final","qty":1,"price":0,"amount":0}]'::jsonb) where id='qa-p1';
    set local role anon;
    perform public.dbmt_erp_save_transactions(tok,jsonb_build_array(a),'[]');
    assert false,'Circular production dependencies were accepted';
  exception when raise_exception then
    if strpos(sqlerrm,'순환')=0 then raise;end if;
  end;
  reset role;
  assert (select price=4000 from public.transactions where id='in-a'),'Circular update persisted';
end;
$qa$;

-- Use a scanned receipt, a scanned raw shipment and an actual label completion.
-- A scanned product shipment and return must keep their barcodes and sale amounts.
do $pda$
declare
  tok text:=gen_random_uuid()::text; partner uuid:=gen_random_uuid(); pin text:='0730';
  code text; item_data jsonb; scan jsonb; scans jsonb:='[]'; saved jsonb; receipt jsonb; raw_sale jsonb;
  journal jsonb; postings jsonb; source jsonb; child_id text; work jsonb; log_row jsonb; receipt_id text; raw_sale_id text; pid text;
  product_sale jsonb; return_id text; product_sale_id text; cost numeric; box_state jsonb;
begin
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    select encode(extensions.digest(tok,'sha256'),'hex'),id,now()+interval '10 minutes' from public.erp_users where login_id='costqa';
  insert into public.business_partners(id,code,name,trade_type) values(partner,'PQTEST','QA PDA','매입/매출');
  update public.app_config set value=extensions.crypt(pin,extensions.gen_salt('bf')) where key='label_print_pin_hash';
  update public.app_data set payload=payload||'[
    {"id":"raw-qa","name":"QA PDA 원료","kind":"원료육","origin":"국내산","storage":"냉동","packunit":""},
    {"id":"out-qa","name":"QA PDA 제품","packunit":"10KG","taxType":"면세"}
  ]'::jsonb where key='labelProducts';
  insert into public.prices(id,product,origin,trader,price,raw)
    values('qa-price','QA PDA 제품','국내산','QA PDA',8100,'{}'),('qa-price-raw','QA PDA 원료','국내산','QA PDA',7200,'{}');

  set local role anon;
  foreach code in array array['07607600224004601707000001','07607600224004601707000002'] loop
    item_data:=public.dbmt_pda_raw_lookup(tok,code,null)->'item';
    scan:=jsonb_build_object('barcode',item_data->'code','revision',item_data->'revision','rule',item_data->'ruleKey',
      'labelWeight',item_data->'weight','checked',true);
    scans:=scans||jsonb_build_array(scan);
  end loop;
  saved:=public.dbmt_pda_raw_commit(tok,gen_random_uuid(),'inbound','가공장',partner,'2026-12-10',
    scans,'raw-qa','QA-PDA',null,3600,'QA');
  receipt_id:=saved#>>'{items,0,transactionId}';
  assert receipt_id=saved#>>'{items,1,transactionId}',saved::text;
  item_data:=public.dbmt_pda_raw_lookup(tok,code,null)->'item';
  scan:=jsonb_build_object('barcode',item_data->'code','revision',item_data->'revision','rule',item_data->'ruleKey',
    'labelWeight',item_data->'weight','checked',true);
  saved:=public.dbmt_pda_raw_commit(tok,gen_random_uuid(),'outbound','가공장',partner,'2026-12-10',
    jsonb_build_array(scan),'raw-qa','QA-PDA',null,7200,'QA');
  raw_sale_id:=saved#>>'{items,0,transactionId}';
  reset role;
  select raw into strict receipt from public.transactions where id=receipt_id;
  select raw into strict raw_sale from public.transactions where id=raw_sale_id;
  source:=work_pick_private.source_info(receipt->>'stockRowId')||'{"stock":17.07,"stockBoxes":1}'::jsonb;
  work:='{"id":"qa-labeled","date":"2026-12-10","product":"QA PDA 제품","labelProductId":"out-qa","origin":"국내산",
    "inputWeight":17.07,"inputBoxCount":1,"lot":"QA-PDA","weight":10,"packunit":"10KG","temptype":"냉동",
    "mfgdate":"2026-12-10","expdate":"2027-12-09"}';
  work:=work||jsonb_build_object('sourceStock',source,'sourceStockKey',source->'key','sourceInputs',
    jsonb_build_array(jsonb_build_object('sourceStock',source,'sourceStockKey',source->'key','inputWeight',17.07,'boxCount',1)));
  set local role anon;
  saved:=public.dbmt_erp_write_work_order(tok,work);
  select e into strict work from jsonb_array_elements(saved->'rows') e where e->>'id'='qa-labeled';
  log_row:='{"id":"qa-label","workOrderId":"qa-labeled","code":"DB2612101200-TEST01","product":"QA PDA 제품",
    "lot":"QA-PDA","labelWeight":10,"status":"active","printedAt":"2026-12-10T03:00:00Z"}';
  log_row:=log_row||jsonb_build_object('workOrderSnapshot',work);
  saved:=public.dbmt_label_print_save_logs(pin,jsonb_build_array(log_row),'qa-labeled');
  assert saved->>'ok'='true',saved::text;
  saved:=public.dbmt_label_complete_production_reviewed(pin,'qa-labeled','["qa-label"]',null);
  pid:=saved->>'productionId';
  assert pid is not null,saved::text;
  -- The production now also backs an immutable next-day carryover.
  reset role;
  select raw into strict journal from public.production_entries where id=pid;
  journal:=jsonb_set(jsonb_set(journal,'{inputs,0,qty}','15.07'),'{inputs,0,amount}','54252');
  journal:=jsonb_set(jsonb_set(journal,'{outputs,0,price}','5426'),'{outputs,0,amount}','54260');
  postings:=public.dbmt_label_production_transactions(journal);
  set local role anon;
  saved:=public.dbmt_erp_save_production(tok,journal,postings,pid);
  assert saved->>'ok'='true',saved::text;
  reset role;
  set constraints all immediate;
  set constraints all deferred;
  set local role anon;
  saved:=public.dbmt_erp_get_work_order_carryover(tok,'qa-labeled');
  saved:=public.dbmt_erp_carry_work_order(tok,'qa-labeled','2026-12-11',
    '[{"index":0,"qty":2,"boxCount":null}]',saved->>'stateVersion',gen_random_uuid());
  child_id:=saved->>'childId';
  assert child_id is not null,saved::text;
  item_data:=public.dbmt_pda_lookup(tok,log_row->>'code')->'item';
  scan:=jsonb_build_object('barcode',item_data->'code','revision',item_data->'revision');
  saved:=public.dbmt_pda_commit(tok,gen_random_uuid(),'outbound','가공장',partner,'2026-12-10',jsonb_build_array(scan),'QA');
  product_sale_id:=saved#>>'{items,0,transactionId}';
  item_data:=public.dbmt_pda_lookup(tok,log_row->>'code')->'item';
  scan:=jsonb_build_object('barcode',item_data->'code','revision',item_data->'revision');
  saved:=public.dbmt_pda_commit(tok,gen_random_uuid(),'inbound','가공장',null,'2026-12-11',jsonb_build_array(scan),'QA');
  return_id:=saved#>>'{items,0,transactionId}';
  assert return_id is not null,saved::text;
  reset role;
  select raw into strict product_sale from public.transactions where id=product_sale_id;
  select jsonb_agg(jsonb_build_array(id,source_id,state) order by id) into box_state from pda_private.raw_packages;
  assert jsonb_array_length(box_state)=2,box_state::text;

  set local role anon;
  saved:=public.dbmt_erp_save_transactions(tok,jsonb_build_array(receipt||jsonb_build_object('price',4401,'amount',round(4401*34.14))),'[]');
  reset role;
  assert saved->>'ok'='true',saved::text;
  cost:=ceil(15.07*4401/10);
  select e into strict work from public.app_data a1 cross join lateral jsonb_array_elements(a1.payload) e
    where a1.key='workOrders' and e->>'id'=child_id;
  assert (work#>>'{sourceInputs,0,sourceStock,price}')::numeric=4401 and (work->>'inputWeight')::numeric=2,work::text;
  assert (select (raw#>>'{outputs,0,price}')::numeric=cost and (raw#>>'{inputs,0,price}')::numeric=4401
    from public.production_entries where id=pid),'Incorrect corrected PDA production cost';
  assert (select price=7200 and amount=(raw_sale->>'amount')::numeric and stock_unit_price=4401
    and raw->'_pdaCode'=raw_sale->'_pdaCode' from public.transactions where id=raw_sale_id),'Scanned raw sale';
  assert (select price=8100 and amount=81000 and stock_unit_price=cost and (raw->>'productionCostAmount')::numeric=cost*10
    and raw->'_pdaCode'=product_sale->'_pdaCode' from public.transactions where id=product_sale_id),'Scanned product sale';
  assert (select price=cost and amount=cost*10 and stock_unit_price=cost and weight=10
    and raw->'_pdaCode'=product_sale->'_pdaCode' from public.transactions where id=return_id),'Scanned product return';
  assert (select jsonb_agg(jsonb_build_array(id,source_id,state) order by id) from pda_private.raw_packages)=box_state,'Raw scan state changed';
  assert (select raw->'_pdaRawBoxes'=receipt->'_pdaRawBoxes' from public.transactions where id=receipt_id),'Receipt boxes changed';
  set constraints all immediate;
  begin
    update public.production_entries set raw=jsonb_set(raw,'{inputs,0,qty}','15.08') where id=pid;
    assert false,'Carryover quantity guard missing';
  exception when raise_exception then
    if strpos(sqlerrm,'이월')=0 then raise; end if;
  end;
end;
$pda$;

-- Correct scanned raw shipment customers using the same checked RPC as the list.
-- Reuse the repriced one-box sale above and scan a separate two-box group.
do $raw_partner$
declare
  tok text:=gen_random_uuid()::text; buyer uuid:=gen_random_uuid(); partner uuid; rid uuid;
  code text; item jsonb; scans jsonb; mode text; saved jsonb; singles jsonb; grouped jsonb;
  edits jsonb; invalid jsonb; originals jsonb; rev text; packages jsonb; events jsonb; ledger jsonb;
  ignored text[]:=array['trader','traderId','businessPartnerId'];
begin
  select role_id into strict rid from public.erp_users where login_id='costqa';
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    select encode(extensions.digest(tok,'sha256'),'hex'),id,now()+interval '10 minutes' from public.erp_users where login_id='costqa';
  select id into strict partner from public.business_partners b where b.code='PQTEST';
  insert into public.business_partners(id,code,name,trade_type,active) values
    (buyer,'PQBUY','QA 신규매출','매출',true),
    (gen_random_uuid(),'PQIN','QA 매입전용','매입',true),
    (gen_random_uuid(),'PQOFF','QA 미사용','매출',false);
  insert into public.prices(id,product,origin,trader,price,raw)
    values('qa-other-price','QA PDA 원료','국내산','QA 신규매출',9900,'{}');
  select jsonb_build_array(raw) into strict singles from public.transactions where type='출고' and raw ? '_pdaRawRequestId';

  set local role anon;
  foreach mode in array array['inbound','outbound'] loop
    scans:='[]';
    foreach code in array array['07607600224004601707000003','07607600224004601598000004'] loop
      item:=public.dbmt_pda_raw_lookup(tok,code,null)->'item';
      scans:=scans||jsonb_build_array(jsonb_build_object('barcode',item->'code','revision',item->'revision',
        'rule',item->'ruleKey','labelWeight',item->'weight','checked',true));
    end loop;
    saved:=public.dbmt_pda_raw_commit(tok,gen_random_uuid(),mode,'가공장',partner,'2026-12-11',
      scans,'raw-qa','QA-GROUP',null,case mode when 'inbound' then 3600 else 7200 end,'QA');
    assert saved->>'ok'='true',saved::text;
  end loop;
  reset role;
  select jsonb_agg(raw order by id) into grouped from public.transactions where type='출고' and lot='QA-GROUP';
  assert jsonb_array_length(grouped)=2 and grouped#>>'{0,_pdaRawRequestId}'=grouped#>>'{1,_pdaRawRequestId}',grouped::text;
  select jsonb_agg(to_jsonb(p) order by id) into packages from pda_private.raw_packages p;
  select jsonb_agg(to_jsonb(e) order by batch_id,package_id) into events from pda_private.raw_events e;
  select jsonb_agg(to_jsonb(t)-array['trader','business_partner_id','raw'] order by id) into ledger from public.transactions t;

  select jsonb_agg(r||'{"trader":"QA 신규매출"}') into edits from jsonb_array_elements(grouped) r;
  set local role anon;
  rev:=public.dbmt_erp_check_inventory(tok,'transactions',null)->>'revision';
  saved:=public.dbmt_erp_save_transactions_checked(tok,edits,'[]','stale');
  assert saved->>'code'='inventory_changed',saved::text;
  reset role;
  update public.erp_role_permissions set can_update=false where role_id=rid and menu_code='transactions';
  begin
    set local role anon;
    saved:=public.dbmt_erp_save_transactions_checked(tok,edits,'[]',rev);
    assert saved->>'code'='permission_denied',saved::text;
  exception when raise_exception then
    if strpos(sqlerrm,'권한')=0 then raise;end if;
  end;
  reset role;
  update public.erp_role_permissions set can_update=true where role_id=rid and menu_code='transactions';

  -- The legacy path without a revision must not acquire the new permission.
  begin
    set local role anon;
    perform public.dbmt_erp_save_transactions(tok,edits,'[]');
    assert false,'Unchecked shipment correction succeeded';
  exception when raise_exception then null;
  end;
  reset role;

  -- Reject invalid buyers, mixed scans and changes to any other field in a group.
  for invalid in
    select jsonb_build_array((grouped->0)||jsonb_build_object('trader',name))
      from unnest(array['QA 매입전용','QA 미사용','QA 미등록']) name
    union all select edits||jsonb_build_array((singles->0)||'{"trader":"QA 신규매출"}')
    union all select edits||edits
    union all select jsonb_set(edits,'{1}',(edits->1)||value) from jsonb_array_elements('[
      {"weight":7},{"_pdaCode":"changed"},{"stockRowId":"raw-b"},{"stockUnitPrice":1},
      {"price":1,"amount":1},{"traderId":"invalid"},{"businessPartnerId":"invalid"},{"note":"changed"}
    ]')
  loop
    begin
      set local role anon;
      perform public.dbmt_erp_save_transactions_checked(tok,invalid,'[]',rev);
      assert false,'Unexpected success changing scanned shipment';
    exception when raise_exception then null;
    end;
    reset role;
    assert (select jsonb_agg(raw order by id) from public.transactions where type='출고' and lot='QA-GROUP')=grouped,
      'Rejected edit changed the scanned shipment';
  end loop;

  foreach originals in array array[singles,grouped] loop
    -- The bootstrap runs in a single rolled-back transaction. Simulate a new
    -- writer so the real inventory trigger publishes a new revision per save.
    update pda_private.inventory_revision set last_writer=null where singleton;
    select jsonb_agg(r||'{"trader":"QA 신규매출"}') into edits from jsonb_array_elements(originals) r;
    set local role anon;
    rev:=public.dbmt_erp_check_inventory(tok,'transactions',null)->>'revision';
    saved:=public.dbmt_erp_save_transactions_checked(tok,edits,'[]',rev);
    reset role;
    assert saved->>'ok'='true' and jsonb_array_length(saved->'updatedPdaShipments')=jsonb_array_length(originals),saved::text;
    assert pda_private.erp_inventory_revision()::bigint=rev::bigint+1,'Expected one inventory revision per save';
    assert (select count(*)=jsonb_array_length(originals) from pda_private.inventory_changes c
      join jsonb_array_elements(originals) r on c.row_id=r->>'id'
      where c.kind='transactions' and c.revision=rev::bigint+1),'Missing incremental update';
    assert (select count(*)=jsonb_array_length(originals) from jsonb_array_elements(originals) r
      join public.transactions t on t.id=r->>'id'
      where t.trader='QA 신규매출' and t.business_partner_id=buyer and t.raw->>'trader'=t.trader
        and t.raw->>'traderId'=buyer::text and t.raw->>'businessPartnerId'=buyer::text
        and t.raw-ignored=r-ignored and (saved->'updatedPdaShipments') @> jsonb_build_array(t.raw)),
      'Corrected trader mismatch or a protected field changed';
  end loop;
  assert (select jsonb_agg(to_jsonb(t)-array['trader','business_partner_id','raw'] order by id)
    from public.transactions t)=ledger,'Shipment price, cost, quantity or movement changed';
  assert (select jsonb_agg(to_jsonb(p) order by id) from pda_private.raw_packages p)=packages,'Raw boxes changed';
  assert (select jsonb_agg(to_jsonb(e) order by batch_id,package_id) from pda_private.raw_events e)=events,'Scan events changed';
end;
$raw_partner$;
