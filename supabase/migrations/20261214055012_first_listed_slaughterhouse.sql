-- For labels, take the first listed house in receipt order, never alphabetical
-- order. Leave the complete trace details in the original receipt untouched.
create or replace function label_print_private.pork_trace_names(p_order jsonb,p_trace text)
returns text[] language plpgsql stable security invoker set search_path='' as $$
declare
  confirmed jsonb := p_order->'porkSlaughterhouses'->p_trace;
  cached text;
  first_house text;
begin
  if jsonb_typeof(confirmed)='string' and length(btrim(confirmed#>>'{}')) between 1 and 100 then
    return array[btrim(confirmed#>>'{}')];
  end if;
  select house into cached from label_print_private.pork_slaughterhouse_cache
    where work_order_id=p_order->>'id' and trace_no=p_trace;
  if cached is not null then return array[cached]; end if;

  -- Require a complete set of matching final receipts as before. Missing
  -- information falls back to a live lookup, not a different input LOT.
  with sources as (
    select s#>>'{sourceStock,stockRowId}' as stock_id, pos
    from jsonb_array_elements(public.dbmt_work_order_source_inputs(p_order)) with ordinality as item(s,pos)
    where label_print_private.pork_trace_key(s#>>'{sourceStock,lot}')=p_trace
  ), receipts as (
    select s.pos, t.id, t.date, t.raw->>'livestockSlaughterHouses' as houses
    from sources s left join public.transactions t
      on t.deleted_at is null and t.type='입고' and coalesce(t.raw->>'stockRowId','')<>''
      and t.raw->>'stockRowId'=s.stock_id and label_print_private.pork_trace_key(t.lot)=p_trace
      and t.raw->>'_pdaProvisional' is distinct from 'true'
      and coalesce(t.raw->>'livestockSpecies','') in ('','pig','돼지')
      and jsonb_typeof(t.raw->'livestockSlaughterHouses')='string'
  )
  select (array_agg(h.house order by r.pos,r.date,r.id))[1] into first_house
  from receipts r left join lateral (
    select btrim(regexp_replace(part,'[[:space:]]+',' ','g')) as house
    from regexp_split_to_table(r.houses,'[[:space:]]+/[[:space:]]+|[\r\n]+') with ordinality as parts(part,seq)
    where part ~ '[^[:space:]]'
    order by seq limit 1
  ) h on true
  having bool_and(h.house is not null and length(h.house)<=100);
  return case when first_house is null then array[]::text[] else array[first_house] end;
end;
$$;
revoke all on function label_print_private.pork_trace_names(jsonb,text) from public,anon,authenticated,service_role;
