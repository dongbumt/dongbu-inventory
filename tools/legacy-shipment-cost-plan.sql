with recursive
-- One-time historical cohort. This query only previews, including held rows.
targets as materialized (
  select t.id,t.date,t.product,t.lot,t.weight,t.origin,t.packunit,t.stock_proddate
  from public.transactions t
  where t.deleted_at is null and t.type='출고' and t.weight>0
    and t.date between date '2026-01-01' and date '2026-05-22'
    and coalesce(t.raw->>'stockRowId','')='' and t.raw->>'stockUnitPrice'='0'
    and coalesce(t.stock_unit_price,0)=0 and not(t.raw ? 'productionCostAmount')
    and coalesce(t.source_stock_key,t.raw->>'sourceStockKey','') not like 'row|%'
),
scope as (
  select product,lot,max(date) until_day from targets group by product,lot
),
stock as materialized (
  select t.id,t.product,t.lot,t.date as d,t.type,t.weight as kg,t.price,t.origin,
         coalesce(nullif(t.prod_id,''),t.raw->>'_prodId') pid,t.stock_location
  from public.transactions t join scope k using(product,lot)
  where t.deleted_at is null and t.date<=k.until_day
),
-- Use the production journal, not both the journal and its receipt posting.
production as materialized (
  select p.id pid,p.work_date d,k.product,k.lot,o->>'origin' origin,
         (o->>'qty')::numeric kg,(o->>'price')::numeric price,o->>'packunit' pack
  from public.production_entries p cross join lateral jsonb_array_elements(p.raw->'outputs') o
  join scope k on k.product=o->>'product' and k.lot=o->>'lot' and p.work_date<=k.until_day
  where p.deleted_at is null
),
journal as (
  select pid,d,product,lot,kg,price,'생산입고' as type from production
  union all
  select p.id,p.work_date,k.product,k.lot,(i->>'qty')::numeric,(i->>'price')::numeric,'사용'
  from public.production_entries p cross join lateral jsonb_array_elements(p.raw->'inputs') i
  join scope k on k.product=i->>'product' and k.lot=i->>'lot' and p.work_date<=k.until_day
  where p.deleted_at is null
),
postings as (
  select pid,d,product,lot,kg,price,type from stock where type in ('생산입고','사용')
),
differences as (
  (table journal except all table postings) union all (table postings except all table journal)
),
-- No transfers, unrelated receipts, or multiple origins in the reviewed pools.
-- Blank origin is permitted only for legacy reuse, never to combine origins.
origins as (
  select product,lot,origin from stock union all select product,lot,origin from production
),
invalid as (
  select product,lot from differences
  union select product,lot from stock where type not in ('생산입고','사용','출고') or kg<=0
    or coalesce(nullif(stock_location,''),'가공장')<>'가공장' or (type<>'사용' and coalesce(origin,'')='')
  union select product,lot from origins group by product,lot
    having count(distinct case when origin='미국' then '미국산' else nullif(origin,'') end)<>1
  union select product,lot from production where not coalesce(price>0,false)
  union select t.product,t.lot from targets t where t.stock_proddate is not null and not exists (
    select 1 from production p where p.product=t.product and p.lot=t.lot and p.d=t.stock_proddate
      and (t.packunit is null or p.pack=t.packunit))
),
-- Dated records have no reliable intraday order. Reuse precedes its output.
-- Consume all shipments, including previously costed ones, after production.
daily as (
  select product,lot,d,row_number() over (partition by product,lot order by d) rn,
    coalesce(sum(kg) filter(where type='사용'),0) used,
    coalesce(sum(kg) filter(where type='생산입고'),0) made,
    coalesce(sum(kg*price) filter(where type='생산입고'),0) value_in,
    min(price) filter(where type='생산입고') low_price,
    max(price) filter(where type='생산입고') high_price,
    coalesce(sum(kg) filter(where type='출고'),0) shipped
  from (select product,lot,d,kg,price,'생산입고' as type from production
        union all select product,lot,d,kg,price,type from stock where type in ('사용','출고')) m
  group by product,lot,d
),
running as (
  select *,coalesce(sum(made-used-shipped) over (partition by product,lot order by d
    rows between unbounded preceding and 1 preceding),0)-used as carry
  from daily
),
-- Carry the remaining stock at its preceding moving average. Clear all old
-- prices on depletion. Never pick a lower-cost lot just because it is cheaper.
pools(product,lot,rn,avg_price,lo,hi) as (
  select product,lot,0::bigint,0::numeric,null::numeric,null::numeric from scope
  union all
  select d.product,d.lot,d.rn,
    case when d.carry+d.made>0 then
      (greatest(d.carry,0)*p.avg_price+d.value_in)/(d.carry+d.made) else 0 end,
    least(d.low_price,case when d.carry>0 then p.lo end),
    greatest(d.high_price,case when d.carry>0 then p.hi end)
  from pools p join running d on p.product=d.product and p.lot=d.lot and d.rn=p.rn+1
),
-- A reuse price cannot be assigned more kg than were made at that price
-- or more than could have survived any preceding closing balance.
exceptions as (
  select product,lot,d from running where carry<0 or carry+made<shipped
  union
  select s.product,s.lot,s.d from stock s where s.type='사용' and (
    s.kg>(select coalesce(sum(p.kg),0) from production p where p.product=s.product and p.lot=s.lot
      and p.price=s.price and p.d<s.d)
    or exists(select 1 from running b where b.product=s.product and b.lot=s.lot and b.d<s.d
      and b.shipped>0 and s.kg>b.carry+b.made-b.shipped+(
        select coalesce(sum(p.kg),0) from production p where p.product=s.product and p.lot=s.lot
          and p.price=s.price and p.d>b.d and p.d<s.d)))
),
plan as (
  select t.id transaction_id,t.date,t.product,t.lot,t.weight,d.carry+d.made available_kg,
    case when exists(select 1 from invalid i where i.product=t.product and i.lot=t.lot)
           or d.carry<0 or d.carry+d.made<d.shipped or p.lo is null then 'invalid'
         when p.lo<>p.hi then 'weighted'
         when exists(select 1 from exceptions e where e.product=t.product and e.lot=t.lot and e.d<=t.date)
           then 'hold'
         else 'journal' end as method,
    case when p.lo=p.hi then p.lo else round(p.avg_price,12) end as unit_cost
  from targets t join running d on t.product=d.product and t.lot=d.lot and t.date=d.d
  join pools p on p.product=d.product and p.lot=d.lot and p.rn=d.rn
)
select transaction_id,date,product,lot,weight,available_kg,method,
       case when method in ('journal','weighted') then unit_cost end as unit_cost,
       case when method in ('journal','weighted') then round(unit_cost*weight) end as cost_amount
from plan
