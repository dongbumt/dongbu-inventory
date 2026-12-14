-- Isolated test transaction. Requires the normal stock, production and PDA guards.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare
  prefix text:='qa_memo_'||replace(gen_random_uuid()::text,'-','');
  actor uuid:=gen_random_uuid();
  qa_role uuid:=gen_random_uuid();
  token text:=prefix||gen_random_uuid()::text;
  archived_id uuid:=gen_random_uuid();
  pda_batch uuid:=gen_random_uuid();
  pid text:=prefix||'_prod';
  receipt_id text:=prefix||'_receipt';
  output jsonb:=jsonb_build_object('product',prefix,'lot',prefix,'stockRowId',prefix,'qty',12,'price',5000,
                                  'note','기존 생산 비고','welstorySpecId',archived_id);
  entry jsonb:=jsonb_build_object('id',pid,'date','2026-12-10','product',prefix,'inputs','[]'::jsonb,
                                 'outputs',jsonb_build_array(output));
  receipt jsonb:=jsonb_build_object('id',receipt_id,'_prodId',pid,'_isProdOut',true,'product',prefix,'lot',prefix,
    'type','생산입고','date','2026-12-10','stockRowId',prefix,'stockNote','기존 생산 비고','note','생산완료',
    'weight',12,'boxCount',2,'price',5000,'welstorySpecId',archived_id);
  request jsonb:=jsonb_build_object('id',receipt_id,'stockRowId',prefix,'stockNote','기존 생산 비고');
  legacy jsonb:=jsonb_build_object('id',prefix||'_legacy','stockRowId','','stockNote','');
  result jsonb;
  changed jsonb;
begin
  insert into public.erp_roles(id,code,name) values(qa_role,prefix,'재고 비고 QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(actor,prefix,'QA','unused',qa_role);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_update) values(qa_role,'stock',true,false),(qa_role,'production',true,true);
  insert into public.erp_user_sessions(token_hash,user_id,expires_at) values(encode(extensions.digest(token,'sha256'),'hex'),actor,now()+interval '15 min');
  insert into public.production_entries(id,work_date,product,raw) values(pid,'2026-12-10',prefix,entry);
  insert into public.transactions(id,date,type,product,lot,prod_id,weight,price,raw)
    values(receipt_id,'2026-12-10','생산입고',prefix,prefix,pid,12,5000,receipt),
          (legacy->>'id','2026-12-10','입고',prefix,prefix,null,1,4000,legacy||'{"note":"거래 비고"}'),
          (prefix||'_sale','2026-12-11','출고',prefix,prefix,null,6,6000,request||'{"stockNote":"기존 출고 비고"}');
  assert public.dbmt_erp_save_stock_note('invalid',jsonb_build_array(request),'수정')->>'code'='session_expired';
  assert public.dbmt_erp_save_stock_note(token,jsonb_build_array(request),'수정')->>'code'='permission_denied';
  update public.erp_role_permissions set can_update=true where role_id=qa_role and menu_code='stock';
  result:=public.dbmt_erp_save_stock_note(token,jsonb_build_array(request),' 큐브 ');
  changed:=result#>'{rows,0}';
  assert changed->>'stockNote'='큐브' and changed->>'_stockNoteBeforeEdit'='기존 생산 비고';
  assert not changed ? 'welstorySpecId' and changed->>'_welstorySpecIdBeforeEdit'=archived_id::text;
  assert changed->>'note'='생산완료' and changed->>'weight'='12' and changed->>'boxCount'='2';
  assert (select raw=entry from public.production_entries where id=pid);
  assert (select raw->>'stockNote'='기존 출고 비고' from public.transactions where id=prefix||'_sale');
  begin
    perform public.dbmt_erp_save_stock_note(token,jsonb_build_array(legacy,request),'중복 저장');
    assert false,'stale edit accepted';
  exception when raise_exception then
    if position('다시 조회' in sqlerrm)=0 then raise; end if;
  end;
  assert (select raw->>'stockNote'='' from public.transactions where id=legacy->>'id');
  result:=public.dbmt_erp_save_stock_note(token,jsonb_build_array(legacy),'입고 재고 비고');
  assert result#>>'{rows,0,note}'='거래 비고' and result#>>'{rows,0,stockNote}'='입고 재고 비고';
  result:=public.dbmt_erp_save_production(token,entry,jsonb_build_array(receipt),pid);
  assert result->>'ok'='true' and result#>>'{costLinkedTransactions,0,stockNote}'='큐브';
  result:=public.dbmt_erp_save_stock_note(token,jsonb_build_array(changed),'');
  assert result#>>'{rows,0,stockNote}'='' and result#>>'{rows,0,_stockNoteEdited}'='true';
  assert result#>>'{rows,0,_stockNoteBeforeEdit}'='기존 생산 비고';
  insert into pda_private.raw_batches(id,user_id,request) values(pda_batch,actor,'{"mode":"inbound"}');
  insert into public.transactions(id,date,type,product,lot,weight,price,raw)
    select prefix||'_pda_'||i,'2026-12-10','입고',prefix,prefix,10,4200,
      jsonb_build_object('id',prefix||'_pda_'||i,'stockRowId',prefix||'_source_'||i,'weight',10,'boxCount',1,
        '_pdaRawRequestId',pda_batch,'_pdaAction','receive')
    from generate_series(1,2) i;
  update pda_private.raw_batches set result='{"ok":true}' where id=pda_batch;
  select jsonb_agg(jsonb_build_object('id',id,'stockRowId',raw->>'stockRowId','stockNote',''))
    into request from public.transactions where raw->>'_pdaRawRequestId'=pda_batch::text;
  result:=public.dbmt_erp_save_stock_note(token,request,'PDA 묶음');
  assert jsonb_array_length(result->'rows')=2;
  assert (select count(*)=2 from public.transactions where raw->>'_pdaRawRequestId'=pda_batch::text
    and raw->>'stockNote'='PDA 묶음' and weight=10 and price=4200 and raw->>'boxCount'='1');
  assert not exists(select from pda_private.raw_receipt_context where transaction_xid=txid_current());
end;
$test$;
rollback;
