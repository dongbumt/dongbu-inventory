-- A Welstory code identifies the delivery item independently of customer
-- specifications. A link filters one ERP product by zero or more memo terms.
create table welstory_private.catalog_items (
  code text primary key check (length(code) between 1 and 64 and code !~ '[[:space:][:cntrl:]]'),
  name text not null check (length(btrim(name)) between 1 and 240),
  spec text not null check (length(btrim(spec)) between 1 and 400),
  unit text not null check (length(btrim(unit)) between 1 and 40),
  links jsonb not null default '[]'::jsonb check (jsonb_typeof(links)='array' and jsonb_array_length(links)<=40),
  revision integer not null default 1 check (revision>0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table welstory_private.catalog_items enable row level security;
revoke all on welstory_private.catalog_items from public,anon,authenticated;
create trigger dbmt_collect_write_session after insert or update or delete on welstory_private.catalog_items
  for each row execute function erp_session_private.collect_write_session();
create constraint trigger dbmt_commit_write_sessions after insert or update or delete on welstory_private.catalog_items
  deferrable initially deferred for each row execute function erp_session_private.commit_write_sessions();

-- Reuse the same product projection for the picker, preview and save checks.
create function welstory_private.catalog_products()
returns table(id text,name text,product jsonb) language sql stable security invoker set search_path='' as $$
  select p->>'id',p->>'name',jsonb_strip_nulls(jsonb_build_object(
    'id',p->>'id','name',p->>'name','kind',coalesce(nullif(btrim(p->>'kind'),''),'원료육'),
    'isActive',p->'isActive','productCode',p->'productCode','brand',p->'brand','origin',p->'origin',
    'packunit',p->'packunit','grade',p->'grade','storage',p->'storage'))
  from public.app_data a cross join lateral jsonb_array_elements(a.payload) p
  where a.key='labelProducts' and coalesce(nullif(btrim(p->>'kind'),''),'원료육') in ('원료육','제품')
    and coalesce(p->>'id','')<>'' and coalesce(p->>'name','')<>''
$$;
revoke all on function welstory_private.catalog_products() from public,anon,authenticated;

create function welstory_private.catalog_snapshot(p_token text,p_product_ids jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
begin
  if actor is null then return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.'); end if;
  if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true then
    return public.dbmt_erp_permission_denied(actor,'welstory_management','view');
  end if;
  -- Extra IDs preview unsaved links. Viewers can only read posted mappings.
  if p_product_ids is distinct from '[]'::jsonb then
    if public.dbmt_erp_has_permission(p_token,'welstory_management','update') is not true then
      return public.dbmt_erp_permission_denied(actor,'welstory_management','update');
    end if;
    if jsonb_typeof(p_product_ids) is distinct from 'array' then raise exception 'ERP 품목 목록을 확인해주세요.'; end if;
    if jsonb_array_length(p_product_ids)>40 or exists(
      select 1 from jsonb_array_elements(p_product_ids) a where jsonb_typeof(a)<>'string'
        or not exists (select 1 from welstory_private.catalog_products() c
                       where c.id=a#>>'{}' and c.product->'isActive' is distinct from 'false'::jsonb)
           and not exists (select 1 from welstory_private.catalog_items i
                           where i.links @> jsonb_build_array(jsonb_build_object('product_id',a)))
    ) then raise exception '등록된 ERP 품목을 선택해주세요.'; end if;
  end if;

  return (with items as materialized (
      select code,name,spec,unit,links,revision from welstory_private.catalog_items
    ), catalog as materialized (
      select * from welstory_private.catalog_products()
    ), linked as materialized (
      select l.product_id,l.product_name from items i
        cross join lateral jsonb_to_recordset(i.links) l(product_id text,product_name text)
      union select c.id,c.name from catalog c where c.id in (select jsonb_array_elements_text(p_product_ids))
    ), names as materialized (
      select welstory_private.match_key(product_name) name from linked
      union select welstory_private.match_key(c.name) from catalog c join linked l on l.product_id=c.id
    ), selected as materialized (
      -- Prefer the recorded ID. Match untagged legacy postings by product
      -- name, leaving brand/origin disambiguation to the shared stock model.
      select t.id,nullif(t.raw->>'stockRowId','') source from public.transactions t
      where t.deleted_at is null and nullif(t.raw->>'deletedAt','') is null and nullif(t.raw->>'_deletedAt','') is null
        and t.raw->>'_pdaProvisional' is distinct from 'true'
        and case when coalesce(t.raw->>'labelProductId', '')='' and coalesce(t.raw->>'productId','')=''
          then welstory_private.match_key(t.product) in (select name from names)
          else coalesce(nullif(t.raw->>'labelProductId',''),t.raw->>'productId') in (select product_id from linked) end
    ), moves as (
      -- Include any movement on the original receipt even after a product rename.
      select t.*,t.raw->>'stockRowId' source from public.transactions t
      where t.deleted_at is null and nullif(t.raw->>'deletedAt','') is null and nullif(t.raw->>'_deletedAt','') is null
        and t.raw->>'_pdaProvisional' is distinct from 'true'
        and (t.id in (select id from selected) or t.raw->>'stockRowId' in (select source from selected where source is not null))
    )
    select jsonb_build_object('ok',true,
      'items',coalesce((select jsonb_agg(i order by code) from items i),'[]'::jsonb),
      'products',coalesce((select jsonb_agg(product order by name,id) from catalog),'[]'::jsonb),
      'ledger',case when not exists(select from linked) then '[]'::jsonb else
        coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'id',id,'date',date,'type',type,'product',product,'weight',weight,'lot',lot,'origin',origin,'packunit',packunit,
          'stockRowId',source,'stockNote',raw->'stockNote','_stockNoteEdited',raw->'_stockNoteEdited',
          'note',case when type in ('입고','생산입고') and coalesce(raw->>'stockNote','')=''
                        and raw->>'_stockNoteEdited' is distinct from 'true' then note end,
          '_isProdUse',case when is_prod_use then true end,'_isProdOut',case when is_prod_out then true end,'_prodId',prod_id,
          'labelProductId',coalesce(nullif(raw->>'labelProductId',''),raw->>'productId'),'productCode',raw->'productCode',
          'brand',raw->'brand','grade',raw->'grade','proddate',proddate,'stockProddate',stock_proddate,
          'stockLocation',stock_location,'fromLocation',from_location,'toLocation',to_location,
          'boxCount',raw->'boxCount','boxCountAfter',raw->'boxCountAfter',
          '_pdaAction',raw->'_pdaAction','_erpRawOutbound',raw->'_erpRawOutbound','_erpRawOutboundPostedAt',raw->'_erpRawOutboundPostedAt',
          '_labelWeightSplitId',raw->'_labelWeightSplitId','transferBatchId',raw->'transferBatchId',
          'transferBatchSavedAt',raw->'transferBatchSavedAt','transferSourceLedgerKey',raw->'transferSourceLedgerKey',
          'stockArrivalDate',raw->'stockArrivalDate',
          '_pdaLabelId',md5(raw->>'_pdaLabelId'),'_pdaRawPackageId',md5(raw->>'_pdaRawPackageId'),
          '_pdaRawBoxes',case when jsonb_typeof(raw->'_pdaRawBoxes')='array' then
            (select jsonb_agg(jsonb_build_object('id',md5(b->>'id'),'weight',b->'weight') order by n)
              from jsonb_array_elements(raw->'_pdaRawBoxes') with ordinality as boxes(b,n) where b->>'id' is not null) end,
          'recordedAt',coalesce(raw#>>'{_serverAudit,savedAt}',raw#>>'{audit,savedAt}',raw->>'recordedAt'),
          -- Cost only forms part of the identity of untagged legacy receipts.
          'stockUnitPrice',case when coalesce(source,'')='' then stock_unit_price end,
          'price',case when coalesce(source,'')='' and type in ('입고','생산입고','재고조정','박스기준') then price end
        )) order by date,id) from moves),'[]'::jsonb) end));
end;
$$;

create function welstory_private.save_catalog_item(
  p_token text,p_code text,p_name text,p_spec text,p_unit text,p_links jsonb,p_revision integer
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  previous welstory_private.catalog_items%rowtype;
  saved welstory_private.catalog_items%rowtype;
  item jsonb;
  sku text;
  memos jsonb;
  validated jsonb:='[]'::jsonb;
  active_names jsonb;
  sku_name text;
begin
  if actor is null then return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.'); end if;
  if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true or
     public.dbmt_erp_has_permission(p_token,'welstory_management','update') is not true then
    return public.dbmt_erp_permission_denied(actor,'welstory_management','update');
  end if;
  p_code:=btrim(coalesce(p_code,'')); p_name:=btrim(coalesce(p_name,''));
  p_spec:=btrim(coalesce(p_spec,'')); p_unit:=btrim(coalesce(p_unit,''));
  if length(p_code) not between 1 and 64 or p_code ~ '[[:space:][:cntrl:]]' then
    raise exception '품목코드는 공백 없이 64자 이내로 입력해주세요.';
  end if;
  if length(p_name)>240 or length(p_spec)>400 or length(p_unit)>40
     or '' in (welstory_private.match_key(p_name),welstory_private.match_key(p_spec),welstory_private.match_key(p_unit)) then
    raise exception '품목명, 규격, 단위를 확인해주세요.';
  end if;
  if jsonb_typeof(p_links) is distinct from 'array' then raise exception 'ERP 품목 연결 목록을 확인해주세요.'; end if;
  if jsonb_array_length(p_links)>40 then raise exception 'ERP 품목은 최대 40개까지 연결할 수 있습니다.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('welstory:catalog:'||p_code,0));
  select * into previous from welstory_private.catalog_items where code=p_code for update;
  if p_revision=0 and found then raise exception '이미 등록된 품목코드입니다.'; end if;
  if coalesce(previous.revision,0) is distinct from p_revision then
    raise exception '다른 사용자가 품목을 변경했습니다. 새로고침 후 다시 확인해주세요.';
  end if;
  select jsonb_object_agg(c.id,c.name) into active_names from welstory_private.catalog_products() c
    where c.product->'isActive' is distinct from 'false'::jsonb;
  for item in select value from jsonb_array_elements(p_links) loop
    sku:=btrim(item->>'product_id');
    if jsonb_typeof(item->'product_id') is distinct from 'string' or length(sku) not between 1 and 120
       or jsonb_typeof(item->'memos') is distinct from 'array' then
      raise exception 'ERP 품목과 재고 비고를 확인해주세요.';
    end if;
    if validated @> jsonb_build_array(jsonb_build_object('product_id',sku)) then
      raise exception '같은 ERP 품목은 한 번만 연결해주세요.';
    end if;
    -- Resolve every display name on the server. A deactivated item can be
    -- retained on its original code or removed but cannot be newly linked.
    sku_name:=coalesce(active_names->>sku,(select l->>'product_name' from jsonb_array_elements(previous.links) l where l->>'product_id'=sku));
    if coalesce(sku_name,'')='' then raise exception '품목관리에서 사용 중인 ERP 품목을 선택해주세요.'; end if;
    memos:=item->'memos';
    if jsonb_array_length(memos)>40 or exists (select 1 from jsonb_array_elements(memos) m
       where jsonb_typeof(m)<>'string' or length(btrim(m#>>'{}'))>160 or welstory_private.match_key(m#>>'{}')='') then
      raise exception '재고 비고는 항목당 160자 이내로 40개까지 입력해주세요.';
    end if;
    if (select count(distinct welstory_private.match_key(v)) from jsonb_array_elements_text(memos) m(v))<>jsonb_array_length(memos) then
      raise exception '같은 ERP 품목의 재고 비고가 중복됩니다.';
    end if;
    select coalesce(jsonb_agg(btrim(v) order by n),'[]'::jsonb) into memos from jsonb_array_elements_text(memos) with ordinality m(v,n);
    validated:=validated||jsonb_build_array(jsonb_build_object('product_id',sku,'product_name',sku_name,'memos',memos));
  end loop;
  insert into welstory_private.catalog_items(code,name,spec,unit,links,revision)
    values(p_code,p_name,p_spec,p_unit,validated,p_revision+1)
    on conflict (code) do update set name=excluded.name,spec=excluded.spec,unit=excluded.unit,
      links=excluded.links,revision=excluded.revision,updated_at=now()
    returning * into saved;
  insert into public.change_logs(entity,action,entity_id,summary,payload)
    values('삼성웰스토리',case when p_revision=0 then '납품품목 등록' else '납품품목 수정' end,p_code,p_name,
      jsonb_build_object('userId',actor,'before',to_jsonb(previous),'after',to_jsonb(saved)));
  return jsonb_build_object('ok',true,'item',to_jsonb(saved)-'created_at'-'updated_at');
end;
$$;

create function public.dbmt_erp_get_welstory_catalog(p_token text,p_product_ids jsonb default '[]'::jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select welstory_private.catalog_snapshot(p_token,p_product_ids)
$$;
create function public.dbmt_erp_save_welstory_catalog_item(
  p_token text,p_code text,p_name text,p_spec text,p_unit text,p_links jsonb,p_revision integer
) returns jsonb language sql security invoker set search_path='' as $$
  select welstory_private.save_catalog_item(p_token,p_code,p_name,p_spec,p_unit,p_links,p_revision)
$$;
revoke all on function welstory_private.catalog_snapshot(text,jsonb),
  welstory_private.save_catalog_item(text,text,text,text,text,jsonb,integer),
  public.dbmt_erp_get_welstory_catalog(text,jsonb),public.dbmt_erp_save_welstory_catalog_item(text,text,text,text,text,jsonb,integer)
  from public,anon,authenticated;
grant execute on function welstory_private.catalog_snapshot(text,jsonb),
  welstory_private.save_catalog_item(text,text,text,text,text,jsonb,integer),
  public.dbmt_erp_get_welstory_catalog(text,jsonb),public.dbmt_erp_save_welstory_catalog_item(text,text,text,text,text,jsonb,integer)
  to anon,authenticated;
notify pgrst,'reload schema';
