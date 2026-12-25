-- Fictional product and labels. The subtransaction always rolls back, including on success.
do $test$
declare
  k text:='qa_'||substr(replace(gen_random_uuid()::text,'-',''),1,12);
  actor uuid:=gen_random_uuid(); role_id_qa uuid:=gen_random_uuid(); partner uuid:=gen_random_uuid();
  token text:=gen_random_uuid()::text||gen_random_uuid()::text;
  source_id text:='stock_'||k; work_id text:='wo_'||k; production text:='prod_'||k;
  today date:=(now() at time zone 'Asia/Seoul')::date;
  entry jsonb; snap jsonb; product_row jsonb; line jsonb; items jsonb:='[]'; label_ids jsonb:='[]';
  print_id text; barcode text; scan jsonb; res jsonb; stock jsonb; choices jsonb; sold jsonb; bad jsonb;
  req uuid:=gen_random_uuid(); chk integer; kg numeric; won numeric;
begin
  perform set_config('lock_timeout','3s',true);
  perform pg_advisory_xact_lock(36100910);
  insert into public.erp_roles(id,code,name) values(role_id_qa,k,k);
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(actor,k,k,'unused',role_id_qa);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete)
    select role_id_qa,m,true,true,true,true from unnest(array['pda','production','transactions','stock','label']) m;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '5 minutes');
  insert into public.business_partners(id,code,name,trade_type) values(partner,upper(k),k,'매출');
  snap:=jsonb_build_object('product',k,'labelProductId',k,'lot',k,'origin','미국산','packunit','','grade','',
    'mfgdate',today-1,'temptype','냉동');
  product_row:=snap||jsonb_build_object('proddate',today-1,'qty',280,'boxCount',28,'price',4554,'amount',1275120,'stockRowId',source_id);
  entry:=jsonb_build_object('id',production,'date',today-1,'inputs','[]'::jsonb,'outputs',jsonb_build_array(product_row));
  insert into public.production_entries(id,work_date,raw) values(production,today-1,entry);
  insert into public.transactions(id,date,type,product,lot,origin,packunit,proddate,weight,price,amount,stock_location,stock_unit_price,prod_id,is_prod_out,raw)
    values(k,today-1,'생산입고',k,k,'미국산','',today-1,280,4554,1275120,'가공장',4554,production,true,
      product_row||jsonb_build_object('id',k,'date',today-1,'type','생산입고','stockLocation','가공장',
        'weight',280,'stockUnitPrice',4554,'_prodId',production,'_isProdOut',true));
  for i in 1..28 loop
    print_id:=k||'_'||i;
    barcode:='DB'||to_char(today-1,'YYMMDD')||'1200-'||upper(substr(k,4,4))||lpad(i::text,2,'0');
    insert into label_print_private.outer_print_logs(id,work_order_id,code,data)
      values(print_id,work_id,barcode,jsonb_build_object('id',print_id,'code',barcode,'workOrderId',work_id,
        'labelWeight',10,'status','active','workOrderSnapshot',snap,'sizeKey','7x10'));
    label_ids:=label_ids||jsonb_build_array(print_id);
    if i<=17 then items:=items||jsonb_build_array(jsonb_build_object('barcode',barcode,'revision',0));end if;
    if i=18 then scan:=jsonb_build_object('barcode',barcode,'revision',0);end if;
  end loop;
  insert into public.label_production_completions(work_order_id,production_id,baseline,log_ids)
    values(work_id,production,entry,label_ids);
  res:=public.dbmt_pda_commit(token,gen_random_uuid(),'inbound','가공장',null,today,items,'QA');
  if res->>'received' is distinct from '17' then raise exception 'register ordinary boxes: %',res->>'message';end if;
  line:=jsonb_build_object('id',k||'_sale','type','출고','date',today,'product',k,'lot',k,'origin','미국산',
    'packunit','','proddate',today-1,'price',6700,'weight',180,'amount',1206000,'boxCount',19,'stockLocation','가공장',
    'stockRowId',source_id,'stockUnitPrice',4554,'traderId',partner,'trader',k,'_isUser',true);
  stock:=jsonb_build_array(jsonb_build_object('stockRowId',source_id,'location','가공장'));
  res:=public.dbmt_erp_get_manual_split_stock(token,stock);
  if jsonb_array_length(res#>'{rows,0,packages}') is distinct from 17 then raise exception 'ordinary-only picker';end if;
  res:=public.dbmt_label_weight_split(null,token,gen_random_uuid(),scan->>'barcode',0,'가공장','[5,5]'::jsonb);
  if res->>'ok' is distinct from 'true' then raise exception 'split failed';end if;
  update public.erp_role_permissions set can_view=false,can_create=false where role_id=role_id_qa and menu_code='pda';
  res:=public.dbmt_erp_get_manual_split_stock(token,stock)#>'{rows,0}';
  select jsonb_agg(jsonb_build_object('barcode',e->>'barcode','revision',e->'revision') order by e->>'kind',e->>'barcode'),
    count(*) filter(where e->>'kind'='regular'),sum((e->>'weight')::numeric)
    into choices,chk,kg from jsonb_array_elements(res->'packages') e;
  if jsonb_array_length(choices) is distinct from 19 or chk<>17 or kg<>180
    or (res->>'quantity')::numeric<>280 or (res->>'heldWeight')::numeric<>180 then raise exception 'wrong packages or balance';end if;
  -- A failed batch must release even the valid cartons preceding the bad one.
  for bad in select val from (values
    (choices||jsonb_build_array(choices->0)),
    (jsonb_set(choices,'{18,revision}','987654'::jsonb)),
    (jsonb_build_array(jsonb_build_object('barcode',barcode,'revision',0)))
  ) z(val) loop
    begin
      perform public.dbmt_erp_save_transactions(token,jsonb_build_array(line||jsonb_build_object('_manualSplitLabels',bad)),'[]');
      raise exception 'invalid carton was accepted';
    exception when raise_exception then
      if sqlerrm not like '%선택한 PDA 박스의 재고 상태%' then raise;end if;
    end;
  end loop;
  if pda_private.balance(source_id,'가공장')<>280 then raise exception 'partial write';end if;
  -- Granting ERP transaction creation is still required, even for callers with a known barcode.
  update public.erp_role_permissions set can_create=false where role_id=role_id_qa and menu_code='transactions';
  res:=public.dbmt_erp_get_manual_split_stock(token,stock);
  if res->>'ok' is distinct from 'false' then raise exception 'picker permission';end if;
  line:=line||jsonb_build_object('_manualSplitLabels',choices);
  res:=public.dbmt_erp_save_transactions(token,jsonb_build_array(line),'[]');
  if res->>'ok' is distinct from 'false' then raise exception 'save permission';end if;
  update public.erp_role_permissions set can_create=true where role_id=role_id_qa and menu_code='transactions';
  begin
    perform public.dbmt_erp_save_transactions(token,jsonb_build_array(line||'{"stockLocation":"물류창고"}'::jsonb),'[]');
    raise exception 'wrong warehouse accepted';
  exception when raise_exception then
    if sqlerrm not like '%선택한 PDA 박스의 재고 상태%' then raise;end if;
  end;
  res:=public.dbmt_erp_save_transactions(token,jsonb_build_array(line),'[]');
  sold:=res#>'{splitShipments,0,rows}';
  if jsonb_array_length(sold) is distinct from 19 then raise exception 'shipment failed: %',res->>'message';end if;
  select count(distinct raw->>'_pdaLabelId'),sum(weight),sum(amount) into chk,kg,won from public.transactions
    where raw->>'stockRowId'=source_id and type='출고' and deleted_at is null and raw->>'boxCount'='1';
  if chk<>19 or kg<>180 or won<>1206000 or pda_private.balance(source_id,'가공장')<>100 or
    (select count(*) from public.pda_packages where source_stock_row_id=source_id and state='shipped')<>19
    then raise exception 'shipment totals';end if;
  res:=public.dbmt_erp_save_transactions(token,jsonb_build_array(line),'[]');
  if res#>'{splitShipments,0,rows}' is distinct from sold or pda_private.balance(source_id,'가공장')<>100 then raise exception 'retry';end if;
  res:=public.dbmt_erp_save_transactions(token,'[]',(select jsonb_agg(e->>'id') from jsonb_array_elements(sold) e));
  if res->>'ok' is distinct from 'true' or pda_private.balance(source_id,'가공장')<>280 or
    (select count(*) from public.pda_packages where source_stock_row_id=source_id and state='in_stock')<>19
    then raise exception 'cancellation: %',res->>'message';end if;
  -- Bulk route: ship one registered 10kg carton and 10kg of unlabelled stock.
  res:=public.dbmt_erp_get_manual_split_stock(token,stock)#>'{rows,0}';
  select jsonb_build_object('barcode',e->>'barcode','revision',e->'revision') into scan
    from jsonb_array_elements(res->'packages') e where e->>'kind'='regular' limit 1;
  line:=line||jsonb_build_object('id','tx_rawout_'||req::text||'_1','weight',20,'boxCount',2,'amount',134000,
    '_manualSplitLabels',jsonb_build_array(scan));
  res:=public.dbmt_erp_create_outbound_batch(token,req,jsonb_build_array(line));
  if jsonb_array_length(res->'rows') is distinct from 2 or pda_private.balance(source_id,'가공장')<>260
    then raise exception 'bulk mixed shipment: %',res->>'message';end if;
  res:=public.dbmt_erp_create_outbound_batch(token,req,jsonb_build_array(line));
  if res->>'alreadySaved' is distinct from 'true' or pda_private.balance(source_id,'가공장')<>260 then raise exception 'bulk retry';end if;
  raise sqlstate 'Z0199' using message='QA rollback';
exception when sqlstate 'Z0199' then
  if exists(select from public.transactions where id=k) then raise exception 'QA rollback failed';end if;
end;
$test$;
