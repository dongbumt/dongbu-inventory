-- A scanned raw shipment is already posted. Change only its customer, without
-- re-running stock allocation, re-pricing the sale or changing scan chronology.
-- Called under checked_inventory_save's session, locks and inventory revision.
create function erp_ledger_private.correct_raw_shipment_partner(
  p_token text, p_rows jsonb, p_delete_ids jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  target uuid;
  partner text:=btrim(p_rows#>>'{0,trader}');
  originals text[];
  shipment public.transactions%rowtype;
  row_data jsonb;
  corrected jsonb;
  linked uuid;
  results jsonb:='[]'::jsonb;
  prior_name text;
  prior_id uuid;
  batch text;
begin
  if public.dbmt_erp_has_permission(p_token,'transactions','update') is not true then
    return public.dbmt_erp_permission_denied(actor,'transactions','update');
  end if;
  if jsonb_array_length(p_rows) not between 1 and 500
     or coalesce(p_delete_ids,'[]'::jsonb)<>'[]'::jsonb then
    raise exception 'PDA 원료육 출고 거래처는 다른 작업과 별도로 수정해주세요.';
  end if;
  select array_agg(distinct item->>'id') into originals from jsonb_array_elements(p_rows) item;
  if cardinality(originals)<>jsonb_array_length(p_rows) then
    raise exception '같은 원료육 출고를 중복으로 수정할 수 없습니다.';
  end if;
  begin
    select id into strict target from public.business_partners
      where name=partner and active and trade_type in ('매출','매입/매출') for share;
  exception
    when no_data_found then raise exception '등록된 매출 또는 매입/매출 거래처를 선택해주세요.';
    when too_many_rows then raise exception '동일한 이름의 거래처가 여러 개입니다. 거래처 정보를 확인해주세요.';
  end;
  perform public.dbmt_erp_authorize_legacy(p_token,'transactions','update');

  for row_data in select value from jsonb_array_elements(p_rows) loop
    select * into shipment from public.transactions t
      where t.id=row_data->>'id' and t.deleted_at is null and t.type='출고'
        and t.raw->>'_pdaAction'='ship' and nullif(t.raw->>'_pdaRawRequestId','') is not null
        and nullif(t.raw->>'_pdaRawPackageId','') is not null for update;
    if not found then raise exception 'PDA 원료육 출고 원본을 확인해주세요.';end if;
    if batch is null then
      batch:=shipment.raw->>'_pdaRawRequestId';
      prior_name:=shipment.trader;
      prior_id:=shipment.business_partner_id;
    end if;
    -- A note or unit-price edit may have refreshed only the server audit stamp.
    -- Preserve it from the database. Never apply the client's copies of stock fields.
    if shipment.raw->>'_pdaRawRequestId' is distinct from batch
       or shipment.trader is distinct from prior_name or shipment.business_partner_id is distinct from prior_id
       or row_data->>'trader' is distinct from partner
       or (row_data-array['trader','_serverAudit']) is distinct from (shipment.raw-array['trader','_serverAudit']) then
      raise exception 'PDA 원료육 출고의 거래처만 변경할 수 있습니다. 목록을 다시 조회해주세요.';
    end if;
    insert into pda_private.shipment_edit_context(transaction_xid,transaction_id) values(txid_current(),shipment.id);
    -- The existing business-partner trigger also sets business_partner_id and raw.businessPartnerId.
    update public.transactions set trader=partner,raw=raw||jsonb_build_object('trader',partner,'traderId',target)
      where id=shipment.id returning raw,business_partner_id into corrected,linked;
    delete from pda_private.shipment_edit_context where transaction_xid=txid_current() and transaction_id=shipment.id;
    if linked is distinct from target or corrected is distinct from
        (shipment.raw||jsonb_build_object('trader',partner,'traderId',target,'businessPartnerId',target)) then
      raise exception '원료육 출고 거래처를 정확히 연결하지 못했습니다. 거래처 정보를 확인해주세요.';
    end if;
    results:=results||jsonb_build_array(corrected);
  end loop;

  insert into public.change_logs(entity,action,entity_id,summary,payload)
    values('거래내역','수정',p_rows#>>'{0,id}',format('PDA 원료육 출고 %s건 거래처 %s → %s',cardinality(originals),prior_name,partner),
      jsonb_build_object('userId',actor,'transactionIds',originals,'beforeTrader',prior_name,'beforeTraderId',prior_id,
        'trader',partner,'traderId',target));
  return jsonb_build_object('ok',true,'transactions',cardinality(originals),'updatedPdaShipments',results);
end;
$$;
revoke all on function erp_ledger_private.correct_raw_shipment_partner(text,jsonb,jsonb) from public,anon,authenticated;

-- Keep the guard closed for ordinary upserts. Only the current box can be edited
-- inside the private shipment context. dbmt_assign_business_partner fires later.
do $patch$
declare
  body text;
  anchor text;
begin
  body:=pg_get_functiondef('pda_private.protect_raw_stock()'::regprocedure);
  anchor:=$a$if before#>>'{raw,_pdaRawRequestId}' is not null and (tg_op='DELETE' or$a$;
  if array_length(string_to_array(body,anchor),1)<>2 then raise exception 'Unexpected raw stock guard';end if;
  execute replace(body,anchor,$b$if tg_op='UPDATE' and old.type='출고' and old.raw->>'_pdaAction'='ship'
    and old.raw ?& array['_pdaRawRequestId','_pdaRawPackageId']
    and new.trader is distinct from old.trader and new.trader=new.raw->>'trader'
    and (after-array['trader','raw'])=(before-array['trader','raw'])
    and (new.raw-array['trader','traderId'])=(old.raw-array['trader','traderId'])
    and exists(select 1 from pda_private.shipment_edit_context c
      where c.transaction_xid=txid_current() and c.transaction_id=old.id)
  then return new;end if;
  $b$||anchor);

  body:=pg_get_functiondef('erp_ledger_private.checked_inventory_save(text,text,text,jsonb,jsonb,jsonb,text,uuid)'::regprocedure);
  anchor:=$a$when 'transactions' then return public.dbmt_erp_save_transactions(p_token,p_rows,p_delete_ids);$a$;
  if array_length(string_to_array(body,anchor),1)<>2 then raise exception 'Unexpected checked transaction writer';end if;
  execute replace(body,anchor,$b$when 'transactions' then
      if exists(select 1 from jsonb_array_elements(p_rows) r join public.transactions t on t.id=r->>'id'
        where t.deleted_at is null and t.type='출고' and t.raw ? '_pdaRawRequestId'
          and t.raw->>'_pdaAction'='ship' and t.trader is distinct from r->>'trader') then
        return erp_ledger_private.correct_raw_shipment_partner(p_token,p_rows,p_delete_ids);
      end if;
      return public.dbmt_erp_save_transactions(p_token,p_rows,p_delete_ids);$b$);
end;
$patch$;
