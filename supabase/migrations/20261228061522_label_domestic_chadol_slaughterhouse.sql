-- Reuse the existing LOT-keyed work order map and verified lookup cache.
-- A domestic cattle LOT starts with 0 (optionally country code 410), or L0 for a bundle.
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
      and case when p_trace ~ '^((410)?0[0-9]{11}|L0[0-9]{13})$'
        then coalesce(t.raw->>'livestockSpecies','') in ('','cattle','소')
        else coalesce(t.raw->>'livestockSpecies','') in ('','pig','돼지') end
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

-- Called only for new inner and outer labels. Match the actual work order origin,
-- including when the operator selects a different product at the label station.
create or replace function label_print_private.validate_blend_label_snapshot(p_order jsonb,p_snapshot jsonb)
returns void language plpgsql security invoker set search_path='' as $function$
declare
  product text:=regexp_replace(normalize(coalesce(p_snapshot->>'product',''),NFKC),U&'[[:space:]\FEFF]+','','g');
  origin text:=upper(regexp_replace(normalize(coalesce(p_order->>'origin',''),NFKC),U&'[[:space:]\FEFF]+','','g'));
  trace text;
  names text[];
begin
  if product='차돌박이(작업)' and coalesce(p_order->>'origin','')<>coalesce(p_snapshot->>'origin','') then
    raise exception '작업지시의 원산지가 변경되었습니다. 새로고침 후 출력하세요.';
  end if;
  if product in ('냉장지등심(작업)','냉장돈안심(작업)') or
     (product='차돌박이(작업)' and origin in ('국내산','국산','한국','한국산','대한민국','KOREA')) then
    trace:=label_print_private.pork_trace_key(p_snapshot->>'lot');
    if trace !~ '^[0-9A-Z]{12,30}$' or p_snapshot->'slaughterhouseLot' is distinct from to_jsonb(trace)
       or label_print_private.pork_trace_key(coalesce(nullif(p_order->>'lot',''),p_order#>>'{sourceStock,lot}'))<>trace then
      raise exception '출력 이력번호에 해당하는 도축장을 확인해주세요.';
    end if;
    names:=label_print_private.pork_trace_names(p_order,trace);
    if cardinality(names)<>1 or p_snapshot->'slaughterhouseName' is distinct from to_jsonb(names[1]) then
      raise exception '작업지시에서 해당 이력번호의 도축장명을 확인한 뒤 새로고침해주세요.';
    end if;
    return;
  end if;
  if product<>'우민찌(지방15%)' then
    if p_snapshot ? 'slaughterhouseName' or p_snapshot ? 'slaughterhouseLot' then
      raise exception '이 품목의 라벨에는 도축장 정보를 적용할 수 없습니다.';
    end if;
    return;
  end if;
  if jsonb_typeof(p_order->'slaughterhouseName') is distinct from 'string'
    or jsonb_typeof(p_order->'slaughterhouseLot') is distinct from 'string'
    or regexp_replace(p_order->>'slaughterhouseName',U&'[[:space:]\FEFF]+','','g')=''
    or regexp_replace(p_order->>'slaughterhouseLot',U&'[[:space:]\FEFF]+','','g')='' then
    raise exception '우민찌 작업지시의 한우지방 이력번호와 도축장을 확인해주세요.';
  end if;
  if p_order->'slaughterhouseName' is distinct from p_snapshot->'slaughterhouseName'
    or p_order->'slaughterhouseLot' is distinct from p_snapshot->'slaughterhouseLot' then
    raise exception '우민찌 작업지시의 한우지방 정보가 변경되었습니다. 새로고침 후 출력하세요.';
  end if;
end;
$function$;
revoke all on function label_print_private.validate_blend_label_snapshot(jsonb,jsonb) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
