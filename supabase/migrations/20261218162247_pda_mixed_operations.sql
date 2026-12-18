-- One device request can own a product batch and several raw receipt batches.
-- Keep the existing tables and posting functions authoritative for ERP edits.
create schema pda_mixed_private;
revoke all on schema pda_mixed_private from public,anon,authenticated;
create table pda_mixed_private.mixed_batches (
  id uuid primary key,
  user_id uuid not null,
  request jsonb not null,
  product_batch uuid unique,
  raw_batches uuid[] not null,
  created_at timestamptz not null default clock_timestamp()
);
create index mixed_batches_user_time on pda_mixed_private.mixed_batches(user_id,created_at desc);
create index mixed_batches_raw on pda_mixed_private.mixed_batches using gin(raw_batches);
alter table pda_mixed_private.mixed_batches enable row level security;
revoke all on pda_mixed_private.mixed_batches from public, anon, authenticated;

-- Rebuild from current child results so cancellations stay visible on retries.
create function pda_mixed_private.mixed_result(b pda_mixed_private.mixed_batches)
returns jsonb language sql stable set search_path='' as $$
  with parts as materialized (
    select 'product' kind,result r,0 pos from public.pda_batches where id=b.product_batch and user_id=b.user_id
    union all
    select 'raw',result,i from unnest(b.raw_batches) with ordinality a(id,i)
      join pda_private.raw_batches t using(id) where t.user_id=b.user_id
  )
  select jsonb_build_object('ok',true,'requestId',b.id,'fromLocation',b.request->'location',
    'toLocation',b.request->'toLocation','savedAt',b.created_at,
    'count',sum((r->>'count')::int),'weight',sum((r->>'weight')::numeric),
    'items',(select jsonb_agg(x||jsonb_build_object('kind',kind) order by pos,n)
      from parts cross join lateral jsonb_array_elements(r->'items') with ordinality e(x,n)),
    'cancelledTransactionIds',coalesce((select jsonb_agg(x) from parts cross join lateral jsonb_array_elements(r->'cancelledTransactionIds') x),'[]'),
    'negativeStock',coalesce((select jsonb_agg(x) from parts cross join lateral jsonb_array_elements(r->'negativeStock') x),'[]'))
  from parts
$$;

create function pda_mixed_private.mixed_commit(tok text,rid uuid,mode_name text,loc text,dest text,
  partner uuid,work_day date,items jsonb,note_text text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=pda_private.authorize(tok,true);
  req jsonb; batch pda_mixed_private.mixed_batches%rowtype; result jsonb; prod jsonb; raw_items jsonb;
  product_id uuid; raw_ids uuid[]:='{}'; child uuid; g record;
begin
  if rid is null or mode_name is null or mode_name not in ('outbound','transfer')
    or (mode_name='transfer' and (partner is not null or dest is null))
    or (mode_name='outbound' and (dest is not null or partner is null))
    or loc is null or work_day is null or jsonb_typeof(items) is distinct from 'array'
    or octet_length(items::text)>300000 or length(note_text)>500 then
    raise exception '작업구분·지점·거래처·작업일을 확인해주세요.';
  end if;
  if jsonb_array_length(items) not between 1 and 200 or exists(
    select 1 from jsonb_array_elements(items) i where coalesce(i->>'kind','') not in ('raw','product')
      or nullif(i->>'barcode','') is null) then raise exception '스캔한 박스 1~200개를 선택해주세요.';end if;
  req:=jsonb_build_object('mode',mode_name,'location',loc,'toLocation',dest,'traderId',partner,
    'date',work_day,'items',items,'note',note_text);
  perform pg_advisory_xact_lock(36100910);
  select * into batch from pda_mixed_private.mixed_batches where id=rid;
  if found then
    if batch.user_id<>actor or batch.request<>req then raise exception '같은 요청번호로 다른 내용을 저장할 수 없습니다.';end if;
    return pda_mixed_private.mixed_result(batch)||'{"alreadySaved":true}'::jsonb;
  end if;

  select jsonb_agg(i-'kind' order by n) filter(where i->>'kind'='product'),
         jsonb_agg(i-'kind' order by n) filter(where i->>'kind'='raw')
    into prod,raw_items from jsonb_array_elements(items) with ordinality e(i,n);
  if prod is not null then
    product_id:=gen_random_uuid();
    if mode_name='transfer' then
      result:=public.dbmt_pda_transfer(tok,product_id,loc,dest,work_day,prod,note_text);
    else
      result:=public.dbmt_pda_commit(tok,product_id,'outbound',loc,partner,work_day,prod,note_text);
    end if;
    if result->'ok' is distinct from 'true'::jsonb then raise exception '제품 저장에 실패했습니다.';end if;
  end if;

  -- A raw transfer must be validated against its own receipt, even if the
  -- lot, name and cost happen to match another receipt in this scan list.
  if raw_items is not null and mode_name='transfer' then
    for g in select i->>'sourceId' src,i->>'productId' product,i->>'lot' lot,
        jsonb_agg(i-array['sourceId','productId','lot'] order by n) scans
      from jsonb_array_elements(raw_items) with ordinality a(i,n) group by 1,2,3 order by min(n)
    loop
      child:=gen_random_uuid();
      result:=public.dbmt_pda_raw_transfer(tok,child,work_day,g.scans,g.product,g.lot,g.src,note_text,loc,dest);
      if result->'ok' is distinct from 'true'::jsonb then raise exception '원료육 재고이동에 실패했습니다.';end if;
      raw_ids:=array_append(raw_ids,child);
    end loop;
  elsif raw_items is not null then
    child:=gen_random_uuid();
    result:=public.dbmt_pda_raw_commit(tok,child,'outbound',loc,partner,work_day,raw_items,null,'',null,0,note_text);
    if result->'ok' is distinct from 'true'::jsonb then raise exception '원료육 출고에 실패했습니다.';end if;
    raw_ids:=array_append(raw_ids,child);
  end if;
  insert into pda_mixed_private.mixed_batches(id,user_id,request,product_batch,raw_batches)
    values(rid,actor,req,product_id,raw_ids) returning * into batch;
  result:=pda_mixed_private.mixed_result(batch);
  if result->'count' is distinct from to_jsonb(jsonb_array_length(items))
    or jsonb_array_length(result->'items') is distinct from jsonb_array_length(items) then
    raise exception '저장된 박스 수가 스캔 목록과 다릅니다.';
  end if;
  return result;
end;
$$;

create function public.dbmt_pda_mixed_commit(p_token text,p_request_id uuid,p_mode text,p_location text,
  p_to_location text,p_trader_id uuid,p_date date,p_items jsonb,p_note text default '')
returns jsonb language sql security invoker set search_path='' as $$
  select pda_mixed_private.mixed_commit(p_token,p_request_id,p_mode,p_location,p_to_location,p_trader_id,p_date,p_items,p_note)
$$;

create function pda_mixed_private.mixed_history(tok text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=pda_private.authorize(tok);
begin
  return jsonb_build_object('ok',true,'rows',coalesce((select jsonb_agg(to_jsonb(t) order by created_at desc)
    from (
      (select id,created_at,request-'items' as request,pda_mixed_private.mixed_result(b) as result,'mixed' as kind
       from pda_mixed_private.mixed_batches b where user_id=actor order by created_at desc limit 20)
      union all
      (select id,created_at,request-'items',result,'product' from public.pda_batches b
       where user_id=actor and not exists(select 1 from pda_mixed_private.mixed_batches m where m.product_batch=b.id)
       order by created_at desc limit 20)
      union all
      (select id,created_at,request-'items',result,'raw' from pda_private.raw_batches b
       where user_id=actor and not exists(select 1 from pda_mixed_private.mixed_batches m where m.raw_batches @> array[b.id])
       order by created_at desc limit 20)
      order by created_at desc limit 20
    ) t),'[]'::jsonb));
end;
$$;
create function public.dbmt_pda_mixed_history(p_token text)
returns jsonb language sql security invoker set search_path='' as $$
  select pda_mixed_private.mixed_history(p_token)
$$;
revoke all on function pda_mixed_private.mixed_result(pda_mixed_private.mixed_batches) from public,anon,authenticated;
revoke all on function pda_mixed_private.mixed_commit(text,uuid,text,text,text,uuid,date,jsonb,text),
  pda_mixed_private.mixed_history(text),public.dbmt_pda_mixed_commit(text,uuid,text,text,text,uuid,date,jsonb,text),
  public.dbmt_pda_mixed_history(text) from public;
grant usage on schema pda_mixed_private to anon,authenticated;
grant execute on function pda_mixed_private.mixed_commit(text,uuid,text,text,text,uuid,date,jsonb,text),
  pda_mixed_private.mixed_history(text),public.dbmt_pda_mixed_commit(text,uuid,text,text,text,uuid,date,jsonb,text),
  public.dbmt_pda_mixed_history(text) to anon,authenticated;
notify pgrst,'reload schema';
