-- This report has its own read permission. It does not grant ledger or stock access.
insert into public.erp_permission_catalog(menu_code,menu_name,sort_order)
values ('management_profit','경영통계',205);
insert into public.erp_role_permissions(role_id,menu_code,can_view)
select id,'management_profit',true from public.erp_roles where code='system_admin';

-- Only the existing ERP session can authorize the read. Return no purchase,
-- audit, barcode, staff or settlement records to the report client.
create function erp_ledger_private.management_profit(p_token text,p_from date,p_to date)
returns json language plpgsql security definer set search_path='' as $$
begin
  if public.dbmt_erp_has_permission(p_token,'management_profit','view') is not true then
    raise exception using errcode='42501',message='경영통계 조회 권한과 로그인 상태를 확인해주세요.';
  end if;
  if p_from is null or p_to is null or p_from>p_to or not isfinite(p_from) or not isfinite(p_to) then
    raise exception using errcode='22023',message='조회 기간을 확인해주세요.';
  end if;

  return (
    with shipments as materialized (
      select t.id,t.date,t.product,t.trader,t.business_partner_id,t.lot,t.origin,t.packunit,
             t.stock_location,t.amount,t.weight,t.price,t.stock_unit_price,t.raw,
             nullif(t.raw->>'stockRowId','') as source_id
      from public.transactions t
      where t.deleted_at is null and t.type='출고' and t.date between p_from and p_to
        and t.weight>0 and not coalesce(t.is_prod_use,false) and not coalesce(t.is_prod_out,false)
        and coalesce(t.prod_id,'')='' and coalesce(t.raw->>'_prodId','')=''
        and coalesce(t.raw->>'_isProdUse','')<>'true' and coalesce(t.raw->>'_isProdOut','')<>'true'
    ), sources as (
      -- Resolve product metadata only. Never substitute today's cost or a corrected receipt price.
      select t.raw->>'stockRowId' source_id,min(x.product_id) label_id
      from public.transactions t
      cross join lateral (select coalesce(nullif(t.raw->>'labelProductId',''),nullif(t.raw->>'productId','')) product_id) x
      where t.deleted_at is null and t.type in ('입고','생산입고')
        and t.raw->>'stockRowId' in (select source_id from shipments where source_id is not null)
      group by t.raw->>'stockRowId' having count(distinct x.product_id)=1
    )
    select json_build_object('ok',true,'loadedAt',statement_timestamp(),
      'transactions',coalesce((select json_agg(jsonb_strip_nulls(jsonb_build_object(
        'id',s.id,'type','출고','date',s.date,'trader',coalesce(nullif(b.name,''),s.trader),
        'product',s.product,'packunit',s.packunit,'origin',s.origin,'lot',s.lot,
        'brand',s.raw->'brand','grade',s.raw->'grade','productCode',s.raw->'productCode',
        'labelProductId',coalesce(nullif(s.raw->>'labelProductId',''),nullif(s.raw->>'productId',''),src.label_id),
        'stockRowId',s.source_id,'stockLocation',s.stock_location,
        'weight',s.weight,'price',s.price,'amount',s.amount,
        'stockUnitPrice',coalesce(nullif(s.raw->>'stockUnitPrice',''),s.stock_unit_price::text),
        'productionCost',s.raw->'productionCost','productionCostAmount',s.raw->'productionCostAmount',
        'sourceStockPrice',s.raw->'sourceStockPrice','stockPrice',s.raw->'stockPrice',
        '_productionCostStatus',s.raw->'_productionCostStatus','_pdaProvisional',s.raw->'_pdaProvisional'
      )) order by s.date desc,s.id) from shipments s
        left join public.business_partners b on b.id=s.business_partner_id
        left join sources src on src.source_id=s.source_id),'[]'::json),
      'products',coalesce((select json_agg(jsonb_strip_nulls(jsonb_build_object(
        'id',p->'id','name',p->'name','productCode',p->'productCode','brand',p->'brand',
        'packunit',p->'packunit','origin',p->'origin','grade',p->'grade'
      ))) from public.app_data d cross join lateral jsonb_array_elements(
        case when jsonb_typeof(d.payload::jsonb)='array' then d.payload::jsonb else '[]'::jsonb end
      ) p where d.key='labelProducts' and exists(select 1 from shipments)),'[]'::json)
    )
  );
end;
$$;

create function public.dbmt_erp_management_profit(p_token text,p_from date,p_to date)
returns json language sql security invoker set search_path='' as $$
  select erp_ledger_private.management_profit(p_token,p_from,p_to)
$$;
revoke all on function public.dbmt_erp_management_profit(text,date,date),
  erp_ledger_private.management_profit(text,date,date) from public,anon,authenticated;
grant execute on function public.dbmt_erp_management_profit(text,date,date),
  erp_ledger_private.management_profit(text,date,date) to anon,authenticated;
notify pgrst,'reload schema';
