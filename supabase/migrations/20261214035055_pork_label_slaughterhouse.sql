-- Keep verified kiosk lookups separate from the office draft and its edit version.
create table label_print_private.pork_slaughterhouse_cache (
  work_order_id text not null,
  trace_no text not null check (trace_no ~ '^[0-9A-Z]{12,30}$'),
  house text not null check (length(btrim(house)) between 1 and 100),
  primary key (work_order_id,trace_no)
);
alter table label_print_private.pork_slaughterhouse_cache enable row level security;
revoke all on label_print_private.pork_slaughterhouse_cache from public,anon,authenticated,service_role;

create function label_print_private.pork_trace_key(value text)
returns text language sql immutable security invoker set search_path='' as $$
  select upper(regexp_replace(normalize(coalesce(value,''),NFKC),U&'[[:space:]\FEFF-]+','','g'));
$$;

-- A label PIN can only look up a trace number selected for this work order.
-- The printed product can also be selected from the kiosk's product search.
create function label_print_private.pork_trace_order(p_work_order_id text,p_trace text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  found_order jsonb;
  allowed_lots jsonb;
begin
  if coalesce(length(btrim(p_work_order_id)),0) not between 1 and 200
     or p_trace !~ '^[0-9A-Z]{12,30}$' then
    raise exception '작업지시와 돼지고기 이력번호를 확인해주세요.';
  end if;
  select item into found_order from public.app_data a cross join lateral jsonb_array_elements(a.payload) item
    where a.key='workOrders' and item->>'id'=p_work_order_id;
  if found_order is null then raise exception '작업지시를 찾을 수 없습니다. 새로고침해주세요.'; end if;
  perform public.dbmt_validate_work_order_output_lots(found_order);
  allowed_lots:=coalesce(found_order->'outputLots',
    jsonb_build_array(coalesce(nullif(found_order->>'lot',''),found_order#>>'{sourceStock,lot}')));
  if not exists(select 1 from jsonb_array_elements_text(allowed_lots) lot
    where label_print_private.pork_trace_key(lot)=p_trace) then
    raise exception '작업지시에서 선택한 출력 이력번호만 조회할 수 있습니다.';
  end if;
  return found_order;
end;
$$;

create function label_print_private.pork_trace_names(p_order jsonb,p_trace text)
returns text[] language plpgsql stable security invoker set search_path='' as $$
declare
  confirmed jsonb := p_order->'porkSlaughterhouses'->p_trace;
  cached text;
  names text[];
begin
  if jsonb_typeof(confirmed)='string' and length(btrim(confirmed#>>'{}')) between 1 and 100 then
    return array[btrim(confirmed#>>'{}')];
  end if;
  select house into cached from label_print_private.pork_slaughterhouse_cache
    where work_order_id=p_order->>'id' and trace_no=p_trace;
  if cached is not null then return array[cached]; end if;

  -- Accept stored names only when every matching source has an exact, final
  -- receipt. Split bundled results so the operator can confirm ambiguous names.
  with sources as (
    select distinct s#>>'{sourceStock,stockRowId}' as stock_id
    from jsonb_array_elements(public.dbmt_work_order_source_inputs(p_order)) s
    where label_print_private.pork_trace_key(s#>>'{sourceStock,lot}')=p_trace
  ), receipts as (
    select t.raw->>'livestockSlaughterHouses' as houses
    from sources s left join public.transactions t
      on t.deleted_at is null and t.type='입고' and coalesce(t.raw->>'stockRowId','')<>''
      and t.raw->>'stockRowId'=s.stock_id and label_print_private.pork_trace_key(t.lot)=p_trace
      and t.raw->>'_pdaProvisional' is distinct from 'true'
      and coalesce(t.raw->>'livestockSpecies','') in ('','pig','돼지')
      and jsonb_typeof(t.raw->'livestockSlaughterHouses')='string'
  ), parts as (
    select nullif(btrim(regexp_replace(part,'[[:space:]]+',' ','g')),'') as house
    from receipts left join lateral regexp_split_to_table(houses,'[[:space:]]+/[[:space:]]+|[\r\n]+') part on true
  )
  select array_agg(distinct house order by house) into names from parts
    having bool_and(house is not null and length(house)<=100);
  return coalesce(names,array[]::text[]);
end;
$$;
revoke all on function label_print_private.pork_trace_key(text),
  label_print_private.pork_trace_order(text,text),label_print_private.pork_trace_names(jsonb,text)
  from public,anon,authenticated,service_role;

create function public.dbmt_label_pork_trace(p_pin text,p_work_order_id text,p_trace_no text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  trace text;
  work_order jsonb;
begin
  if public.dbmt_check_label_print_pin(p_pin) is not true then raise exception '라벨전용 PIN이 맞지 않습니다.'; end if;
  trace:=label_print_private.pork_trace_key(p_trace_no);
  work_order:=label_print_private.pork_trace_order(p_work_order_id,trace);
  return jsonb_build_object('ok',true,'slaughterHouses',label_print_private.pork_trace_names(work_order,trace));
end;
$$;
revoke all on function public.dbmt_label_pork_trace(text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.dbmt_label_pork_trace(text,text,text) to service_role;

-- Only the authenticated Edge Function records a single result from the trace API.
create function public.dbmt_record_label_pork_trace(p_work_order_id text,p_trace_no text,p_slaughterhouse_name text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  trace text:=label_print_private.pork_trace_key(p_trace_no);
  work_order jsonb:=label_print_private.pork_trace_order(p_work_order_id,trace);
  names text[]:=label_print_private.pork_trace_names(work_order,trace);
begin
  if coalesce(length(btrim(p_slaughterhouse_name)),0) not between 1 and 100
     or p_slaughterhouse_name ~ '[[:space:]]+/[[:space:]]+|[\r\n]' then
    raise exception '도축장명을 확인해주세요.';
  end if;
  if cardinality(names)=0 then
    insert into label_print_private.pork_slaughterhouse_cache(work_order_id,trace_no,house)
      values(p_work_order_id,trace,btrim(p_slaughterhouse_name))
      on conflict(work_order_id,trace_no) do nothing;
    names:=label_print_private.pork_trace_names(work_order,trace);
  end if;
  return jsonb_build_object('ok',true,'slaughterHouses',names);
end;
$$;
revoke all on function public.dbmt_record_label_pork_trace(text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.dbmt_record_label_pork_trace(text,text,text) to service_role;

-- Both ledgers call this only for new labels. A reprint uses the immutable
-- original snapshot even if a work order or the source receipt has changed.
create or replace function label_print_private.validate_blend_label_snapshot(p_order jsonb,p_snapshot jsonb)
returns void language plpgsql security invoker set search_path='' as $function$
declare
  product text:=regexp_replace(normalize(coalesce(p_snapshot->>'product',''),NFKC),U&'[[:space:]\FEFF]+','','g');
  trace text;
  names text[];
begin
  if product in ('냉장지등심(작업)','냉장돈안심(작업)') then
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
