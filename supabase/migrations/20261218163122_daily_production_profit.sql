-- One day's production and the last 30 days of authorized shipment data.
-- No changes to either the ledger or the expense settings.
create function erp_ledger_private.daily_production(p_token text, p_date date)
returns json language plpgsql security definer set search_path='' as $fn$
declare
  seoul_today date := (statement_timestamp() at time zone 'Asia/Seoul')::date;
  chosen date := p_date;
  allow_prices boolean;
  jobs json;
  sales json;
begin
  if public.dbmt_erp_has_permission(p_token,'management_profit','view') is not true
     or public.dbmt_erp_has_permission(p_token,'production','view') is not true
     or public.dbmt_erp_has_permission(p_token,'expense_settings','view') is not true then
    raise exception using errcode='42501',message='로그인 상태와 경영통계·생산일보·경비 설정 조회 권한을 확인해주세요.';
  end if;
  if chosen is null then
    select coalesce(max(p.work_date),seoul_today) into chosen
    from public.production_entries p
    where p.deleted_at is null and p.work_date between date '0001-01-01' and seoul_today
      and coalesce(nullif(p.raw->>'job_type',''),nullif(p.raw->>'jobType',''),'생산')='생산'
      and p.raw->'outputs'->0 is not null;
  elsif chosen not between date '0001-01-01' and date '9999-12-31' then
    raise exception using errcode='22023',message='작업일을 확인해주세요.';
  end if;

  allow_prices := public.dbmt_erp_has_permission(p_token,'prices','view') is true;
  select coalesce(json_agg((p.raw-'_serverAudit')||jsonb_build_object('id',p.id,'work_date',p.work_date) order by p.id),'[]'::json)
    into jobs from public.production_entries p where p.work_date=chosen and p.deleted_at is null;
  if json_array_length(jobs)=0 then
    return json_build_object('ok',true,'date',chosen,'loadedAt',statement_timestamp(),'hasPrices',allow_prices,
      'entries',jobs,'expenses','[]'::json,'prices','[]'::json,'transactions','[]'::json,'products','[]'::json);
  end if;
  sales := erp_ledger_private.management_profit(p_token,chosen-29,chosen);
  return json_build_object(
    'ok',true,'date',chosen,'loadedAt',statement_timestamp(),
    'entries',jobs,
    'expenses',coalesce((
      select json_agg(jsonb_build_object(
        'id',e->'id','name',e->'name','monthlyCost',e->'monthlyCost','active',e->'active'
      ) order by n)
      from public.app_data a cross join lateral jsonb_array_elements(
        case when jsonb_typeof(a.payload)='array' then a.payload else '[]'::jsonb end
      ) with ordinality as x(e,n)
      where a.key='pgbList'
    ),'[]'::json),
    'hasPrices',allow_prices,
    'prices',case when allow_prices then coalesce((
      select json_agg(jsonb_strip_nulls(jsonb_build_object(
        'product',coalesce(p.product,p.raw->>'product'),'origin',coalesce(p.origin,p.raw->>'origin'),
        'price',coalesce(to_jsonb(p.price),p.raw->'price'),
        'labelProductId',p.raw->'labelProductId','productId',p.raw->'productId',
        'productCode',p.raw->'productCode','brand',p.raw->'brand','packunit',p.raw->'packunit',
        'grade',p.raw->'grade','date',p.raw->'date'
      )) order by p.id)
      from public.prices p where p.deleted_at is null
    ),'[]'::json) else '[]'::json end,
    'transactions',coalesce((
      select json_agg((t::jsonb-array['trader','lot','stockLocation','stockUnitPrice','productionCost',
        'productionCostAmount','sourceStockPrice','stockPrice','_productionCostStatus','_pdaProvisional']) ||
        jsonb_build_object('erpRawOutbound',
          (source.raw ?| array['_pdaRawRequestId','_pdaRawPackageId'] or source.raw->>'erpRawOutbound'='true') is true))
      from json_array_elements(sales->'transactions') t
      join public.transactions source on source.id=t->>'id' and source.deleted_at is null
    ),'[]'::json),
    -- A month without shipments still needs the catalog to detect ambiguous
    -- price-table matches (same product name with different specifications).
    'products',case when allow_prices and json_array_length(sales->'products')=0 then coalesce((
      select json_agg(jsonb_strip_nulls(jsonb_build_object(
        'id',p->'id','name',p->'name','productCode',p->'productCode','brand',p->'brand',
        'packunit',p->'packunit','origin',p->'origin','grade',p->'grade')))
      from public.app_data a cross join lateral jsonb_array_elements(
        case when jsonb_typeof(a.payload)='array' then a.payload else '[]'::jsonb end
      ) p where a.key='labelProducts'
    ),'[]'::json) else sales->'products' end
  );
end;
$fn$;

create function public.dbmt_erp_daily_production(p_token text, p_date date)
returns json language sql security invoker set search_path='' as $fn$
  select erp_ledger_private.daily_production(p_token,p_date)
$fn$;
revoke all on function public.dbmt_erp_daily_production(text,date),
  erp_ledger_private.daily_production(text,date) from public,anon,authenticated;
grant execute on function public.dbmt_erp_daily_production(text,date),
  erp_ledger_private.daily_production(text,date) to anon,authenticated;
notify pgrst,'reload schema';
