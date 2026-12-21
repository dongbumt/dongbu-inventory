-- Only a deliberate choice on a new outer label can override the order.
-- The scoped product comes from the server's catalog, never from the snapshot.
create or replace function label_print_private.valid_outer_use_spec(
  p_order jsonb, p_product jsonb, p_snapshot jsonb
) returns boolean language sql immutable security invoker set search_path='' as $fn$
  select case
    when p_snapshot ? 'useSpecSelectionVersion' then
      p_snapshot->'useSpecSelectionVersion' = '1'::jsonb
      and jsonb_typeof(p_snapshot->'useSpec') = 'string'
      and (p_snapshot->>'useSpec' = '' or
        coalesce(p_product->'useSpecs',jsonb_build_array(p_product->>'useSpec'))
          @> jsonb_build_array(p_snapshot->'useSpec'))
    else
      -- Preserve the original check for older clients and frozen work-order choices.
      (not (p_snapshot ? 'useSpec') or jsonb_typeof(p_snapshot->'useSpec') = 'string')
      and coalesce(p_snapshot->>'useSpec','') = label_print_private.output_use_spec(p_order,p_product)
    end
$fn$;
revoke all on function label_print_private.valid_outer_use_spec(jsonb,jsonb,jsonb)
  from public,anon,authenticated,service_role;

-- Leave order/lot checks, the existing log comparison and reprint handling untouched.
do $migration$
declare
  signature regprocedure := 'label_print_private.save_log_batch(text,jsonb,text)'::regprocedure;
  definition text := pg_get_functiondef(signature);
  previous text := $old$      -- An existing but now blank catalog field clears any spec cached on the order.
      if (v_new#>'{workOrderSnapshot,useSpec}' is not null and
          jsonb_typeof(v_new#>'{workOrderSnapshot,useSpec}') <> 'string')
        or coalesce(v_new#>>'{workOrderSnapshot,useSpec}','') <>
           label_print_private.output_use_spec(v_order,v_product) then$old$;
  replacement text := $new$      if label_print_private.valid_outer_use_spec(v_order,v_product,v_new->'workOrderSnapshot') is not true then$new$;
begin
  if strpos(definition,replacement)>0 then return; end if;
  if length(definition)-length(replace(definition,previous,''))<>length(previous) then
    raise exception 'Unexpected function definition for standalone label specs: %',signature;
  end if;
  execute replace(definition,previous,replacement);
end;
$migration$;
