-- Run as postgres. Use empty future months and only synthetic expense rows.
-- The temporary identity, monthly decisions and audit entries all roll back.
begin;
set local statement_timeout='12s';
set local lock_timeout='1s';
set local plpgsql.check_asserts=on;
do $$
declare
  actor uuid:=gen_random_uuid();
  role_key uuid:=gen_random_uuid();
  tok text:='qa_rec_'||replace(gen_random_uuid()::text,'-','');
begin
  assert not has_function_privilege('anon','erp_ledger_private.allocation_category_rules(date)','execute');
  assert not has_function_privilege('authenticated','erp_ledger_private.allocation_default_items(jsonb,jsonb,jsonb)','execute');
  assert not exists(select from erp_ledger_private.management_allocations
    where month_start between '2196-12-01' and '2197-05-01');
  assert not exists(select from generate_series(date '2196-12-01',date '2197-05-01',interval '1 month') d
    where erp_ledger_private.allocation_expenses(d::date)<>'[]'::jsonb);
  assert not (erp_ledger_private.allocation_category_rules('2196-12-01') ?| array['QA배송','QA매입']);
  perform set_config('qa.rec_token',tok,true);
  perform set_config('qa.rec_role',role_key::text,true);
  perform set_config('dbmt.erp_session_hash','',true);
  insert into public.erp_roles(id,code,name) values(role_key,tok,'Recurring QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,left(tok,28),'Recurring QA','unused',role_key);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(tok,'sha256'),'hex'),actor,now()+interval '1 hour');
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_update)
    values(role_key,'management_profit',true,true),(role_key,'expenses',true,false);
end;
$$;

set local role anon;
do $$
declare
  tok text:=current_setting('qa.rec_token');
  m date:='2196-12-01';
  report jsonb:=public.dbmt_erp_management_allocation(tok,m);
  old_january text:=public.dbmt_erp_management_allocation(tok,'2197-01-01')->>'revision';
  delivery jsonb:='{"kind":"delivery","basis":"kg","traderKey":"id:qa","productKey":"name:test"}';
  excluded jsonb:='{"kind":"exclude","basis":"sales","traderKey":"","productKey":""}';
  first_rules jsonb:=jsonb_build_object('QA배송',delivery,'QA매입',excluded);
  bad jsonb;
begin
  assert report->>'canEdit'='true' and report->'ruleChanges'='{}'::jsonb;
  foreach bad in array array[
    '[]'::jsonb, jsonb_build_object('미분류',delivery), jsonb_build_object(repeat('가',41),delivery),
    jsonb_build_object('QA배송',delivery||'{"kind":"review"}'::jsonb),
    jsonb_build_object('QA배송',delivery||'{"basis":"bad"}'::jsonb),
    jsonb_build_object('QA배송',delivery||'{"traderKey":"bad"}'::jsonb),
    jsonb_build_object('QA배송',delivery||'{"amount":777}'::jsonb)
  ] loop
    begin
      perform public.dbmt_erp_save_management_allocation(tok,m,report->>'revision',
        jsonb_build_object('items','[]'::jsonb,'ruleChanges',bad));
      assert false,'invalid category rule accepted';
    exception when invalid_parameter_value then null;
    end;
  end loop;
  report:=public.dbmt_erp_save_management_allocation(tok,m,report->>'revision',
    jsonb_build_object('items','[]'::jsonb,'ruleChanges',first_rules));
  assert report->'ruleChanges'=first_rules and not (report->'categoryRules' ? 'QA배송');
  -- A legacy array save keeps the category rules for this month.
  report:=public.dbmt_erp_save_management_allocation(tok,m,report->>'revision','[]');
  assert report->'ruleChanges'=first_rules;
  begin
    perform public.dbmt_erp_save_management_allocation(tok,'2197-01-01',old_january,'[]');
    assert false,'earlier rule edit must invalidate an already open following month';
  exception when serialization_failure then null;
  end;
  report:=public.dbmt_erp_management_allocation(tok,'2197-01-01');
  assert report->'categoryRules' @> first_rules and report->'ruleChanges'='{}'::jsonb;
  -- Skip two months. Change one rule and stop the other only from April on.
  m:='2197-03-01';
  report:=public.dbmt_erp_management_allocation(tok,m);
  assert report->'categoryRules' @> first_rules;
  report:=public.dbmt_erp_save_management_allocation(tok,m,report->>'revision',
    jsonb_build_object('items','[]'::jsonb,'ruleChanges',jsonb_build_object('QA배송',excluded,'QA매입',null)));
  assert report->'categoryRules' @> first_rules and report#>'{ruleChanges,QA매입}'='null'::jsonb;
  report:=public.dbmt_erp_management_allocation(tok,'2197-05-01');
  assert report#>'{categoryRules,QA배송}'=excluded and not (report->'categoryRules' ? 'QA매입');
  assert public.dbmt_erp_management_allocation(tok,'2197-01-01')->'categoryRules' @> first_rules;
  perform set_config('dbmt.erp_session_hash','',true);
end;
$$;
reset role;

-- The same rule applies to new expenses and refunds, never to saved exceptions
-- or to changed/ambiguous source rows. Keep identical totals for both roles.
do $$
declare
  rules jsonb:=erp_ledger_private.allocation_category_rules('2197-01-01');
  src jsonb;
  existing jsonb:='[
    {"source":"expense","id":"c","fingerprint":"c","kind":"admin","basis":"sales","note":"QA individual"},
    {"source":"expense","id":"d","fingerprint":"old","kind":"processing","basis":"processedKg"},
    {"source":"expense","id":"e","fingerprint":"e","kind":"review","basis":"sales"}]';
  items jsonb;
  edited jsonb;
  masked jsonb;
begin
  select jsonb_agg(jsonb_build_object('source','expense','id',id,'date','2197-01-05','category',category,
    'fingerprint',id,'unsafe',id='f','amount',amount)) into src from (values
    ('a','QA배송',2100),('b','QA배송',-100),('c','QA배송',300),('d','QA배송',400),
    ('e','QA배송',500),('f','QA배송',600),('g','',700),('h','QA매입',800)
  ) v(id,category,amount);
  items:=erp_ledger_private.allocation_default_items(src,existing,rules);
  assert jsonb_array_length(items)=6 and items @> existing;
  edited:=erp_ledger_private.allocation_rows(src,items,true);
  assert jsonb_array_length(edited)=8 and edited->0 @> (rules->'QA배송') and edited->1 @> (rules->'QA배송');
  assert edited->0 @> '{"autoApplied":true,"amount":2100,"note":""}'::jsonb
    and edited->1 @> '{"autoApplied":true,"amount":-100}'::jsonb;
  assert edited->2 @> '{"kind":"admin","basis":"sales","note":"QA individual"}'::jsonb
    and edited->3 @> '{"kind":"review","stale":true}'::jsonb and edited#>>'{4,kind}'='review';
  assert edited#>>'{5,kind}'='review' and edited#>>'{6,kind}'='review' and edited#>>'{7,kind}'='exclude';
  masked:=erp_ledger_private.allocation_rows(src,items,false);
  assert jsonb_array_length(masked)=8 and masked->0 @> (rules->'QA배송') and masked#>>'{1,amount}'='-100';
  assert not exists(select from jsonb_array_elements(masked) e
    where e ?| array['category','allocationCategory','autoApplied','note','fingerprint']);
end;
$$;

set constraints all immediate;
update public.erp_role_permissions set can_update=false
where role_id=current_setting('qa.rec_role')::uuid and menu_code='management_profit';
set local role anon;
do $$
declare
  tok text:=current_setting('qa.rec_token');
  report jsonb:=public.dbmt_erp_management_allocation(tok,'2197-03-01');
begin
  assert report->>'canEdit'='false' and not (report ?| array['categoryRules','ruleChanges']);
  begin
    perform public.dbmt_erp_save_management_allocation(tok,'2197-03-01',report->>'revision',
      '{"items":[],"ruleChanges":{}}');
    assert false,'read-only user changed rules';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;
rollback;
