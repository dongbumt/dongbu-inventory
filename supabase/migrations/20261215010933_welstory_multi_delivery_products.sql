-- Keep the first product in its existing columns. No migration of existing
-- links or historical stock postings is necessary.
alter table welstory_private.spec_links
  add column extra_products jsonb not null default '[]'::jsonb
    check (jsonb_typeof(extra_products)='array' and (product_id<>'' or extra_products='[]'::jsonb));

create function welstory_private.all_products(link welstory_private.spec_links)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select case when link.product_id<>'' then
    jsonb_build_array(jsonb_build_object('id',link.product_id,'name',link.product_name))||link.extra_products
    else '[]'::jsonb end
$$;
revoke all on function welstory_private.all_products(welstory_private.spec_links) from public,anon,authenticated;

-- Keep one report line per spec. Only the production-note choices and the
-- ledger source selector need to expand each spec into its delivery SKUs.
-- Preserve the existing restricted ledger projection and stock note guards.
do $migration$
declare
  patch record;
  definition text;
begin
  definition:=pg_get_functiondef('welstory_private.snapshot(text,boolean)'::regprocedure);
  for patch in select * from (values
    ($old$'sales_product_id',m.product_id,'sales_product_name',m.product_name,$old$,
     $new$'sales_product_id',item.product->>'id','sales_product_name',item.product->>'name',$new$),
    ($old$order by s.trader,s.id,choice.position$old$,
     $new$order by s.trader,s.id,item.position,choice.position$new$),
    ($old$cross join lateral jsonb_array_elements_text(welstory_private.all_presets(m)) with ordinality choice(memo,position)$old$,
     $new$cross join lateral jsonb_array_elements(welstory_private.all_products(m)) with ordinality item(product,position)
      cross join lateral jsonb_array_elements_text(welstory_private.all_presets(m)) with ordinality choice(memo,position)$new$),
    ($old$'sales_product_id',coalesce(m.product_id,''),'sales_product_name',coalesce(m.product_name,''),$old$,
     $new$'sales_product_id',coalesce(m.product_id,''),'sales_product_name',coalesce(m.product_name,''),
          'sales_products',welstory_private.all_products(m),$new$),
    ($old$names as materialized ($old$,
     $new$linked_products as materialized (
      select distinct item.id product_id,item.name product_name from specs s
        cross join lateral jsonb_to_recordset(s.spec->'sales_products') item(id text,name text)
    ), names as materialized ($new$),
    ($old$welstory_private.match_key(product_name) name from specs where product_id<>''$old$,
     $new$welstory_private.match_key(product_name) name from linked_products$new$),
    ($old$from catalog c join specs s on s.product_id=c.id$old$,
     $new$from catalog c join linked_products s on s.product_id=c.id$new$),
    ($old$in(select product_id from specs where product_id<>'')$old$,
     $new$in(select product_id from linked_products)$new$)
  ) as edits(old_part,new_part)
  loop
    if length(definition)-length(replace(definition,patch.old_part,''))<>length(patch.old_part) then
      raise exception 'Unexpected Welstory product selector: %',patch.old_part;
    end if;
    definition:=replace(definition,patch.old_part,patch.new_part);
  end loop;
  execute definition;

  definition:=pg_get_functiondef('welstory_private.save_stock_note(text,jsonb,text)'::regprocedure);
  select * into patch from (values (
    $old$m.product_id=coalesce(nullif(receipt.raw->>'labelProductId',''),nullif(receipt.raw->>'productId',''),m.product_id)$old$,
    $new$exists(select 1 from jsonb_array_elements(welstory_private.all_products(m)) product
          where product->>'id'=coalesce(nullif(receipt.raw->>'labelProductId',''),nullif(receipt.raw->>'productId',''),product->>'id'))$new$
  )) as edits(old_part,new_part);
  if length(definition)-length(replace(definition,patch.old_part,''))<>length(patch.old_part) then
    raise exception 'Unexpected Welstory stock note guard';
  end if;
  execute replace(definition,patch.old_part,patch.new_part);
end;
$migration$;

-- All clients share the same write lock, permission checks and conflict
-- detection. An older form must not discard links it cannot display.
create function welstory_private.save_mapping_v3(
  p_token text,p_spec_id uuid,p_product_ids jsonb,p_presets jsonb,p_aliases jsonb,p_revision integer,p_version integer
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  prev welstory_private.spec_links%rowtype;
  next_rev integer;
  account text;
  skus text[];
  items jsonb:='[]'::jsonb;
  presets jsonb:=p_presets;
  aliases jsonb:=coalesce(p_aliases,'[]'::jsonb);
  unique_keys text[];
begin
  if actor is null then return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.'); end if;
  if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true or
     public.dbmt_erp_has_permission(p_token,'welstory_management','update') is not true then
    return public.dbmt_erp_permission_denied(actor,'welstory_management','update');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('welstory:spec-link',0));
  select welstory_private.match_key(s.trader) into account from public.product_specs s
    where s.id=p_spec_id and welstory_private.match_key(s.distribution)='삼성웰스토리' for share;
  if not found then raise exception '삼성웰스토리 제품스펙을 다시 선택해주세요.'; end if;
  select * into prev from welstory_private.spec_links where spec_id=p_spec_id;
  if coalesce(prev.revision,0) is distinct from p_revision then raise exception '다른 사용자가 연결을 변경했습니다. 다시 조회해주세요.'; end if;
  if p_version is distinct from 3 and prev.extra_products<>'[]'::jsonb then
    raise exception '납품 품목이 여러 개 등록되었습니다. 새로고침 후 다시 설정해주세요.';
  end if;
  if p_version=1 and prev.extra_presets<>'[]'::jsonb then
    raise exception '표준 재고 비고가 여러 개 등록되었습니다. 새로고침 후 다시 설정해주세요.';
  end if;
  if jsonb_typeof(p_product_ids) is distinct from 'array' then raise exception '납품 품목을 목록으로 입력해주세요.'; end if;
  if exists(select 1 from jsonb_array_elements(p_product_ids) a
       where jsonb_typeof(a)<>'string' or length(btrim(a#>>'{}')) not between 1 and 120) then
    raise exception '등록된 납품 품목을 선택해주세요.';
  end if;
  skus:=array(select btrim(v) from jsonb_array_elements_text(p_product_ids) with ordinality a(v,n) order by n);
  if cardinality(skus)<>(select count(distinct v) from unnest(skus) a(v)) then
    raise exception '납품 품목이 중복됩니다. 같은 품목은 한 번만 선택해주세요.';
  end if;
  if jsonb_typeof(presets) is distinct from 'array' or jsonb_typeof(aliases)<>'array' then
    raise exception '표준 재고 비고와 별칭을 목록으로 입력해주세요.';
  end if;
  if jsonb_array_length(presets)>40 or jsonb_array_length(aliases)>40 or exists(
      select 1 from jsonb_array_elements(presets||aliases) a where jsonb_typeof(a)<>'string'
        or length(btrim(a#>>'{}')) not between 1 and 160 or welstory_private.match_key(a#>>'{}')='') then
    raise exception '표준 재고 비고와 별칭은 항목당 160자 이내로 각각 40개까지 입력해주세요.';
  end if;
  select coalesce(jsonb_agg(btrim(v) order by n),'[]'::jsonb) into presets from jsonb_array_elements_text(presets) with ordinality a(v,n);
  select coalesce(jsonb_agg(btrim(v) order by n),'[]'::jsonb) into aliases from jsonb_array_elements_text(aliases) with ordinality a(v,n);
  if cardinality(skus)=0 then
    if presets<>'[]'::jsonb or aliases<>'[]'::jsonb then raise exception '납품 품목을 선택하거나 연결 값을 모두 비워주세요.'; end if;
  else
    -- A previously linked but now inactive product can be kept or removed.
    -- Resolve names on the server and preserve the user's selection order.
    with catalog as (
      select distinct on (p->>'id') p->>'id' id,nullif(p->>'name','') name
        from public.app_data a cross join lateral jsonb_array_elements(a.payload) p
        where a.key='labelProducts' and p->>'id'=any(skus)
          and coalesce(nullif(btrim(p->>'kind'),''),'원료육') in ('원료육','제품')
          and p->'isActive' is distinct from 'false'::jsonb
    )
    select coalesce(jsonb_agg(jsonb_build_object('id',sel.id,'name',coalesce(c.name,prior.name)) order by sel.n),'[]'::jsonb)
      into items from unnest(skus) with ordinality sel(id,n)
      left join catalog c on c.id=sel.id
      left join jsonb_to_recordset(welstory_private.all_products(prev)) prior(id text,name text) on prior.id=sel.id
      where coalesce(c.name,prior.name,'')<>'';
    if jsonb_array_length(items)<>cardinality(skus) then
      raise exception '품목관리에 등록된 사용 가능한 납품 품목을 선택해주세요.';
    end if;
    select array(select distinct welstory_private.match_key(v) from jsonb_array_elements_text(presets||aliases) a(v)) into unique_keys;
    if cardinality(unique_keys)<>jsonb_array_length(presets||aliases) then
      raise exception '표준 재고 비고 또는 별칭이 중복됩니다.';
    end if;
    if exists(select 1 from welstory_private.spec_links m join public.product_specs s on s.id=m.spec_id
       cross join lateral jsonb_array_elements_text(welstory_private.all_presets(m)||m.aliases) a(v)
       where m.spec_id<>p_spec_id and welstory_private.match_key(s.distribution)='삼성웰스토리'
         and welstory_private.match_key(s.trader)=account and welstory_private.match_key(v)=any(unique_keys)
         and exists(select 1 from jsonb_array_elements(welstory_private.all_products(m)) product where product->>'id'=any(skus))) then
      raise exception '같은 거래처·납품 품목의 다른 스펙에서 이미 사용 중인 표준 재고 비고 또는 별칭입니다.';
    end if;
  end if;
  next_rev:=coalesce(prev.revision,0)+1;
  insert into welstory_private.spec_links(spec_id,product_id,product_name,extra_products,preset,extra_presets,aliases,revision)
    values(p_spec_id,coalesce(items#>>'{0,id}',''),coalesce(items#>>'{0,name}',''),items-0,
      coalesce(presets->>0,''),presets-0,aliases,next_rev)
    on conflict(spec_id) do update set product_id=excluded.product_id,product_name=excluded.product_name,
      extra_products=excluded.extra_products,preset=excluded.preset,extra_presets=excluded.extra_presets,
      aliases=excluded.aliases,revision=excluded.revision;
  insert into public.change_logs(entity,action,entity_id,summary,payload) values('삼성웰스토리','스펙 연결',p_spec_id::text,coalesce(presets->>0,''),
    jsonb_build_object('userId',actor,'before',to_jsonb(prev),'after',jsonb_build_object('productId',coalesce(skus[1],''),
      'productIds',skus,'preset',coalesce(presets->>0,''),'presets',presets,'aliases',aliases,'revision',next_rev)));
  return jsonb_build_object('ok',true,'mapping_revision',next_rev);
end;
$$;

create or replace function welstory_private.save_mapping_v2(
  p_token text,p_spec_id uuid,p_product_id text,p_presets jsonb,p_aliases jsonb,p_revision integer,p_legacy boolean
) returns jsonb language sql security definer set search_path='' as $$
  select welstory_private.save_mapping_v3(p_token,p_spec_id,
    case when btrim(coalesce(p_product_id,''))='' then '[]'::jsonb else jsonb_build_array(p_product_id) end,
    p_presets,p_aliases,p_revision,case when p_legacy then 1 else 2 end)
$$;

create function public.dbmt_erp_save_welstory_mapping_v3(
  p_token text,p_spec_id uuid,p_product_ids jsonb,p_presets jsonb,p_aliases jsonb,p_revision integer
) returns jsonb language sql security invoker set search_path='' as $$
  select welstory_private.save_mapping_v3(p_token,p_spec_id,p_product_ids,p_presets,p_aliases,p_revision,3)
$$;
revoke all on function public.dbmt_erp_save_welstory_mapping_v3(text,uuid,jsonb,jsonb,jsonb,integer),
  welstory_private.save_mapping_v3(text,uuid,jsonb,jsonb,jsonb,integer,integer) from public,anon,authenticated;
grant execute on function public.dbmt_erp_save_welstory_mapping_v3(text,uuid,jsonb,jsonb,jsonb,integer),
  welstory_private.save_mapping_v3(text,uuid,jsonb,jsonb,jsonb,integer,integer) to anon,authenticated;

create or replace function welstory_private.clear_departed_spec()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if welstory_private.match_key(old.distribution)='삼성웰스토리' and welstory_private.match_key(new.distribution)<>'삼성웰스토리' then
    update welstory_private.spec_links set product_id='',product_name='',extra_products='[]',
      preset='',extra_presets='[]',aliases='[]',revision=revision+1 where spec_id=new.id;
  end if;
  return new;
end;
$$;

notify pgrst,'reload schema';
