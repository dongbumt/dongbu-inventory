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
  logrow jsonb; pid text; draft uuid:=gen_random_uuid(); ln uuid;
begin
  assert not has_table_privilege('anon','work_pick_private.picks','select');
  insert into public.erp_roles(id,code,name) values(role_id,key_id,key_id);
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(actor,key_id,'Pick QA','unused',role_id);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete)
    select role_id,m,true,true,true,true from unnest(array['pda','workorders','production']) m;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(tok,'sha256'),'hex'),actor,now()+interval '1 hour');
  update public.app_config set value=extensions.crypt(pin,extensions.gen_salt('bf')) where key='label_print_pin_hash';
  insert into public.business_partners(id,code,name,trade_type) values(partner,'QA'||upper(left(actor::text,8)),key_id,'매입');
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
  res:=public.dbmt_erp_write_work_order(tok,w||jsonb_build_object('id',key_id||'2'));
  b:=jsonb_build_object('orderId',key_id||'2','version',res->'versions'->>(key_id||'2'));
  assert jsonb_array_length(public.dbmt_work_pick(tok,'search',jsonb_build_object('q',key_id))->'items')=2;
  item:=public.dbmt_work_pick(tok,'lookup',jsonb_build_object('code',box))->'item';
  assert (item->>'available')::numeric=20 and not (item->'info' ? 'price');
  cmd:=a||jsonb_build_object('requestId',gen_random_uuid(),'items',jsonb_build_array(item||'{"kg":15,"print":true}'::jsonb));
  res:=public.dbmt_work_pick(tok,'submit',cmd);
  assert res->>'ok'='true' and (public.dbmt_work_pick(tok,'submit',cmd)->>'alreadySaved')::boolean;
  assert pda_private.balance(rawsrc,'가공장')=40;
  assert (public.dbmt_work_pick_print(pin,'list')->'jobs'->0->>'kg')::numeric=5;
  res:=public.dbmt_work_pick(tok,'list',a);
  assert jsonb_array_length(res->'batches')=1 and jsonb_array_length(res->'open')=1;
  assert res#>>'{orders,0,version}' is not null;
  assert (public.dbmt_work_pick(tok,'stock')#>>'{rows,0,held}')::numeric=15;
  assert (public.dbmt_work_pick(tok,'detail',jsonb_build_object('batch',cmd->>'requestId'))#>>'{items,0,kg}')::numeric=15;
  ln:=(public.dbmt_work_pick_print(pin,'list')#>>'{jobs,0,id}')::uuid;
  assert (public.dbmt_work_pick_print(pin,'claim',ln)->>'kg')::numeric=5;
  perform public.dbmt_work_pick_print(pin,'done',ln);
  assert public.dbmt_work_pick_print(pin,'list')->'jobs'='[]'::jsonb;
  select alias into step from work_pick_private.picks where order_id=key_id;
  item:=public.dbmt_work_pick(tok,'lookup',jsonb_build_object('code',step))->'item';
  assert (item->>'available')::numeric=5 and item->>'code'=box;
  begin
    perform public.dbmt_work_pick(tok,'submit',cmd||jsonb_build_object('requestId',gen_random_uuid()));
    assert false,'stale scan';
  exception when raise_exception then assert sqlerrm like '%다른 작업자%';end;
  res:=public.dbmt_work_pick(tok,'submit',jsonb_build_object('requestId',draft,'name','QA','items',jsonb_build_array(item||'{"kg":5}'::jsonb)));
  assert (res->>'kg')::numeric=5;
  res:=public.dbmt_work_pick(tok,'attach',b||jsonb_build_object('batch',draft,'requestId',gen_random_uuid()));
  assert res->>'ok'='true';
  b:=b||jsonb_build_object('version',public.dbmt_work_pick(tok,'list',b)#>>'{orders,0,version}');
  perform public.dbmt_work_pick(tok,'detach',b||jsonb_build_object('batch',draft,'requestId',gen_random_uuid()));
  b:=b||jsonb_build_object('version',public.dbmt_work_pick(tok,'list',b)#>>'{orders,0,version}');
  perform public.dbmt_work_pick(tok,'attach',b||jsonb_build_object('batch',draft,'requestId',gen_random_uuid()));
  begin
    perform public.dbmt_work_pick(tok,'lookup',jsonb_build_object('code',box));
    assert false,'fully allocated';
  exception when raise_exception then assert sqlerrm like '%예약%';end;
  select o into w from public.app_data cross join lateral jsonb_array_elements(payload) o where key='workOrders' and o->>'id'=key_id;
  assert w->>'inputWeight'='15' and w->>'inputBoxCount'='0';
  logrow:=jsonb_build_object('id',key_id||'log','code',prod_code,'workOrderId',key_id,'product',w->>'product',
    'labelWeight',5,'status','active','workOrderSnapshot',w);
  assert public.dbmt_label_print_save_logs(pin,jsonb_build_array(logrow))->>'ok'='true';
  res:=public.dbmt_label_complete_production(pin,key_id,jsonb_build_array(logrow->>'id'));
  pid:=res->>'productionId';
  assert pid is not null and pda_private.balance(rawsrc,'가공장')=25;
  assert (select count(*)=1 from work_pick_private.picks where journal=pid);
  assert (select count(*)=1 from pda_private.raw_packages where source_id=rawsrc and state='in_stock');
  assert (select (raw#>>'{inputs,0,price}')::numeric=5300 from public.production_entries where id=pid);
  item:=public.dbmt_work_pick(tok,'lookup',jsonb_build_object('code',prod_code))->'item';
  assert (item->>'available')::numeric=5;
  res:=public.dbmt_work_pick(tok,'submit',jsonb_build_object('requestId',gen_random_uuid(),'name','제품 재투입',
    'items',jsonb_build_array(item||'{"kg":4}'::jsonb)));
  assert (public.dbmt_work_pick(tok,'lookup',jsonb_build_object('code',prod_code))#>>'{item,available}')::numeric=1;
  begin
    perform public.dbmt_pda_lookup(tok,prod_code);
    assert false,'reserved shipment';
  exception when raise_exception then assert sqlerrm like '%작업지시%';end;
  perform public.dbmt_work_pick(tok,'release',jsonb_build_object('batch',res->>'batch','requestId',gen_random_uuid()));
  assert public.dbmt_label_cancel_production(pin,key_id,pid)->>'ok'='true';
  assert pda_private.balance(rawsrc,'가공장')=40 and not exists(select 1 from work_pick_private.picks where journal=pid);
  begin
    perform public.dbmt_work_pick('invalid','list','{}');
    assert false,'anonymous read';
  exception when raise_exception then assert sqlerrm like '%로그인%';end;
  select jsonb_agg(jsonb_build_object('barcode',left(box,-3)||n,'revision',0,'labelWeight',20,'rule','gs1','checked',true))
    into cmd from generate_series(101,188) n;
  res:=public.dbmt_pda_raw_commit(tok,gen_random_uuid(),'inbound','가공장',partner,current_date,
    cmd,key_id,'QA123456789013',null,5300,'');
  rawsrc:=res#>>'{items,0,stockRowId}';
  select jsonb_agg(jsonb_build_object('code',barcode,'kg',20,'unit','r:'||id,'revision',revision::text))
    into cmd from pda_private.raw_packages where source_id=rawsrc;
  assert jsonb_array_length(cmd)=88;
  res:=public.dbmt_work_pick(tok,'submit',jsonb_build_object('requestId',gen_random_uuid(),'name','88 boxes','items',cmd));
  assert res->>'count'='88' and (res->>'kg')::numeric=1760;
  assert work_pick_private.reserved(rawsrc)=1760;
  perform public.dbmt_work_pick(tok,'release',jsonb_build_object('batch',res->>'batch','requestId',gen_random_uuid()));
  assert work_pick_private.reserved(rawsrc)=0;
  assert (select count(*)=88 from pda_private.raw_packages where source_id=rawsrc and state='in_stock');
  set constraints all immediate;
end;
$fixture$;
select 'work pick OK' as result;
rollback;
