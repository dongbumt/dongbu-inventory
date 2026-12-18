-- Execute as postgres. Test-only rows, sessions and deferred effects roll back.
begin;
set local statement_timeout='15s';
set local lock_timeout='2s';
set local plpgsql.check_asserts=on;
do $test$
declare
  actor uuid:=gen_random_uuid();
  role_key uuid:=gen_random_uuid();
  tok text:='qa_day_'||replace(gen_random_uuid()::text,'-','');
  today_kr date:=(statement_timestamp() at time zone 'Asia/Seoul')::date;
  d date:=today_kr+100;
  missing text;
  expected_day date;
begin
  assert not (select prosecdef from pg_proc where oid='public.dbmt_erp_daily_production(text,date)'::regprocedure);
  assert (select prosecdef from pg_proc where oid='erp_ledger_private.daily_production(text,date)'::regprocedure);
  assert has_function_privilege('authenticated','public.dbmt_erp_daily_production(text,date)','execute');
  perform set_config('qa.dp_token',tok,true);
  perform set_config('qa.dp_role',role_key::text,true);
  perform set_config('qa.dp_day',d::text,true);
  insert into public.erp_roles(id,code,name) values(role_key,tok,'Daily production QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,left(tok,28),'Daily production QA','unused',role_key);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(tok,'sha256'),'hex'),actor,now()+interval '1 hour');
  insert into public.erp_role_permissions(role_id,menu_code,can_view)
    select role_key,code,true from unnest(array['management_profit','production','expense_settings']) x(code);
  foreach missing in array array['management_profit','production','expense_settings'] loop
    update public.erp_role_permissions set can_view=false where role_id=role_key and menu_code=missing;
    begin
      perform public.dbmt_erp_daily_production(tok,d);
      assert false,'missing permission accepted: '||missing;
    exception when insufficient_privilege then null;
    end;
    update public.erp_role_permissions set can_view=true where role_id=role_key and menu_code=missing;
  end loop;

  -- Keep the default-date expectation independent of the future fixtures.
  select coalesce(max(work_date),today_kr) into expected_day from public.production_entries
    where deleted_at is null and work_date between date '0001-01-01' and today_kr
      and coalesce(nullif(raw->>'job_type',''),nullif(raw->>'jobType',''),'생산')='생산'
      and raw->'outputs'->0 is not null;
  perform set_config('qa.dp_latest',expected_day::text,true);
  perform set_config('qa.dp_expenses',coalesce((
    select jsonb_array_length(payload) from public.app_data where key='pgbList' and jsonb_typeof(payload)='array'
  ),0)::text,true);
  insert into public.production_entries(id,work_date,raw,deleted_at) values
    (tok||'prod',d,'{"job_type":"생산","inputs":[],"outputs":[{"product":"QA","qty":20,"stockRowId":"qa-src"}],"_serverAudit":{}}',null),
    (tok||'pack',d,'{"jobType":"묶음","inputs":[],"outputs":[]}',null),
    (tok||'skip',d,'{"job_type":"생산","outputs":[{"qty":90}]}',now()),
    (tok||'prior',d-1,'{"job_type":"생산","outputs":[{"qty":30}]}',null);
  insert into public.transactions(id,date,type,product,lot,weight,price,amount,raw,deleted_at) values
    (tok||'sale',d,'출고',tok,'QA',2,8800,17600,'{"labelProductId":"daily-item","note":"not returned"}',null),
    (tok||'start',d-29,'출고',tok,'QA',1,8100,8100,'{}',null),
    (tok||'old',d-30,'출고',tok,'QA',1,7000,7000,'{}',null),
    (tok||'future',d+1,'출고',tok,'QA',1,7500,7500,'{}',null),
    (tok||'deleted',d,'출고',tok,'QA',1,7500,7500,'{}',now()),
    (tok||'nonSale',d,'입고',tok,'QA',1,6000,6000,'{}',null);
  insert into public.prices(id,product,price,raw,deleted_at) values
    (tok||'rate',tok,9000,'{"productId":"daily-item","note":"not returned"}',null),
    (tok||'delrate',tok,8400,'{}',now());
end;
$test$;
set local role anon;
do $test$
declare
  tok text:=current_setting('qa.dp_token');
  d date:=current_setting('qa.dp_day')::date;
  result jsonb;
begin
  begin
    perform public.dbmt_erp_daily_production('invalid-'||tok,null);
    assert false,'invalid token accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.dbmt_erp_daily_production(tok,'infinity'::date);
    assert false,'invalid date accepted';
  exception when invalid_parameter_value then null;
  end;
  result:=public.dbmt_erp_daily_production(tok,null)::jsonb;
  assert (result->>'date')::date=current_setting('qa.dp_latest')::date;
  result:=public.dbmt_erp_daily_production(tok,d)::jsonb;
  assert result->>'ok'='true' and (result->>'date')::date=d and result->>'loadedAt' is not null;
  assert result->>'hasPrices'='false' and result->'prices'='[]'::jsonb;
  assert jsonb_array_length(result->'expenses')=current_setting('qa.dp_expenses')::int;
  assert jsonb_typeof(result->'products')='array';
  assert (select count(*) from jsonb_array_elements(result->'entries') e where e->>'id' like tok||'%')=2;
  assert exists(select from jsonb_array_elements(result->'entries') e
    where e->>'id'=tok||'prod' and e->'outputs'->0->>'qty'='20' and not e ? '_serverAudit');
  assert exists(select from jsonb_array_elements(result->'entries') e where e->>'id'=tok||'pack');
  assert (select count(*) from jsonb_array_elements(result->'transactions') t where t->>'product'=tok)=2;
  assert exists(select from jsonb_array_elements(result->'transactions') t
    where t->>'id'=tok||'sale' and t->>'labelProductId'='daily-item'
      and not t ?| array['note','trader','stockUnitPrice','lot']);
  assert exists(select from jsonb_array_elements(result->'transactions') t where t->>'id'=tok||'start');
  result:=public.dbmt_erp_daily_production(tok,date '2208-03-22')::jsonb;
  assert result->'entries'='[]'::jsonb and result->'transactions'='[]'::jsonb;
end;
$test$;
reset role;
insert into public.erp_role_permissions(role_id,menu_code,can_view)
  values(current_setting('qa.dp_role')::uuid,'prices',true);
set local role authenticated;
do $test$
declare
  tok text:=current_setting('qa.dp_token');
  result jsonb:=public.dbmt_erp_daily_production(tok,current_setting('qa.dp_day')::date)::jsonb;
begin
  assert result->>'hasPrices'='true';
  assert (select count(*) from jsonb_array_elements(result->'prices') p where p->>'product'=tok)=1;
  assert exists(select from jsonb_array_elements(result->'prices') p
    where p->>'product'=tok and (p->>'price')::numeric=9000 and p->>'productId'='daily-item'
      and not p ?| array['note','raw','_serverAudit']);
end;
$test$;
reset role;
rollback;
