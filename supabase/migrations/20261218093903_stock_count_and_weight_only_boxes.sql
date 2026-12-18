-- A weight correction with no box movement preserves a known count, just like
-- a weight-only shipment. Keep the existing per-source and arrival safeguards.
set local lock_timeout='3s';
do $patch$
declare
  target regprocedure;
  definition text;
  anchor text;
begin
  foreach target in array array[
    'pda_private.erp_raw_outbound_box_balance(text,text)'::regprocedure,
    'pda_private.raw_warehouse_box_balance(text)'::regprocedure,
    'pda_private.raw_transfer_box_balance(text,text)'::regprocedure,
    'pda_private.product_transfer_box_balance(text,text)'::regprocedure,
    'pda_private.erp_transfer_box_floor(text,text,date)'::regprocedure,
    'pda_private.erp_transfer_arrival_limits(text,text,date,text)'::regprocedure
  ] loop
    definition:=pg_get_functiondef(target);
    anchor:='.type=''출고'' and coalesce(';
    if length(definition)-length(replace(definition,anchor,'')) <> length(anchor) then
      raise exception 'Unexpected box balance definition for %',target;
    end if;
    execute replace(definition,anchor,'.type in (''출고'',''재고조정'') and coalesce(');
  end loop;
end;
$patch$;

-- Both checked writers use the same transaction lock. The inventory revision
-- changes at commit, so both must accept the original revision and permissions.
create function public.dbmt_erp_save_stock_count_checked(
  p_token text,p_record jsonb,p_revision text,p_box_count integer,p_box_note text
) returns jsonb
language plpgsql security invoker set search_path=''
as $function$
declare
  adjustment jsonb;
  baseline jsonb;
  saved jsonb;
  stamped_at timestamptz;
begin
  if p_box_count is null or p_box_count<0 then
    raise exception '실제 박스수는 0 이상의 정수로 입력해주세요.';
  end if;
  adjustment:=public.dbmt_erp_save_stock_adjust_checked(p_token,p_record,p_revision);
  if (adjustment->>'ok')::boolean is not true then return adjustment; end if;
  -- Use only the validated stock identity, including the selected arrival.
  stamped_at:=clock_timestamp();
  baseline:=((adjustment->'transaction') - array['audit','_isStockAdjust','stockBefore','stockActual'])
    || jsonb_build_object(
      'id','boxbase_'||replace(gen_random_uuid()::text,'-',''),
      'date',(stamped_at at time zone 'Asia/Seoul')::date,'recordedAt',stamped_at,
      'type','박스기준','trader','재고실사','weight',0,'amount',0,
      'boxCountAfter',p_box_count,'note',coalesce(p_box_note,''),'_isBoxBaseline',true);
  saved:=public.dbmt_erp_save_transactions_checked(p_token,jsonb_build_array(baseline),'[]',p_revision);
  if (saved->>'ok')::boolean is not true then
    -- A structured rejection by the second writer must undo the first write.
    raise sqlstate 'PBC01';
  end if;
  return adjustment||jsonb_build_object('boxTransaction',baseline);
exception when sqlstate 'PBC01' then
  return saved;
end;
$function$;
revoke all on function public.dbmt_erp_save_stock_count_checked(text,jsonb,text,integer,text) from public,anon,authenticated;
grant execute on function public.dbmt_erp_save_stock_count_checked(text,jsonb,text,integer,text) to anon,authenticated;
notify pgrst,'reload schema';
