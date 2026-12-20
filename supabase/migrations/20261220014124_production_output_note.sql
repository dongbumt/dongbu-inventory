-- Patch one production output and its receipt without replaying stock movements,
-- PDA usage, label assignments or costing. Never accept replacement rows.
create function welstory_private.save_production_output_note(
  p_token text, p_id text, p_index integer, p_previous jsonb, p_note text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := public.dbmt_erp_session_user(p_token);
  entry jsonb;
  item jsonb;
  source_id text;
  receipt public.transactions%rowtype;
  memo text := btrim(p_note);
  updated jsonb;
  saved jsonb := '[]'::jsonb;
begin
  if actor is null then
    return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.');
  end if;
  if public.dbmt_erp_has_permission(p_token,'production','view') is not true
    or public.dbmt_erp_has_permission(p_token,'production','update') is not true then
    return public.dbmt_erp_permission_denied(actor,'production','update');
  end if;
  if memo is null or length(memo)>160 or memo ~ '[[:cntrl:]]' then
    raise exception '생산품 비고를 한 줄로 160자 이내로 입력해주세요.';
  end if;
  perform pg_advisory_xact_lock(36100910);
  select p.raw into entry from public.production_entries p
    where p.id=p_id and p.deleted_at is null for update;
  item := entry->'outputs'->p_index;
  if p_index is null or p_index<0 or jsonb_typeof(item) is distinct from 'object'
    or item is distinct from p_previous then
    return jsonb_build_object('ok',false,'message','생산품이 변경되었거나 삭제되었습니다. 목록을 새로고침한 뒤 다시 수정해주세요.');
  end if;

  source_id := coalesce(item->>'stockRowId','');
  -- Pre-tracking entries have no stockRowId. Require an unambiguous match
  -- inside this production only, even for repeated products and lots.
  if (select count(*) from jsonb_array_elements(entry->'outputs') o
      where coalesce(o->>'stockRowId','')=source_id and (source_id<>'' or
        (o->>'product'=item->>'product' and coalesce(o->>'lot','')=coalesce(item->>'lot','')
          and (o->>'qty')::numeric=(item->>'qty')::numeric)))<>1 then
    return jsonb_build_object('ok',false,'message','생산품별 입고 내역이 명확하지 않습니다. 생산일보 수정에서 확인해주세요.');
  end if;
  begin
    select t.* into strict receipt from public.transactions t
      where t.type='생산입고' and t.deleted_at is null and coalesce(t.prod_id,t.raw->>'_prodId')=p_id
        and coalesce(t.raw->>'stockRowId','')=source_id
        and t.product=item->>'product' and coalesce(t.lot,'')=coalesce(item->>'lot','')
        and t.weight=(item->>'qty')::numeric
      for update;
  exception when no_data_found or too_many_rows then
    return jsonb_build_object('ok',false,'message','해당 생산품의 입고 내역을 구분할 수 없습니다. 생산일보 수정에서 확인해주세요.');
  end;
  if coalesce(item->>'note','') is distinct from memo then
    -- Legacy journals used output notes as the job note. Keep the previously
    -- displayed job note when adding the first independent output memo.
    if not (entry ?| array['note','job_note','jobNote','memo','remark']) then
      entry := entry || jsonb_build_object('note',coalesce((
        select string_agg(v,' / ' order by pos) from (
          select btrim(coalesce(o->>'note',o->>'memo',o->>'remark','')) v,min(n) pos
          from jsonb_array_elements(entry->'outputs') with ordinality a(o,n) group by 1
        ) notes where v<>''
      ),''));
    end if;
    updated := (item-'welstorySpecId') || jsonb_build_object('note',memo);
    update public.production_entries set raw=jsonb_set(entry,array['outputs',p_index::text],updated,false),
      updated_at=clock_timestamp() where id=p_id returning raw into entry;

    -- A separately edited inventory memo takes precedence over the job default.
    if receipt.raw->>'_stockNoteEdited'='true' then
      updated := receipt.raw || jsonb_build_object('_stockNoteBeforeEdit',memo,'_welstorySpecIdBeforeEdit','');
    else
      updated := (receipt.raw-'welstorySpecId') || jsonb_build_object('stockNote',memo);
    end if;
    update public.transactions set raw=updated,updated_at=clock_timestamp()
      where id=receipt.id returning raw into receipt.raw;
    insert into public.change_logs(entity,action,entity_id,summary,payload)
      values('생산일보','생산품 비고 수정',p_id,item->>'product',
        jsonb_build_object('userId',actor,'outputIndex',p_index,'receiptId',receipt.id,
          'before',item->'note','after',memo,'previousSpecId',item->'welstorySpecId'));
  end if;
  if public.dbmt_erp_has_permission(p_token,'transactions','view')
    or public.dbmt_erp_has_permission(p_token,'stock','view') then
    saved := jsonb_build_array(receipt.raw);
  end if;
  return jsonb_build_object('ok',true,'entry',entry,'rows',saved);
end;
$$;

create function public.dbmt_erp_save_production_output_note(
  p_token text, p_id text, p_index integer, p_previous jsonb, p_note text
) returns jsonb language sql security invoker set search_path='' as $$
  select welstory_private.save_production_output_note(p_token,p_id,p_index,p_previous,p_note)
$$;
revoke all on function public.dbmt_erp_save_production_output_note(text,text,integer,jsonb,text),
  welstory_private.save_production_output_note(text,text,integer,jsonb,text) from public,anon,authenticated;
grant execute on function public.dbmt_erp_save_production_output_note(text,text,integer,jsonb,text),
  welstory_private.save_production_output_note(text,text,integer,jsonb,text) to anon,authenticated;
notify pgrst,'reload schema';
