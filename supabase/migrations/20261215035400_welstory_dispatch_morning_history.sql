create table welstory_private.dispatch_am_round (
  ship_date date not null references welstory_private.dispatch_latest(ship_date),
  slot smallint not null check(slot between 0 and 10),
  checked_at timestamptz not null,
  lines jsonb not null check(jsonb_typeof(lines)='array'),
  primary key(ship_date,slot)
);
alter table welstory_private.dispatch_am_round enable row level security;
revoke all on table welstory_private.dispatch_am_round from public,anon,authenticated,service_role;

create function welstory_private.publish_dispatch_am(
  p_date date,p_observed timestamptz,p_order_lines jsonb,p_summary jsonb,
  p_total_kg numeric,p_excel text,p_filename text,p_slot integer)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  result jsonb;
  local_at timestamp := p_observed at time zone 'Asia/Seoul';
  expected timestamp := p_date+time '07:00'+p_slot*interval '30 min';
begin
  if p_slot is null or p_slot not between 0 and 10 or p_date is null or p_observed is null
     or extract(isodow from p_date) not between 1 and 5
     or local_at<expected-interval '10 min' or local_at>=expected+interval '30 min'
  then raise exception 'Invalid Welstory morning check slot'; end if;
  perform pg_advisory_xact_lock(hashtext('welstory_dispatch'),p_date-date '2000-01-01');
  if exists(select 1 from welstory_private.dispatch_am_round where ship_date=p_date and slot>=p_slot)
  then return jsonb_build_object('ok',true,'state','ignored'); end if;
  result:=welstory_private.publish_dispatch(p_date,p_observed,p_order_lines,p_summary,p_total_kg,p_excel,p_filename);
  if result->>'state'<>'ignored' then
    insert into welstory_private.dispatch_am_round(ship_date,slot,checked_at,lines)
    select p_date,p_slot,checked_at,order_lines from welstory_private.dispatch_latest where ship_date=p_date
    on conflict(ship_date,slot) do nothing;
  end if;
  return result;
end;
$$;
revoke all on function welstory_private.publish_dispatch_am(date,timestamptz,jsonb,jsonb,numeric,text,text,integer)
  from public,anon,authenticated,service_role;

create function welstory_private.dispatch_am_history(p_date date)
returns jsonb language sql stable security invoker set search_path='' as $$
 with rounds as (
   select slot,checked_at,lines,lag(lines) over(order by slot) prev,
          lag(slot) over(order by slot) previous_slot
   from welstory_private.dispatch_am_round where ship_date=p_date
 ), changes as (
   select r.slot,r.checked_at,r.previous_slot, d.*
   from rounds r cross join lateral (
      select coalesce(n->>'name',o->>'name') name,
             coalesce(n->>'center',o->>'center') center,
             coalesce(n->>'store',o->>'store') store,
             coalesce(n->>'unit',o->>'unit') unit,
             (o->>'qty')::numeric old_qty,(n->>'qty')::numeric new_qty,
             (o->>'boxKg')::numeric old_box,(n->>'boxKg')::numeric new_box,
             case when o is null then 'added' when n is null then 'removed' else 'changed' end kind
      from jsonb_array_elements(r.lines) n
      full join jsonb_array_elements(r.prev) o on n->>'key'=o->>'key'
      where n is null or o is null or n->'qty' is distinct from o->'qty'
         or n->'boxKg' is distinct from o->'boxKg'
   ) d where r.previous_slot is not null
 )
 select jsonb_build_object(
   'rounds',coalesce((select jsonb_agg(jsonb_build_object('slot',slot,'checkedAt',checked_at) order by slot) from rounds),'[]'::jsonb),
   'events',coalesce((select jsonb_agg(jsonb_build_object('slot',slot,'checkedAt',checked_at,'previousSlot',previous_slot,
       'name',name,'center',center,'store',store,'unit',unit,'before',old_qty,'after',new_qty,
       'beforeBoxKg',old_box,'afterBoxKg',new_box,'kind',kind) order by slot,center,name,store,unit,old_qty,new_qty) from changes),'[]'::jsonb)
 )
$$;
revoke all on function welstory_private.dispatch_am_history(date) from public,anon,authenticated,service_role;

create or replace function welstory_private.read_dispatch(p_token text,p_ship_date date,p_excel boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=public.dbmt_erp_session_user(p_token);
 item welstory_private.dispatch_latest%rowtype;
 snap jsonb;
begin
 if actor is null then return jsonb_build_object('ok',false,'code','session_expired'); end if;
 if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true then
   return public.dbmt_erp_permission_denied(actor,'welstory_management','view');
 end if;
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
$$;
