-- A validated selection is only valid for the exact ledger it was calculated
-- from. Keep the original writers (their permissions, PDA guards and result
-- shapes) and run them inside the same transaction as the revision check.
create function erp_ledger_private.checked_inventory_save(
  p_token text, p_revision text, p_operation text, p_rows jsonb default '[]'::jsonb,
  p_delete_ids jsonb default '[]'::jsonb, p_record jsonb default null,
  p_replace_id text default null, p_request_id uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  menu text:=case p_operation when 'production' then 'production' when 'adjust' then 'stock'
    when 'transactions' then 'transactions' when 'outbound' then 'transactions' end;
begin
  if actor is null then
    return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자 로그인이 만료되었습니다.');
  end if;
  if menu is null then raise exception '재고 저장 유형을 확인해주세요.'; end if;
  if public.dbmt_erp_has_permission(p_token,menu,'view') is not true then
    return public.dbmt_erp_permission_denied(actor,menu,'view');
  end if;
  perform pg_advisory_xact_lock(36100910);
  -- A committed raw/mixed batch must remain recoverable after a lost response,
  -- even when subsequent activity has changed the ledger. The original writer
  -- verifies the actor and payload fingerprint before returning its receipt.
  if p_operation='outbound' and exists(select 1 from pda_private.erp_outbound_batches
      where request_id=p_request_id and actor_id=actor) then
    return public.dbmt_erp_create_outbound_batch(p_token,p_request_id,p_rows);
  end if;
  -- Same lock order as transfers. Legacy writers may hold a DML lock and
  -- then request the advisory lock, so never wait on their table locks.
  begin
    lock table public.transactions,public.production_entries in share row exclusive mode nowait;
  exception when lock_not_available then
    return jsonb_build_object('ok',false,'code','inventory_changed',
      'message','다른 사용자가 재고를 저장 중입니다. 잠시 후 다시 저장해주세요.');
  end;
  if p_revision is null or p_revision is distinct from pda_private.erp_inventory_revision() then
    return jsonb_build_object('ok',false,'code','inventory_changed',
      'message','다른 사용자가 재고를 변경했습니다. 최신 재고를 확인한 뒤 다시 저장해주세요.');
  end if;
  case p_operation
    when 'transactions' then return public.dbmt_erp_save_transactions(p_token,p_rows,p_delete_ids);
    when 'production' then return public.dbmt_erp_save_production(p_token,p_record,p_rows,p_replace_id);
    when 'adjust' then return public.dbmt_erp_save_stock_adjust(p_token,p_record);
    when 'outbound' then return public.dbmt_erp_create_outbound_batch(p_token,p_request_id,p_rows);
  end case;
end;
$$;

create function public.dbmt_erp_save_transactions_checked(p_token text,p_rows jsonb,p_delete_ids jsonb,p_revision text)
returns jsonb language sql security invoker set search_path='' as $$
  select erp_ledger_private.checked_inventory_save(p_token,p_revision,'transactions',p_rows,p_delete_ids)
$$;
create function public.dbmt_erp_save_production_checked(p_token text,p_entry jsonb,p_transaction_rows jsonb,p_replace_id text,p_revision text)
returns jsonb language sql security invoker set search_path='' as $$
  select erp_ledger_private.checked_inventory_save(p_token,p_revision,'production',p_transaction_rows,
    p_record=>p_entry,p_replace_id=>p_replace_id)
$$;
create function public.dbmt_erp_save_stock_adjust_checked(p_token text,p_record jsonb,p_revision text)
returns jsonb language sql security invoker set search_path='' as $$
  select erp_ledger_private.checked_inventory_save(p_token,p_revision,'adjust',p_record=>p_record)
$$;
create function public.dbmt_erp_create_outbound_batch_checked(p_token text,p_request_id uuid,p_rows jsonb,p_revision text)
returns jsonb language sql security invoker set search_path='' as $$
  select erp_ledger_private.checked_inventory_save(p_token,p_revision,'outbound',p_rows,p_request_id=>p_request_id)
$$;
revoke all on function erp_ledger_private.checked_inventory_save(text,text,text,jsonb,jsonb,jsonb,text,uuid),
  public.dbmt_erp_save_transactions_checked(text,jsonb,jsonb,text),
  public.dbmt_erp_save_production_checked(text,jsonb,jsonb,text,text),
  public.dbmt_erp_save_stock_adjust_checked(text,jsonb,text),
  public.dbmt_erp_create_outbound_batch_checked(text,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function erp_ledger_private.checked_inventory_save(text,text,text,jsonb,jsonb,jsonb,text,uuid),
  public.dbmt_erp_save_transactions_checked(text,jsonb,jsonb,text),
  public.dbmt_erp_save_production_checked(text,jsonb,jsonb,text,text),
  public.dbmt_erp_save_stock_adjust_checked(text,jsonb,text),
  public.dbmt_erp_create_outbound_batch_checked(text,uuid,jsonb,text) to anon,authenticated;

-- A stock memo edited in the inventory screen is copied onto new outbound
-- rows, including raw batches. Allow this specific boolean, not other fields.
do $migration$
declare
  body text:=pg_get_functiondef('public.dbmt_erp_create_outbound_batch(text,uuid,jsonb)'::regprocedure);
  fragment text:=$old$('_isUser','_isProdUse','_isProdOut','_prodId','_manualSplitLabels')$old$;
begin
  if length(body)-length(replace(body,fragment,''))<>length(fragment) then
    raise exception 'Unexpected raw outbound field validation';
  end if;
  execute replace(body,fragment,fragment||$extra$ and not (k='_stockNoteEdited' and e->k='true'::jsonb)$extra$);
end;
$migration$;
notify pgrst,'reload schema';
