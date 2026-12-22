-- Private, operator-only re-baseline of a freshly validated complete dispatch.
-- Existing publish_dispatch remains the sole normal snapshot writer and validator.
create table welstory_private.dispatch_baseline_audit (
 ship_date date not null,
 baseline_at timestamptz not null,
 previous_snapshot jsonb not null,
 baseline_lines jsonb not null check (jsonb_typeof(baseline_lines)='array'),
 source_manifest jsonb not null,
 recorded_at timestamptz not null default statement_timestamp(),
 primary key(ship_date,baseline_at)
);
alter table welstory_private.dispatch_baseline_audit enable row level security;
revoke all on table welstory_private.dispatch_baseline_audit from public,anon,authenticated,service_role;

create function welstory_private.register_dispatch_baseline(
 p_date date, p_expected_checked_at timestamptz, p_observed timestamptz,
 p_order_lines jsonb, p_summary jsonb, p_total_kg numeric, p_excel text, p_filename text,
 p_sources jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 prior welstory_private.dispatch_latest%rowtype;
 applied welstory_private.dispatch_latest%rowtype;
 result jsonb;
 d_general date := p_date+1;
 d_gimhae date := p_date+case when extract(isodow from p_date)=5 then 3 else 2 end;
begin
 if p_date is null or p_observed is null or p_expected_checked_at is null
    or p_observed < statement_timestamp()-interval '15 minutes'
    or p_observed > statement_timestamp()+interval '1 minute'
    or p_observed<=p_expected_checked_at
    or coalesce(length(p_excel),0)<8
    or jsonb_typeof(p_sources) is distinct from 'array'
    or jsonb_typeof(p_order_lines) is distinct from 'array'
    or jsonb_typeof(p_summary) is distinct from 'array'
 then raise exception 'Missing or stale dispatch baseline evidence'; end if;

 if jsonb_array_length(p_sources)<>4
    or exists (
       select 1 from jsonb_array_elements(p_sources) e
       where jsonb_typeof(e) is distinct from 'object'
         or coalesce(e->>'due','') not in (to_char(d_general,'YYYY-MM-DD'),to_char(d_gimhae,'YYYY-MM-DD'))
         or coalesce(e->>'round','') not in ('1','2')
         or coalesce(e->>'count','') !~ '^[0-9]+$'
         or (case when e->>'count'='0' then e->>'sha256' is not null
                  else coalesce(e->>'sha256','') !~ '^[0-9a-f]{64}$' end)
    )
    or (select count(distinct (e->>'due',e->>'round')) from jsonb_array_elements(p_sources) e)<>4
 then raise exception 'Incomplete dispatch source rounds'; end if;

 perform pg_advisory_xact_lock(hashtext('welstory_dispatch'),p_date-date '2000-01-01');
 select * into prior from welstory_private.dispatch_latest where ship_date=p_date for update;
 if not found or prior.checked_at is distinct from p_expected_checked_at then
   return jsonb_build_object('ok',false,'state','revision_conflict');
 end if;

 -- Existing publish validation is retained and all effects roll back together on error.
 result:=welstory_private.publish_dispatch(p_date,p_observed,p_order_lines,p_summary,p_total_kg,p_excel,p_filename);
 if result->>'state'<>'replaced' then
   raise exception 'Baseline registration requires a complete changed snapshot';
 end if;
 select * into strict applied from welstory_private.dispatch_latest where ship_date=p_date;
 if applied.checked_at is distinct from p_observed or applied.summary is distinct from p_summary
    or applied.total_kg is distinct from p_total_kg or applied.excel_b64 is distinct from p_excel
    or applied.filename is distinct from p_filename
 then raise exception 'Dispatch baseline readback mismatch'; end if;
 if exists (
   with source_groups as (
     select l->>'name' n,l->>'unit' u,sum((l->>'qty')::numeric) q,
            case when bool_or(l->>'unit'<>'KG' and l->>'boxKg' is null) then null
                 else sum((l->>'qty')::numeric*case when l->>'unit'='KG' then 1 else (l->>'boxKg')::numeric end) end kg
     from jsonb_array_elements(applied.order_lines) l group by 1,2
   ), summary_groups as (
     select x->>'name' n,x->>'unit' u,sum((x->>'qty')::numeric) q,
            case when bool_or(x->>'kg' is null) then null else sum((x->>'kg')::numeric) end kg
     from jsonb_array_elements(applied.summary) x group by 1,2
   )
   select 1 from source_groups g full join summary_groups s using(n,u)
   where g.n is null or s.n is null or g.q is distinct from s.q or g.kg is distinct from s.kg
 ) or applied.total_kg is distinct from (
   select case when bool_or(x->>'kg' is null) then null else coalesce(sum((x->>'kg')::numeric),0) end
   from jsonb_array_elements(applied.summary) x
 ) then raise exception 'Dispatch item totals do not reconcile'; end if;
 insert into welstory_private.dispatch_baseline_audit(ship_date,baseline_at,previous_snapshot,baseline_lines,source_manifest)
 values(p_date,p_observed,to_jsonb(prior),applied.order_lines,p_sources);
 update welstory_private.dispatch_latest set additions='[]'::jsonb where ship_date=p_date;
 return jsonb_build_object('ok',true,'state','baseline_registered','checkedAt',p_observed,'totalKg',applied.total_kg);
end;
$$;
revoke all on function welstory_private.register_dispatch_baseline(date,timestamptz,timestamptz,jsonb,jsonb,numeric,text,text,jsonb)
from public,anon,authenticated,service_role;

create or replace function welstory_private.dispatch_am_history(p_date date)
returns jsonb language sql stable security invoker set search_path='' as $$
 with timeline as (
   select slot, checked_at, lines, false as is_anchor
   from welstory_private.dispatch_am_round where ship_date=p_date
   union all
   select null::smallint, baseline_at, baseline_lines, true
   from welstory_private.dispatch_baseline_audit where ship_date=p_date
 ), ordered as (
   select *, lag(lines) over w as prev, lag(slot) over w as previous_slot,
          lag(checked_at) over w as previous_at
   from timeline window w as (order by checked_at, is_anchor desc, slot)
 ), rounds as (
   select * from ordered where not is_anchor
 ), changes as (
   select r.slot,r.checked_at,r.previous_slot,r.previous_at, d.*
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
   ) d where r.previous_at is not null
 )
 select jsonb_build_object(
   'rounds',coalesce((select jsonb_agg(jsonb_build_object('slot',slot,'checkedAt',checked_at) order by slot) from rounds),'[]'::jsonb),
   'events',coalesce((select jsonb_agg(jsonb_build_object('slot',slot,'checkedAt',checked_at,'previousSlot',previous_slot,'previousAt',previous_at,
       'name',name,'center',center,'store',store,'unit',unit,'before',old_qty,'after',new_qty,
       'beforeBoxKg',old_box,'afterBoxKg',new_box,'kind',kind) order by slot,center,name,store,unit,old_qty,new_qty) from changes),'[]'::jsonb)
 )
$$;
revoke all on function welstory_private.dispatch_am_history(date) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION welstory_private.dispatch_payload(p_ship_date date, p_excel boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 item welstory_private.dispatch_latest%rowtype;
 snap jsonb;
begin
 select * into item from welstory_private.dispatch_latest where ship_date=p_ship_date;
 if not found then return jsonb_build_object('ok',true,'snapshot',null); end if;
 snap:=jsonb_build_object('observedAt',item.observed_at,'checkedAt',item.checked_at,'summary',item.summary,
    'additions',item.additions,'totalKg',item.total_kg,'hasExcel',item.excel_b64 is not null);
 if not coalesce(p_excel,false) then
   snap:=snap||jsonb_build_object('morning',welstory_private.dispatch_am_history(p_ship_date),
      'baselineAt',(select max(baseline_at) from welstory_private.dispatch_baseline_audit where ship_date=p_ship_date));
 end if;
 return jsonb_build_object('ok',true,'snapshot',snap,'excel',case when p_excel then item.excel_b64 else null end,
    'filename',case when p_excel then item.filename else null end);
end;
$function$
;
