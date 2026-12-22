-- All work-order writers (office, label, PDA, carryover) update this same row.
-- Label completion also locks it FOR UPDATE before creating the completion.
-- Compare only existing orders whose contents changed, never historical omissions.
create or replace function public.dbmt_guard_completed_work_order_products()
returns trigger language plpgsql security definer set search_path='' as $fn$
declare
  next_orders jsonb := '[]'::jsonb;
  previous_order jsonb;
  next_order jsonb;
  primary_id text;
begin
  if tg_op='UPDATE' and new.key='workOrders' then
    if new.payload is not distinct from old.payload then return new; end if;
    next_orders := new.payload;
  end if;
  for previous_order, next_order in
    select a.item, b.item
    from jsonb_array_elements(old.payload) a(item)
    left join jsonb_array_elements(next_orders) b(item) on b.item->>'id'=a.item->>'id'
    where a.item is distinct from b.item
  loop
    if not exists (
      select 1 from public.label_production_completions c
      join public.production_entries p on p.id=c.production_id and p.deleted_at is null
      where c.work_order_id=previous_order->>'id'
    ) then continue; end if;
    primary_id := coalesce(previous_order->>'labelProductId','');
    -- A legacy order without a shortlist is equivalent to its primary alone.
    if next_order is not null
      and previous_order->>'product' is not distinct from next_order->>'product'
      and primary_id=coalesce(next_order->>'labelProductId','')
      and (coalesce(nullif(previous_order->'outputProductIds','null'::jsonb),'[]'::jsonb) - primary_id)
          = (coalesce(nullif(next_order->'outputProductIds','null'::jsonb),'[]'::jsonb) - primary_id)
    then continue; end if;
    raise exception '생산완료된 작업지시는 기본 생산품목·추가 출력품목을 변경하거나 삭제할 수 없습니다. 먼저 연결된 생산일보를 확인해주세요.';
  end loop;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$fn$;
revoke all on function public.dbmt_guard_completed_work_order_products() from public,anon,authenticated;
drop trigger if exists trg_completed_work_order_products on public.app_data;
create trigger trg_completed_work_order_products before update or delete on public.app_data
  for each row when (old.key='workOrders')
  execute function public.dbmt_guard_completed_work_order_products();
