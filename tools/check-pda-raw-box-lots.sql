-- Disposable local database after the PDA migrations. Roll back every fixture.
begin;
set local lock_timeout='1s';
set local plpgsql.check_asserts=on;
do $qa$
declare
  actor uuid:=gen_random_uuid();
  role_key uuid:=gen_random_uuid();
  partner uuid:=gen_random_uuid();
  pid text:='qa_'||left(actor::text,8);
  token text:=gen_random_uuid()::text;
  batch uuid:=gen_random_uuid();
  other uuid;
  a text:='001234567890';
  b text:='001234567891';
  new_source text:='stock_'||pid;
  codes jsonb;
  manual jsonb;
  items jsonb;
  bad jsonb;
  result jsonb;
  reply jsonb;
  scanned jsonb;
  shipment jsonb;
  k integer;
begin
  insert into public.erp_roles(id,code,name) values(role_key,pid,'PDA LOT QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id)
    values(actor,pid,'PDA LOT QA','unused',role_key);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create)
    values(role_key,'pda',true,true);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '1 hour');
  insert into public.business_partners(id,code,name,trade_type)
    values(partner,'QA'||upper(left(actor::text,8)),pid,'매입/매출');
  update public.app_data set payload=payload||jsonb_build_array(jsonb_build_object(
    'id',pid,'name',pid,'kind','원료육','origin','미국산','storage','냉동','packunit',''))
    where key='labelProducts';

  -- Four unique GS1 boxes, 10 kg each. AI 10 is a manufacturer's batch,
  -- never the separate trace number supplied by the operator.
  select jsonb_agg(jsonb_build_object(
    'barcode','0102000000000008310200100021'||left(actor::text,8)||n||chr(29)||'10FACTORY',
    'rule','gs1','labelWeight',10,'revision',0,'checked',true,'lot',case when n=2 then b else a end)
    order by n) into codes from generate_series(1,4) n;
  manual:=jsonb_build_object('barcode','DR1'||lpad(floor(random()*1e12)::bigint::text,26,'0'),
    'rule','manual:v1','manualWeight',3.25,'manualUnit','KG','labelWeight',3.25,
    'revision',0,'checked',true,'lot',b);
  items:=(codes-3)||jsonb_build_array(manual);

  -- Reject partial lists, invalid types/lengths, ambiguous modes and a
  -- duplicate physical box even if it was paired to a different LOT.
  for bad in select v from (values
    (items#-'{0,lot}'),(items#-'{3,lot}'),
    (jsonb_set(items,'{1,lot}','null')),(jsonb_set(items,'{1,lot}','123')),
    (jsonb_set(items,'{1,lot}','" "')),(jsonb_set(items,'{1,lot}',to_jsonb(repeat('1',101)))),
    (jsonb_set(items,'{1,lot}',to_jsonb(' '||a))),(jsonb_set(items,'{1,lot}',to_jsonb(a||chr(29)||b))),
    (jsonb_set(items,'{3,lot}',manual->'barcode')),
    (items||jsonb_build_array((codes->0)||jsonb_build_object('lot',b)))
  ) t(v) loop
    other:=gen_random_uuid();
    begin
      perform public.dbmt_pda_raw_commit(token,other,'inbound','가공장',partner,current_date,bad,pid,'',null,5300,'');
      assert false,'invalid box LOT request accepted';
    exception when raise_exception then null;
    end;
    assert not exists(select 1 from pda_private.raw_batches where id=other);
    assert not exists(select 1 from pda_private.raw_manual_labels where request_id=other);
  end loop;
  begin
    perform public.dbmt_pda_raw_commit(token,gen_random_uuid(),'inbound','가공장',partner,current_date,items,pid,a,null,5300,'');
    assert false,'both common LOT and box LOT accepted';
  exception when raise_exception then null;
  end;

  result:=public.dbmt_pda_raw_commit(token,batch,'inbound','가공장',partner,current_date,items,pid,'',null,5300,'');
  assert result->>'requestId'=batch::text and (result->>'count')::int=4 and (result->>'weight')::numeric=33.25;
  assert result#>>'{items,3,barcode}'=manual->>'barcode' and result#>>'{items,3,entryKind}'='manual';
  assert (select count(*)=2 and count(distinct raw->>'stockRowId')=2
    and sum(weight) filter(where lot=a)=20 and sum(weight) filter(where lot=b)=13.25
    and bool_and((raw->>'boxCount')::int=2 and jsonb_array_length(raw->'_pdaRawBoxes')=2
      and price=5300 and raw->>'traderId'=partner::text and pda_private.balance(raw->>'stockRowId','가공장')=weight)
    from public.transactions where deleted_at is null and raw->>'_pdaRawRequestId'=batch::text);
  for k in 0..3 loop
    scanned:=public.dbmt_pda_raw_resolve(token,items->k->>'barcode','outbound',null,null,null,'auto','동부엠티',false)->'item';
    assert scanned->>'lot'=items->k->>'lot' and result->'items'->k->>'lot'=items->k->>'lot';
    assert scanned->>'id'=result->'items'->k->>'id'
      and result->'items'->k->'weight'=items->k->'labelWeight';
    assert exists(select 1 from pda_private.raw_events e
      join pda_private.raw_packages p on p.id=e.package_id
      join public.transactions t on t.raw->>'stockRowId'=p.source_id and t.deleted_at is null
      where e.batch_id=batch and e.action='receive' and p.id=scanned->>'id' and p.product_id=pid
        and p.snapshot->>'lot'=t.lot and t.lot=items->k->>'lot' and p.source_id=scanned->>'stockRowId'
        and t.id=result->'items'->k->>'transactionId');
  end loop;
  reply:=public.dbmt_pda_raw_commit(token,batch,'inbound','가공장',partner,current_date,items,pid,'',null,5300,'');
  assert reply->>'alreadySaved'='true' and reply->'items'=result->'items';
  begin
    perform public.dbmt_pda_raw_commit(token,batch,'inbound','가공장',partner,current_date,
      jsonb_set(items,'{1,lot}',to_jsonb(a)),pid,'',null,5300,'');
    assert false,'same request with changed LOT accepted';
  exception when raise_exception then
    assert sqlerrm like '%요청번호%';
  end;
  assert (select count(*)=4 from pda_private.raw_events where batch_id=batch);
  assert exists(select 1 from jsonb_array_elements(public.dbmt_pda_raw_history(token)->'rows') r
    where r->>'id'=batch::text and r#>'{result,items}'=result->'items');

  -- A valid fresh box followed by an already received box must save neither.
  other:=gen_random_uuid();
  begin
    perform public.dbmt_pda_raw_commit(token,other,'inbound','가공장',partner,current_date,
      jsonb_build_array(codes->3,codes->1),pid,'',null,5300,'');
    assert false,'partly duplicate batch accepted';
  exception when raise_exception then null;
  end;
  assert not exists(select 1 from pda_private.raw_batches where id=other);
  assert not exists(select 1 from public.transactions where raw->>'_pdaRawRequestId'=other::text);
  assert (select count(*)=4 from pda_private.raw_packages where product_id=pid);

  -- Existing-source binding and outbound scans must use their own LOT rules.
  insert into public.transactions(id,date,type,product,origin,lot,weight,price,stock_location,raw)
    values('tx_'||pid,current_date,'입고',pid,'미국산',a,10,5300,'가공장',
      jsonb_build_object('stockRowId',new_source,'labelProductId',pid,'lot',a,'boxCount',1));
  begin
    perform public.dbmt_pda_raw_commit(token,gen_random_uuid(),'inbound','가공장',null,current_date,
      jsonb_build_array(codes->3),pid,'',new_source,0,'');
    assert false,'box LOT allowed for existing-source binding';
  exception when raise_exception then null;
  end;
  reply:=public.dbmt_pda_raw_commit(token,gen_random_uuid(),'inbound','가공장',null,current_date,
    jsonb_build_array((codes->3)-'lot'),pid,a,new_source,0,'');
  assert reply#>>'{items,0,action}'='bind';
  scanned:=public.dbmt_pda_raw_lookup(token,codes->0->>'barcode','gs1')->'item';
  shipment:=jsonb_build_array((codes->0)||jsonb_build_object('revision',scanned->'revision','lot',b));
  begin
    perform public.dbmt_pda_raw_commit(token,gen_random_uuid(),'outbound','가공장',partner,current_date,
      shipment,null,'',null,0,'');
    assert false,'box LOT allowed for shipment';
  exception when raise_exception then null;
  end;
  reply:=public.dbmt_pda_raw_commit(token,gen_random_uuid(),'outbound','가공장',partner,current_date,
    shipment#-'{0,lot}',null,'',null,0,'');
  assert reply#>>'{items,0,lot}'=a;
  assert (select bool_and(pda_private.balance(raw->>'stockRowId','가공장')=case when lot=a then 10 else 13.25 end)
    from public.transactions where deleted_at is null and raw->>'_pdaRawRequestId'=batch::text);
  raise notice 'PASS: interleaved LOTs, grouped receipts, manual label, PDA lookups, replay, rollback, binding and shipment';
end;
$qa$;
rollback;
