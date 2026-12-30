-- Editing a memo must not replay a transfer. Same-day box balances can use
-- both updated_at and raw._serverAudit.savedAt for ordering, so preserve both.
create function erp_ledger_private.update_pda_transfer_note(
  p_token text,p_ids jsonb,p_expected_note text,p_note text,p_revision text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  memo text:=btrim(p_note);
  ids text[];
  matched integer;
begin
  if actor is null then
    return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.');
  end if;
  if public.dbmt_erp_has_permission(p_token,'transactions','view') is not true
     or public.dbmt_erp_has_permission(p_token,'transactions','update') is not true then
    return public.dbmt_erp_permission_denied(actor,'transactions','update');
  end if;
  if memo is null or length(memo)>500 or memo ~ '[[:cntrl:]]' or p_expected_note is null then
    raise exception '이동 비고를 한 줄로 500자 이내로 입력해주세요.';
  end if;
  if jsonb_typeof(p_ids) is distinct from 'array' or jsonb_array_length(p_ids) not between 1 and 500
     or exists(select from jsonb_array_elements(p_ids) v where jsonb_typeof(v)<>'string') then
    raise exception '수정할 원본 이동 내역을 확인해주세요.';
  end if;
  select array_agg(distinct id) into ids from jsonb_array_elements_text(p_ids) inp(id)
    where length(btrim(id)) between 1 and 120;
  if cardinality(ids) is distinct from jsonb_array_length(p_ids) then
    raise exception '중복되거나 잘못된 이동 내역입니다.';
  end if;

  -- Same lock order and revision as checked_inventory_save. Validate every
  -- original before updating any row, even for a multi-scan display group.
  perform pg_advisory_xact_lock(36100910);
  begin
    lock table public.transactions,public.production_entries in share row exclusive mode nowait;
  exception when lock_not_available then
    return jsonb_build_object('ok',false,'code','inventory_changed',
      'message','다른 사용자가 재고를 저장 중입니다. 잠시 후 다시 저장해주세요.');
  end;
  if p_revision is null or p_revision is distinct from pda_private.erp_inventory_revision() then
    return jsonb_build_object('ok',false,'code','inventory_changed',
      'message','재고가 변경되었습니다. 최신 내역을 확인한 뒤 다시 저장해주세요.');
  end if;
  select count(*) into matched from public.transactions t
    where t.id=any(ids) and t.deleted_at is null and t.type='재고이동'
      and t.raw->>'_pdaAction'='transfer'
      and (nullif(t.raw->>'_pdaRawRequestId','') is not null or
        (nullif(t.raw->>'_pdaRequestId','') is not null and nullif(t.raw->>'_pdaLabelId','') is not null))
      and coalesce(t.note,'')=p_expected_note and coalesce(t.raw->>'note','')=p_expected_note;
  if matched<>cardinality(ids) then
    return jsonb_build_object('ok',false,'code','inventory_changed',
      'message','PDA 이동 내역이나 비고가 변경되었습니다. 목록에서 다시 열어주세요.');
  end if;
  if memo<>p_expected_note then
    update public.transactions set note=memo,raw=jsonb_set(raw,'{note}',to_jsonb(memo))
      where id=any(ids);
    get diagnostics matched=row_count;
    if matched<>cardinality(ids) then raise exception 'PDA 이동 비고를 모두 저장하지 못했습니다.'; end if;
    insert into public.change_logs(entity,action,entity_id,summary,payload)
    values('거래내역','수정',ids[1],format('PDA 재고이동 비고 %s건 수정',matched),
      jsonb_build_object('userId',actor,'transactionIds',ids,'beforeNote',p_expected_note,'note',memo));
  end if;
  return jsonb_build_object('ok',true,'updatedCount',matched,'note',memo);
end;
$$;

create function public.dbmt_erp_update_pda_transfer_note(
  p_token text,p_ids jsonb,p_expected_note text,p_note text,p_revision text
) returns jsonb language sql security invoker set search_path='' as $$
  select erp_ledger_private.update_pda_transfer_note(p_token,p_ids,p_expected_note,p_note,p_revision)
$$;
revoke all on function erp_ledger_private.update_pda_transfer_note(text,jsonb,text,text,text),
  public.dbmt_erp_update_pda_transfer_note(text,jsonb,text,text,text) from public,anon,authenticated;
grant execute on function erp_ledger_private.update_pda_transfer_note(text,jsonb,text,text,text),
  public.dbmt_erp_update_pda_transfer_note(text,jsonb,text,text,text) to anon,authenticated;
notify pgrst,'reload schema';
