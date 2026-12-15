-- Isolated PostgreSQL fixture after applying the ERP migrations. Always roll back.
begin;
set local plpgsql.check_asserts=on;
do $$
declare
  actor uuid:=gen_random_uuid();
  role_id uuid:=gen_random_uuid();
  token text:='qa_inv_'||replace(gen_random_uuid()::text,'-','');
begin
  assert not has_table_privilege('anon','pda_private.inventory_revision','select');
  assert not has_function_privilege('authenticated','pda_private.erp_inventory_revision()','execute');
  perform set_config('qa.inventory_token',token,true);
  perform set_config('qa.inventory_role',role_id::text,true);
  perform set_config('qa.inventory_start',pda_private.erp_inventory_revision(),true);
  insert into public.erp_roles(id,code,name) values(role_id,token,'Inventory refresh QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,left(token,28),'Inventory refresh QA','unused',role_id);
  insert into public.erp_role_permissions(role_id,menu_code,can_view)
    select role_id,m,true from unnest(array['stock','transactions','production','workorders']) as menus(m);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '2 hours');
end;
$$;

set local role anon;
do $$
declare
  token text:=current_setting('qa.inventory_token');
  rev text:=current_setting('qa.inventory_start');
  v jsonb;
  expected jsonb;
  menu text;
begin
  foreach menu in array array['stock','transactions','production','workorders'] loop
    v:=public.dbmt_erp_check_inventory(token,menu,null)::jsonb;
    expected:=public.dbmt_erp_get_inventory_snapshot(token,case when menu='workorders' then 'stock' else menu end);
    assert v->>'revision'=rev and v->>'unchanged'='false' and v->>'ok'='true';
    assert v->'transactions'=expected->'transactions' and v->'prod'=expected->'prod';
    v:=public.dbmt_erp_check_inventory(token,menu,rev)::jsonb;
    assert v->>'unchanged'='true' and v->'transactions'='null'::jsonb and v->'prod'='null'::jsonb;
  end loop;
  begin
    perform public.dbmt_erp_check_inventory('expired','stock',rev);
    assert false,'expired session';
  exception when raise_exception then null; end;
  begin
    perform public.dbmt_erp_check_inventory(token,'other',rev);
    assert false,'unknown menu';
  exception when raise_exception then null; end;
end;
$$;
reset role;

savepoint restricted;
update public.erp_role_permissions set can_view=false where role_id=current_setting('qa.inventory_role')::uuid
  and menu_code in ('stock','transactions');
set local role authenticated;
do $$
declare token text:=current_setting('qa.inventory_token'); v jsonb; menu text;
begin
  v:=public.dbmt_erp_check_inventory(token,'production',null)::jsonb;
  assert v->'transactions'='null'::jsonb and jsonb_typeof(v->'prod')='array';
  foreach menu in array array['stock','transactions','workorders'] loop
    begin
      perform public.dbmt_erp_check_inventory(token,menu,current_setting('qa.inventory_start'));
      assert false,'restricted menu';
    exception when raise_exception then null; end;
  end loop;
end;
$$;
rollback to restricted;
update public.erp_role_permissions set can_view=false where role_id=current_setting('qa.inventory_role')::uuid
  and menu_code='production';
set local role anon;
do $$
declare v jsonb;
begin
  v:=public.dbmt_erp_check_inventory(current_setting('qa.inventory_token'),'stock',null)::jsonb;
  assert v->'prod'='null'::jsonb and jsonb_typeof(v->'transactions')='array';
end;
$$;
rollback to restricted;
do $$
begin
  assert (select expires_at=now()+interval '2 hours' from public.erp_user_sessions
    where token_hash=encode(extensions.digest(current_setting('qa.inventory_token'),'sha256'),'hex'));
  assert pda_private.erp_inventory_revision()=current_setting('qa.inventory_start');
end;
$$;

savepoint inbound;
insert into public.transactions(id,date,type,product,weight,raw)
  select current_setting('qa.inventory_token')||n,'2026-01-01','입고','QA',20,
    jsonb_build_object('id','not-canonical','weight',20) from generate_series(1,3) n;
update public.transactions set deleted_at=now() where id=current_setting('qa.inventory_token')||'2';
delete from public.transactions where id=current_setting('qa.inventory_token')||'3';
set constraints dbmt_inventory_changed immediate;
do $$
declare token text:=current_setting('qa.inventory_token'); rev text:=current_setting('qa.inventory_start'); v jsonb;
begin
  v:=public.dbmt_erp_check_inventory(token,'stock',rev)::jsonb;
  assert v->>'unchanged'='false' and (v->>'revision')::bigint=rev::bigint+1;
  assert exists(select from jsonb_array_elements(v->'transactions') t where t->>'id'=token||'1');
  assert not exists(select from jsonb_array_elements(v->'transactions') t where t->>'id' in (token||'2',token||'3'));
end;
$$;
rollback to inbound;
do $$
begin
  assert pda_private.erp_inventory_revision()=current_setting('qa.inventory_start');
end;
$$;
insert into public.production_entries(id,work_date,raw)
  values(current_setting('qa.inventory_token'),'2026-01-01','{"outputs":[],"inputs":[]}');
set constraints dbmt_inventory_changed immediate;
do $$
declare token text:=current_setting('qa.inventory_token'); rev text:=current_setting('qa.inventory_start'); v jsonb;
begin
  v:=public.dbmt_erp_check_inventory(token,'production',rev)::jsonb;
  assert (v->>'revision')::bigint=rev::bigint+1;
  assert exists(select from jsonb_array_elements(v->'prod') p where p->>'id'=token);
end;
$$;
rollback;
