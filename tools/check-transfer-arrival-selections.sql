-- Isolated fixture; all rows are rolled back.
begin;
do $test$
declare
  source text := 'qa_arrival_'||gen_random_uuid()::text;
  lot text := source||'_lot';
  token text := replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  role_id uuid := gen_random_uuid();
  actor uuid := gen_random_uuid();
  key uuid := gen_random_uuid();
  payload jsonb;
  original jsonb;
  returned jsonb;
  snapshot jsonb;
  result jsonb;
begin
  insert into public.erp_roles(id,code,name) values(role_id,source,'Arrival QA');
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create) values(role_id,'transactions',true,true);
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(actor,source,'Arrival QA','QA',role_id);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '10 minutes');
  insert into public.transactions(id,date,type,product,lot,stock_location,weight,price,raw)
  values(source||'_receipt','2026-12-06','입고','QA',lot,'가공장',500,4000,
    jsonb_build_object('id',source||'_receipt','type','입고','date','2026-12-06','lot',lot,'product','QA',
      'stockRowId',source,'weight',500,'boxCount',50,'stockLocation','가공장'));
  original:=jsonb_build_object('id',source||'_out','type','재고이동','date','2026-12-08',
    'product','QA','lot',lot,'weight',200,'boxCount',20,'stockRowId',source,'stockLocation','가공장',
    'fromLocation','가공장','toLocation','물류창고','sourceStockKey','row|'||source||'|가공장',
    'stockArrivalDate','','transferSourceLedgerKey','row|'||source||'|가공장');
  snapshot:=public.dbmt_erp_get_transfer_lot_snapshot(token,array[lot]);
  if jsonb_array_length(snapshot->'transactions')<>1 then raise exception 'Snapshot must be restricted to selected LOTs'; end if;
  result:=public.dbmt_erp_save_stock_transfer_batch(token,key,jsonb_build_array(original),snapshot->>'legacyRevision');
  if result->>'ok'<>'true' or result#>>'{rows,0,stockArrivalDate}' is distinct from '' then raise exception 'First transfer failed: %',result; end if;
  returned:=original||jsonb_build_object('id',source||'_back','date','2026-12-10','stockLocation','물류창고',
    'fromLocation','물류창고','toLocation','가공장','stockArrivalDate','2026-12-08',
    'sourceStockKey','row|'||source||'|물류창고|arrival|2026-12-08','transferSourceLedgerKey','row|'||source||'|물류창고|arrival|2026-12-08');
  begin
    perform public.dbmt_erp_save_stock_transfer_batch(token,gen_random_uuid(),jsonb_build_array(returned),snapshot->>'legacyRevision');
    raise exception 'Accepted a stale revision';
  exception when raise_exception then if sqlerrm not like '%원본 재고가 변경%' then raise; end if; end;
  snapshot:=public.dbmt_erp_get_transfer_lot_snapshot(token,array[lot]);
  perform public.dbmt_erp_save_stock_transfer_batch(token,gen_random_uuid(),jsonb_build_array(returned),snapshot->>'legacyRevision');
  snapshot:=public.dbmt_erp_get_transfer_lot_snapshot(token,array[lot]);
  original:=original||jsonb_build_object('id',source||'_first','date','2026-12-11','weight',300,'boxCount',30);
  returned:=original||jsonb_build_object('id',source||'_second','weight',200,'boxCount',20,'stockArrivalDate','2026-12-10',
    'sourceStockKey','row|'||source||'|가공장|arrival|2026-12-10','transferSourceLedgerKey','row|'||source||'|가공장|arrival|2026-12-10');
  begin
    perform public.dbmt_erp_save_stock_transfer_batch(token,gen_random_uuid(),jsonb_build_array(returned||'{"stockArrivalDate":"2026-12-09"}'),snapshot->>'legacyRevision');
    raise exception 'Accepted an arrival that never took place';
  exception when raise_exception then if sqlerrm not like '%입고 원본%' then raise; end if; end;
  begin
    perform public.dbmt_erp_save_stock_transfer_batch(token,gen_random_uuid(),jsonb_build_array(returned||'{"weight":210,"boxCount":21}'),snapshot->>'legacyRevision');
    raise exception 'Overdrew the selected arrival box count';
  exception when raise_exception then if sqlerrm not like '%선택한 입고분 수량%' then raise; end if; end;
  payload:=jsonb_build_array(original||'{"weight":301}',returned||'{"weight":210}');
  key:=gen_random_uuid();
  result:=public.dbmt_erp_save_stock_transfer_batch(token,key,payload,snapshot->>'legacyRevision');
  if result->>'transactions'<>'2' or result#>>'{rows,1,stockArrivalDate}'<>'2026-12-10' then raise exception 'Distinct arrivals failed: %',result; end if;
  result:=public.dbmt_erp_save_stock_transfer_batch(token,key,payload,snapshot->>'legacyRevision');
  if result->>'alreadySaved'<>'true' then raise exception 'Exact replay failed'; end if;
  if pda_private.balance(source,'가공장') is distinct from -11 or pda_private.balance(source,'물류창고') is distinct from 511
    or (select kg from pda_private.erp_transfer_arrival_limits(source,'가공장','2026-12-11','')) is distinct from -1
    or (select kg from pda_private.erp_transfer_arrival_limits(source,'가공장','2026-12-11','2026-12-10')) is distinct from -10 then
    raise exception 'A manual overdraw must stay on the selected arrival and credit the full weight once';
  end if;
end;
$test$;
rollback;
