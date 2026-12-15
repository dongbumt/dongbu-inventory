-- Disposable database regression. Test data and writes stay in this transaction.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare
  source text:='qa_guard_'||replace(gen_random_uuid()::text,'-','');
  qa_role uuid:=gen_random_uuid();
  actor uuid:=gen_random_uuid();
  token text:=source||gen_random_uuid()::text;
  request uuid:=gen_random_uuid();
  sale jsonb:=jsonb_build_object('id','tx_rawout_'||request::text||'_1','date','2026-12-15','type','출고',
    'product',source,'lot',source,'trader','QA','stockRowId',source,'stockLocation','가공장',
    'weight',10,'price',5000,'boxCount',1,'_isUser',true,'_stockNoteEdited',true,'stockNote','QA');
  other jsonb:=sale||jsonb_build_object('id',source||'_other');
  opening text;
  current_version text;
  saved jsonb;
  response jsonb;
begin
  insert into public.erp_roles(id,code,name) values(qa_role,source,'재고 저장 검사');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,source,'QA','unused',qa_role);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    values(qa_role,'transactions',true,true,true),(qa_role,'production',true,true,true),(qa_role,'stock',true,false,false);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '10 minutes');
  insert into public.transactions(id,date,type,product,lot,stock_location,weight,price,raw)
    values(source,'2026-12-14','입고',source,source,'가공장',10,4000,
      jsonb_build_object('id',source,'date','2026-12-14','type','입고','product',source,'lot',source,
        'stockRowId',source,'weight',10,'price',4000,'boxCount',1,'stockLocation','가공장'));
  opening:=public.dbmt_erp_check_inventory(token,'transactions',null)->>'revision';
  assert opening is not null;
  assert public.dbmt_erp_save_stock_adjust_checked('invalid','{}',opening)->>'code'='session_expired';
  assert public.dbmt_erp_save_stock_adjust_checked(token,'{}',opening)->>'code'='permission_denied';
  assert public.dbmt_erp_save_transactions_checked(token,jsonb_build_array(other),'[]',null)->>'code'='inventory_changed';
  assert public.dbmt_erp_create_outbound_batch_checked(token,request,jsonb_build_array(sale),'stale')->>'code'='inventory_changed';
  assert not exists(select 1 from pda_private.erp_outbound_batches where request_id=request);
  execute 'set local role anon';
  saved:=public.dbmt_erp_create_outbound_batch_checked(token,request,jsonb_build_array(sale),opening);
  reset role;
  assert saved->>'ok'='true' and saved->>'alreadySaved'='false',saved::text;
  assert saved#>'{rows,0,_stockNoteEdited}'='true'::jsonb;
  -- Flush the deferred version change to emulate the first PC's commit.
  set constraints dbmt_inventory_changed immediate;
  current_version:=public.dbmt_erp_check_inventory(token,'transactions',opening)->>'revision';
  assert current_version<>opening;
  response:=public.dbmt_erp_save_transactions_checked(token,jsonb_build_array(other),'[]',opening);
  assert response->>'code'='inventory_changed',response::text;
  assert not exists(select 1 from public.transactions where id=other->>'id');
  assert public.dbmt_erp_save_production_checked(token,null,'[]',source,opening)->>'code'='inventory_changed';
  assert public.dbmt_erp_save_stock_adjust_checked(token,'{}',opening)->>'code'='inventory_changed';
  -- Retries may read the original receipt, but never create a second sale.
  response:=public.dbmt_erp_create_outbound_batch_checked(token,request,jsonb_build_array(sale),opening);
  assert response->>'alreadySaved'='true' and response->'transactionIds'=saved->'transactionIds';
  assert public.dbmt_erp_create_outbound_batch_checked(token,request,jsonb_build_array(sale),null)->>'alreadySaved'='true';
  begin
    perform public.dbmt_erp_create_outbound_batch_checked(token,request,jsonb_build_array(sale||'{"weight":1}'),opening);
    raise exception 'Changed contents of an idempotent replay were accepted';
  exception when others then
    if sqlerrm not like '%같은 요청번호%' then raise; end if;
  end;
  assert (select count(*) from public.transactions where product=source and type='출고')=1;
  response:=public.dbmt_erp_save_transactions_checked(token,jsonb_build_array(
    jsonb_build_object('id',source||'_new','date','2026-12-15','type','입고','product',source,
      'lot',source,'weight',3,'price',4200,'stockLocation','가공장','_isUser',true)),'[]',current_version);
  assert response->>'ok'='true',response::text;
end;
$test$;
rollback;
