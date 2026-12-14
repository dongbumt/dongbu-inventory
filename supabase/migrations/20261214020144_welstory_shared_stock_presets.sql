-- Keep the existing first preset and all historical links in place.
alter table welstory_private.spec_links
  add column extra_presets jsonb not null default '[]'::jsonb
    check (jsonb_typeof(extra_presets)='array' and (preset<>'' or extra_presets='[]'::jsonb));

create function welstory_private.all_presets(link welstory_private.spec_links)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select case when link.preset<>'' then jsonb_build_array(link.preset)||link.extra_presets else '[]'::jsonb end
$$;
revoke all on function welstory_private.all_presets(welstory_private.spec_links) from public,anon,authenticated;

-- Only change the mapping projections. Keep the current inventory ledger and
-- its restricted fields, including arrival dates and per-box attribution.
do $migration$
declare
  definition text:=pg_get_functiondef('welstory_private.snapshot(text,boolean)'::regprocedure);
  patch record;
begin
  for patch in select * from (values
    ($old$'preset',m.preset,'aliases',m.aliases) order by s.trader,m.preset,s.id$old$,
     $new$'preset',choice.memo,'aliases',m.aliases) order by s.trader,s.id,choice.position$new$),
    ($old$where welstory_private.match_key(s.distribution)='삼성웰스토리' and m.product_id<>'' and m.preset<>''$old$,
     $new$cross join lateral jsonb_array_elements_text(welstory_private.all_presets(m)) with ordinality choice(memo,position)
      where welstory_private.match_key(s.distribution)='삼성웰스토리' and m.product_id<>''$new$),
    ($old$'preset',coalesce(m.preset,''),'aliases',$old$,
     $new$'preset',coalesce(m.preset,''),'presets',welstory_private.all_presets(m),'aliases',$new$),
    ($old$'note',case when type in('입고','생산입고') and coalesce(raw->>'stockNote','')='' then note end,$old$,
     $new$'_stockNoteEdited',raw->'_stockNoteEdited','_stockNoteBeforeEdit',raw->'_stockNoteBeforeEdit',
        '_welstorySpecIdBeforeEdit',raw->'_welstorySpecIdBeforeEdit',
        'note',case when type in('입고','생산입고') and (coalesce(raw->>'stockNote','')='' or
          (raw->>'_stockNoteEdited'='true' and coalesce(raw->>'_stockNoteBeforeEdit','')='')) then note end,$new$)
  ) as edits(old_part,new_part)
  loop
    if length(definition)-length(replace(definition,patch.old_part,''))<>length(patch.old_part) then
      raise exception 'Unexpected Welstory snapshot projection';
    end if;
    definition:=replace(definition,patch.old_part,patch.new_part);
  end loop;
  execute definition;
end;
$migration$;

create function welstory_private.save_mapping_v2(
  p_token text,p_spec_id uuid,p_product_id text,p_presets jsonb,p_aliases jsonb,p_revision integer,p_legacy boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  prev welstory_private.spec_links%rowtype;
  next_rev integer;
  account text;
  sku text:=btrim(coalesce(p_product_id,''));
  product_name text:='';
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
  if p_legacy and prev.extra_presets<>'[]'::jsonb then
    raise exception '표준 재고 비고가 여러 개 등록되었습니다. 새로고침 후 다시 설정해주세요.';
  end if;
  if jsonb_typeof(presets) is distinct from 'array' or jsonb_typeof(aliases)<>'array' then
    raise exception '표준 재고 비고와 별칭을 목록으로 입력해주세요.';
  end if;
  if length(sku)>120 or jsonb_array_length(presets)>40 or jsonb_array_length(aliases)>40 or exists(
      select 1 from jsonb_array_elements(presets||aliases) a where jsonb_typeof(a)<>'string'
        or length(btrim(a#>>'{}')) not between 1 and 160 or welstory_private.match_key(a#>>'{}')='') then
    raise exception '표준 재고 비고와 별칭은 항목당 160자 이내로 각각 40개까지 입력해주세요.';
  end if;
  select coalesce(jsonb_agg(btrim(v) order by n),'[]'::jsonb) into presets from jsonb_array_elements_text(presets) with ordinality a(v,n);
  select coalesce(jsonb_agg(btrim(v) order by n),'[]'::jsonb) into aliases from jsonb_array_elements_text(aliases) with ordinality a(v,n);
  if sku='' then
    if presets<>'[]'::jsonb or aliases<>'[]'::jsonb then raise exception '납품 품목을 선택하거나 연결 값을 모두 비워주세요.'; end if;
  else
    select p->>'name' into product_name from public.app_data a cross join lateral jsonb_array_elements(a.payload) p
      where a.key='labelProducts' and p->>'id'=sku and coalesce(nullif(btrim(p->>'kind'),''),'원료육') in ('원료육','제품') and p->'isActive' is distinct from 'false'::jsonb;
    if coalesce(product_name,'')='' then
      if sku=prev.product_id then product_name:=prev.product_name;
      else raise exception '품목관리에 등록된 사용 가능한 납품 품목을 선택해주세요.'; end if;
    end if;
    select array(select distinct welstory_private.match_key(v) from jsonb_array_elements_text(presets||aliases) a(v)) into unique_keys;
    if cardinality(unique_keys)<>jsonb_array_length(presets||aliases) then
      raise exception '표준 재고 비고 또는 별칭이 중복됩니다.';
    end if;
    -- A shared memo belongs to every participating customer. Within a customer,
    -- keep the assignment to a specific delivery spec unambiguous.
    if exists(select 1 from welstory_private.spec_links m join public.product_specs s on s.id=m.spec_id
       cross join lateral jsonb_array_elements_text(welstory_private.all_presets(m)||m.aliases) a(v)
       where m.product_id=sku and m.spec_id<>p_spec_id and welstory_private.match_key(s.distribution)='삼성웰스토리'
         and welstory_private.match_key(s.trader)=account and welstory_private.match_key(v)=any(unique_keys)) then
      raise exception '같은 거래처·납품 품목의 다른 스펙에서 이미 사용 중인 표준 재고 비고 또는 별칭입니다.';
    end if;
  end if;
  next_rev:=coalesce(prev.revision,0)+1;
  insert into welstory_private.spec_links(spec_id,product_id,product_name,preset,extra_presets,aliases,revision)
    values(p_spec_id,sku,product_name,coalesce(presets->>0,''),presets-0,aliases,next_rev)
    on conflict(spec_id) do update set product_id=excluded.product_id,product_name=excluded.product_name,preset=excluded.preset,
      extra_presets=excluded.extra_presets,aliases=excluded.aliases,revision=excluded.revision;
  insert into public.change_logs(entity,action,entity_id,summary,payload) values('삼성웰스토리','스펙 연결',p_spec_id::text,coalesce(presets->>0,''),
    jsonb_build_object('userId',actor,'before',to_jsonb(prev),'after',jsonb_build_object('productId',sku,
      'preset',coalesce(presets->>0,''),'presets',presets,'aliases',aliases,'revision',next_rev)));
  return jsonb_build_object('ok',true,'mapping_revision',next_rev);
end;
$$;

create or replace function welstory_private.save_mapping(p_token text,p_spec_id uuid,p_product_id text,p_preset text,p_aliases jsonb,p_revision integer)
returns jsonb language sql security definer set search_path='' as $$
  select welstory_private.save_mapping_v2(p_token,p_spec_id,p_product_id,
    case when welstory_private.match_key(p_preset)='' then '[]'::jsonb else jsonb_build_array(p_preset) end,
    p_aliases,p_revision,true)
$$;

create function public.dbmt_erp_save_welstory_mapping_v2(p_token text,p_spec_id uuid,p_product_id text,p_presets jsonb,p_aliases jsonb,p_revision integer)
returns jsonb language sql security invoker set search_path='' as $$
  select welstory_private.save_mapping_v2(p_token,p_spec_id,p_product_id,p_presets,p_aliases,p_revision,false)
$$;
revoke all on function public.dbmt_erp_save_welstory_mapping_v2(text,uuid,text,jsonb,jsonb,integer),
  welstory_private.save_mapping_v2(text,uuid,text,jsonb,jsonb,integer,boolean) from public,anon,authenticated;
grant execute on function public.dbmt_erp_save_welstory_mapping_v2(text,uuid,text,jsonb,jsonb,integer),
  welstory_private.save_mapping_v2(text,uuid,text,jsonb,jsonb,integer,boolean) to anon,authenticated;

create or replace function welstory_private.clear_departed_spec()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if welstory_private.match_key(old.distribution)='삼성웰스토리' and welstory_private.match_key(new.distribution)<>'삼성웰스토리' then
    update welstory_private.spec_links set product_id='',product_name='',preset='',extra_presets='[]',aliases='[]',revision=revision+1 where spec_id=new.id;
  end if;
  return new;
end;
$$;

notify pgrst,'reload schema';
