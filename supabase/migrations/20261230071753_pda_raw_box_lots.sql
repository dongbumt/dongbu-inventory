-- One atomic raw receipt can carry either a common trace number or one
-- per box. The original item list remains part of the idempotency check.
-- Keep the existing permissions, barcode validation and grouping by stock
-- identity (including LOT and production date) in the same transaction.
do $patch$
declare
  core regprocedure:='pda_private.raw_commit_before_receipt_groups(text,uuid,text,text,uuid,date,jsonb,text,text,text,numeric,text)'::regprocedure;
  entry regprocedure:='public.dbmt_pda_raw_commit(text,uuid,text,text,uuid,date,jsonb,text,text,text,numeric,text)'::regprocedure;
  d text;
  a text;
  b text;
begin
  d:=pg_get_functiondef(core);
  a:=$s$i-array['barcode','revision','rule','labelWeight','checked']$s$;
  b:=$s$i-array['barcode','revision','rule','labelWeight','checked','lot']$s$;
  if (length(d)-length(replace(d,a,'')))<>length(a) then raise exception 'Unexpected raw item schema'; end if;
  d:=replace(d,a,b);

  a:=$s$  req:=jsonb_build_object('mode',p_mode$s$;
  b:=$s$  if exists(select 1 from jsonb_array_elements(p_items) i where i ? 'lot') then
    if p_mode<>'inbound' or coalesce(p_source_id,'')<>'' or coalesce(p_lot,'')<>'' then
      raise exception '박스별 이력번호는 공통 이력번호가 없는 신규 원료육 입고에서만 사용할 수 있습니다.';
    end if;
    if exists(select 1 from jsonb_array_elements(p_items) i
      where jsonb_typeof(i->'lot') is distinct from 'string'
        or length(i->>'lot') not between 1 and 100
        or i->>'lot' ~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'
        or i->>'lot'=i->>'barcode') then
      raise exception '박스별 이력번호와 박스 바코드를 확인해주세요. 모든 박스에 이력번호를 1~100자로 입력해주세요.';
    end if;
  end if;
$s$||a;
  if (length(d)-length(replace(d,a,'')))<>length(a) then raise exception 'Unexpected raw receipt request'; end if;
  d:=replace(d,a,b);

  a:=$s$lot:=nullif(btrim(p_lot),'');$s$;
  b:=$s$lot:=coalesce(item->>'lot',nullif(btrim(p_lot),''));$s$;
  if (length(d)-length(replace(d,a,'')))<>length(a) then raise exception 'Unexpected raw LOT assignment'; end if;
  execute replace(d,a,b);

  -- Manual weight normalization removes only manualWeight/manualUnit.
  -- Pass its lot through the same validation as any scanned box.
  d:=pg_get_functiondef(entry);
  a:=$s$item-array['barcode','revision','rule','labelWeight','checked','manualWeight','manualUnit']$s$;
  b:=$s$item-array['barcode','revision','rule','labelWeight','checked','manualWeight','manualUnit','lot']$s$;
  if (length(d)-length(replace(d,a,'')))<>length(a) then raise exception 'Unexpected manual receipt schema'; end if;
  execute replace(d,a,b);
end;
$patch$;
notify pgrst,'reload schema';
