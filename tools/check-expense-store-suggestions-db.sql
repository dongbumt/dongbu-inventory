-- All fictional accounts, expenses, exclusions and audit records are rolled back.
begin;
do $qa$
declare
  v_suffix text:=left(replace(extensions.gen_random_uuid()::text,'-',''),12);
  v_role uuid;v_user uuid;v_token text;v_result jsonb;v_before jsonb;v_checksum text;v_rejected boolean;
  v_store text;v_invalid_store text;
  v_expenses jsonb;v_entry jsonb;v_hidden jsonb;
  v_id bigint:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
begin
  v_token:='qa-expense-store-'||v_suffix;
  v_store:='QA 구매처 "<&> '||v_suffix;
  -- Match the expense-save trigger's lock order.
  select payload,md5(payload::text) into v_expenses,v_checksum from public.app_data where key='expenseList' for update;
  select payload into v_before from public.app_data where key='expenseStoreExclusions';
  v_before:=coalesce(v_before,'[]'::jsonb);
  insert into public.erp_roles(code,name) values('qa_exp_store_'||v_suffix,'Expense candidate QA') returning id into v_role;
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_delete) values(v_role,'expenses',true,true);
  insert into public.erp_users(login_id,display_name,password_hash,role_id)
    values('qa_exp_store_'||v_suffix,'Expense candidate QA',extensions.crypt(v_suffix,extensions.gen_salt('bf')),v_role) returning id into v_user;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(v_token,'sha256'),'hex'),v_user,now()+interval '10 minutes');
  perform set_config('role','anon',true);
  assert (public.dbmt_erp_get_expense_store_exclusions('qa-invalid')->>'ok')='false','Unauthenticated read accepted';
  assert (public.dbmt_erp_hide_expense_store('qa-invalid',v_store)->>'ok')='false','Unauthenticated deletion accepted';
  assert public.dbmt_erp_get_expense_store_exclusions(v_token)->'stores'=v_before,'Initial exclusions differ';
  v_result:=public.dbmt_erp_hide_expense_store(v_token,'  '||v_store||'  ');
  assert (v_result->>'ok')='true' and (v_result->'stores' ? v_store),'Deletion/trim failed';
  assert jsonb_array_length(v_result->'stores')=jsonb_array_length(v_before)+1,'Existing exclusions lost';
  v_result:=public.dbmt_erp_hide_expense_store(v_token,v_store);
  assert jsonb_array_length(v_result->'stores')=jsonb_array_length(v_before)+1,'Duplicate exclusion inserted';
  v_result:=public.dbmt_erp_hide_expense_store(v_token,v_store||' 2');
  assert jsonb_array_length(v_result->'stores')=jsonb_array_length(v_before)+2,'Second deletion overwrote the first';
  assert public.dbmt_erp_get_expense_store_exclusions(v_token)->'stores'=v_result->'stores','Reload did not retain deletions';
  foreach v_invalid_store in array array['',repeat('a',1001)] loop
    v_rejected:=false;
    begin perform public.dbmt_erp_hide_expense_store(v_token,v_invalid_store);
    exception when others then
      if sqlerrm not like '구매처명을%' then raise; end if;
      v_rejected:=true;
    end;
    assert v_rejected,'Invalid name accepted';
  end loop;
  v_rejected:=false;
  begin perform public.dbmt_erp_save_app_data(v_token,'{"expenseStoreExclusions":[]}'::jsonb);
  exception when others then
    if sqlerrm not like '%저장할 수 없는 보조데이터%' then raise; end if;
    v_rejected:=true;
  end;
  assert v_rejected,'Generic expense saves can overwrite exclusions';
  perform set_config('role','postgres',true);
  assert (select md5(payload::text) from public.app_data where key='expenseList') is not distinct from v_checksum,'Historical expense payload changed';
  assert (select count(*) from public.change_logs where action='구매처 후보 삭제' and payload->>'userId'=v_user::text)=2,'Idempotent audit count differs';

  -- Exercise full-list saves via the normal client RPC, retaining all existing rows.
  v_expenses:=coalesce(v_expenses,'[]'::jsonb);
  v_entry:=jsonb_build_object('id',v_id,'date',current_date,'store',v_store,'item','QA','amount',1,'note','');
  update public.erp_role_permissions set can_create=true,can_update=true where role_id=v_role;
  perform set_config('role','anon',true);
  v_result:=public.dbmt_erp_save_app_data(v_token,jsonb_build_object('expenseList',v_expenses||jsonb_build_array(v_entry)));
  assert v_result->>'ok'='true','New expense save failed';
  assert public.dbmt_erp_get_expense_store_exclusions(v_token)->'stores'=v_before||jsonb_build_array(v_store||' 2'),
    'New expense did not restore only its own store';

  v_result:=public.dbmt_erp_hide_expense_store(v_token,v_store);
  v_hidden:=v_before||jsonb_build_array(v_store||' 2',v_store);
  assert v_result->'stores'=v_hidden,'Re-hiding a restored store failed';
  v_entry:=v_entry||jsonb_build_object('note','QA memo');
  v_result:=public.dbmt_erp_save_app_data(v_token,jsonb_build_object('expenseList',v_expenses||jsonb_build_array(v_entry)));
  assert v_result->>'ok'='true','Memo edit failed';
  assert public.dbmt_erp_get_expense_store_exclusions(v_token)->'stores'=v_hidden,'Memo edit restored hidden stores';

  v_expenses:=v_expenses||jsonb_build_array(v_entry);
  v_entry:=v_entry||jsonb_build_object('id',v_id+1,'store',v_store||' other');
  v_result:=public.dbmt_erp_save_app_data(v_token,jsonb_build_object('expenseList',v_expenses||jsonb_build_array(v_entry)));
  assert v_result->>'ok'='true','Unrelated expense save failed';
  assert public.dbmt_erp_get_expense_store_exclusions(v_token)->'stores'=v_hidden,'Unrelated save restored hidden stores';

  v_entry:=v_entry||jsonb_build_object('store',v_store||' 2');
  v_result:=public.dbmt_erp_save_app_data(v_token,jsonb_build_object('expenseList',v_expenses||jsonb_build_array(v_entry)));
  assert v_result->>'ok'='true','Store edit failed';
  assert public.dbmt_erp_get_expense_store_exclusions(v_token)->'stores'=v_before||jsonb_build_array(v_store),
    'Editing the store did not restore only the new name';

  v_expenses:=v_expenses||jsonb_build_array(v_entry);
  v_entry:=v_entry||jsonb_build_object('id',v_id+2,'store',v_store);
  v_result:=public.dbmt_erp_save_app_data(v_token,jsonb_build_object('expenseList',v_expenses||jsonb_build_array(v_entry)));
  assert v_result->>'ok'='true','Repeat expense save failed';
  assert public.dbmt_erp_get_expense_store_exclusions(v_token)->'stores'=v_before,
    'Re-entering a store already present in historical rows failed';
  perform set_config('role','postgres',true);
  assert (select payload from public.app_data where key='expenseList')=v_expenses||jsonb_build_array(v_entry),
    'Expense history differs from submitted payload';
  update public.erp_role_permissions set can_create=false,can_update=false,can_delete=false where role_id=v_role;
  assert (public.dbmt_erp_get_expense_store_exclusions(v_token)->>'ok')='true','Read-only lookup failed';
  assert (public.dbmt_erp_hide_expense_store(v_token,'권한 없음')->>'ok')='false','Missing delete permission accepted';
  update public.erp_role_permissions set can_view=false,can_delete=true where role_id=v_role;
  assert (public.dbmt_erp_get_expense_store_exclusions(v_token)->>'ok')='false','Missing view permission accepted';
  assert (public.dbmt_erp_hide_expense_store(v_token,'권한 없음')->>'ok')='false','Missing view permission allowed deletion';
  update public.erp_user_sessions set expires_at=now()-interval '1 minute' where user_id=v_user;
  assert (public.dbmt_erp_get_expense_store_exclusions(v_token)->>'ok')='false','Expired session accepted';
end;
$qa$;
rollback;
select 'PASS: durable/idempotent exclusions, expense history, re-entry, store edits, re-hiding, memo and unrelated saves, permissions, expiry, validation, audit and old-client protection; all fixtures rolled back' as result;
