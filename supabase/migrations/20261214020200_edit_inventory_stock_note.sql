-- A stock note belongs to its receipt, including stock moved to a different
-- warehouse. Historical invoices and the production journal keep their own notes.
create function welstory_private.save_stock_note(p_token text,p_sources jsonb,p_note text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  requested jsonb;
  receipt public.transactions%rowtype;
  memo text:=btrim(p_note);
  first_memo text;
  first_spec text;
  updated jsonb;
  saved jsonb:='[]'::jsonb;
begin
  if actor is null then
    return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.');
  end if;
  if not public.dbmt_erp_has_permission(p_token,'stock','view')
     or not public.dbmt_erp_has_permission(p_token,'stock','update') then
    return public.dbmt_erp_permission_denied(actor,'stock','update');
  end if;
  if memo is null or length(memo)>160 or memo ~ '[[:cntrl:]]' then
    raise exception '재고 비고를 한 줄로 160자 이내로 입력해주세요.';
  end if;
  if jsonb_typeof(p_sources) is distinct from 'array' or jsonb_array_length(p_sources) not between 1 and 500
      or (select count(distinct e->>'id') from jsonb_array_elements(p_sources) e)<>jsonb_array_length(p_sources) then
    raise exception '수정할 입고 내역을 확인해주세요.';
  end if;
  perform pg_advisory_xact_lock(36100910);
  for requested in select v from jsonb_array_elements(p_sources) v order by v->>'id' loop
    select * into receipt from public.transactions t where t.id=requested->>'id' and t.deleted_at is null
      and t.type in ('입고','생산입고') and not (t.raw ? '_pdaRequestId')
      and t.raw->>'_pdaProvisional' is distinct from 'true' for update;
    if not found or coalesce(receipt.raw->>'stockRowId','') is distinct from requested->>'stockRowId'
       or coalesce(receipt.raw->>'stockNote','') is distinct from requested->>'stockNote'
       or coalesce(receipt.raw->>'_stockNoteEdited','false')<>coalesce(requested->>'_stockNoteEdited','false') then
      raise exception '원본 재고 또는 비고가 변경되었습니다. 재고를 다시 조회한 뒤 수정해주세요.';
    end if;
    first_memo:=coalesce(receipt.raw->>'_stockNoteBeforeEdit',receipt.raw->>'stockNote','');
    first_spec:=coalesce(receipt.raw->>'_welstorySpecIdBeforeEdit',receipt.raw->>'welstorySpecId','');
    updated:=(receipt.raw-'welstorySpecId')||jsonb_build_object('stockNote',memo,'_stockNoteEdited',true,
      '_stockNoteBeforeEdit',first_memo,'_welstorySpecIdBeforeEdit',first_spec);
    if first_spec<>'' and memo<>'' and exists(
      select 1 from welstory_private.spec_links m
      cross join lateral jsonb_array_elements_text(welstory_private.all_presets(m)||m.aliases) a(v)
      where m.spec_id::text=first_spec and welstory_private.match_key(v)=welstory_private.match_key(memo)
        and m.product_id=coalesce(nullif(receipt.raw->>'labelProductId',''),nullif(receipt.raw->>'productId',''),m.product_id)
    ) then
      updated:=updated||jsonb_build_object('welstorySpecId',first_spec);
    end if;
    if updated<>receipt.raw then
      -- The PDA guard only accepts a correction for this exact receipt in the
      -- current transaction. No caller-provided receipt fields are written.
      if receipt.type='입고' and receipt.raw ? '_pdaRawRequestId' then
        insert into pda_private.raw_receipt_context values(txid_current(),receipt.id);
      end if;
      update public.transactions set raw=updated,updated_at=clock_timestamp()
        where id=receipt.id returning raw into updated;
      if receipt.type='입고' and receipt.raw ? '_pdaRawRequestId' then
        delete from pda_private.raw_receipt_context where transaction_xid=txid_current() and transaction_id=receipt.id;
      end if;
      insert into public.change_logs(entity,action,entity_id,summary,payload)
        values('재고현황','비고 수정',receipt.id,receipt.product,
          jsonb_build_object('userId',actor,'before',receipt.raw->'stockNote','after',memo,
            'previousSpecId',receipt.raw->'welstorySpecId','nextSpecId',updated->'welstorySpecId'));
    end if;
    saved:=saved||jsonb_build_array(updated);
  end loop;
  return jsonb_build_object('ok',true,'rows',saved,'productions','[]'::jsonb);
end;
$$;
create function public.dbmt_erp_save_stock_note(p_token text,p_sources jsonb,p_note text)
returns jsonb language sql security invoker set search_path='' as $$
  select welstory_private.save_stock_note(p_token,p_sources,p_note)
$$;
revoke all on function public.dbmt_erp_save_stock_note(text,jsonb,text),
  welstory_private.save_stock_note(text,jsonb,text) from public,anon,authenticated;
grant execute on function public.dbmt_erp_save_stock_note(text,jsonb,text),
  welstory_private.save_stock_note(text,jsonb,text) to anon,authenticated;

-- Saving a production entry regenerates its receipt rows. Keep an inventory
-- override when the original production memo and selected spec are unchanged.
-- Use the permanent source ID or, for legacy entries, the unchanged transaction
-- ID and item identity. Never transfer a memo to a replacement product.
create or replace function public.dbmt_erp_save_production(p_token text,p_entry jsonb default null,p_transaction_rows jsonb default '[]'::jsonb,p_replace_id text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;usage jsonb;usr uuid:=public.dbmt_erp_session_user(p_token);
  pid text:=coalesce(nullif(btrim(p_replace_id),''),p_entry->>'id');
  edits jsonb;
  restored jsonb;
begin
  if usr is null then return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자 로그인이 만료되었습니다.');end if;
  perform pg_advisory_xact_lock(36100910);
  if p_entry->>'id'=pid then
    select jsonb_agg(t.raw) into edits from public.transactions t
      where t.deleted_at is null and t.type='생산입고' and coalesce(t.prod_id,t.raw->>'_prodId')=pid
        and t.raw->>'_stockNoteEdited'='true';
  end if;
  insert into pda_private.raw_production_context values(txid_current(),'erp',pid,null,usr,
    coalesce((select jsonb_agg(jsonb_build_object('sourceId',t.raw->>'stockRowId','location',coalesce(nullif(t.stock_location,''),'가공장'),'weight',t.weight))
      from public.transactions t where coalesce(t.prod_id,t.raw->>'_prodId')=pid and t.type='사용' and t.deleted_at is null),'[]'::jsonb));
  result:=pda_private.save_production_before_raw_use(p_token,p_entry,p_transaction_rows,p_replace_id);
  if result->>'ok'='true' and pid is not null then usage:=pda_private.sync_raw_production(pid);end if;
  delete from pda_private.raw_production_context where transaction_id=txid_current();
  if result->>'ok'='true' and edits is not null then
    with changed as (
      update public.transactions t set raw=(t.raw-'welstorySpecId') || jsonb_strip_nulls(jsonb_build_object(
        'stockNote',e->'stockNote','welstorySpecId',e->'welstorySpecId','_stockNoteEdited',true,
        '_stockNoteBeforeEdit',e->'_stockNoteBeforeEdit','_welstorySpecIdBeforeEdit',e->'_welstorySpecIdBeforeEdit')),
        updated_at=clock_timestamp()
      from jsonb_array_elements(edits) e
      where t.type='생산입고' and t.deleted_at is null and coalesce(t.prod_id,t.raw->>'_prodId')=pid
        and coalesce(t.raw->>'stockRowId','')=coalesce(e->>'stockRowId','')
        and (coalesce(e->>'stockRowId','')<>'' or t.id=e->>'id')
        and t.product=e->>'product' and coalesce(t.lot,'')=coalesce(e->>'lot','')
        and coalesce(t.raw->>'stockNote','')=e->>'_stockNoteBeforeEdit'
        and coalesce(t.raw->>'welstorySpecId','')=e->>'_welstorySpecIdBeforeEdit'
      returning t.raw
    ) select jsonb_agg(raw) into restored from changed;
    if restored is not null then
      result:=result||jsonb_build_object('costLinkedTransactions',coalesce(result->'costLinkedTransactions','[]'::jsonb)||restored);
    end if;
  end if;
  return result||jsonb_build_object('pdaRawUsage',usage);
end;
$$;
notify pgrst,'reload schema';
