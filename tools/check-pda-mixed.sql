-- Isolated end-to-end fixture. Run in a single transaction and roll it back.
begin;
set local plpgsql.check_asserts=on;
set local lock_timeout='2s';
do $fixture$
declare
  actor uuid:=gen_random_uuid(); role_id uuid:=gen_random_uuid(); partner uuid:=gen_random_uuid();
  key_id text:='qa_'||left(actor::text,8); tok text:=gen_random_uuid()::text;
  pin text:=lpad((floor(random()*10000))::int::text,4,'0');
  box text:='0102000000000008310200200011260729219900000011';
  prod_code text:='DB2612170200-'||upper(left(actor::text,6));
  rawsrc text; item jsonb; w jsonb; res jsonb; cmd jsonb; a jsonb; b jsonb; step text;
  logrow jsonb; pid text; draft uuid:=gen_random_uuid(); other text; pr jsonb; r1 jsonb; r2 jsonb; move uuid:=gen_random_uuid(); sale uuid:=gen_random_uuid();
begin
  assert not has_table_privilege('anon','pda_mixed_private.mixed_batches','select');
  insert into public.erp_roles(id,code,name) values(role_id,key_id,key_id);
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(actor,key_id,'Pick QA','unused',role_id);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete)
    select role_id,m,true,true,true,true from unnest(array['pda','workorders','production']) m;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(tok,'sha256'),'hex'),actor,now()+interval '1 hour');
  update public.app_config set value=extensions.crypt(pin,extensions.gen_salt('bf')) where key='label_print_pin_hash';
  insert into public.business_partners(id,code,name,trade_type) values(partner,'QA'||upper(left(actor::text,8)),key_id,'매입/매출');
  update public.app_data set payload=payload||jsonb_build_array(jsonb_build_object(
    'id',key_id,'name',key_id,'kind','원료육','origin','미국산','storage','냉동','packunit',''),
    jsonb_build_object('id',key_id||'f','name',key_id||'F','kind','제품','origin','미국산','packunit','5KG','taxType','면세'))
    where key='labelProducts';
  item:=jsonb_build_object('barcode',box,'revision',0,'labelWeight',20,'rule','gs1','checked',true);
  res:=public.dbmt_pda_raw_commit(tok,gen_random_uuid(),'inbound','가공장',partner,current_date,
    jsonb_build_array(item,item||jsonb_build_object('barcode',left(box,-1)||'2')),key_id,'QA123456789012',null,5300,'');
  rawsrc:=res#>>'{items,0,stockRowId}';
  assert pda_private.balance(rawsrc,'가공장')=40;
  w:=jsonb_build_object('id',key_id,'product',key_id||'F','labelProductId',key_id||'f','date',current_date,
    'mfgdate',current_date,'expdate',current_date+365,'packunit','5KG','origin','미국산','temptype','냉동','pdaWaiting',true,
    'sourceInputs','[]'::jsonb,'inputWeight',0,'weight',5);
  res:=public.dbmt_erp_write_work_order(tok,w);
  assert res->>'ok'='true';
  a:=jsonb_build_object('orderId',key_id,'version',res->'versions'->>key_id);
  item:=public.dbmt_work_pick(tok,'lookup',jsonb_build_object('code',box))->'item';
  perform public.dbmt_work_pick(tok,'submit',a||jsonb_build_object('requestId',draft,'items',jsonb_build_array(item||'{"kg":20}'::jsonb)));
  select o into w from public.app_data cross join lateral jsonb_array_elements(payload) o where key='workOrders' and o->>'id'=key_id;

  logrow:=jsonb_build_object('id',key_id||'log','code',prod_code,'workOrderId',key_id,'product',w->>'product',
    'labelWeight',5,'status','active','workOrderSnapshot',w);
  assert public.dbmt_label_print_save_logs(pin,jsonb_build_array(logrow))->>'ok'='true';
  res:=public.dbmt_label_complete_production(pin,key_id,jsonb_build_array(logrow->>'id'));
  pid:=res->>'productionId';
  assert pid is not null and pda_private.balance(rawsrc,'가공장')=20;
  assert (select count(*)=1 from work_pick_private.picks where journal=pid);
  assert (select count(*)=1 from pda_private.raw_packages where source_id=rawsrc and state='in_stock');
  assert (select (raw#>>'{inputs,0,price}')::numeric=5300 from public.production_entries where id=pid);
  item:=jsonb_build_object('barcode',left(box,-1)||'3','revision',0,'labelWeight',20,'rule','gs1','checked',true);
  res:=public.dbmt_pda_raw_commit(tok,gen_random_uuid(),'inbound','가공장',partner,current_date,
    jsonb_build_array(item),key_id,'QA123456789013',null,5300,'');
  other:=public.dbmt_pda_raw_lookup(tok,left(box,-1)||'3')#>>'{item,stockRowId}';
  assert other is not null;
  pr:=jsonb_build_object('kind','product','barcode',prod_code,'revision',public.dbmt_pda_lookup(tok,prod_code)#>'{item,revision}');
  r1:=item||jsonb_build_object('kind','raw','barcode',left(box,-1)||'2','productId',key_id,'lot','QA123456789012','sourceId',rawsrc,
    'revision',public.dbmt_pda_raw_lookup(tok,left(box,-1)||'2')#>'{item,revision}');
  r2:=r1||jsonb_build_object('barcode',left(box,-1)||'3','lot','QA123456789013','sourceId',other,'revision',public.dbmt_pda_raw_lookup(tok,left(box,-1)||'3')#>'{item,revision}');
  cmd:=jsonb_build_array(pr,r1,r2);
  begin
    perform public.dbmt_pda_mixed_commit(tok,move,'transfer','가공장','물류창고',null,current_date,
      jsonb_set(cmd,'{2,revision}','999'));
    assert false,'rollback last transfer';
  exception when raise_exception then assert sqlerrm like '%다른 작업자%',sqlerrm;end;
  assert pda_private.balance(rawsrc,'가공장')=20 and public.dbmt_pda_lookup(tok,prod_code)#>>'{item,location}'='가공장';
  res:=public.dbmt_pda_mixed_commit(tok,move,'transfer','가공장','물류창고',null,current_date,cmd);
  assert res->>'count'='3' and (res->>'weight')::numeric=45;
  assert public.dbmt_pda_mixed_commit(tok,move,'transfer','가공장','물류창고',null,current_date,cmd)->>'alreadySaved'='true';
  assert pda_private.balance(other,'물류창고')=20 and public.dbmt_pda_lookup(tok,prod_code)#>>'{item,location}'='물류창고';
  pr:=pr||jsonb_build_object('revision',public.dbmt_pda_lookup(tok,prod_code)#>'{item,revision}');
  r1:=(r1-array['productId','lot','sourceId'])||jsonb_build_object('revision',public.dbmt_pda_raw_lookup(tok,left(box,-1)||'2')#>'{item,revision}');
  cmd:=jsonb_build_array(pr,r1);
  begin
    perform public.dbmt_pda_mixed_commit(tok,sale,'outbound','물류창고',null,partner,current_date,
      jsonb_set(cmd,'{1,revision}','999'));
    assert false,'rollback sale';
  exception when raise_exception then assert sqlerrm like '%다른 작업자%',sqlerrm;end;
  assert public.dbmt_pda_lookup(tok,prod_code)#>>'{item,state}'='in_stock';
  res:=public.dbmt_pda_mixed_commit(tok,sale,'outbound','물류창고',null,partner,current_date,cmd);
  assert res->>'count'='2' and (res->>'weight')::numeric=25;
  assert public.dbmt_pda_mixed_commit(tok,sale,'outbound','물류창고',null,partner,current_date,cmd)->>'alreadySaved'='true';
  assert public.dbmt_pda_lookup(tok,prod_code)#>>'{item,state}'='shipped' and pda_private.balance(rawsrc,'물류창고')=0;
  res:=public.dbmt_pda_mixed_history(tok);
  assert jsonb_array_length(res->'rows')=4 and res#>>'{rows,0,id}'=sale::text;
  set constraints all immediate;
end;
$fixture$;
select 'mixed transfer and shipment OK' as result;
rollback;
