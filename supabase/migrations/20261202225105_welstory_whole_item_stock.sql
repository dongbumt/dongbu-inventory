-- A linked delivery item with an empty preset shows its full stock. Only
-- nonempty notes can be offered for production or claimed by a single spec.
create or replace function welstory_private.snapshot(p_token text, presets_only boolean)
returns jsonb language plpgsql strict security definer set search_path='' as $$
declare actor uuid:=public.dbmt_erp_session_user(p_token);
begin
  if actor is null then return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.'); end if;
  if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true
     and not (presets_only and (public.dbmt_erp_has_permission(p_token,'production','view')
          or public.dbmt_erp_has_permission(p_token,'workorders','view'))) then
    return public.dbmt_erp_permission_denied(actor,'welstory_management','view');
  end if;
  if presets_only then
    return (select jsonb_build_object('ok',true,'presets',coalesce(jsonb_agg(jsonb_build_object(
      'spec_id',s.id,'trader',s.trader,'sales_product_id',m.product_id,'sales_product_name',m.product_name,
      'preset',m.preset,'aliases',m.aliases) order by s.trader,m.preset,s.id),'[]'::jsonb))
      from public.product_specs s join welstory_private.spec_links m on m.spec_id=s.id
      where welstory_private.match_key(s.distribution)='삼성웰스토리' and m.product_id<>'' and m.preset<>'');
  end if;
  return (with specs as materialized (
      select s.id,s.trader,coalesce(m.product_id,'') product_id,coalesce(m.product_name,'') product_name,
        (to_jsonb(s)-'stock_qty')||jsonb_build_object(
          'sales_product_id',coalesce(m.product_id,''),'sales_product_name',coalesce(m.product_name,''),
          'preset',coalesce(m.preset,''),'aliases',coalesce(m.aliases,'[]'::jsonb),'mapping_revision',coalesce(m.revision,0),
          'sales_rep',coalesce(a.rep,''),'rep_revision',coalesce(a.revision,0)) as spec
      from public.product_specs s left join welstory_private.spec_links m on m.spec_id=s.id
      left join welstory_private.account_reps a on a.account_key=welstory_private.match_key(s.trader)
      where welstory_private.match_key(s.distribution)='삼성웰스토리'
    ), catalog as materialized (
      select p->>'id' id,p->>'name' name,jsonb_strip_nulls(jsonb_build_object(
        'id',p->'id','name',p->'name','kind',coalesce(nullif(btrim(p->>'kind'),''),'원료육'),'isActive',p->'isActive','productCode',p->'productCode',
        'brand',p->'brand','origin',p->'origin','packunit',p->'packunit','grade',p->'grade','storage',p->'storage')) product
      from public.app_data a cross join lateral jsonb_array_elements(a.payload) p
      where a.key='labelProducts' and coalesce(nullif(btrim(p->>'kind'),''),'원료육') in ('원료육','제품') and coalesce(p->>'id','')<>''
    ), names as materialized (
      select welstory_private.match_key(product_name) name from specs where product_id<>''
      union select welstory_private.match_key(c.name) from catalog c join specs s on s.product_id=c.id
    ), selected as materialized (
      select t.id,nullif(t.raw->>'stockRowId','') source from public.transactions t
      where t.deleted_at is null and (
        welstory_private.match_key(t.product) in(select name from names)
        or coalesce(nullif(t.raw->>'labelProductId',''),t.raw->>'productId') in(select product_id from specs where product_id<>'')
        or t.raw->>'welstorySpecId' in(select id::text from specs)
        or (t.type='출고' and (welstory_private.match_key(t.trader)='삼성웰스토리'
            or welstory_private.match_key(t.trader) ~ '^(삼성|삼성웰스토리)[(]?(용인|오산|평택|광주|왜관|김해)센터[)]?$')))
    ), moves as (
      select t.*,t.raw->>'stockRowId' source,
        (welstory_private.match_key(t.trader)='삼성웰스토리' or welstory_private.match_key(t.trader) ~ '^(삼성|삼성웰스토리)[(]?(용인|오산|평택|광주|왜관|김해)센터[)]?$'
         or welstory_private.match_key(t.trader) in(select welstory_private.match_key(trader) from specs)) show_customer
      from public.transactions t where t.deleted_at is null and
        (t.id in(select id from selected) or t.raw->>'stockRowId' in(select source from selected where source is not null))
    )
    select jsonb_build_object('ok',true,'specs',coalesce((select jsonb_agg(spec order by trader,id) from specs),'[]'::jsonb),
      'products',coalesce((select jsonb_agg(product order by name,id) from catalog),'[]'::jsonb),
      'ledger',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id',id,'date',date,'type',type,'product',product,'weight',weight,'lot',lot,'origin',origin,'packunit',packunit,
        'stockRowId',source,'stockNote',raw->'stockNote','welstorySpecId',raw->'welstorySpecId',
        'note',case when type in('입고','생산입고') and coalesce(raw->>'stockNote','')='' then note end,
        '_isProdUse',case when is_prod_use then true end,'_isProdOut',case when is_prod_out then true end,'_prodId',prod_id,
        'trader',case when type='출고' and show_customer then trader end,
        'labelProductId',coalesce(nullif(raw->>'labelProductId',''),raw->>'productId'),'productCode',raw->'productCode',
        'brand',raw->'brand','grade',raw->'grade','proddate',proddate,'stockProddate',stock_proddate,
        'stockLocation',stock_location,'fromLocation',from_location,'toLocation',to_location,
        'boxCount',raw->'boxCount','boxCountAfter',raw->'boxCountAfter','_pdaProvisional',raw->'_pdaProvisional',
        '_pdaAction',raw->'_pdaAction','_erpRawOutbound',raw->'_erpRawOutbound','_erpRawOutboundPostedAt',raw->'_erpRawOutboundPostedAt',
        '_labelWeightSplitId',raw->'_labelWeightSplitId','transferBatchId',raw->'transferBatchId',
        'transferBatchSavedAt',raw->'transferBatchSavedAt','transferSourceLedgerKey',raw->'transferSourceLedgerKey',
        'recordedAt',coalesce(raw#>>'{_serverAudit,savedAt}',raw#>>'{audit,savedAt}',raw->>'recordedAt'),
        -- Untagged legacy inventory keys include cost. Modern row IDs carry their own identity.
        'stockUnitPrice',case when coalesce(source,'')='' then stock_unit_price end,
        'price',case when coalesce(source,'')='' and type in('입고','생산입고','재고조정','박스기준') then price end
      )) order by date,id) from moves),'[]'::jsonb)));
end;
$$;

create or replace function welstory_private.save_mapping(p_token text,p_spec_id uuid,p_product_id text,p_preset text,p_aliases jsonb,p_revision integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  prev welstory_private.spec_links%rowtype;
  next_rev integer;
  sku text:=btrim(coalesce(p_product_id,''));
  product_name text:='';
  preset text:=btrim(coalesce(p_preset,''));
  aliases jsonb:=coalesce(p_aliases,'[]'::jsonb);
  unique_keys text[];
begin
  if actor is null then return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.'); end if;
  if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true or
     public.dbmt_erp_has_permission(p_token,'welstory_management','update') is not true then
    return public.dbmt_erp_permission_denied(actor,'welstory_management','update');
  end if;
  -- Serialize configuration writers, including first-time alias claims across different specs.
  perform pg_advisory_xact_lock(hashtextextended('welstory:spec-link',0));
  perform 1 from public.product_specs s where s.id=p_spec_id and welstory_private.match_key(s.distribution)='삼성웰스토리' for share;
  if not found then raise exception '삼성웰스토리 제품스펙을 다시 선택해주세요.'; end if;
  select * into prev from welstory_private.spec_links where spec_id=p_spec_id;
  if coalesce(prev.revision,0) is distinct from p_revision then raise exception '다른 사용자가 연결을 변경했습니다. 다시 조회해주세요.'; end if;
  if jsonb_typeof(aliases)<>'array' then raise exception '별칭을 목록으로 입력해주세요.'; end if;
  if length(sku)>120 or length(preset)>160 or jsonb_array_length(aliases)>40 or exists(
      select 1 from jsonb_array_elements(aliases) a where jsonb_typeof(a)<>'string'
        or length(btrim(a#>>'{}')) not between 1 and 160 or welstory_private.match_key(a#>>'{}')='') then
    raise exception '기본 비고와 별칭은 160자 이내, 별칭은 40개까지 입력해주세요.';
  end if;
  select coalesce(jsonb_agg(btrim(v) order by n),'[]'::jsonb) into aliases from jsonb_array_elements_text(aliases) with ordinality a(v,n);
  if welstory_private.match_key(preset)='' then preset:=''; end if;
  if sku='' then
    if preset<>'' or aliases<>'[]'::jsonb then raise exception '납품 품목을 선택하거나 연결 값을 모두 비워주세요.'; end if;
  else
    select p->>'name' into product_name from public.app_data a cross join lateral jsonb_array_elements(a.payload) p
      where a.key='labelProducts' and p->>'id'=sku and coalesce(nullif(btrim(p->>'kind'),''),'원료육') in ('원료육','제품') and p->'isActive' is distinct from 'false'::jsonb;
    if coalesce(product_name,'')='' then
      if sku=prev.product_id then product_name:=prev.product_name;
      else raise exception '품목관리에 등록된 사용 가능한 납품 품목을 선택해주세요.'; end if;
    end if;
    select array_remove(array_agg(distinct welstory_private.match_key(v)),'') into unique_keys
      from jsonb_array_elements_text(jsonb_build_array(preset)||aliases) a(v);
    if cardinality(unique_keys)<>jsonb_array_length(aliases)+(preset<>'')::integer then
      raise exception '기본 비고 또는 별칭이 중복됩니다.';
    end if;
    if exists(select 1 from welstory_private.spec_links m join public.product_specs s on s.id=m.spec_id
       cross join lateral jsonb_array_elements_text(jsonb_build_array(m.preset)||m.aliases) v
       where m.product_id=sku and m.spec_id<>p_spec_id and welstory_private.match_key(s.distribution)='삼성웰스토리'
       and welstory_private.match_key(v)=any(unique_keys)) then
      raise exception '같은 납품 품목의 다른 스펙에서 이미 사용 중인 기본 비고 또는 별칭입니다.';
    end if;
  end if;
  next_rev:=coalesce(prev.revision,0)+1;
  insert into welstory_private.spec_links(spec_id,product_id,product_name,preset,aliases,revision)
    values(p_spec_id,sku,product_name,preset,aliases,next_rev)
    on conflict(spec_id) do update set product_id=excluded.product_id,product_name=excluded.product_name,preset=excluded.preset,
      aliases=excluded.aliases,revision=excluded.revision;
  insert into public.change_logs(entity,action,entity_id,summary,payload) values('삼성웰스토리','스펙 연결',p_spec_id::text,preset,
    jsonb_build_object('userId',actor,'before',to_jsonb(prev),'after',jsonb_build_object('productId',sku,'preset',preset,'aliases',aliases,'revision',next_rev)));
  return jsonb_build_object('ok',true,'mapping_revision',next_rev);
end;
$$;

notify pgrst,'reload schema';
