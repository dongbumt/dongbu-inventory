-- Run as postgres in a single transaction. No app_data/ledger rows are changed.
-- Use an empty future month for writes. All QA identities, audit and settings roll back.
begin;
set local statement_timeout='12s';
set local lock_timeout='1s';
set local plpgsql.check_asserts=on;
do $$
declare
  actor uuid:=gen_random_uuid();
  role_key uuid:=gen_random_uuid();
  tok text:='qa_ma_'||replace(gen_random_uuid()::text,'-','');
  src jsonb:='[{"id":"x","source":"expense","store":"qa","item":"qa-item","category":"소모품","amount":12500,"date":"2197-02-01","fingerprint":"a","unsafe":false},
               {"id":"y","source":"expense","store":"qa","item":"qa-refund","amount":-300,"date":"2197-02-28","fingerprint":"b","unsafe":false}]';
  rules jsonb:='[{"id":"x","source":"expense","kind":"delivery","basis":"kg","traderKey":"id:t","productKey":"","note":"qa-secret","allocationCategory":"포장재","fingerprint":"a"}]';
  result jsonb;
begin
  assert exists(select from public.erp_roles r join public.erp_role_permissions p on r.id=p.role_id
    where r.code='system_admin' and p.menu_code='management_profit' and p.can_view and p.can_update);
  assert not has_table_privilege('anon','erp_ledger_private.management_allocations','select');
  assert not has_function_privilege('authenticated','erp_ledger_private.allocation_expenses(date)','execute');
  assert not exists(select from erp_ledger_private.management_allocations where month_start='2197-02-01');
  assert erp_ledger_private.allocation_expenses('2197-02-01')='[]'::jsonb;

  -- Changed, deleted and ambiguous source entries must not inherit old decisions.
  result:=erp_ledger_private.allocation_rows(src,rules,true);
  assert result#>>'{0,kind}'='delivery' and result#>>'{0,note}'='qa-secret'
    and result#>>'{0,category}'='소모품' and result#>>'{0,allocationCategory}'='포장재'
    and result#>>'{1,kind}'='review' and result#>>'{1,amount}'='-300';
  result:=erp_ledger_private.allocation_rows(src,rules,false);
  assert jsonb_array_length(result)=2 and result#>>'{0,amount}'='12500' and result#>>'{1,amount}'='-300';
  assert not exists(select from jsonb_array_elements(result) e where e->>'id' not like 'line:%'
    or e ?| array['store','item','category','allocationCategory','note','date','fingerprint']);
  result:=erp_ledger_private.allocation_rows(jsonb_set(src,'{0,fingerprint}','"c"'),rules,true);
  assert result#>>'{0,stale}'='true' and result#>>'{0,kind}'='review' and result#>>'{0,note}'=''
    and result#>>'{0,category}'='소모품' and not (result->0 ? 'allocationCategory')
    and result#>>'{0,traderKey}'='' and result#>>'{0,basis}'='sales';
  assert jsonb_array_length(erp_ledger_private.allocation_rows(src-0,rules,true))=1;
  assert erp_ledger_private.allocation_rows(jsonb_set(src,'{0,unsafe}','true'),rules,true)#>>'{0,kind}'='review';
  assert erp_ledger_private.allocation_revision('2197-02-01',1,src)
    <>erp_ledger_private.allocation_revision('2197-02-01',1,src-0);

  perform set_config('qa.ma_token',tok,true);
  perform set_config('qa.ma_role',role_key::text,true);
  perform set_config('dbmt.erp_session_hash','',true);
  insert into public.erp_roles(id,code,name) values(role_key,tok,'Allocation QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,left(tok,28),'Allocation QA','unused',role_key);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(tok,'sha256'),'hex'),actor,now()+interval '1 hour');
end;
$$;
set local role anon;
do $$
begin
  begin
    perform public.dbmt_erp_management_allocation(current_setting('qa.ma_token'),'2197-02-01');
    assert false,'missing view permission';
  exception when insufficient_privilege then null;
  end;
  perform set_config('dbmt.erp_session_hash','',true);
end;
$$;
reset role;
insert into public.erp_role_permissions(role_id,menu_code,can_view,can_update)
values(current_setting('qa.ma_role')::uuid,'management_profit',true,true);
set local role anon;
do $$
declare
  tok text:=current_setting('qa.ma_token');
  report jsonb;
begin
  begin
    perform public.dbmt_erp_management_allocation('invalid-session','2197-02-01');
    assert false,'invalid token';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.dbmt_erp_management_allocation(tok,'2197-02-02');
    assert false,'invalid month';
  exception when invalid_parameter_value then null;
  end;
  report:=public.dbmt_erp_management_allocation(tok,'2026-12-01');
  assert report->>'ok'='true' and report->>'canEdit'='false';
  assert not exists(select from jsonb_array_elements(report->'products') p where not p ? 'kind');
  assert not exists(select from jsonb_array_elements(report->'transactions') s
    where not s ? 'businessPartnerId' or jsonb_typeof(s->'processed') is distinct from 'boolean'
      or s->>'type'<>'출고' or left(s->>'date',7)<>'2026-12');
  assert not exists(select from jsonb_array_elements(report->'expenses') e
    where e->>'id' not like 'line:%' or e ?| array['date','store','item','note','category','allocationCategory','fingerprint']);
  begin
    perform public.dbmt_erp_save_management_allocation(tok,'2197-02-01','','[]');
    assert false,'missing expense view permission';
  exception when insufficient_privilege then null;
  end;
  perform set_config('dbmt.erp_session_hash','',true);
end;
$$;
reset role;
insert into public.erp_role_permissions(role_id,menu_code,can_view)
values(current_setting('qa.ma_role')::uuid,'expenses',true);
set local role anon;
do $$
declare
  tok text:=current_setting('qa.ma_token');
  m date:='2197-02-01';
  report jsonb:=public.dbmt_erp_management_allocation(tok,m);
  rev text:=report->>'revision';
  entry jsonb:=jsonb_build_object('source','manual','id',gen_random_uuid(),'item','QA wages',
    'kind','processing','basis','processedKg','amount',-12500,'traderKey','id:test',
    'productKey','name:test','note','qa-secret');
  bad jsonb;
begin
  assert report->>'canEdit'='true' and report->'expenses'='[]'::jsonb;
  assert coalesce(nullif(current_setting('dbmt.erp_write_sessions',true),''),'[]')='[]';
  foreach bad in array array[
    jsonb_build_array(entry,entry),
    jsonb_build_array(entry||'{"source":"expense"}'::jsonb),
    jsonb_build_array(entry||'{"amount":0}'::jsonb),
    jsonb_build_array(entry||'{"amount":1.5}'::jsonb),
    jsonb_build_array(entry||'{"basis":"bad"}'::jsonb),
    jsonb_build_array(entry||'{"kind":"bad"}'::jsonb),
    jsonb_build_array(entry||'{"productKey":"bad"}'::jsonb),
    jsonb_build_array(entry||'{"allocationCategory":null}'::jsonb),
    jsonb_build_array(entry||'{"allocationCategory":123}'::jsonb),
    jsonb_build_array(entry||'{"allocationCategory":"__keep"}'::jsonb),
    jsonb_build_array(entry||jsonb_build_object('allocationCategory','bad'||chr(10)||'line')),
    jsonb_build_array(entry||jsonb_build_object('allocationCategory',repeat('가',41))),
    jsonb_build_array(entry||jsonb_build_object('item',repeat('x',201)))
  ] loop
    begin
      perform public.dbmt_erp_save_management_allocation(tok,m,rev,bad);
      assert false,'invalid cost was accepted';
    exception when invalid_parameter_value then null;
    end;
  end loop;
  report:=public.dbmt_erp_save_management_allocation(tok,m,rev,
    jsonb_build_array(entry||'{"allocationCategory":"  인건비  ","category":"ignored"}'::jsonb));
  assert report->>'revision'<>rev and report#>'{expenses,0}' @> entry
    and report#>>'{expenses,0,category}'='' and report#>>'{expenses,0,allocationCategory}'='인건비'
    and report#>>'{expenses,0,date}'='2197-02-01';
  assert jsonb_array_length(current_setting('dbmt.erp_write_sessions',true)::jsonb)=1;
  begin
    perform public.dbmt_erp_save_management_allocation(tok,m,rev,'[]');
    assert false,'stale revision';
  exception when serialization_failure then null;
  end;
  -- A legacy client omits the new field. An explicit blank alone clears it.
  report:=public.dbmt_erp_save_management_allocation(tok,m,report->>'revision',jsonb_build_array(entry));
  assert report#>>'{expenses,0,allocationCategory}'='인건비';
  report:=public.dbmt_erp_save_management_allocation(tok,m,report->>'revision',
    jsonb_build_array(entry||'{"allocationCategory":"    "}'::jsonb));
  assert not ((report#>'{expenses,0}') ? 'allocationCategory') and report#>'{expenses,0}' @> entry;
  report:=public.dbmt_erp_save_management_allocation(tok,m,report->>'revision',
    jsonb_build_array(entry||jsonb_build_object('allocationCategory',repeat('가',40))));
  assert public.dbmt_erp_management_allocation(tok,m)#>>'{expenses,0,allocationCategory}'=repeat('가',40);
  perform set_config('dbmt.erp_session_hash','',true);
end;
$$;
reset role;
set constraints all immediate;
update public.erp_role_permissions set can_update=false
where role_id=current_setting('qa.ma_role')::uuid and menu_code='management_profit';
set local role anon;
do $$
declare
  tok text:=current_setting('qa.ma_token');
  report jsonb:=public.dbmt_erp_management_allocation(tok,'2197-02-01');
begin
  assert report->>'canEdit'='false' and report#>>'{expenses,0,amount}'='-12500'
    and report#>>'{expenses,0,basis}'='processedKg' and report#>>'{expenses,0,id}'='line:1'
    and not (report#>'{expenses,0}') ?| array['item','note','store','category','allocationCategory','date'];
  begin
    perform public.dbmt_erp_save_management_allocation(tok,'2197-02-01',report->>'revision','[]');
    assert false,'missing update permission';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;
do $$
begin
  assert exists(select from public.erp_user_sessions
    where token_hash=encode(extensions.digest(current_setting('qa.ma_token'),'sha256'),'hex')
      and expires_at>=now()+interval '23 hours');
  assert exists(select from public.change_logs where entity='경영통계' and entity_id='2197-02'
    and action='비용 배분 저장' and payload::text not like '%qa-secret%');
end;
$$;
rollback;
