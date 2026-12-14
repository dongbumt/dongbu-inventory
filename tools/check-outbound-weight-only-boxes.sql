-- Synthetic ledger rows only. Run with the migration applied or inline it after BEGIN.
begin;
set local lock_timeout='3s';
set local statement_timeout='45s';
set local plpgsql.check_asserts=on;
do $test$
declare
  src text := 'qa_weight_only_'||gen_random_uuid()::text;
  site text := '물류창고';
  start_day date := date '2026-12-01';
  available record;
begin
  insert into public.transactions(id,date,type,product,lot,stock_location,weight,raw)
    select src||n,start_day+n,kind,'QA',src,site,kg,jsonb_build_object('stockRowId',src)||extra
    from (values
      (0,'입고',100,'{"boxCount":10}'::jsonb),
      (1,'출고',10,'{"boxCount":1}'),
      (2,'출고',12,'{"boxCount":null}'),
      (3,'출고',8,'{}'),
      (4,'출고',5,'{"boxCount":""}'),
      (5,'출고',5,'{"boxCount":0}'),
      (6,'출고',10,'{"boxCount":1}')
    ) v(n,kind,kg,extra);
  assert pda_private.balance(src,site)=50, 'Weight must include all shipments';
  assert pda_private.erp_raw_outbound_box_balance(src,site)=8, 'ERP outbound lost box count';
  assert pda_private.raw_warehouse_box_balance(src)=8, 'Warehouse lost box count';
  assert pda_private.raw_transfer_box_balance(src,site)=8, 'Raw transfer lost box count';
  assert pda_private.product_transfer_box_balance(src,site)=8, 'Product transfer lost box count';
  assert pda_private.erp_transfer_box_floor(src,site,start_day)=8, 'Dated transfer limit ignored a later shipment';
  select * into strict available from pda_private.erp_transfer_arrival_limits(src,site,start_day,'');
  assert available.kg=50 and available.boxes=8, 'Arrival limits do not match stock';

  -- Missing data on a receipt or production use should still make the
  -- balance unknown. A physical box count can re-establish it.
  update public.transactions set raw=raw-'boxCount' where id=src||'0';
  assert pda_private.erp_raw_outbound_box_balance(src,site) is null, 'Inferred boxes for an unknown receipt';
  assert pda_private.erp_transfer_box_floor(src,site,start_day+7) is null, 'Inferred a box floor for an unknown receipt';
  select * into strict available from pda_private.erp_transfer_arrival_limits(src,site,start_day,'');
  assert available.kg=50 and available.boxes is null, 'Inferred boxes for an unknown arrival';
  update public.transactions set raw=raw||'{"boxCount":10}'::jsonb where id=src||'0';
  insert into public.transactions(id,date,type,product,lot,stock_location,weight,raw)
    values(src||'7',start_day+7,'사용','QA',src,site,5,jsonb_build_object('stockRowId',src));
  assert pda_private.erp_raw_outbound_box_balance(src,site) is null, 'Changed unknown production use';
  insert into public.transactions(id,date,type,product,lot,stock_location,weight,raw)
    values(src||'8',start_day+8,'박스기준','QA',src,site,0,jsonb_build_object('stockRowId',src,'boxCountAfter',4));
  assert pda_private.erp_raw_outbound_box_balance(src,site)=4, 'Box reconciliation failed';
end;
$test$;
rollback;
