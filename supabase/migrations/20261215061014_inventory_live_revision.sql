-- A transaction's writes and its revision become visible at the same commit.
-- Sequences or max(updated_at) alone can miss a transaction committed out of order.
create table pda_private.inventory_revision (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 1,
  last_writer bigint
);
alter table pda_private.inventory_revision enable row level security;
revoke all on table pda_private.inventory_revision from public, anon, authenticated;
insert into pda_private.inventory_revision default values;

create function pda_private.erp_inventory_revision()
returns text language sql stable security invoker set search_path='' as $$
  select revision::text from pda_private.inventory_revision where singleton
$$;
revoke all on function pda_private.erp_inventory_revision() from public, anon, authenticated;

create function pda_private.commit_inventory_revision()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  -- One short update at the end of a save, after business and session locks.
  -- Repeated callbacks in a bulk write do not advance the counter again.
  update pda_private.inventory_revision
     set revision=revision+1, last_writer=txid_current()
   where singleton and last_writer is distinct from txid_current();
  return null;
end;
$$;
revoke all on function pda_private.commit_inventory_revision() from public, anon, authenticated;

create constraint trigger dbmt_inventory_changed after insert or update or delete on public.transactions
  deferrable initially deferred for each row execute function pda_private.commit_inventory_revision();
create constraint trigger dbmt_inventory_changed after insert or update or delete on public.production_entries
  deferrable initially deferred for each row execute function pda_private.commit_inventory_revision();
create trigger dbmt_inventory_truncated after truncate on public.transactions
  for each statement execute function pda_private.commit_inventory_revision();
create trigger dbmt_inventory_truncated after truncate on public.production_entries
  for each statement execute function pda_private.commit_inventory_revision();

create function erp_ledger_private.check_inventory(p_token text,p_menu text,p_revision text)
returns json language plpgsql security definer set search_path='' as $$
declare
  can_read_stock boolean;
  can_read_production boolean;
begin
  if p_menu is null or p_menu not in ('stock','transactions','production','workorders') then
    raise exception '재고현황, 거래내역, 생산일보 또는 작업지시 메뉴를 선택해주세요.';
  end if;
  perform public.dbmt_erp_authorize_legacy(p_token,p_menu,'view');
  can_read_stock:=p_menu in ('stock','transactions')
    or public.dbmt_erp_has_permission(p_token,'stock','view') is true
    or public.dbmt_erp_has_permission(p_token,'transactions','view') is true;
  if p_menu='workorders' and not can_read_stock then
    raise exception '작업지시의 재고 확인에는 재고현황 또는 거래내역 조회 권한이 필요합니다.';
  end if;
  -- Use one statement for both the version and the arrays. PostgreSQL skips
  -- the aggregate subqueries in the unchanged case, including on a busy ERP.
  can_read_production:=p_menu='production' or public.dbmt_erp_has_permission(p_token,'production','view') is true;
  return (
    with current_revision as materialized (select pda_private.erp_inventory_revision() as value)
    select json_build_object(
      'ok',true, 'revision',r.value, 'unchanged',r.value is not distinct from p_revision,
      'transactions',case when r.value is distinct from p_revision and can_read_stock then
        coalesce((select json_agg(t.raw||jsonb_build_object('id',t.id) order by t.date nulls last,t.id)
          from public.transactions t where t.deleted_at is null),'[]'::json) end,
      'prod',case when r.value is distinct from p_revision and can_read_production then
        coalesce((select json_agg(p.raw||jsonb_build_object('id',p.id) order by p.work_date nulls last,p.id)
          from public.production_entries p where p.deleted_at is null),'[]'::json) end,
      'loadedAt',clock_timestamp())
    from current_revision r
  );
end;
$$;

create function public.dbmt_erp_check_inventory(p_token text,p_menu text,p_revision text)
returns json language sql security invoker set search_path='' as $$
  select erp_ledger_private.check_inventory(p_token,p_menu,p_revision)
$$;
revoke all on function public.dbmt_erp_check_inventory(text,text,text),
  erp_ledger_private.check_inventory(text,text,text) from public, anon, authenticated;
grant execute on function public.dbmt_erp_check_inventory(text,text,text),
  erp_ledger_private.check_inventory(text,text,text) to anon, authenticated;

notify pgrst,'reload schema';
