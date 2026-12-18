-- Run as postgres. Only synthetic ERP role, user and session rows are inserted.
begin;
set local statement_timeout='10s';
set local lock_timeout='2s';
set local plpgsql.check_asserts=on;
do $$
declare
  actor uuid:=gen_random_uuid();
  role_key uuid:=gen_random_uuid();
  tok text:='qa_mp_'||replace(gen_random_uuid()::text,'-','');
  expected bigint;
  revenue numeric;
begin
  assert exists(select from public.erp_roles r join public.erp_role_permissions rp on r.id=rp.role_id
    where r.code='system_admin' and rp.menu_code='management_profit' and rp.can_view);
  perform set_config('qa.mp_token',tok,true);
  perform set_config('qa.mp_role',role_key::text,true);
  insert into public.erp_roles(id,code,name) values(role_key,tok,'Management statistics QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,left(tok,28),'Management statistics QA','unused',role_key);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(tok,'sha256'),'hex'),actor,now()+interval '1 hour');
  select count(*),coalesce(sum(coalesce(amount,round(price*weight))),0) into expected,revenue
  from public.transactions where type='출고' and deleted_at is null and weight>0
    and not coalesce(is_prod_use,false) and not coalesce(is_prod_out,false)
    and coalesce(prod_id,'')='' and coalesce(raw->>'_prodId','')=''
    and coalesce(raw->>'_isProdUse','')<>'true' and coalesce(raw->>'_isProdOut','')<>'true'
    and date between date '2026-12-01' and date '2026-12-17';
  perform set_config('qa.mp_expected',expected::text,true);
  perform set_config('qa.mp_revenue',revenue::text,true);
end;
$$;
set local role anon;
do $$
begin
  begin
    perform public.dbmt_erp_management_profit(current_setting('qa.mp_token'),current_date,current_date);
    assert false,'no permission';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;
insert into public.erp_role_permissions(role_id,menu_code,can_view)
values(current_setting('qa.mp_role')::uuid,'management_profit',true);
set local role anon;
do $$
declare
  tok text:=current_setting('qa.mp_token');
  payload json;
begin
  assert exists(select from jsonb_array_elements(public.dbmt_erp_session(tok)->'permissions') p
    where p->>'menuCode'='management_profit' and (p->>'canView')::boolean and not (p->>'canUpdate')::boolean);
  begin
    perform public.dbmt_erp_management_profit('expired',current_date,current_date);
    assert false,'expired token';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.dbmt_erp_management_profit(tok,current_date,current_date-1);
    assert false,'invalid dates';
  exception when invalid_parameter_value then null;
  end;
  payload:=public.dbmt_erp_management_profit(tok,'2026-12-01','2026-12-17');
  assert (payload->>'ok')::boolean and json_typeof(payload->'products')='array';
  assert json_array_length(payload->'transactions')=current_setting('qa.mp_expected')::bigint;
  assert (select coalesce(sum(coalesce((r->>'amount')::numeric,round((r->>'price')::numeric*(r->>'weight')::numeric))),0)
    from json_array_elements(payload->'transactions') r)=current_setting('qa.mp_revenue')::numeric;
  assert not exists(select from jsonb_array_elements((payload->'transactions')::jsonb) r
    where r->>'type'<>'출고' or r ?| array['note','_serverAudit','raw','_pdaRawBoxes']
      or (r->>'date')::date not between date '2026-12-01' and date '2026-12-17');
  perform set_config('qa.mp_rows',(payload->'transactions')::text,true);
end;
$$;
reset role;
do $$
begin
  assert not exists(
    select from jsonb_array_elements(current_setting('qa.mp_rows')::jsonb) r
      left join public.transactions t on t.id=r->>'id'
    where t.id is null or t.deleted_at is not null
      or (r->>'weight')::numeric is distinct from t.weight
      or r->>'stockUnitPrice' is distinct from coalesce(nullif(t.raw->>'stockUnitPrice',''),t.stock_unit_price::text)
      or r->>'productionCostAmount' is distinct from t.raw->>'productionCostAmount'
      or r->>'_productionCostStatus' is distinct from t.raw->>'_productionCostStatus'
      or r->>'_pdaProvisional' is distinct from t.raw->>'_pdaProvisional'
  );
end;
$$;
rollback;
