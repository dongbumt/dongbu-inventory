-- Run after the migrations. Synthetic GS1 boxes only; never commit the fixture.
begin;
set local lock_timeout='1s';
set local plpgsql.check_asserts=on;
do $$
declare
  actor uuid:=gen_random_uuid();
  role_id uuid:=gen_random_uuid();
  partner uuid:=gen_random_uuid();
  key_id text:='qa_'||left(actor::text,8);
  token text:=gen_random_uuid()::text;
  batch uuid;
  n integer;
  items jsonb;
  result jsonb;
  started timestamptz;
  elapsed numeric;
  receipt text;
  source text;
begin
  assert not has_function_privilege('anon','pda_private.raw_receipt_has_dependencies(text[],text[])','execute');
  insert into public.erp_roles(id,code,name) values(role_id,key_id,'PDA receipt QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,key_id,'PDA receipt QA','unused',role_id);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create)
    values(role_id,'pda',true,true);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '1 hour');
  insert into public.business_partners(id,code,name,trade_type) values(partner,'QA'||upper(left(actor::text,8)),key_id,'매입');
  update public.app_data set payload=payload||jsonb_build_array(jsonb_build_object(
    'id',key_id,'name',key_id,'kind','원료육','origin','미국산','storage','냉동','packunit',''))
    where key='labelProducts';

  foreach n in array array[88,200] loop
    batch:=gen_random_uuid();
    -- 88 boxes across six manufacturing dates, then a single large group.
    select jsonb_agg(jsonb_build_object('barcode','01020000000000083201000'||
      case when i<=46 then '499' else '533' end||'11'||
      to_char(date '2026-07-29'+case when n=88 then i%6 else 0 end,'YYMMDD')||
      '21'||lpad((n*1000+i)::text,10,'0'),'rule','gs1','revision',0,
      'labelWeight',case when i<=46 then 22.63 else 24.18 end,'checked',true) order by i)
    into items from generate_series(1,n) i;
    started:=clock_timestamp();
    result:=public.dbmt_pda_raw_commit(token,batch,'inbound','가공장',partner,current_date,
      items,key_id,key_id,null,5300,'');
    elapsed:=round(extract(epoch from clock_timestamp()-started)*1000,1);
    perform set_config('qa.receipt_'||n,elapsed::text,true);
    assert elapsed<3000,format('%s boxes took %s ms',n,elapsed);
    assert (result->>'count')::int=n and (result->>'weight')::numeric=46*22.63+(n-46)*24.18;
    assert (select count(*)=n and count(distinct package_id)=n from pda_private.raw_events where batch_id=batch);
    assert (select count(*)=case when n=88 then 6 else 1 end and count(distinct proddate)=count(*)
      and sum(weight)=(result->>'weight')::numeric and sum((raw->>'boxCount')::int)=n
      and sum(jsonb_array_length(raw->'_pdaRawBoxes'))=n
      from public.transactions where raw->>'_pdaRawRequestId'=batch::text and deleted_at is null);
    assert (public.dbmt_pda_raw_commit(token,batch,'inbound','가공장',partner,current_date,
      items,key_id,key_id,null,5300,'')->>'alreadySaved')::boolean;
  end loop;

  receipt:=result#>>'{items,0,transactionId}';
  source:=result#>>'{items,0,stockRowId}';
  assert source is not null and not pda_private.raw_receipt_has_dependencies(array[key_id,source],array[receipt]);
  insert into label_print_private.outer_print_logs(id,work_order_id,code,data,seq,revision)
    overriding system value values(key_id,key_id,key_id,jsonb_build_object(
      'id',key_id,'workOrderId',key_id,'code',key_id,'inputs',jsonb_build_array(jsonb_build_object('stockRowId',source))),-1,-1);
  assert pda_private.raw_receipt_has_dependencies(array[key_id,source],array[receipt]);
  assert not pda_private.raw_receipt_has_dependencies(array[key_id],array[receipt]);
  update public.app_data set payload=payload||jsonb_build_array(jsonb_build_object(
    'sourceStock',jsonb_build_object('stockRowId',key_id))) where key='workOrders';
  assert pda_private.raw_receipt_has_dependencies(array['unused',key_id],array[receipt]);
end;
$$;
select current_setting('qa.receipt_88') as ms_88, current_setting('qa.receipt_200') as ms_200;
rollback;
