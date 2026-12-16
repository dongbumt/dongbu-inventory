-- Read a consistent ledger snapshot. Only the temporary account and its role are written.
begin;
set transaction isolation level repeatable read;
set local plpgsql.check_asserts=on;
do $qa$
declare
  actor uuid:=gen_random_uuid();
  qa_role uuid:=gen_random_uuid();
  token text:='qa_order_'||replace(gen_random_uuid()::text,'-','');
  expected jsonb;
  v jsonb;
  poll json;
begin
  assert not has_function_privilege('anon','erp_ledger_private.transaction_registration_times()','execute');
  assert not has_function_privilege('authenticated','erp_ledger_private.transaction_registration_times()','execute');

  -- Build an independent reference from the original events, not last-save timestamps.
  with events as (
    select t.id,b.created_at as event_at from public.transactions t
      join public.pda_batches b on b.id::text=t.raw->>'_pdaRequestId'
      where t.deleted_at is null and starts_with(t.id,'tx_pda_')
    union all
    select t.id,b.created_at from public.transactions t
      join pda_private.raw_batches b on b.id::text=t.raw->>'_pdaRawRequestId'
      where t.deleted_at is null and starts_with(t.id,'tx_raw_')
    union all
    select t.id,c.completed_at from public.transactions t
      join public.label_production_completions c on c.production_id=t.prod_id
      where t.deleted_at is null and starts_with(t.id,'tx_prod_label_')
    union all
    select t.id,s.created_at from public.transactions t
      join pda_private.weight_splits s on s.id::text=t.raw->>'_labelWeightSplitId'
      where t.deleted_at is null and starts_with(t.id,'tx_label_split_')
  )
  select coalesce(jsonb_object_agg(id,floor(extract(epoch from event_at)*1000)::bigint),'{}'::jsonb)
    into expected from events;
  assert (select count(*) from jsonb_object_keys(expected))=
    (select count(*) from public.transactions where deleted_at is null and id~'^tx_(pda|raw|prod_label|label_split)_'),
    'Missing registration source for an active transaction';
  assert erp_ledger_private.transaction_registration_times()::jsonb=expected;

  insert into public.erp_roles(id,code,name) values(qa_role,left(token,28),'Transaction ordering QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,left(token,28),'Transaction ordering QA','unused',qa_role);
  insert into public.erp_role_permissions(role_id,menu_code,can_view)
    values(qa_role,'transactions',true),(qa_role,'production',true);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '10 minutes');

  perform set_config('role','anon',true);
  assert (public.dbmt_erp_get_all(token,true)->'transactionRegistrationTimes')::jsonb=expected,'Login times';
  assert public.dbmt_erp_get_all(token)->'transactionRegistrationTimes'=expected,'Legacy load times';
  v:=public.dbmt_erp_get_inventory_snapshot(token,'transactions');
  assert jsonb_typeof(v->'transactions')='array' and v->'transactionRegistrationTimes'=expected,'Snapshot times';
  poll:=public.dbmt_erp_check_inventory(token,'transactions',null);
  assert poll->>'unchanged'='false' and (poll->'transactionRegistrationTimes')::jsonb=expected,'Refresh times';
  poll:=public.dbmt_erp_check_inventory(token,'transactions',poll->>'revision');
  assert poll->>'unchanged'='true' and poll->>'transactions' is null and poll->>'transactionRegistrationTimes' is null;

  perform set_config('role','postgres',true);
  update public.erp_role_permissions set can_view=false where role_id=qa_role and menu_code='transactions';
  perform set_config('role','authenticated',true);
  assert public.dbmt_erp_get_all(token,true)->>'transactionRegistrationTimes' is null;
  v:=public.dbmt_erp_get_inventory_snapshot(token,'production');
  assert jsonb_typeof(v->'prod')='array' and v->>'transactions' is null and v->>'transactionRegistrationTimes' is null;
  poll:=public.dbmt_erp_check_inventory(token,'production',null);
  assert json_typeof(poll->'prod')='array' and poll->>'transactions' is null and poll->>'transactionRegistrationTimes' is null;
end;
$qa$;
rollback;
select 'PASS: original registration times, login, snapshot, full and unchanged polls, restricted access, fixtures rolled back' as result;
