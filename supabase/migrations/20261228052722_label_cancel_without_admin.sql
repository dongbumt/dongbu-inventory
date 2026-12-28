-- Cancel only the production journal reviewed on the connected label screen.
-- The underlying routine retains its PIN, inventory, PDA and audit checks.
create function pda_private.label_cancel_confirmed(
  p_pin text,p_work_order_id text,p_production_id text,p_version text
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  reviewed jsonb;
  result jsonb;
begin
  if public.dbmt_check_label_print_pin(p_pin) is not true then
    raise exception '라벨전용 PIN이 맞지 않습니다.';
  end if;
  if nullif(btrim(p_version),'') is null or nullif(btrim(p_work_order_id),'') is null
      or nullif(btrim(p_production_id),'') is null then
    raise exception '취소할 생산일보를 먼저 확인해주세요.';
  end if;

  -- Keep the production / PDA lock order. The preview must still refer to
  -- the same generation, including any office changes to submaterial usage.
  perform pg_advisory_xact_lock(36100910);
  perform pg_advisory_xact_lock(40100914);
  perform 1 from public.label_production_completions where work_order_id=p_work_order_id for update;
  perform 1 from public.production_entries where id=p_production_id for update;
  reviewed:=public.dbmt_label_cancel_preview(p_pin,p_work_order_id,p_production_id);
  if reviewed->>'ok' is distinct from 'true' or reviewed->>'version' is distinct from p_version then
    raise exception '확인 후 생산일보나 부자재 사용 내역이 변경되었습니다. 다시 확인해주세요.';
  end if;
  result:=pda_private.dbmt_label_cancel_production(p_pin,p_work_order_id,p_production_id);
  if result->>'ok' is distinct from 'true' or result->>'productionId' is distinct from p_production_id
     or not exists(select from public.production_entries where id=p_production_id and deleted_at is not null)
  then raise exception '생산일보 전송 취소 결과가 일치하지 않습니다.'; end if;
  return result;
end;
$fn$;

-- Bind the private function at definition time. Do not grant client roles
-- USAGE on the PDA schema or access to the unversioned deletion routine.
create function public.dbmt_label_cancel_production_confirmed(
  p_pin text,p_work_order_id text,p_production_id text,p_version text
) returns jsonb language sql security invoker set search_path=''
return pda_private.label_cancel_confirmed(p_pin,p_work_order_id,p_production_id,p_version);

revoke all on function pda_private.label_cancel_confirmed(text,text,text,text),
  public.dbmt_label_cancel_production_confirmed(text,text,text,text) from public;
grant execute on function pda_private.label_cancel_confirmed(text,text,text,text),
  public.dbmt_label_cancel_production_confirmed(text,text,text,text) to anon,authenticated;
notify pgrst,'reload schema';
