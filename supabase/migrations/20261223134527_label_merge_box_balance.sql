-- Only a protected 0 KG repacking posting can reduce boxes with a signed
-- count. Do not relax the non-negative box rules on ordinary transactions.
do $patch$
declare
  target regprocedure;
  definition text;
  marker text;
begin
  foreach target in array array[
    'pda_private.product_transfer_box_balance(text,text)'::regprocedure,
    'pda_private.erp_transfer_box_floor(text,text,date)'::regprocedure
  ] loop
    definition:=pg_get_functiondef(target);
    marker:='t.type,t.weight,';
    if strpos(definition,'posting.merge_boxes')>0 then continue; end if;
    if strpos(definition,marker)=0 or strpos(definition,'if posting.type=''박스기준'' then')=0 then
      raise exception 'Unexpected inventory box reader %',target;
    end if;
    definition:=replace(definition,marker,marker||$select$
      t.type='재고조정' and t.weight=0 and t.raw ? '_labelWeightSplitId'
        and t.raw->>'_labelWeightMergeId'=t.raw->>'_labelWeightSplitId' as merge_boxes,$select$);
    execute replace(definition,'if posting.type=''박스기준'' then',$check$
    if posting.merge_boxes and posting.boxes ~ '^-[1-9][0-9]?$' then
      running:=running+posting.boxes::numeric;
      if running<0 then running:=null; end if;
      continue;
    end if;
    if posting.type='박스기준' then$check$);
  end loop;
end;
$patch$;

-- A 0 KG label adjustment with a selected arrival belongs to that arrival
-- only. Old adjustments with no arrival selection still yield unknown boxes.
do $patch$
declare
  definition text:=pg_get_functiondef('pda_private.erp_transfer_arrival_limits(text,text,date,text)'::regprocedure);
  patch record;
begin
  if strpos(definition,'repack_boxes')>0 then return; end if;
  for patch in select * from (values
    ($old$select m.*, case$old$,
     $new$select m.*, case when m.type='재고조정' and m.delta=0 and m.raw ? '_labelWeightSplitId'
        and m.raw->>'stockArrivalDate' is not null
        and (m.raw->>'boxCount' ~ '^[1-9][0-9]?$' or
          (m.raw->>'_labelWeightMergeId'=m.raw->>'_labelWeightSplitId' and m.raw->>'boxCount' ~ '^-[1-9][0-9]?$'))
        then (m.raw->>'boxCount')::numeric end as repack_boxes, case$new$),
    ($old$when m.type='박스기준' or (m.type='재고조정' and m.delta=0) then true$old$,
     $new$when m.type='재고조정' and m.delta=0 and m.raw ? '_labelWeightSplitId'
                and m.raw->>'stockArrivalDate' is not null then m.raw->>'stockArrivalDate'=p_arrival
           when m.type='박스기준' or (m.type='재고조정' and m.delta=0) then true$new$),
    ($old$sum(case when effective_boxes~$old$,$new$sum(case when repack_boxes is not null then repack_boxes when effective_boxes~$new$),
    ($old$bool_or(type='박스기준'$old$,$new$bool_or(repack_boxes is null and (type='박스기준'$new$),
    ($old$) as unknown
    from attributed$old$,$new$)) as unknown
    from attributed$new$)
  ) p(anchor,replacement) loop
    definition:=replace(definition,chr(13),'');
    if strpos(definition,replace(patch.anchor,chr(13),''))=0 then raise exception 'Unexpected arrival box reader: %',patch.anchor;end if;
    definition:=replace(definition,replace(patch.anchor,chr(13),''),patch.replacement);
  end loop;
  execute definition;
end;
$patch$;

-- Project derived label IDs exactly like the existing anonymized scan IDs.
-- This allows the same arrival to be debited in the two reduced ledgers.
do $patch$
declare
  target regprocedure;
  definition text;
  marker text:=$m$'_labelWeightSplitId',raw->'_labelWeightSplitId',$m$;
begin
  foreach target in array array[
    'welstory_private.snapshot_payload(boolean)'::regprocedure,
    'welstory_private.catalog_snapshot(text,jsonb)'::regprocedure
  ] loop
    definition:=pg_get_functiondef(target);
    if strpos(definition,'_labelWeightMergedLabelId')>0 then continue;end if;
    if strpos(definition,marker)=0 then raise exception 'Unexpected stock projection %',target;end if;
    execute replace(definition,marker,marker||$fields$
          '_labelWeightMergeId',raw->'_labelWeightMergeId',
          '_labelWeightMergedLabelId',md5(raw->>'_labelWeightMergedLabelId'),
          '_labelWeightChildIds',case when jsonb_typeof(raw->'_labelWeightChildIds')='array' then
            (select jsonb_agg(md5(child)) from jsonb_array_elements_text(raw->'_labelWeightChildIds') child)
          end,$fields$);
  end loop;
end;
$patch$;
