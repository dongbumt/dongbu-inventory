-- Run as postgres. All fixtures, their deferred writes and the revision roll back.
begin;
set local lock_timeout='2s';
set local statement_timeout='15s';
set local plpgsql.check_asserts=on;
do $$
declare
  actor uuid:=gen_random_uuid();
  role_id uuid:=gen_random_uuid();
  token text:='qa_inv_'||replace(gen_random_uuid()::text,'-','');
begin
  assert not has_table_privilege('anon','pda_private.inventory_changes','select');
  assert not has_table_privilege('authenticated','pda_private.inventory_changes','select');
  perform set_config('qa.inventory_token',token,true);
  perform set_config('qa.inventory_role',role_id::text,true);
  perform set_config('qa.before',pda_private.erp_inventory_revision(),true);
  insert into public.erp_roles(id,code,name) values(role_id,token,'Inventory delta QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,left(token,28),'Inventory delta QA','unused',role_id);
  insert into public.erp_role_permissions(role_id,menu_code,can_view)
    select role_id,m,true from unnest(array['stock','transactions','production','workorders']) as menus(m);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '2 hours');
end;
$$;
set local role anon;
do $$
declare
  tok text:=current_setting('qa.inventory_token');
  rev text:=current_setting('qa.before');
  v json;
begin
  v:=public.dbmt_erp_get_all(tok,true);
  assert v->>'inventoryRevision'=rev and (v->>'productCatalogRevision') is not null;
  assert json_typeof(v->'transactions')='array' and json_typeof(v->'prod')='array';
  assert (public.dbmt_erp_check_inventory_changes(tok,'stock',rev)->>'unchanged')='true';
  begin
    perform public.dbmt_erp_check_inventory_changes('expired','stock',rev);
    raise exception 'expired session accepted';
  exception when raise_exception then
    if SQLERRM='expired session accepted' then raise; end if;
  end;
  v:=public.dbmt_erp_check_inventory_changes(tok,'transactions','invalid');
  assert v->>'revision'=rev and json_typeof(v->'transactions')='array' and v->>'delta' is null;
end;
$$;
reset role;

insert into public.transactions(id,date,type,product,weight,raw)
  select current_setting('qa.inventory_token')||n,'2026-01-01','입고','QA',20,
    jsonb_build_object('id','not-canonical','weight',20) from generate_series(1,3) n;
update public.transactions set deleted_at=now() where id=current_setting('qa.inventory_token')||'2';
delete from public.transactions where id=current_setting('qa.inventory_token')||'3';
update public.transactions set raw=raw||'{"weight":11}',weight=11 where id=current_setting('qa.inventory_token')||'1';
insert into public.production_entries(id,work_date,raw)
  values(current_setting('qa.inventory_token'),'2026-01-01','{"outputs":[],"inputs":[]}');
set constraints dbmt_inventory_changed immediate;
set local role anon;
do $$
declare tok text:=current_setting('qa.inventory_token'); rev text:=current_setting('qa.before'); v jsonb;
begin
  v:=public.dbmt_erp_check_inventory_changes(tok,'workorders',rev)::jsonb;
  assert v->>'delta'='true' and v->>'baseRevision'=rev and (v->>'revision')::bigint=rev::bigint+1;
  assert jsonb_array_length(v->'transactions')=1 and v->'transactions'->0->>'id'=tok||'1';
  assert v->'transactions'->0->>'weight'='11' and jsonb_array_length(v->'transactionIds')=3;
  assert v->'transactionIds' @> jsonb_build_array(tok||'2',tok||'3');
  assert v->'prod'->0->>'id'=tok and v->'productionIds'=jsonb_build_array(tok);
  assert jsonb_typeof(v->'transactionPositions'->(tok||'1'))='number';
  assert jsonb_typeof(v->'productionPositions'->tok)='number';
  assert public.dbmt_erp_check_inventory_changes(tok,'stock',v->>'revision')->>'unchanged'='true';
  assert public.dbmt_erp_save_transactions_checked(tok,'[]','[]',rev)->>'code'='inventory_changed';
end;
$$;
reset role;
update public.erp_role_permissions set can_view=false where role_id=current_setting('qa.inventory_role')::uuid
  and menu_code in ('stock','transactions');
set local role anon;
do $$
declare v jsonb;
begin
  v:=public.dbmt_erp_check_inventory_changes(current_setting('qa.inventory_token'),'production',current_setting('qa.before'))::jsonb;
  assert v->'transactionIds'='null'::jsonb and v->'transactions'='null'::jsonb and v->'transactionRegistrationTimes'='null'::jsonb;
  assert jsonb_array_length(v->'prod')=1;
end;
$$;
reset role;
-- Missing history cannot be treated as an empty patch.
delete from pda_private.inventory_changes where revision=current_setting('qa.before')::bigint+1;
set local role anon;
do $$
declare v json;
begin
  v:=public.dbmt_erp_check_inventory_changes(current_setting('qa.inventory_token'),'production',current_setting('qa.before'));
  assert v->>'delta' is null and v->>'unchanged'='false' and json_array_length(v->'prod')>=1;
end;
$$;
rollback;
