set local lock_timeout='2s';
-- The stock write trigger checks every inserted and merged row. Its equality
-- lookup cannot use the older partial index requiring coalesce(id,'')<>''.
create index idx_transactions_active_stock_row_id
  on public.transactions ((raw->>'stockRowId')) where deleted_at is null;

-- Match the whole set of source IDs at once. The recursive path covers nested
-- work order inputs and snapshots; [*] also wraps a scalar ID as a single item.
create index outer_print_logs_stock_row_ids
  on label_print_private.outer_print_logs using gin
  (jsonb_path_query_array(data, '$.**.stockRowId[*]'));

create or replace function pda_private.raw_receipt_has_dependencies(p_sources text[], p_receipts text[])
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.transactions t where t.deleted_at is null
    and t.raw->>'stockRowId'=any(p_sources) and not(t.id=any(p_receipts)))
  or exists(select 1 from public.production_entries p where p.deleted_at is null
    and exists(select 1 from jsonb_array_elements(coalesce(p.raw->'inputs','[]'::jsonb)) i
      where i->>'stockRowId'=any(p_sources)))
  or exists(select 1 from public.app_data a where a.key='workOrders'
    and jsonb_path_query_array(a.payload, '$.**.stockRowId[*]') ?| p_sources)
  -- New sources normally have no matches. EXISTS favors a sequential scan
  -- for an early hit, while counting lets the planner use the GIN bitmap.
  or (select count(*)>0 from label_print_private.outer_print_logs l
    where jsonb_path_query_array(l.data, '$.**.stockRowId[*]') ?| p_sources)
  or exists(select 1 from public.transactions t join public.transactions r on r.id=any(p_receipts)
    where t.deleted_at is null and t.type in ('출고','사용','재고이동','재고조정')
      and coalesce(t.raw->>'stockRowId','')='' and t.product=r.product
      and coalesce(t.lot,'')=coalesce(r.lot,'') and (t.date is null or t.date>=r.date));
$$;
