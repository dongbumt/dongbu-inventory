-- A receipt survives subsequent edits and deletion of its transaction rows.
create table pda_private.erp_outbound_batches (
  request_id uuid primary key,
  actor_id uuid not null,
  payload_hash text not null,
  transaction_ids text[] not null
);
alter table pda_private.erp_outbound_batches enable row level security;
revoke all on pda_private.erp_outbound_batches from public,anon,authenticated;

create function public.dbmt_erp_create_outbound_batch(p_token text,p_request_id uuid,p_rows jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  receipt pda_private.erp_outbound_batches%rowtype;
  fingerprint text;
  replay boolean;
  result jsonb;
  ids text[];
  saved jsonb;
begin
  if actor is null then
    return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자 로그인이 만료되었습니다.');
  end if;
  if public.dbmt_erp_has_permission(p_token,'transactions','view') is not true then
    return public.dbmt_erp_permission_denied(actor,'transactions','view');
  end if;
  if public.dbmt_erp_has_permission(p_token,'transactions','create') is not true then
    return public.dbmt_erp_permission_denied(actor,'transactions','create');
  end if;
  if p_request_id is null or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception '출고 요청번호와 출고 목록을 확인해주세요.';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 500 or exists (
    select 1 from jsonb_array_elements(p_rows) with ordinality r(e,n)
    where e->>'type' is distinct from '출고'
      or e->>'id' is distinct from ('tx_rawout_'||p_request_id::text||'_'||n)
      or jsonb_typeof(e->'weight') is distinct from 'number' or public.dbmt_safe_numeric(e->>'weight')<0
      or (public.dbmt_safe_numeric(e->>'weight')=0 and coalesce(public.dbmt_safe_numeric(e->>'boxCount'),0)<=0)
      or jsonb_typeof(e->'price') is distinct from 'number' or public.dbmt_safe_numeric(e->>'price')<0
      or coalesce(e->>'_isProdUse','false')<>'false' or coalesce(e->>'_isProdOut','false')<>'false'
      or coalesce(e->>'_prodId','')<>'' or exists (
        select 1 from jsonb_object_keys(e) k where left(k,1)='_' and k not in
          ('_isUser','_isProdUse','_isProdOut','_prodId','_manualSplitLabels'))
  ) then raise exception '출고 품목·중량·단가·박스수와 거래번호를 확인해주세요.'; end if;
  if not exists(select 1 from jsonb_array_elements(p_rows) e where public.dbmt_safe_numeric(e->>'weight')>0) then
    raise exception '출고 합계 중량은 0보다 커야 합니다.';
  end if;

  fingerprint:=encode(extensions.digest(p_rows::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(36100910);
  select * into receipt from pda_private.erp_outbound_batches where request_id=p_request_id;
  replay:=found;
  if replay then
    if receipt.actor_id<>actor or receipt.payload_hash<>fingerprint then
      raise exception '같은 요청번호의 출고 내용이 다릅니다. 거래목록을 확인해주세요.';
    end if;
    ids:=receipt.transaction_ids;
  else
    -- The standard transaction writer is an upsert. Only allow new IDs here.
    begin
      lock table public.transactions in share row exclusive mode nowait;
    exception when lock_not_available then
      raise exception '다른 거래를 저장 중입니다. 잠시 후 다시 저장해주세요.';
    end;
    if exists(select 1 from jsonb_array_elements(p_rows) r join public.transactions t on t.id=r->>'id') then
      raise exception '이미 등록된 출고번호가 있습니다. 거래목록을 확인해주세요.';
    end if;
    result:=public.dbmt_erp_save_transactions(p_token,p_rows,'[]'::jsonb);
    if result->>'ok' is distinct from 'true' then
      raise exception '%',coalesce(result->>'message','출고 저장 권한을 확인해주세요.');
    end if;
    -- The split-carton writer may replace a submitted line with several rows.
    select array_agg(component->>'id' order by r.n,c.n) into ids
    from jsonb_array_elements(p_rows) with ordinality r(e,n)
    left join jsonb_array_elements(coalesce(result->'splitShipments','[]'::jsonb)) replacement
      on replacement->>'sourceId'=r.e->>'id'
    cross join lateral jsonb_array_elements(coalesce(replacement->'rows',jsonb_build_array(r.e)))
      with ordinality c(component,n);
    insert into pda_private.erp_outbound_batches values(p_request_id,actor,fingerprint,ids);
  end if;
  select coalesce(jsonb_agg(t.raw||jsonb_build_object('id',t.id) order by x.n),'[]'::jsonb)
    into saved from unnest(ids) with ordinality x(id,n)
    join public.transactions t on t.id=x.id and t.deleted_at is null;
  if not replay and jsonb_array_length(saved)<>cardinality(ids) then
    raise exception '출고 저장 결과가 일치하지 않습니다.';
  end if;
  return jsonb_build_object('ok',true,'alreadySaved',replay,'transactions',jsonb_array_length(p_rows),
    'transactionIds',to_jsonb(ids),'rows',saved);
end;
$$;
revoke all on function public.dbmt_erp_create_outbound_batch(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.dbmt_erp_create_outbound_batch(text,uuid,jsonb) to anon,authenticated;
notify pgrst,'reload schema';
