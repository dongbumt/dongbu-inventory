-- Only a new expense or a change of store reverses a previous suggestion deletion.
-- Compare the final persisted rows, including saves made by older ERP clients.
create schema if not exists erp_expense_private;
revoke all on schema erp_expense_private from public, anon, authenticated;

create function erp_expense_private.restore_reentered_stores()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  previous_rows jsonb := '[]'::jsonb;
  entered_stores text[];
begin
  if tg_op = 'UPDATE' and jsonb_typeof(old.payload) = 'array' then
    previous_rows := old.payload;
  end if;

  select array_agg(distinct store) into entered_stores
  from (
    select e->>'id', btrim(e->>'store') as store from jsonb_array_elements(new.payload) e
    except all
    select e->>'id', btrim(e->>'store') from jsonb_array_elements(previous_rows) e
  ) changes
  where store <> '';

  if entered_stores is not null then
    update public.app_data
       set payload = payload - entered_stores, updated_at = clock_timestamp()
     where key = 'expenseStoreExclusions' and payload ?| entered_stores;
  end if;
  return null;
end;
$$;
revoke all on function erp_expense_private.restore_reentered_stores() from public, anon, authenticated;

create trigger restore_reentered_expense_stores
after insert or update of payload on public.app_data
for each row when (new.key = 'expenseList' and jsonb_typeof(new.payload) = 'array')
execute function erp_expense_private.restore_reentered_stores();

-- Expense IDs created by the form are Date.now() in milliseconds. The accounting
-- date may be backdated, so only use IDs generated after the last explicit hide.
with last_hidden as (
  select entity_id as store, max(at) as hidden_at
    from public.change_logs
   where entity = '지출관리' and action = '구매처 후보 삭제'
   group by entity_id
), reentered as (
  select array_agg(distinct h.store) as stores
    from public.app_data a
    cross join lateral jsonb_array_elements(a.payload) e
    join last_hidden h on h.store = btrim(e->>'store')
   where a.key = 'expenseList'
     and case when e->>'id' ~ '^[0-9]{13}$'
              then to_timestamp((e->>'id')::bigint / 1000.0) end > h.hidden_at
)
update public.app_data a
   set payload = a.payload - r.stores, updated_at = clock_timestamp()
  from reentered r
 where a.key = 'expenseStoreExclusions' and a.payload ?| r.stores;
