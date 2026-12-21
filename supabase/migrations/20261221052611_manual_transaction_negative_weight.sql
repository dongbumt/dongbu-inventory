-- Only explicit ERP shipments/transfers may debit an identified source below zero.
-- Keep the PDA and production paths separate, including their package locks.
create or replace function pda_private.manual_weight_debit(p_row jsonb,p_source text,p_site text)
returns boolean language sql immutable security invoker set search_path='' as $fn$
  select coalesce(
    p_row->>'type' in ('출고','재고이동')
    and p_row#>>'{raw,stockRowId}'=p_source
    and nullif(btrim(p_row#>>'{raw,sourceStockKey}'),'') is not null
    and not (p_row->'raw' ?| array['_pdaRequestId','_pdaRawRequestId','_pdaAction','_pdaLabelId','_pdaRawPackageId'])
    and pda_private.movement_delta(p_row,p_site)<0, false)
$fn$;
revoke all on function pda_private.manual_weight_debit(jsonb,text,text) from public,anon,authenticated,service_role;

-- Apply only to the existing guards. Abort on unexpected definitions so that
-- permission, duplicate, revision, date, box and reservation checks stay intact.
do $migration$
declare
  patch record;
  definition text;
begin
  for patch in select * from (values
    -- New ERP clients identify the selected arrival, including an explicit
    -- empty date for the original receipt, and supply a locked LOT revision.
    ('public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text)'::regprocedure,
      $old$      if source is null then
        -- Additionally bound legacy debits by the actual positive postings$old$,
      $new$      if uses_arrivals and not exists(
        select 1 from public.transactions t
        where t.deleted_at is null and t.date<=move_day
          and t.raw->'_pdaProvisional' is distinct from 'true'::jsonb
          and ((source is not null and t.raw->>'stockRowId'=source and coalesce(t.raw->>'stockRowId','')<>'')
            or (source is null and coalesce(t.raw->>'stockRowId','')=''))
          and btrim(t.product)=btrim(entry->>'product')
          and coalesce(btrim(t.lot),'')=coalesce(btrim(entry->>'lot'),'')
          and pda_private.movement_delta(to_jsonb(t),from_site)>0
          and case when t.type='재고이동' then t.date::text
                   when t.type='재고조정' then coalesce(t.raw->>'stockArrivalDate','')
                   else '' end=entry->>'stockArrivalDate'
      ) then
        raise exception '%의 이동일 기준 입고 원본을 찾을 수 없습니다. 지점과 입고일을 확인해주세요.',entry_label;
      end if;
      if source is null then
        -- Additionally bound legacy debits by the actual positive postings$new$),
    ('public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text)'::regprocedure,
      $old$          where t.deleted_at is null and coalesce(t.raw->>'stockRowId','')=''$old$,
      $new$          where not uses_arrivals and t.deleted_at is null and coalesce(t.raw->>'stockRowId','')=''$new$),
    ('public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text)'::regprocedure,
      $old$        if source_quantity>weight_floor then$old$,
      $new$        if not uses_arrivals and source_quantity>weight_floor then$new$),
    ('public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text)'::regprocedure,
      $old$        from public.transactions t where t.deleted_at is null and t.raw->>'stockRowId'=source$old$,
      $new$        from public.transactions t where not uses_arrivals and t.deleted_at is null and t.raw->>'stockRowId'=source$new$),
    ('public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text)'::regprocedure,
      $old$      if source_quantity>weight_floor+0.005 then$old$,
      $new$      if not uses_arrivals and source_quantity>weight_floor+0.005 then$new$),
    ('public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text)'::regprocedure,
      $old$      if source_quantity+reserved_weight>pda_private.balance(source,from_site)+0.005 then$old$,
      $new$      if (not uses_arrivals or reserved_weight>0) and source_quantity+reserved_weight>pda_private.balance(source,from_site)+0.005 then$new$),
    ('public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text)'::regprocedure,
      $old$      if uses_arrivals then
        select lim.kg,lim.boxes$old$,
      $new$      if uses_arrivals and boxes is not null then
        select lim.kg,lim.boxes$new$),
    ('public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text)'::regprocedure,
      $old$        if quantity>weight_floor+0.005 or (boxes is not null and boxes>box_balance) then$old$,
      $new$        if boxes>box_balance then$new$),
    -- A shipment may include the last split label plus unlabelled excess.
    ('pda_private.save_before_erp_raw_outbound(text,jsonb,jsonb)'::regprocedure,
      $old$    if pda_private.balance(v_source,v_location)-v_requested+0.005<v_held then$old$,
      $new$    if v_held>0 and pda_private.balance(v_source,v_location)-v_requested+0.005<v_held then$new$),
    -- An existing deficit must not prevent returning stock or correcting a
    -- shipment. Any remaining registered package still has its full protection.
    ('pda_private.protect_registered_stock()'::regprocedure,
      $old$      if v_balance+0.005<v_held then$old$,
      $new$      if v_balance+0.005<v_held and (v_held>0 or
          (v_balance<pda_private.balance(v_source,v_location)
           and not pda_private.manual_weight_debit(v_new,v_source,v_location))) then$new$),
    ('pda_private.protect_raw_stock()'::regprocedure,
      $old$      if balance+0.005<reserved then$old$,
      $new$      if balance+0.005<reserved and (reserved>0 or
          (balance<pda_private.balance(source,loc)
           and not pda_private.manual_weight_debit(after,source,loc))) then$new$)
  ) as changes(signature,anchor,replacement)
  loop
    definition:=pg_get_functiondef(patch.signature);
    if strpos(definition,patch.replacement)>0 then continue; end if;
    if length(definition)-length(replace(definition,patch.anchor,''))<>length(patch.anchor) then
      raise exception 'Unexpected manual stock guard in %',patch.signature;
    end if;
    execute replace(definition,patch.anchor,patch.replacement);
  end loop;
end;
$migration$;
