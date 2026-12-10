-- Run against an isolated test DB or in this rollback-only transaction.
begin;
do $test$
declare
  prefix text := 'qa_backdated_' || gen_random_uuid()::text;
  token text := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
  test_role uuid := gen_random_uuid();
  actor uuid := gen_random_uuid();
  test_request uuid := gen_random_uuid();
  batch jsonb;
  msg text;
  result jsonb;
begin
  insert into public.erp_roles(id,code,name) values(test_role,prefix,'Transfer QA');
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create)
    values(test_role,'transactions',true,true);
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,prefix,'Transfer QA','QA',test_role);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '10 minutes');

  -- Same product and LOT but different production receipts and booking dates.
  insert into public.transactions(id,date,proddate,type,product,lot,stock_location,weight,price,raw)
    select prefix||'_in'||n,booked,produced,'생산입고','목전지(작업)','QA-LOT','가공장',kg,5000,
      jsonb_build_object('stockRowId',prefix||n,'boxCount',boxes)
    from (values(1,date '2026-12-08',date '2026-12-08',110,11),
                (2,date '2026-12-10',date '2026-12-09',190,19)) v(n,booked,produced,kg,boxes);
  select jsonb_agg(jsonb_build_object('id',prefix||'_move'||n,'type','재고이동','date','2026-12-09',
    'product','목전지(작업)','lot','QA-LOT','weight',kg,'boxCount',boxes,'stockRowId',prefix||n,
    'sourceStockKey','row|'||prefix||n||'|가공장','stockLocation','가공장','fromLocation','가공장','toLocation','물류창고')
    order by n) into batch from (values(1,110,11),(2,170,17)) v(n,kg,boxes);
  begin
    perform public.dbmt_erp_save_stock_transfer_batch(token,test_request,batch);
    raise exception 'Accepted a transfer before the second stock receipt';
  exception when raise_exception then
    get stacked diagnostics msg=message_text;
    if msg not like '%2번째 항목%목전지(작업)%QA-LOT%2026-12-09 마감 재고 0 kg, 요청 170 kg%생산일 2026-12-09 · 원장 입고일 2026-12-10%' then raise; end if;
  end;
  if exists(select from public.transactions where id=prefix||'_move1')
    or exists(select from pda_private.erp_stock_transfer_batches b where b.request_id=test_request) then
    raise exception 'A rejected batch recorded a move or retry receipt';
  end if;

  -- Current and transfer-date balances are 110, but the intervening close is 80.
  insert into public.transactions(id,date,type,product,lot,stock_location,weight,raw)
    select prefix||'_change'||n,day,kind,'목전지(작업)','QA-LOT','가공장',kg,
      jsonb_build_object('stockRowId',prefix||'1','boxCount',3)
    from (values(1,date '2026-12-11','출고',30),(2,date '2026-12-12','재고조정',30)) v(n,day,kind,kg);
  begin
    perform public.dbmt_erp_save_stock_transfer_batch(token,test_request,jsonb_build_array(batch->0));
    raise exception 'Ignored a later shortage';
  exception when raise_exception then
    if sqlerrm not like '%2026-12-11 마감 재고 80 kg, 요청 110 kg%' then raise; end if;
  end;
  begin
    perform public.dbmt_erp_save_stock_transfer_batch(token,test_request,jsonb_build_array((batch->0)||'{"weight":80}'));
    raise exception 'Ignored a later box shortage';
  exception when raise_exception then
    if sqlerrm not like '%2026-12-09부터 가공장의 최소 확인 재고 8박스, 요청 11박스%' then raise; end if;
  end;
  batch:=jsonb_build_array((batch->0)||'{"weight":80,"boxCount":8}',
                           (batch->1)||'{"date":"2026-12-10"}');
  batch:=jsonb_set(batch,'{0,date}','"2026-12-10"');
  result:=public.dbmt_erp_save_stock_transfer_batch(token,test_request,batch);
  if result->>'ok' is distinct from 'true' or result->>'transactions' is distinct from '2' then
    raise exception 'Valid dated transfer failed: %',result;
  end if;
  result:=public.dbmt_erp_save_stock_transfer_batch(token,test_request,batch);
  if result->>'alreadySaved' is distinct from 'true' then raise exception 'Retry was not idempotent'; end if;
end;
$test$;
rollback;
