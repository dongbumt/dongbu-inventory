-- Missing boxes on a shipment mean that only weight was shipped. Preserve
-- unknown opening counts and the existing rules for every other movement.
-- Patch the private readers only. No saved postings or package links change.
do $migration$
declare
  reader record;
  definition text;
  anchor text;
  guard text;
begin
  for reader in select * from (values
    ('pda_private.erp_raw_outbound_box_balance(text,text)', 't', 'count_text'),
    ('pda_private.raw_warehouse_box_balance(text)', 'tx', 'count_value'),
    ('pda_private.raw_transfer_box_balance(text,text)', 'tx', 'count_value'),
    ('pda_private.product_transfer_box_balance(text,text)', 'posting', 'count_text'),
    ('pda_private.erp_transfer_box_floor(text,text,date)', 'posting', 'posting.boxes')
  ) as readers(signature, row_alias, box_value)
  loop
    definition := pg_get_functiondef(reader.signature::regprocedure);
    anchor := format('if %s.type=''박스기준'' then', reader.row_alias);
    guard := format($guard$if %s.type='출고' and coalesce(%s,'')~'^[[:space:]]*$' then continue; end if;
    $guard$, reader.row_alias, reader.box_value);
    if length(definition)-length(replace(definition,anchor,''))<>length(anchor) then
      raise exception 'Unexpected box balance definition in %', reader.signature;
    end if;
    if strpos(definition,guard)=0 then
      execute replace(definition,anchor,guard||anchor);
    end if;
  end loop;

  -- Arrival-specific transfer checks aggregate movements by day. Keep the
  -- full weight delta, but contribute zero boxes for an uncounted shipment.
  definition := pg_get_functiondef('pda_private.erp_transfer_arrival_limits(text,text,date,text)'::regprocedure);
  anchor := $anchor$raw->>'boxCount'$anchor$;
  if strpos(definition,'effective_boxes')=0 then
    if length(definition)-length(replace(definition,anchor,''))<>3*length(anchor)
       or strpos(definition,'select m.* from movement m')=0 then
      raise exception 'Unexpected transfer arrival limits definition';
    end if;
    definition := replace(definition,anchor,'effective_boxes');
    execute replace(definition,'select m.* from movement m',
      $select$select m.*, case when m.type='출고' and coalesce(m.raw->>'boxCount','')~'^[[:space:]]*$'
        then '0' else m.raw->>'boxCount' end as effective_boxes
    from movement m$select$);
  end if;
end;
$migration$;
