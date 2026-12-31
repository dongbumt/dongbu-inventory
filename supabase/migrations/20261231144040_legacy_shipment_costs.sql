-- Historical sales did not carry a stock row ID. Keep cost of sales separate
-- from stockUnitPrice, which also controls allocation of legacy physical stock.
create table erp_ledger_private.legacy_shipment_costs (
  transaction_id text primary key,
  basis jsonb not null check (jsonb_typeof(basis)='object'),
  method text not null check (method in ('journal','weighted')),
  unit_cost numeric not null check (unit_cost>0),
  cost_amount numeric not null check (cost_amount>0 and cost_amount=round(unit_cost*(basis->>'kg')::numeric)),
  available_kg numeric not null check (available_kg>0 and available_kg>=(basis->>'kg')::numeric),
  applied_at timestamptz not null default now()
);
alter table erp_ledger_private.legacy_shipment_costs enable row level security;
revoke all on erp_ledger_private.legacy_shipment_costs from public, anon, authenticated;

-- An edit of selling price or customer does not change the historical basis.
-- A change of item, weight, origin, lot, date or stock source invalidates it.
create function erp_ledger_private.legacy_shipment_basis(t public.transactions)
returns jsonb language sql stable security invoker set search_path='' as $basis$
  select case when t.type='출고' and t.deleted_at is null and t.weight>0
    and not coalesce(t.is_prod_use,false) and not coalesce(t.is_prod_out,false)
    and coalesce(t.prod_id,'')='' and coalesce(t.raw->>'_prodId','')=''
    and coalesce(t.raw->>'_isProdUse','')<>'true' and coalesce(t.raw->>'_isProdOut','')<>'true'
    and coalesce(t.raw->>'stockRowId','')=''
    and coalesce(t.stock_unit_price,0)=0 and t.raw->>'stockUnitPrice'='0'
    and not (t.raw ?| array['productionCost','productionCostAmount','stockPrice','sourceStockPrice',
      '_productionCostStatus','_pdaProvisional','_pdaRequestId','_pdaRawRequestId','_pdaSummaryRows',
      '_pdaLabelId','_pdaRawPackageId','_erpRawOutboundRevision'])
  then jsonb_build_object('date',t.date,'product',t.product,'lot',t.lot,'origin',t.origin,'kg',t.weight,
    'pack',nullif(t.packunit,''),'warehouse',nullif(t.stock_location,''),'productionDate',t.proddate,'stockDate',t.stock_proddate,
    'sourceKey',nullif(t.source_stock_key,''),'rawSourceKey',nullif(t.raw->>'sourceStockKey',''),
    'productId',nullif(t.raw->>'labelProductId',''),
    'brand',nullif(t.raw->>'brand',''),'grade',nullif(t.raw->>'grade','')) end
$basis$;
revoke all on function erp_ledger_private.legacy_shipment_basis(public.transactions) from public, anon, authenticated;

-- Only the profit report (also used for expense allocation) sees the cost.
-- Keep the existing permission check, date filters and sales fields intact.
do $patch$
declare
  def text := pg_get_functiondef('erp_ledger_private.management_profit(text,date,date)'::regprocedure);
  anchor text := 'left join sources src on src.source_id=s.source_id';
  unit_field text := $u$'stockUnitPrice',coalesce(nullif(s.raw->>'stockUnitPrice',''),s.stock_unit_price::text)$u$;
  amount_field text := $a$'productionCostAmount',s.raw->'productionCostAmount'$a$;
begin
  if cardinality(string_to_array(def,anchor))<>2 or cardinality(string_to_array(def,unit_field))<>2
     or cardinality(string_to_array(def,amount_field))<>2 then
    raise exception 'Unexpected management_profit definition';
  end if;
  def := replace(def,anchor,anchor || $join$
        left join (select c.transaction_id,c.unit_cost,c.cost_amount
                     from erp_ledger_private.legacy_shipment_costs c
                     join public.transactions x on x.id=c.transaction_id
                       and c.basis=erp_ledger_private.legacy_shipment_basis(x)
                     where x.date between p_from and p_to) lc on lc.transaction_id=s.id$join$);
  def := replace(def,unit_field,$u$'stockUnitPrice',coalesce(lc.unit_cost::text,nullif(s.raw->>'stockUnitPrice',''),s.stock_unit_price::text)$u$);
  def := replace(def,amount_field,$a$'productionCostAmount',coalesce(to_jsonb(lc.cost_amount),s.raw->'productionCostAmount')$a$);
  execute def;
end;
$patch$;
