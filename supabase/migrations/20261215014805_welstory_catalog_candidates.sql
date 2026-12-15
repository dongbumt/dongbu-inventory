-- Build a review list without reading inventory transactions or changing any mappings.
create function welstory_private.catalog_candidates(p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
begin
  if actor is null then return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.'); end if;
  if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true or
     public.dbmt_erp_has_permission(p_token,'welstory_management','update') is not true then
    return public.dbmt_erp_permission_denied(actor,'welstory_management','update');
  end if;

  return (with catalog as materialized (
      select * from welstory_private.catalog_products()
    ), unlinked as (
      select code,name,spec,unit,revision,links from welstory_private.catalog_items where links='[]'::jsonb
    ), mapped as (
      select s.id,s.trader,s.material,s.origin,s.cutting_spec,s.inner_packaging_spec,s.outer_packaging_spec,
        active.sales_products,welstory_private.all_presets(m) presets
      from public.product_specs s join welstory_private.spec_links m on m.spec_id=s.id
      cross join lateral (
        select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name) order by sku.position) sales_products
        from jsonb_array_elements(welstory_private.all_products(m)) with ordinality sku(item,position)
        join catalog c on c.id=sku.item->>'id' and c.product->'isActive' is distinct from 'false'::jsonb
      ) active
      where welstory_private.match_key(s.distribution)='삼성웰스토리' and m.product_id<>''
        and active.sales_products is not null
    )
    select jsonb_build_object('ok',true,
      'items',coalesce((select jsonb_agg(i order by i.code) from unlinked i),'[]'::jsonb),
      'products',coalesce((select jsonb_agg(c.product order by c.name,c.id) from catalog c),'[]'::jsonb),
      'specs',coalesce((select jsonb_agg(s order by s.trader,s.id) from mapped s),'[]'::jsonb)));
end;
$$;

-- Only explicitly reviewed rows are sent. A stale or already-linked item is
-- skipped even if the requested links happen to match the current links.
create function welstory_private.save_catalog_links(p_token text,p_rows jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  requested jsonb;
  current_item welstory_private.catalog_items%rowtype;
  reply jsonb;
  saved text[]:='{}';
  skipped text[]:='{}';
begin
  if actor is null then return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.'); end if;
  if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true or
     public.dbmt_erp_has_permission(p_token,'welstory_management','update') is not true then
    return public.dbmt_erp_permission_denied(actor,'welstory_management','update');
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception '연결할 품목 목록을 확인해주세요.'; end if;
  if jsonb_array_length(p_rows) not between 1 and 200 then
    raise exception '연결할 품목을 1개 이상 200개 이하로 선택해주세요.';
  end if;
  if exists (select 1 from jsonb_array_elements(p_rows) r
      where jsonb_typeof(r->'code') is distinct from 'string' or length(r->>'code') not between 1 and 64
        or r->>'code' ~ '[[:space:][:cntrl:]]' or jsonb_typeof(r->'revision') is distinct from 'number'
        or r->>'revision' !~ '^[0-9]+$' or jsonb_typeof(r->'links') is distinct from 'array'
        or r->'links'='[]'::jsonb) then
    raise exception '품목코드, 버전, 연결할 ERP 품목을 확인해주세요.';
  end if;
  if (select count(distinct r->>'code') from jsonb_array_elements(p_rows) r)<>jsonb_array_length(p_rows) then
    raise exception '중복된 품목코드가 있습니다.';
  end if;

  -- Take the same locks as single-item edits, in a consistent order across
  -- overlapping batches. Report saved/skipped codes in the review order.
  for requested in select value from jsonb_array_elements(p_rows) order by value->>'code' loop
    perform pg_advisory_xact_lock(hashtextextended('welstory:catalog:'||(requested->>'code'),0));
  end loop;
  for requested in select value from jsonb_array_elements(p_rows) loop
    select * into current_item from welstory_private.catalog_items where code=requested->>'code' for update;
    if not found or current_item.revision::text<>requested->>'revision' or current_item.links<>'[]'::jsonb then
      skipped:=array_append(skipped,requested->>'code');
      continue;
    end if;
    -- Reuse the single-item validator, audit and revision handling. Never
    -- accept catalog metadata from a matching request or commit a partial error.
    reply:=welstory_private.save_catalog_item(p_token,current_item.code,current_item.name,current_item.spec,
      current_item.unit,requested->'links',current_item.revision);
    if reply->'ok' is distinct from 'true'::jsonb then
      raise exception '%',coalesce(reply->>'message','납품품목 연결을 저장하지 못했습니다.');
    end if;
    if (reply#>>'{item,name}',reply#>>'{item,spec}',reply#>>'{item,unit}')
       is distinct from (current_item.name,current_item.spec,current_item.unit) then
      raise exception '품목코드 %의 등록 정보를 확인해주세요.',current_item.code;
    end if;
    saved:=array_append(saved,current_item.code);
  end loop;
  return jsonb_build_object('ok',true,'saved',saved,'skipped',skipped);
end;
$$;

create function public.dbmt_erp_get_welstory_catalog_candidates(p_token text)
returns jsonb language sql security invoker set search_path='' as $$
  select welstory_private.catalog_candidates(p_token)
$$;
create function public.dbmt_erp_save_welstory_catalog_links(p_token text,p_rows jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select welstory_private.save_catalog_links(p_token,p_rows)
$$;
revoke all on function welstory_private.catalog_candidates(text),welstory_private.save_catalog_links(text,jsonb),
  public.dbmt_erp_get_welstory_catalog_candidates(text),public.dbmt_erp_save_welstory_catalog_links(text,jsonb)
  from public,anon,authenticated;
grant execute on function welstory_private.catalog_candidates(text),welstory_private.save_catalog_links(text,jsonb),
  public.dbmt_erp_get_welstory_catalog_candidates(text),public.dbmt_erp_save_welstory_catalog_links(text,jsonb)
  to anon,authenticated;
notify pgrst,'reload schema';
