-- No real work order, receipt, PIN, barcode, or print history survives this test.
begin;
set local lock_timeout='3s';
set local statement_timeout='45s';
set local plpgsql.check_asserts=on;

create function pg_temp.reject_pork_snapshot(work_row jsonb,snap jsonb,expected text)
returns void language plpgsql as $$
begin
  perform label_print_private.validate_blend_label_snapshot(work_row,snap);
  assert false,'An invalid label was accepted';
exception when raise_exception then
  assert strpos(sqlerrm,expected)>0,sqlerrm;
end;
$$;

do $test$
declare
  fixture text:='qa_pork_'||left(replace(gen_random_uuid()::text,'-',''),16);
  pin text:=lpad(floor(random()*10000)::int::text,4,'0');
  trace_a text:='L12612000000001'; trace_b text:='L12612000000002'; trace_c text:='L12612000000003';
  stock_a jsonb:=jsonb_build_object('product','원료A','key',fixture||' A','stockRowId',fixture||'A','lot',trace_a);
  stock_b jsonb:=jsonb_build_object('product','원료B','key',fixture||' B','stockRowId',fixture||'B','lot',trace_b);
  stock_c jsonb:=jsonb_build_object('product','원료C','key',fixture||' C','stockRowId',fixture||'C','lot',trace_c);
  products jsonb:=jsonb_build_array(jsonb_build_object('id',fixture||'1','name','냉장지등심(작업)'),
    jsonb_build_object('id',fixture||'2','name','냉장돈안심(작업)'));
  work_row jsonb:=jsonb_build_object('id',fixture,'date','2026-12-14','mfgdate','2026-12-14','origin','국내산',
    'labelProductId',fixture||'1','product',products#>>'{0,name}','sourceStock',stock_a,'inputWeight',10,
    'sourceInputs',jsonb_build_array(jsonb_build_object('sourceStock',stock_a,'inputWeight',5),
                                     jsonb_build_object('sourceStock',stock_b,'inputWeight',5)),
    'outputLotSelectionVersion',1,'outputLots',jsonb_build_array(trace_a,trace_b),'defaultOutputLot',trace_a,'lot',trace_a,
    'porkSlaughterhouses',jsonb_build_object(trace_a,'확인A'));
  legacy jsonb:=jsonb_build_object('id',fixture||'legacy','sourceStock',stock_c,'inputWeight',3,'lot',trace_c);
  res jsonb; snap jsonb; activelog jsonb; i int;
begin
  assert not has_function_privilege('anon','public.dbmt_label_pork_trace(text,text,text)','execute');
  assert not has_function_privilege('authenticated','public.dbmt_record_label_pork_trace(text,text,text)','execute');
  assert has_function_privilege('service_role','public.dbmt_label_pork_trace(text,text,text)','execute');
  assert has_function_privilege('service_role','public.dbmt_record_label_pork_trace(text,text,text)','execute');
  perform pg_advisory_xact_lock(36100910);
  update public.app_config set value=extensions.crypt(pin,extensions.gen_salt('bf',4)) where key='label_print_pin_hash';
  update public.app_data set payload=payload||products where key='labelProducts';
  update public.app_data set payload=payload||jsonb_build_array(work_row,legacy) where key='workOrders';
  insert into public.transactions(id,date,type,product,lot,weight,raw) values
    (fixture||'A','2026-12-14','입고','원료A',trace_a,5,
      jsonb_build_object('stockRowId',fixture||'A','livestockSlaughterHouses','입고A')),
    (fixture||'B','2026-12-14','입고','원료B',trace_b,5,
      jsonb_build_object('stockRowId',fixture||'B','livestockSpecies','pig','livestockSlaughterHouses','입고B / 입고A / 입고B')),
    (fixture||'C','2026-12-14','입고','원료C',trace_b,3,
      jsonb_build_object('stockRowId',fixture||'C','livestockSlaughterHouses','다른 이력번호'));

  begin
    perform public.dbmt_label_pork_trace('invalid',fixture,trace_a);
    assert false,'An invalid PIN was accepted';
  exception when raise_exception then assert strpos(sqlerrm,'PIN')>0,sqlerrm; end;
  begin
    perform public.dbmt_label_pork_trace(pin,fixture,trace_c);
    assert false,'A trace from a different order was accepted';
  exception when raise_exception then assert strpos(sqlerrm,'출력 이력번호')>0,sqlerrm; end;
  assert public.dbmt_label_pork_trace(pin,fixture,' ｌ１２６-1200 0000001')='{"ok":true,"slaughterHouses":["확인A"]}';
  assert public.dbmt_label_pork_trace(pin,fixture,trace_b)->'slaughterHouses'='["입고B"]';
  assert public.dbmt_label_pork_trace(pin,fixture||'legacy',trace_c)->'slaughterHouses'='[]';
  assert public.dbmt_record_label_pork_trace(fixture||'legacy',trace_c,'조회C')->'slaughterHouses'='["조회C"]';
  assert public.dbmt_label_pork_trace(pin,fixture||'legacy',trace_c)->'slaughterHouses'='["조회C"]';
  perform label_print_private.validate_blend_label_snapshot(legacy,jsonb_build_object('product',products#>>'{1,name}',
    'lot',trace_c,'slaughterhouseLot',trace_c,'slaughterhouseName','조회C'));

  -- Domestic cattle labels use the selected LOT. The same imported
  -- product and other cuts keep their grade and cannot attach a house.
  declare
    cattle jsonb:='{"origin":"국내산","lot":"L02612140000001","porkSlaughterhouses":{"L02612140000001":"확인D"}}';
    cut text;
    label_data jsonb;
  begin
    foreach cut in array array['차돌박이(작업)','냉장우둔(작업)'] loop
      label_data:=jsonb_build_object('product',cut,'origin','국내산','lot',cattle->>'lot',
        'slaughterhouseLot',cattle->>'lot','slaughterhouseName','확인D');
      perform label_print_private.validate_blend_label_snapshot(cattle,label_data);
      perform pg_temp.reject_pork_snapshot(cattle,label_data-'slaughterhouseName','도축장명');
      perform pg_temp.reject_pork_snapshot(cattle,label_data||'{"slaughterhouseName":"확인A"}'::jsonb,'도축장명');
      perform pg_temp.reject_pork_snapshot(cattle,label_data||'{"origin":"미국산"}'::jsonb,'원산지');
      perform label_print_private.validate_blend_label_snapshot('{"origin":"미국산"}',jsonb_build_object('product',cut,'origin','미국산'));
    end loop;
    perform pg_temp.reject_pork_snapshot(cattle,label_data||'{"product":"차돌양지(작업)"}'::jsonb,'적용할 수 없습니다');
    perform pg_temp.reject_pork_snapshot(cattle,label_data||'{"product":"우둔(작업)"}'::jsonb,'적용할 수 없습니다');
  end;

  -- Exercise both real print ledgers for both products and two separate LOTs.
  for i in 0..1 loop
    snap:=public.dbmt_label_selected_product_order(work_row,products->i)-'porkSlaughterhouses'
      ||jsonb_build_object('weight',2,'lot',work_row->'outputLots'->i,'slaughterhouseLot',work_row->'outputLots'->i,
        'slaughterhouseName',case when i=0 then '확인A' else '입고B' end);
    activelog:=jsonb_build_object('id',fixture||i,'code','DB9912010101-'||upper(left(md5(fixture||i),6)),
      'workOrderId',fixture,'product',snap->>'product','lot',snap->>'lot','inputWeight',10,'labelWeight',2,
      'status','active','printedAt',now(),'reprintCount',0,'workOrderSnapshot',snap);
    res:=public.dbmt_label_print_save_logs_delta(pin,jsonb_build_array(activelog),fixture,
      label_print_private.outer_order_revision(fixture));
    assert res->'changedLogs'=jsonb_build_array(activelog);
    perform public.dbmt_label_save_inner_prints(pin,jsonb_build_array(activelog||jsonb_build_object('id',fixture||'inner'||i,
      'code','IN9912010101-'||upper(left(md5(fixture||i),6)),'packageKind','inner')));
  end loop;
  perform pg_temp.reject_pork_snapshot(work_row,snap,'출력 이력번호');
  work_row:=work_row||jsonb_build_object('lot',trace_b);
  perform pg_temp.reject_pork_snapshot(work_row,snap-'slaughterhouseName','도축장명');
  perform pg_temp.reject_pork_snapshot(work_row,snap||'{"slaughterhouseName":"확인A"}','도축장명');
  perform pg_temp.reject_pork_snapshot(work_row,snap||'{"product":"냉장돈등심(작업)"}','이 품목');
  perform label_print_private.validate_blend_label_snapshot(work_row,'{"product":"냉장돈등심(작업)"}');
  perform label_print_private.validate_blend_label_snapshot(snap,snap||'{"product":"우민찌(지방15%)"}');
  perform pg_temp.reject_pork_snapshot(snap,snap||'{"product":"우민찌(지방15%)","slaughterhouseName":"다른곳"}','한우지방');

  -- Both new ledgers above used the first name, even though A sorts before B.
  assert (select raw->>'livestockSlaughterHouses' from public.transactions where id=fixture||'B')='입고B / 입고A / 입고B';
  perform pg_temp.reject_pork_snapshot(work_row,snap||'{"slaughterhouseName":"입고A"}','도축장명');
  perform label_print_private.validate_blend_label_snapshot(
    work_row||jsonb_build_object('porkSlaughterhouses',jsonb_build_object(trace_b,'입고A')),
    snap||'{"slaughterhouseName":"입고A"}');
  update public.transactions set raw=raw||'{"livestockSlaughterHouses":"입고D / 입고B"}' where id=fixture||'B';
  assert public.dbmt_label_pork_trace(pin,fixture,trace_b)->'slaughterHouses'='["입고D"]';
  perform pg_temp.reject_pork_snapshot(work_row,snap,'도축장명');
  activelog:=activelog||'{"reprintCount":1}';
  res:=public.dbmt_label_print_save_logs_delta(pin,jsonb_build_array(activelog),fixture,
    label_print_private.outer_order_revision(fixture));
  assert res#>'{changedLogs,0,workOrderSnapshot}'=snap,'The reprint lost its original slaughterhouse';
end;
$test$;
rollback;
