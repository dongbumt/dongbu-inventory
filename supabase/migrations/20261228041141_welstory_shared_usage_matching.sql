-- Offer possible spec IDs only for Samsung center shipments of shared items.
-- The report intersects them with its existing SKU + memo matches. Never send
-- transaction prices, amounts, or other customers' pricing to the stock view.
do $migration$
declare
  definition text := pg_get_functiondef('welstory_private.snapshot_payload(boolean)'::regprocedure);
  patch record;
begin
  for patch in select * from (values
    ($old$), names as materialized ($old$,
     $new$), preset_keys as materialized (
      select distinct s.id, p.id sku, (s.spec->>'price_kg')::numeric rate,
        welstory_private.match_key(memo) term
      from specs s
      cross join lateral jsonb_to_recordset(s.spec->'sales_products') p(id text)
      cross join lateral jsonb_array_elements_text((s.spec->'presets')||(s.spec->'aliases')) notes(memo)
    ), shared_rates as materialized (
      select a.sku,a.rate,jsonb_agg(distinct a.id order by a.id) ids
      from preset_keys a
      where a.rate>0 and a.term<>'' and exists (
        select from preset_keys b where b.sku=a.sku and b.term=a.term and b.id<>a.id)
      group by a.sku,a.rate
    ), names as materialized ($new$),
    ($old$select t.id,nullif(t.raw->>'stockRowId','') source from public.transactions t$old$,
     $new$select t.id,nullif(t.raw->>'stockRowId','') source,
        case when t.type in ('입고','생산입고') then coalesce(nullif(t.raw->>'labelProductId',''),t.raw->>'productId') end receipt_sku
      from public.transactions t$new$),
    ($old$), moves as ($old$,
     $new$), source_products as materialized (
      select source,min(receipt_sku) sku from selected
      where source is not null and receipt_sku is not null
      group by source having count(distinct receipt_sku)=1
    ), moves as ($new$),
    ($old$'trader',case when type='출고' and show_customer then trader end,$old$,
     $new$'trader',case when type='출고' and show_customer then trader end,
        'welstoryPriceSpecIds',case when type='출고' and show_customer and price>0
           and (welstory_private.match_key(trader)='삼성웰스토리' or
             welstory_private.match_key(trader) ~ '^(삼성|삼성웰스토리)[(]?(용인|오산|평택|광주|왜관|김해)센터[)]?$')
          then (select r.ids from shared_rates r where r.rate=moves.price
            and r.sku=coalesce(nullif(moves.raw->>'labelProductId',''),nullif(moves.raw->>'productId',''),
              (select sp.sku from source_products sp where sp.source=moves.source))) end,$new$)
  ) as edits(old_part,new_part)
  loop
    if length(definition)-length(replace(definition,patch.old_part,''))<>length(patch.old_part) then
      raise exception 'Unexpected Welstory snapshot definition: %',patch.old_part;
    end if;
    definition:=replace(definition,patch.old_part,patch.new_part);
  end loop;
  execute definition;
end;
$migration$;
