-- Synthetic records and test PIN exist only inside this rollback-only transaction.
begin;
set local lock_timeout='3s';
set local statement_timeout='45s';
set local plpgsql.check_asserts=on;

create function pg_temp.order_row(order_id text)
returns jsonb language sql stable as $$
  select o from public.app_data a cross join lateral jsonb_array_elements(a.payload) o
    where a.key='workOrders' and o->>'id'=order_id;
$$;
create function pg_temp.reject_pick(pin text,order_id text,product_id text,enabled boolean,expected text)
returns void language plpgsql as $$
begin
  perform public.dbmt_label_set_output_product(pin,order_id,product_id,enabled);
  assert false,'Unexpectedly allowed a protected candidate change';
exception when raise_exception then
  assert strpos(sqlerrm,expected)>0,sqlerrm;
end;
$$;

do $test$
declare
  fixture text := 'qa_out_'||left(replace(gen_random_uuid()::text,'-',''),16);
  a text := fixture||'A'; b text := fixture||'B'; c text := fixture||'C'; inactive text := fixture||'off';
  pin text := lpad(floor(random()*10000)::int::text,4,'0');
  token text := replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  role_id uuid := gen_random_uuid(); user_id uuid := gen_random_uuid();
  stock jsonb := jsonb_build_object('product',fixture||' raw','key',fixture||' stock','origin','국내산','lot',fixture,
    'stockLocation','가공장','price',4500,'stock',10);
  original jsonb := jsonb_build_object('id',fixture,'labelProductId',a,'product',fixture||' A','date','2026-12-07',
    'sourceStock',stock,'inputWeight',10,'origin','국내산','mfgdate','2026-12-07','lot',fixture);
  products jsonb := jsonb_build_array(jsonb_build_object('id',a,'name',fixture||' A','packunit','1KG'),
    jsonb_build_object('id',b,'name',fixture||' B','packunit','2KG'),
    jsonb_build_object('id',c,'name',fixture||' C'),jsonb_build_object('id',inactive,'name','미사용','isActive',false));
  res jsonb; saved jsonb; first_snapshot jsonb; activelog jsonb; outer_ids jsonb := '[]';
  production_id text; entry jsonb; number integer;
begin
  assert has_function_privilege('anon','public.dbmt_label_set_output_product(text,text,text,boolean)','execute');
  assert not has_function_privilege('anon','label_print_private.prepare_output_products(jsonb,jsonb)','execute');
  perform pg_advisory_xact_lock(36100910);
  update public.app_config set value=extensions.crypt(pin,extensions.gen_salt('bf',4)) where key='label_print_pin_hash';
  insert into public.erp_roles(id,code,name) values(role_id,fixture,fixture);
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(user_id,fixture,fixture,'unused',role_id);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    values(role_id,'workorders',true,true,true);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),user_id,now()+interval '1 hour');
  update public.app_data set payload=payload||products where key='labelProducts';
  update public.app_data set payload=payload||jsonb_build_array(original) where key='workOrders';
  perform pg_temp.reject_pick('invalid',fixture,b,true,'PIN');
  perform pg_temp.reject_pick(pin,fixture||'missing',b,true,'작업지시를 찾을');
  perform pg_temp.reject_pick(pin,fixture,a,false,'기본 생산품목');
  perform pg_temp.reject_pick(pin,fixture,inactive,true,'사용 중인');
  perform pg_temp.reject_pick(pin,fixture,fixture||'unknown',true,'사용 중인');
  perform public.dbmt_label_set_output_product(pin,fixture,c,false);
  assert pg_temp.order_row(fixture)=original,'Legacy order was rewritten for a no-op';
  res := public.dbmt_label_set_output_product(pin,fixture,b,true);
  assert res=jsonb_build_object('ok',true,'outputProductIds',jsonb_build_array(a,b));
  saved:=pg_temp.order_row(fixture);
  assert saved-array['outputProductIds','updatedAt']=original;
  assert public.dbmt_label_set_output_product(pin,fixture,b,true)=res and pg_temp.order_row(fixture)=saved;
  res:=public.dbmt_erp_write_work_order(token,original||'{"title":"old"}',md5(original::text),false);
  assert res->>'conflict'='true','A stale office save discarded the kiosk change';
  res:=public.dbmt_erp_write_work_order(token,original||'{"title":"new"}',md5(saved::text),false);
  assert res->>'ok'='true' and pg_temp.order_row(fixture)->'outputProductIds'=jsonb_build_array(a,b),
    'An older office client must retain configured candidates';
  saved:=pg_temp.order_row(fixture);
  res:=public.dbmt_erp_write_work_order(token,saved||jsonb_build_object('outputProductIds',jsonb_build_array(b,a,c,b)),md5(saved::text),false);
  assert res->>'ok'='true' and pg_temp.order_row(fixture)->'outputProductIds'=jsonb_build_array(a,b,c);
  res:=public.dbmt_label_print_get_data(pin,fixture);
  assert (select e->'outputProductIds' from jsonb_array_elements(res#>'{appData,workOrders}') e where e->>'id'=fixture)=jsonb_build_array(a,b,c);

  for number in 0..1 loop
    first_snapshot:=public.dbmt_label_selected_product_order(pg_temp.order_row(fixture),products->number)
      - 'outputProductIds' || jsonb_build_object('weight',2+number);
    activelog:=jsonb_build_object('id',fixture||number,'code','DB9912010101-'||upper(left(md5(fixture||number),6)),
      'workOrderId',fixture,'product',first_snapshot->>'product','lot',fixture,'inputWeight',10,'labelWeight',2+number,
      'status','active','printedAt',now(),'reprintCount',0,'workOrderSnapshot',first_snapshot);
    res:=public.dbmt_label_print_save_logs_delta(pin,jsonb_build_array(activelog),fixture,
      label_print_private.outer_order_revision(fixture));
    assert res->'changedLogs'=jsonb_build_array(activelog);
    outer_ids:=outer_ids||jsonb_build_array(activelog->>'id');
  end loop;
  perform public.dbmt_label_save_inner_prints(pin,jsonb_build_array(activelog||jsonb_build_object('id',fixture||'inner',
    'code','IN9912010101-'||upper(left(md5(fixture),6)),'packageKind','inner')));
  res:=public.dbmt_label_set_output_product(pin,fixture,b,false);
  assert res->'outputProductIds'=jsonb_build_array(a,c);
  activelog:=activelog||'{"reprintCount":1}';
  res:=public.dbmt_label_print_save_logs_delta(pin,jsonb_build_array(activelog),fixture,label_print_private.outer_order_revision(fixture));
  assert res#>'{changedLogs,0,workOrderSnapshot}'=first_snapshot,'Removing a candidate changed its reprint';

  res:=public.dbmt_label_complete_production(pin,fixture,outer_ids);
  production_id:=res->>'productionId';
  select raw into strict entry from public.production_entries where id=production_id;
  assert jsonb_array_length(entry->'outputs')=2;
  assert entry->'outputs' @> jsonb_build_array(jsonb_build_object('productId',a,'qty',2,'boxCount',1),
    jsonb_build_object('productId',b,'qty',3,'boxCount',1)), 'Each printed product and only outer labels belong in outputs';
  perform pg_temp.reject_pick(pin,fixture,b,true,'생산완료');
  res:=public.dbmt_label_cancel_production(pin,fixture,production_id);
  assert res->>'ok'='true';
  res:=public.dbmt_label_set_output_product(pin,fixture,b,true);
  assert res->'outputProductIds'=jsonb_build_array(a,c,b),'A reopened order can configure its output products';
end;
$test$;
rollback;
