-- Exercise the normal save and carry RPCs with isolated fixtures. All writes are rolled back.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '40s';
set local plpgsql.check_asserts = on;

create function pg_temp.save_carry_edit(token text, previous jsonb, candidate jsonb)
returns jsonb language plpgsql as $$
declare answer jsonb; saved jsonb;
begin
  answer := public.dbmt_erp_write_work_order(token, candidate, md5(previous::text), false);
  if answer->>'ok' is distinct from 'true' then raise exception 'Save failed: %', answer->>'message'; end if;
  select o into strict saved from jsonb_array_elements(answer->'rows') o where o->>'id' = candidate->>'id';
  return saved;
end;
$$;

create function pg_temp.require_rejected(token text, original jsonb, candidate jsonb)
returns void language plpgsql as $$
begin
  perform pg_temp.save_carry_edit(token, original, candidate);
  assert false, 'Unexpected successful modification of protected data';
exception when raise_exception then null;
end;
$$;

do $check$
declare
  role_id uuid := gen_random_uuid(); user_id uuid := gen_random_uuid();
  prefix text := 'qa_carry_add_' || left(replace(gen_random_uuid()::text, '-', ''),16);
  token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  stock_a jsonb := jsonb_build_object('stockRowId',prefix||'_a','key',prefix||'_a','product','부채살','lot','LOT-A','stockBoxes',12);
  stock_b jsonb := jsonb_build_object('stockRowId',prefix||'_b','key',prefix||'_b','product','부채살(작업)','lot','LOT-A','stockBoxes',0);
  stock_c jsonb := jsonb_build_object('stockRowId',prefix||'_c','key',prefix||'_c','product','부채살','lot','LOT-C','stockBoxes',2);
  base_inputs jsonb := jsonb_build_array(
    jsonb_build_object('sourceStock',stock_a,'sourceStockKey',stock_a->'key','inputWeight',112.33,'boxCount',0),
    jsonb_build_object('sourceStock',stock_b,'sourceStockKey',stock_b->'key','inputWeight',0.86,'boxCount',0)
  );
  addition jsonb := jsonb_build_object('sourceStock',stock_c,'sourceStockKey',stock_c->'key','inputWeight',10.5,'boxCount',1);
  parent jsonb := jsonb_build_object('id',prefix,'date','2026-12-06','product','부채살(작업)','lot','LOT-A','outputLotSelectionVersion',1,
    'outputLots',jsonb_build_array('LOT-A'),'defaultOutputLot','LOT-A','sourceInputs',base_inputs,
    'sourceStock',stock_a,'sourceStockKey',stock_a->'key','inputWeight',113.19,'inputBoxCount',0);
  response jsonb; state jsonb; request jsonb; initial_child jsonb; child jsonb; saved jsonb; changed jsonb; restored jsonb; grandchild jsonb;
  legacy boolean;
begin
  insert into public.erp_roles(id,code,name) values(role_id,prefix,'QA carry input edits');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(user_id,prefix,prefix,'unused',role_id);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    values(role_id,'workorders',true,true,true);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),user_id,now()+interval '1 hour');
  perform pg_advisory_xact_lock(36100910);
  perform pg_advisory_xact_lock(40100914);
  update public.app_data set payload = payload || jsonb_build_array(parent) where key='workOrders';
  state := public.dbmt_erp_get_work_order_carryover(token,prefix);
  response := public.dbmt_erp_carry_work_order(token,prefix,date '2026-12-07',
    '[{"index":0,"qty":112.33,"boxCount":0},{"index":1,"qty":0.86,"boxCount":0}]',state->>'stateVersion',gen_random_uuid());
  select o into strict initial_child from jsonb_array_elements(response->'rows') o where o->>'id'=response->>'childId';
  assert initial_child#>'{_carryoverFrom,lockedSourceCount}'='2'::jsonb;
  for legacy in select unnest(array[true,false]) loop
    begin
      child:=initial_child;
      if legacy then
        child := child #- '{_carryoverFrom,lockedSourceCount}';
        update public.app_data set payload=(select jsonb_agg(case when o->>'id'=child->>'id' then child else o end order by n)
          from jsonb_array_elements(payload) with ordinality a(o,n)) where key='workOrders';
      end if;
      request := child || jsonb_build_object('sourceInputs',base_inputs||jsonb_build_array(addition),'inputWeight',123.69,'inputBoxCount',1);
      perform pg_temp.require_rejected(token,child,jsonb_set(request,'{_carryoverFrom,lockedSourceCount}','1'));
      saved := pg_temp.save_carry_edit(token,child,request);
      assert saved#>'{_carryoverFrom,lockedSourceCount}'='2'::jsonb and saved->'sourceInputs'=request->'sourceInputs';
      assert pg_temp.save_carry_edit(token,child,request)=saved, 'Retry after lost response should remember the inherited count';
      perform pg_temp.require_rejected(token,saved,jsonb_set(saved,'{sourceInputs,0,inputWeight}','112'));
      perform pg_temp.require_rejected(token,saved,jsonb_set(saved,'{sourceInputs,1,boxCount}','1'));
      perform pg_temp.require_rejected(token,saved,jsonb_set(saved,'{sourceInputs,0,sourceStock,lot}','"other"'));
      perform pg_temp.require_rejected(token,saved,jsonb_set(saved,'{sourceInputs}',(saved->'sourceInputs')-0));
      perform pg_temp.require_rejected(token,saved,jsonb_set(saved,'{sourceInputs,2}',base_inputs->0));
      perform pg_temp.require_rejected(token,saved,jsonb_set(saved,'{inputWeight}','1'));
      perform pg_temp.require_rejected(token,saved,jsonb_set(saved,'{sourceStock}',stock_c));

      changed := jsonb_set(saved,'{sourceInputs,2,inputWeight}','9.5') || '{"inputWeight":122.69}';
      changed := pg_temp.save_carry_edit(token,saved,changed);
      response := public.dbmt_erp_write_work_order(token,saved||'{"title":"stale"}',md5(saved::text),false);
      assert response->'conflict'='true'::jsonb, 'A stale editor must not overwrite changed additions';
      restored := pg_temp.save_carry_edit(token,changed,changed||jsonb_build_object('sourceInputs',base_inputs,'inputWeight',113.19,'inputBoxCount',0));
      assert restored->'sourceInputs'=base_inputs and restored#>'{_carryoverFrom,lockedSourceCount}'='2'::jsonb;
      saved := pg_temp.save_carry_edit(token,restored,restored||jsonb_build_object('sourceInputs',base_inputs||jsonb_build_array(addition),'inputWeight',123.69,'inputBoxCount',1));

      state := public.dbmt_erp_get_work_order_carryover(token,saved->>'id');
      response := public.dbmt_erp_carry_work_order(token,saved->>'id',date '2026-12-08','[{"index":2,"qty":5,"boxCount":1}]',
        state->>'stateVersion',gen_random_uuid());
      select o into strict grandchild from jsonb_array_elements(response->'rows') o where o->>'id'=response->>'childId';
      assert grandchild#>'{_carryoverFrom,lockedSourceCount}'='1'::jsonb and grandchild#>'{sourceInputs,0,sourceStock}'=stock_c;
      perform pg_temp.require_rejected(token,grandchild,jsonb_set(grandchild,'{sourceInputs,0,inputWeight}','4'));
      raise sqlstate 'Z0001' using message='Reset private fixture for next case';
    exception when sqlstate 'Z0001' then null;
    end;
  end loop;
end;
$check$;
rollback;
