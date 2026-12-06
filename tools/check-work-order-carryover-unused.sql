-- Run the entire file. Every fixture is private to this transaction and rolled back.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '40s';
set local plpgsql.check_asserts = on;

create function pg_temp.reject_carry(token text, order_id text, sources jsonb, version text, expected text)
returns void language plpgsql as $$
begin
  perform public.dbmt_erp_carry_work_order(token, order_id, date '2026-12-07', sources, version, gen_random_uuid());
  assert false, 'Unexpected successful carry: ' || sources;
exception when raise_exception then
  if position(expected in sqlerrm) = 0 then raise; end if;
end;
$$;

do $check$
declare
  prefix text := 'qa_carry_' || left(replace(gen_random_uuid()::text, '-', ''), 16);
  role_id uuid := gen_random_uuid();
  user_id uuid := gen_random_uuid();
  token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  pid text := prefix || '_production';
  lot text := '801121204574';
  raw_stock jsonb := jsonb_build_object('stockRowId', prefix || '_raw', 'key', prefix || '_raw', 'product', '부채살', 'lot', lot, 'stockBoxes', 12);
  processed_stock jsonb := jsonb_build_object('stockRowId', prefix || '_processed', 'key', prefix || '_processed', 'product', '부채살(작업)', 'lot', lot, 'stockBoxes', 0);
  plan jsonb := jsonb_build_array(
    jsonb_build_object('sourceStock', raw_stock, 'sourceStockKey', raw_stock->'key', 'inputWeight', 205.83, 'boxCount', 12),
    jsonb_build_object('sourceStock', processed_stock, 'sourceStockKey', processed_stock->'key', 'inputWeight', 0.86, 'boxCount', 0)
  );
  work_order jsonb := jsonb_build_object('id', prefix, 'date', '2026-12-06', 'mfgdate','2026-12-06','expdate','2027-12-05',
    'lot', lot, 'sourceInputs', plan, 'sourceStock', raw_stock, 'sourceStockKey', raw_stock->'key', 'inputWeight', 206.69, 'inputBoxCount', 12,
    'outputLotSelectionVersion', 1, 'outputLots', jsonb_build_array(lot), 'defaultOutputLot', lot);
  used jsonb := raw_stock || jsonb_build_object('qty', 93.50, 'boxCount', 12);
  entry jsonb := jsonb_build_object('id', pid, 'inputs', jsonb_build_array(used), 'outputs', '[]'::jsonb);
  original_baseline jsonb := jsonb_set(entry, '{inputs}', jsonb_build_array(used || '{"qty":205.83}', processed_stock || '{"qty":0.86,"boxCount":0}'));
  labels_before jsonb;
  ledger_before jsonb;
  context jsonb;
  version text;
  include_used jsonb := '{"index":0,"qty":112.33,"boxCount":0}';
  include_unused jsonb := '{"index":1,"qty":0.86,"boxCount":0,"unusedConfirmed":true}';
  exclude_unused jsonb := '{"index":1,"qty":0,"unusedConfirmed":true}';
  selected jsonb;
  response jsonb;
  child jsonb;
  request_id uuid;
begin
  insert into public.erp_roles(id, code, name) values (role_id, prefix, 'Unused source QA');
  insert into public.erp_users(id, login_id, display_name, password_hash, role_id) values (user_id, prefix, 'Unused source QA', 'unused', role_id);
  insert into public.erp_role_permissions(role_id, menu_code, can_view, can_create, can_update) values (role_id, 'workorders', true, true, true);
  insert into public.erp_user_sessions(token_hash, user_id, expires_at)
    values (encode(extensions.digest(token, 'sha256'), 'hex'), user_id, now() + interval '1 hour');
  perform pg_advisory_xact_lock(36100910);
  perform pg_advisory_xact_lock(40100914);
  update public.app_data set payload = payload || jsonb_build_array(work_order) where key = 'workOrders';
  insert into public.production_entries(id, work_date, product, raw) values (pid, date '2026-12-06', prefix, entry);
  insert into public.transactions(id, date, type, product, weight, raw)
    select prefix || '_in_' || n, date '2026-12-05', '입고', s#>>'{sourceStock,product}', (s->>'inputWeight')::numeric,
      s->'sourceStock' || jsonb_build_object('weight',s->'inputWeight')
    from jsonb_array_elements(plan) with ordinality sources(s,n);
  insert into public.transactions(id, date, type, product, prod_id, weight, raw)
    values (prefix || '_t', date '2026-12-06', '사용', raw_stock->>'product', pid, 93.5, used);
  insert into label_print_private.outer_print_logs(id, work_order_id, code, data)
    select prefix || n, prefix, prefix || n,
      jsonb_build_object('id',prefix || n, 'workOrderId',prefix, 'code',prefix || n, 'labelWeight',case when n = 21 then 2.96 else 4 end)
    from generate_series(1,21) n;
  select jsonb_agg(data order by id) into labels_before from label_print_private.outer_print_logs where work_order_id = prefix;
  insert into public.label_production_completions(work_order_id, production_id, baseline, log_ids)
    values (prefix, pid, original_baseline, (select jsonb_agg(e->'id') from jsonb_array_elements(labels_before) e));
  select jsonb_agg(to_jsonb(t) order by t.id) into ledger_before from public.transactions t
    where t.prod_id = pid or t.raw->>'stockRowId' in (raw_stock->>'key',processed_stock->>'key');

  context := public.dbmt_erp_get_work_order_carryover(token, prefix);
  version := context->>'stateVersion';
  assert context#>'{state,canCarry}' = 'true'::jsonb, 'Unused source prevents opening carry';
  assert context#>'{state,sources,0}' @> '{"usedKg":93.50,"maxKg":112.33,"maxBoxes":0}';
  assert context#>'{state,sources,1}' @> '{"usedKg":null,"maxKg":0.86,"maxBoxes":0,"needsUnusedConfirmation":true}';
  assert context->'state' @> '{"labelKg":82.96,"labelBoxes":21}';
  perform pg_temp.reject_carry(token, prefix, jsonb_build_array(include_used), version, '미사용');
  perform pg_temp.reject_carry(token, prefix, jsonb_build_array(include_used, exclude_unused - 'unusedConfirmed'), version, '미사용');
  perform pg_temp.reject_carry(token, prefix, jsonb_build_array(include_unused || '{"unusedConfirmed":false}'), version, '미사용');
  perform pg_temp.reject_carry(token, prefix, jsonb_build_array(exclude_unused), version, '이월');
  perform pg_temp.reject_carry(token, prefix, jsonb_build_array(include_used, include_unused || '{"qty":0.87}'), version, '상한');

  -- Simulate a journal change after the dialog opened, then restore the fixture.
  begin
    update public.production_entries set raw = jsonb_set(entry, '{inputs,0,qty}', '94') where id = pid;
    perform pg_temp.reject_carry(token, prefix, jsonb_build_array(include_used, exclude_unused), version, '변경');
    update public.production_entries set raw = jsonb_set(entry, '{inputs}', jsonb_build_array(used, used)) where id = pid;
    context := public.dbmt_erp_get_work_order_carryover(token, prefix);
    assert context#>'{state,canCarry}' = 'false'::jsonb, 'Duplicate production rows must not be confirmable as unused';
    update public.production_entries set raw = jsonb_set(entry, '{inputs}', jsonb_build_array(used, (processed_stock - 'stockRowId' - 'key') || '{"qty":0.2}')) where id = pid;
    context := public.dbmt_erp_get_work_order_carryover(token, prefix);
    assert context#>'{state,canCarry}' = 'false'::jsonb, 'An unidentifiable input on the same lot is not proof of non-use';
    update public.production_entries set raw = jsonb_set(entry, '{inputs}', jsonb_build_array(used,
      (processed_stock - 'stockRowId') || '{"sourceStockKey":"qa-old-key","qty":0.2}')) where id = pid;
    assert public.dbmt_work_order_carry_state(prefix)->'canCarry' = 'false'::jsonb, 'A changed legacy key must stay blocked';
    update public.production_entries set raw = jsonb_set(entry, '{inputs}', jsonb_build_array(used,
      processed_stock || jsonb_build_object('stockRowId',prefix || '_other_stock','qty',0.2))) where id = pid;
    context := public.dbmt_erp_get_work_order_carryover(token, prefix);
    assert context#>'{state,canCarry}' = 'true'::jsonb and context#>'{state,sources,1,needsUnusedConfirmation}' = 'true'::jsonb,
      'Another identified stock row may share both a product and a lot';
    perform pg_temp.reject_carry(token, prefix, jsonb_build_array(include_used, exclude_unused), version, '변경');
    raise sqlstate 'Z0001' using message = 'Revert journal edits';
  exception when sqlstate 'Z0001' then null;
  end;

  -- Test each choice against the same starting state. Undo each success before the next.
  for selected in select * from (values
    (jsonb_build_array(include_used, exclude_unused)),
    (jsonb_build_array(include_used, include_unused)),
    (jsonb_build_array(include_unused))
  ) as choices(payload) loop
    begin
      request_id := gen_random_uuid();
      response := public.dbmt_erp_carry_work_order(token, prefix, date '2026-12-07', selected, version, request_id);
      select e into strict child from jsonb_array_elements(response->'rows') e where e->>'id' = response->>'childId';
      assert child->'inputWeight' = (select to_jsonb(sum((s->>'qty')::numeric)) from jsonb_array_elements(selected) s);
      assert child->'sourceInputs' = (
        select jsonb_agg((plan->((s->>'index')::integer)) || jsonb_build_object('inputWeight',s->'qty','boxCount',s->'boxCount') order by n)
        from jsonb_array_elements(selected) with ordinality a(s,n) where (s->>'qty')::numeric > 0
      ), 'Only selected source identities/weights belong to the child';
      assert child->'sourceStock' = child#>'{sourceInputs,0,sourceStock}' and child->>'lot' = lot;
      assert (select e#>'{_carryoverTo,confirmedUnusedIndexes}' from jsonb_array_elements(response->'rows') e where e->>'id' = prefix) = '[1]'::jsonb;
      assert public.dbmt_erp_carry_work_order(token, prefix, date '2026-12-07', selected, version, request_id)
        @> jsonb_build_object('childId', child->'id', 'alreadyCarried',true);
      assert (select count(*) from public.app_data a, jsonb_array_elements(a.payload) o
        where a.key = 'workOrders' and o#>>'{_carryoverFrom,id}' = prefix) = 1;
      assert (select raw from public.production_entries where id = pid) = entry;
      assert (select c.baseline from public.label_production_completions c where c.production_id = pid) = original_baseline;
      assert (select jsonb_agg(to_jsonb(t) order by t.id) from public.transactions t
        where t.prod_id = pid or t.raw->>'stockRowId' in (raw_stock->>'key',processed_stock->>'key')) = ledger_before;
      assert (select jsonb_agg(data order by id) from label_print_private.outer_print_logs where work_order_id = prefix) = labels_before;
      raise sqlstate 'Z0001' using message = 'Revert carry for next choice';
    exception when sqlstate 'Z0001' then null;
    end;
  end loop;
end;
$check$;
rollback;
