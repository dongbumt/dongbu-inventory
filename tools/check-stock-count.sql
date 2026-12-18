-- Run in a disposable database with the ERP schema and migrations loaded.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare
  source text:='qa_count_'||replace(gen_random_uuid()::text,'-','');
  qa_role uuid:=gen_random_uuid();
  actor uuid:=gen_random_uuid();
  token text:=source||gen_random_uuid()::text;
  today date:=(now() at time zone 'Asia/Seoul')::date;
  row_data jsonb:=jsonb_build_object('id',source||'_weight','date',today,'stockRowId',source,
    'product',source,'lot',source,'stockLocation','가공장','stockArrivalDate',today-1,
    'price',4000,'stockBefore',100,'stockActual',80);
  revision text;
  saved jsonb;
  baseline jsonb;
begin
  insert into public.erp_roles(id,code,name) values(qa_role,source,'재고정리 검사');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,source,'QA','unused',qa_role);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    values(qa_role,'transactions',false,false,false),(qa_role,'stock',true,false,true);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '10 minutes');
  insert into public.transactions(id,date,type,product,lot,stock_location,weight,price,raw)
    values(source,today-1,'입고',source,source,'가공장',100,4000,
      jsonb_build_object('id',source,'date',today-1,'type','입고','product',source,'lot',source,
        'stockRowId',source,'weight',100,'price',4000,'boxCount',0,'stockLocation','가공장'));
  revision:=pda_private.erp_inventory_revision();
  assert revision is not null;
  assert public.dbmt_erp_save_stock_count_checked('invalid',row_data,revision,8,'')->>'code'='session_expired';
  assert public.dbmt_erp_save_stock_count_checked(token,row_data,'stale',8,'')->>'code'='inventory_changed';
  -- No transaction access. A rejected second writer must roll back the adjustment.
  saved:=public.dbmt_erp_save_stock_count_checked(token,row_data,revision,8,'');
  assert saved->>'code'='permission_denied',saved::text;
  assert not exists(select 1 from public.transactions where id=row_data->>'id');
  assert not exists(select 1 from public.change_logs where entity_id=row_data->>'id');
  update public.erp_role_permissions set can_view=true where role_id=qa_role and menu_code='transactions';
  begin
    saved:=public.dbmt_erp_save_stock_count_checked(token,row_data,revision,8,'');
    assert saved->>'code'='permission_denied',saved::text;
  exception when raise_exception then
    assert sqlerrm like '%권한%',sqlerrm;
  end;
  assert not exists(select 1 from public.transactions where id=row_data->>'id');
  update public.erp_role_permissions set can_create=true where role_id=qa_role and menu_code='transactions';
  execute 'set local role anon';
  saved:=public.dbmt_erp_save_stock_count_checked(token,row_data,revision,8,'8박스');
  reset role;
  assert saved->>'ok'='true',saved::text;
  baseline:=saved->'boxTransaction';
  assert baseline->>'stockRowId'=source and baseline->>'stockArrivalDate'=(today-1)::text;
  assert baseline->>'type'='박스기준' and baseline->>'date'=today::text and not (baseline ? '_isStockAdjust');
  assert (select weight=-20 and type='재고조정' from public.transactions where id=row_data->>'id');
  assert (select weight=0 and type='박스기준' and raw->>'boxCountAfter'='8' and raw->>'stockArrivalDate'=(today-1)::text
    from public.transactions where id=baseline->>'id');
  assert pda_private.product_transfer_box_balance(source,'가공장')=8;
  -- Subsequent weight-only changes must not clear an established count.
  saved:=public.dbmt_erp_save_stock_adjust_checked(token,
    row_data||jsonb_build_object('id',source||'_weight2','stockBefore',80,'stockActual',78),revision);
  assert saved->>'ok'='true',saved::text;
  assert pda_private.product_transfer_box_balance(source,'가공장')=8;
  set constraints dbmt_inventory_changed immediate;
  assert public.dbmt_erp_save_stock_count_checked(token,row_data,revision,8,'')->>'code'='inventory_changed';
  assert (select count(*) from public.transactions where raw->>'stockRowId'=source and type='박스기준')=1;
end;
$test$;
rollback;
