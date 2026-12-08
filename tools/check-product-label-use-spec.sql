-- Synthetic fixtures for a disposable database; all test rows roll back.
begin;
set local lock_timeout='3s';
set local statement_timeout='35s';
set local plpgsql.check_asserts=on;

do $test$
declare
  tag text := 'qa_spec_'||replace(gen_random_uuid()::text,'-','');
  token text := gen_random_uuid()::text;
  pin text := lpad(floor(random()*10000)::int::text,4,'0');
  role_id uuid := gen_random_uuid();
  user_id uuid := gen_random_uuid();
  primary_product jsonb := jsonb_build_object('id',tag,'name',tag,'kind','제품','meattype','가금류');
  alternate jsonb := primary_product||jsonb_build_object('id',tag||'b','name',tag||'b','useSpec','탕수육용');
  order_row jsonb := jsonb_build_object('id',tag,'date','2026-12-09','mfgdate','2026-12-09',
    'product',tag,'labelProductId',tag,'origin','국내산','lot',tag,'inputWeight',15,
    'sourceStock',jsonb_build_object('product','QA 원료','lot',tag,'origin','국내산'));
  log_row jsonb;
  historical jsonb;
  expected text := '제육볶음용 · 3 mm 슬라이스';
  invalid jsonb;
  response jsonb;
  snap jsonb;
  saved jsonb;
  selections jsonb;
  alt_id text := alternate->>'id';
begin
  insert into public.erp_roles(id,code,name) values(role_id,tag,tag);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    values(role_id,'label_products',true,true,true),(role_id,'workorders',true,true,true);
  insert into public.erp_users(id,role_id,login_id,display_name,password_hash) values(user_id,role_id,tag,tag,'unused');
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),user_id,now()+interval '1 hour');
  update public.app_config set value=extensions.crypt(pin,extensions.gen_salt('bf',4)) where key='label_print_pin_hash';
  update public.app_data set payload=payload||jsonb_build_array(order_row) where key='workOrders';

  primary_product := public.dbmt_erp_save_label_product(token,primary_product)->'product';
  assert primary_product->>'useSpec'='', 'New master defaults to blank';
  alternate := public.dbmt_erp_save_label_product(token,alternate)->'product';
  log_row := jsonb_build_object('id',tag||'1','workOrderId',tag,'code','DB9912091111-'||upper(left(md5(tag||'1'),6)),
    'product',tag,'lot',tag,'inputWeight',15,'labelWeight',1,'status','active','reprintCount',0,
    'printedAt',now(),'workOrderSnapshot',order_row||'{"weight":1}'::jsonb);
  historical := log_row;
  response := label_print_private.save_log_batch(pin,jsonb_build_array(log_row),tag);
  assert response->'changedLogs'=jsonb_build_array(historical),'Historical snapshot gains no fields';
  primary_product := public.dbmt_erp_save_label_product(token,primary_product || jsonb_build_object('useSpec',E' \t'||expected||E'\n '))->'product';
  assert primary_product->>'useSpec'=expected,'Save trims spec';
  response := public.dbmt_erp_save_label_product(token,primary_product-'useSpec');
  assert response#>>'{product,useSpec}'=expected,'Legacy master edits must preserve spec';
  assert exists(select 1 from public.app_data, lateral jsonb_array_elements(payload) p where key='labelProducts'
    and p->>'id'=tag and p->>'useSpec'=expected),'Saved master reloads with spec';
  foreach invalid in array array['null'::jsonb,'42'::jsonb,'{}'::jsonb,to_jsonb(repeat('가',41))] loop
    begin
      perform public.dbmt_erp_save_label_product(token,primary_product||jsonb_build_object('useSpec',invalid));
      assert false,'Invalid spec accepted';
    exception when raise_exception then assert strpos(sqlerrm,'용도및스펙')>0,sqlerrm; end;
  end loop;

  historical := historical||'{"reprintCount":1}'::jsonb;
  response := label_print_private.save_log_batch(pin,jsonb_build_array(historical),tag);
  assert response#>'{changedLogs,0,workOrderSnapshot}'=historical->'workOrderSnapshot',
    'Historical reprint must retain the snapshot without a spec';
  log_row := log_row||jsonb_build_object('id',tag||'2','code','DB9912091111-'||upper(left(md5(tag||'2'),6)));
  begin
    perform label_print_private.save_log_batch(pin,jsonb_build_array(log_row),tag);
    assert false,'Stale new label accepted after updating master';
  exception when raise_exception then assert strpos(sqlerrm,'용도및스펙')>0,sqlerrm; end;
  log_row := jsonb_set(log_row,'{workOrderSnapshot,useSpec}',to_jsonb(expected));
  response := label_print_private.save_log_batch(pin,jsonb_build_array(log_row),tag);
  assert response->'changedLogs'=jsonb_build_array(log_row),'Original work order uses newly registered spec by product ID';
  snap := public.dbmt_label_selected_product_order(order_row,alternate)||'{"weight":1}'::jsonb;
  assert snap->>'useSpec'='탕수육용','Switched product uses its own spec';
  log_row := log_row||jsonb_build_object('id',tag||'3','code','DB9912091111-'||upper(left(md5(tag||'3'),6)),
    'product',alternate->>'name','workOrderSnapshot',snap);
  response := label_print_private.save_log_batch(pin,jsonb_build_array(log_row),tag);
  assert response->'changedLogs'=jsonb_build_array(log_row),'Alternate spec persisted';
  response := public.dbmt_erp_save_label_product(token,alternate||jsonb_build_object('useSpec',repeat(U&'\+01F4E6',40)));
  assert char_length(response#>>'{product,useSpec}')=40,'Accept 40 Unicode characters';
  response := public.dbmt_erp_save_label_product(token,alternate||'{"useSpec":""}'::jsonb);
  assert response#>>'{product,useSpec}'='','Explicit clear';
  log_row := log_row||'{"reprintCount":1}'::jsonb;
  response := label_print_private.save_log_batch(pin,jsonb_build_array(log_row),tag);
  assert response#>>'{changedLogs,0,workOrderSnapshot,useSpec}'='탕수육용','Reprint must retain original registered value';

  primary_product:=public.dbmt_erp_save_label_product(token,(primary_product-'useSpec') ||
    '{"useSpecs":[" 기본 "," 3 mm ","3 mm","","5 mm"]}') -> 'product';
  assert primary_product->'useSpecs'='["기본","3 mm","5 mm"]' and primary_product->>'useSpec'='기본';
  response:=public.dbmt_erp_save_label_product(token,primary_product||'{"useSpec":"새 기본"}');
  assert response#>'{product,useSpecs}'='["새 기본","3 mm","5 mm"]','Single-field editor retains other specs';
  response:=public.dbmt_erp_save_label_product(token,primary_product||'{"useSpec":""}');
  assert response#>'{product,useSpecs}'='["3 mm","5 mm"]' and response#>>'{product,useSpec}'='3 mm',
    'Clearing the first using a stale loaded record retains remaining variants';
  foreach invalid in array array['null'::jsonb,'{}'::jsonb,'[1]'::jsonb,'[null]'::jsonb,jsonb_build_array(repeat('가',41))] loop
    begin
      perform public.dbmt_erp_save_label_product(token,(primary_product-'useSpec')||jsonb_build_object('useSpecs',invalid));
      assert false,'Invalid choice list accepted';
    exception when raise_exception then assert strpos(sqlerrm,'용도및스펙')>0,sqlerrm; end;
  end loop;
  alternate:=public.dbmt_erp_save_label_product(token,(alternate-'useSpec')||'{"useSpecs":["기본B","큐브B"]}')->'product';
  selections:=jsonb_build_object(tag,'5 mm',alt_id,'큐브B');
  order_row:=order_row||jsonb_build_object('outputProductIds',jsonb_build_array(tag,alt_id),'useSpecByProduct',selections);
  select o into saved from public.app_data, lateral jsonb_array_elements(payload) o where key='workOrders' and o->>'id'=tag;
  response:=public.dbmt_erp_write_work_order(token,order_row,md5(saved::text),false);
  assert response->>'ok'='true';
  select o into saved from public.app_data, lateral jsonb_array_elements(payload) o where key='workOrders' and o->>'id'=tag;
  assert saved->'useSpecByProduct'=selections and saved->>'useSpec'='5 mm';
  assert label_print_private.output_use_spec(saved,primary_product)='5 mm';
  foreach invalid in array array[jsonb_build_object(tag,'큐브B'),jsonb_build_object(tag||'other','5 mm'),
    jsonb_build_object(alt_id,null),'[]'::jsonb] loop
    begin
      perform public.dbmt_erp_write_work_order(token,jsonb_set(saved,'{useSpecByProduct}',invalid),md5(saved::text),false);
      assert false,'Foreign or malformed selection accepted';
    exception when raise_exception then assert strpos(sqlerrm,'용도및스펙')>0,sqlerrm; end;
  end loop;
  perform public.dbmt_erp_save_label_product(token,(alternate-'useSpec')||'{"useSpecs":["새 기본B"]}');
  response:=public.dbmt_erp_write_work_order(token,(saved-'useSpecByProduct')||'{"title":"QA 수정"}',md5(saved::text),false);
  assert response->>'ok'='true';
  select o into saved from public.app_data, lateral jsonb_array_elements(payload) o where key='workOrders' and o->>'id'=tag;
  assert saved->'useSpecByProduct'=selections,'Old editor retains the historical selection after catalog edits';
  snap:=public.dbmt_label_selected_product_order(saved,alternate)||'{"weight":1}';
  assert snap->>'useSpec'='큐브B';
  log_row:=log_row||jsonb_build_object('id',tag||'4','code','DB9912091111-'||upper(left(md5(tag||'4'),6)),
    'reprintCount',0,'workOrderSnapshot',snap);
  response:=label_print_private.save_log_batch(pin,jsonb_build_array(log_row),tag);
  assert response->'changedLogs'=jsonb_build_array(log_row),'Print accepts frozen alternate spec';
  response:=public.dbmt_erp_write_work_order(token,jsonb_set(saved,array['useSpecByProduct',alt_id],'""'),md5(saved::text),false);
  assert response->>'ok'='true';
  select o into saved from public.app_data, lateral jsonb_array_elements(payload) o where key='workOrders' and o->>'id'=tag;
  assert public.dbmt_label_selected_product_order(saved,alternate)->>'useSpec'='';
  log_row:=log_row||'{"reprintCount":1}';
  response:=label_print_private.save_log_batch(pin,jsonb_build_array(log_row),tag);
  assert response#>'{changedLogs,0,workOrderSnapshot}'=log_row->'workOrderSnapshot'
    and response#>>'{changedLogs,0,reprintCount}'='1','Reprint retains selected spec after explicit omission';
  log_row:=log_row||jsonb_build_object('id',tag||'5','code','DB9912091111-'||upper(left(md5(tag||'5'),6)),'reprintCount',0);
  begin
    perform label_print_private.save_log_batch(pin,jsonb_build_array(log_row),tag);
    assert false,'Stale label accepted for new print';
  exception when raise_exception then assert strpos(sqlerrm,'용도및스펙')>0,sqlerrm; end;
  log_row:=jsonb_set(log_row,'{workOrderSnapshot,useSpec}','""');
  response:=label_print_private.save_log_batch(pin,jsonb_build_array(log_row),tag);
  assert response->'changedLogs'=jsonb_build_array(log_row),'Print permits explicitly omitted variant';
  response:=public.dbmt_label_set_output_product(pin,tag,alt_id,false);
  assert response->'useSpecByProduct'=jsonb_build_object(tag,'5 mm'),'Removing a candidate clears its selection';
  response:=public.dbmt_label_set_output_product(pin,tag,alt_id,true);
  assert not(response->'useSpecByProduct' ? alt_id),'Re-adding a candidate starts with its current default';
end;
$test$;
rollback;
