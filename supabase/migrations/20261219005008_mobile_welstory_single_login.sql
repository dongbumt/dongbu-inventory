-- Existing ERP permission remains mandatory. Link verified identities separately and privately.
create table welstory_private.mobile_admin_access (
  mobile_account_id uuid primary key references public.mobile_admin_accounts(id) on delete cascade,
  erp_user_id uuid unique not null references public.erp_users(id) on delete cascade
);
alter table welstory_private.mobile_admin_access enable row level security;
revoke all on table welstory_private.mobile_admin_access from public, anon, authenticated, service_role;

create function welstory_private.snapshot_payload(presets_only boolean)
returns jsonb language plpgsql strict security invoker set search_path='' as $function$
begin
  if presets_only then
    return (select jsonb_build_object('ok',true,'presets',coalesce(jsonb_agg(jsonb_build_object(
      'spec_id',s.id,'trader',s.trader,'sales_product_id',item.product->>'id','sales_product_name',item.product->>'name',
      'preset',choice.memo,'aliases',m.aliases) order by s.trader,s.id,item.position,choice.position),'[]'::jsonb))
      from public.product_specs s join welstory_private.spec_links m on m.spec_id=s.id
      cross join lateral jsonb_array_elements(welstory_private.all_products(m)) with ordinality item(product,position)
      cross join lateral jsonb_array_elements_text(welstory_private.all_presets(m)) with ordinality choice(memo,position)
      where welstory_private.match_key(s.distribution)='삼성웰스토리' and m.product_id<>'');
  end if;
  return (with specs as materialized (
      select s.id,s.trader,coalesce(m.product_id,'') product_id,coalesce(m.product_name,'') product_name,
        (to_jsonb(s)-'stock_qty')||jsonb_build_object(
          'sales_product_id',coalesce(m.product_id,''),'sales_product_name',coalesce(m.product_name,''),
          'sales_products',welstory_private.all_products(m),
          'preset',coalesce(m.preset,''),'presets',welstory_private.all_presets(m),'aliases',coalesce(m.aliases,'[]'::jsonb),'mapping_revision',coalesce(m.revision,0),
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
    ), linked_products as materialized (
      select distinct item.id product_id,item.name product_name from specs s
        cross join lateral jsonb_to_recordset(s.spec->'sales_products') item(id text,name text)
    ), names as materialized (
      select welstory_private.match_key(product_name) name from linked_products
      union select welstory_private.match_key(c.name) from catalog c join linked_products s on s.product_id=c.id
    ), selected as materialized (
      select t.id,nullif(t.raw->>'stockRowId','') source from public.transactions t
      where t.deleted_at is null and (
        welstory_private.match_key(t.product) in(select name from names)
        or coalesce(nullif(t.raw->>'labelProductId',''),t.raw->>'productId') in(select product_id from linked_products)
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
        '_stockNoteEdited',raw->'_stockNoteEdited','_stockNoteBeforeEdit',raw->'_stockNoteBeforeEdit',
        '_welstorySpecIdBeforeEdit',raw->'_welstorySpecIdBeforeEdit',
        'note',case when type in('입고','생산입고') and (coalesce(raw->>'stockNote','')='' or
          (raw->>'_stockNoteEdited'='true' and coalesce(raw->>'_stockNoteBeforeEdit','')='')) then note end,
        '_isProdUse',case when is_prod_use then true end,'_isProdOut',case when is_prod_out then true end,'_prodId',prod_id,
        'trader',case when type='출고' and show_customer then trader end,
        'labelProductId',coalesce(nullif(raw->>'labelProductId',''),raw->>'productId'),'productCode',raw->'productCode',
        'brand',raw->'brand','grade',raw->'grade','proddate',proddate,'stockProddate',stock_proddate,
        'stockLocation',stock_location,'fromLocation',from_location,'toLocation',to_location,
        'boxCount',raw->'boxCount','boxCountAfter',raw->'boxCountAfter','_pdaProvisional',raw->'_pdaProvisional',
        '_pdaAction',raw->'_pdaAction','_erpRawOutbound',raw->'_erpRawOutbound','_erpRawOutboundPostedAt',raw->'_erpRawOutboundPostedAt',
        '_labelWeightSplitId',raw->'_labelWeightSplitId','transferBatchId',raw->'transferBatchId',
        'transferBatchSavedAt',raw->'transferBatchSavedAt','transferSourceLedgerKey',raw->'transferSourceLedgerKey','stockArrivalDate',raw->'stockArrivalDate',
        '_pdaLabelId',md5(raw->>'_pdaLabelId'),'_pdaRawPackageId',md5(raw->>'_pdaRawPackageId'),
        '_pdaRawBoxes',case when jsonb_typeof(raw->'_pdaRawBoxes')='array' then
          (select jsonb_agg(jsonb_build_object('id',md5(b->>'id'),'weight',b->'weight') order by n)
             from jsonb_array_elements(raw->'_pdaRawBoxes') with ordinality as boxes(b,n) where b->>'id' is not null)
          end,
        'recordedAt',coalesce(raw#>>'{_serverAudit,savedAt}',raw#>>'{audit,savedAt}',raw->>'recordedAt'),
        -- Untagged legacy inventory keys include cost. Modern row IDs carry their own identity.
        'stockUnitPrice',case when coalesce(source,'')='' then stock_unit_price end,
        'price',case when coalesce(source,'')='' and type in('입고','생산입고','재고조정','박스기준') then price end
      )) order by date,id) from moves),'[]'::jsonb)));
end;
$function$;
create function welstory_private.dispatch_payload(p_ship_date date,p_excel boolean)
returns jsonb language plpgsql security invoker set search_path='' as $function$
declare
 item welstory_private.dispatch_latest%rowtype;
 snap jsonb;
begin
 select * into item from welstory_private.dispatch_latest where ship_date=p_ship_date;
 if not found then return jsonb_build_object('ok',true,'snapshot',null); end if;
 snap:=jsonb_build_object('observedAt',item.observed_at,'checkedAt',item.checked_at,'summary',item.summary,
    'additions',item.additions,'totalKg',item.total_kg,'hasExcel',item.excel_b64 is not null);
 if not coalesce(p_excel,false) then
   snap:=snap||jsonb_build_object('morning',welstory_private.dispatch_am_history(p_ship_date));
 end if;
 return jsonb_build_object('ok',true,'snapshot',snap,'excel',case when p_excel then item.excel_b64 else null end,
    'filename',case when p_excel then item.filename else null end);
end;
$function$;

CREATE OR REPLACE FUNCTION welstory_private.snapshot(p_token text, presets_only boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 STRICT SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid:=public.dbmt_erp_session_user(p_token);
begin
  if actor is null then return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.'); end if;
  if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true
     and not (presets_only and (public.dbmt_erp_has_permission(p_token,'production','view')
          or public.dbmt_erp_has_permission(p_token,'workorders','view'))) then
    return public.dbmt_erp_permission_denied(actor,'welstory_management','view');
  end if;
  return welstory_private.snapshot_payload(presets_only);
end;
$function$;
CREATE OR REPLACE FUNCTION welstory_private.read_dispatch(p_token text, p_ship_date date, p_excel boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 actor uuid:=public.dbmt_erp_session_user(p_token);
begin
 if actor is null then return jsonb_build_object('ok',false,'code','session_expired'); end if;
 if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true then
   return public.dbmt_erp_permission_denied(actor,'welstory_management','view');
 end if;
 return welstory_private.dispatch_payload(p_ship_date,p_excel);
end;
$function$;

create function welstory_private.mobile_admin_can_view(p_account_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists(
   select 1 from welstory_private.mobile_admin_access x
   join public.mobile_admin_accounts m on m.id=x.mobile_account_id and m.active
   join public.erp_users u on u.id=x.erp_user_id and u.active
   join public.erp_roles r on r.id=u.role_id and r.active
   join public.erp_role_permissions p on p.role_id=r.id and p.menu_code='welstory_management' and p.can_view
   where x.mobile_account_id=p_account_id
     and lower(btrim(m.login_id))=lower(btrim(u.login_id))
     and regexp_replace(lower(m.display_name),'[[:space:]]','','g') =
         regexp_replace(lower(u.display_name),'[[:space:]]','','g')
 );
$$;

create function public.dbmt_mobile_admin_welstory_stock(p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_account uuid:=public.dbmt_mobile_admin_session_account(p_token);
begin
 if v_account is null then return jsonb_build_object('ok',false,'code','session_expired'); end if;
 if not welstory_private.mobile_admin_can_view(v_account) then
   return jsonb_build_object('ok',false,'code','permission_denied');
 end if;
 return welstory_private.snapshot_payload(false);
end;
$$;

create function public.dbmt_mobile_admin_welstory_dispatch(p_token text,p_ship_date date,p_excel boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_account uuid:=public.dbmt_mobile_admin_session_account(p_token);
begin
 if v_account is null then return jsonb_build_object('ok',false,'code','session_expired'); end if;
 if not welstory_private.mobile_admin_can_view(v_account) then
   return jsonb_build_object('ok',false,'code','permission_denied');
 end if;
 return welstory_private.dispatch_payload(p_ship_date,p_excel);
end;
$$;

revoke all on function welstory_private.snapshot_payload(boolean), welstory_private.dispatch_payload(date,boolean),
  welstory_private.mobile_admin_can_view(uuid) from public, anon, authenticated, service_role;
revoke all on function public.dbmt_mobile_admin_welstory_stock(text),
  public.dbmt_mobile_admin_welstory_dispatch(text,date,boolean) from public,anon,authenticated,service_role;
grant execute on function public.dbmt_mobile_admin_welstory_stock(text),
  public.dbmt_mobile_admin_welstory_dispatch(text,date,boolean) to anon,authenticated;
