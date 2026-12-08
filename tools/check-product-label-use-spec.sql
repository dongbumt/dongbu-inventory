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
begin
  insert into public.erp_roles(id,code,name) values(role_id,tag,tag);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    values(role_id,'label_products',true,true,true);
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
end;
$test$;
rollback;
