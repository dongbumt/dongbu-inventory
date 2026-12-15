create table welstory_private.dispatch_latest (
 ship_date date primary key,
 observed_at timestamptz not null,
 checked_at timestamptz not null,
 summary jsonb not null,
 order_lines jsonb not null,
 additions jsonb not null default '[]'::jsonb,
 total_kg numeric,
 excel_b64 text,
 filename text,
 check (jsonb_typeof(summary)='array' and jsonb_typeof(order_lines)='array')
);
alter table welstory_private.dispatch_latest enable row level security;
revoke all on table welstory_private.dispatch_latest from public, anon, authenticated, service_role;

create function welstory_private.publish_dispatch(
 p_date date, p_observed timestamptz, p_order_lines jsonb, p_summary jsonb,
 p_total_kg numeric, p_excel text, p_filename text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 cur welstory_private.dispatch_latest%rowtype;
 changes jsonb;
begin
 if p_date is null or p_observed is null or p_observed > statement_timestamp()+interval '10 minutes'
    or jsonb_typeof(p_order_lines) is distinct from 'array' or jsonb_typeof(p_summary) is distinct from 'array'
    or jsonb_array_length(p_order_lines)>4000 or jsonb_array_length(p_summary)>4000
    or (p_total_kg is not null and p_total_kg<0)
    or (p_excel is not null and (length(p_excel)>3000000 or left(p_excel,4)<>'UEsD' or p_filename is null or p_filename!~ '\.xlsx$'))
    or (jsonb_array_length(p_order_lines)=0 and (jsonb_array_length(p_summary)<>0 or p_total_kg is distinct from 0)) then
   raise exception 'Invalid dispatch snapshot';
 end if;
 if exists(select 1 from jsonb_array_elements(p_order_lines) x where jsonb_typeof(x) is distinct from 'object'
      or coalesce(x->>'key','')!~ '^[0-9a-f]{64}$' or coalesce(x->>'name','')='' or coalesce(x->>'center','')=''
      or coalesce(x->>'store','')='' or coalesce(x->>'unit','') not in ('KG','BOX','PAC')
      or jsonb_typeof(x->'qty') is distinct from 'number' or (x->>'qty')::numeric<=0)
     or exists(select 1 from jsonb_array_elements(p_order_lines) x group by x->>'key' having count(*)>1) then
   raise exception 'Invalid or duplicate dispatch lines';
 end if;
 select coalesce(jsonb_agg(line order by line->>'key'),'[]'::jsonb) into p_order_lines from jsonb_array_elements(p_order_lines) line;
 perform pg_advisory_xact_lock(hashtext('welstory_dispatch'),p_date-date '2000-01-01');
 select * into cur from welstory_private.dispatch_latest where ship_date=p_date;
 if found and p_observed<=cur.checked_at then
   return jsonb_build_object('ok',true,'state','ignored','checkedAt',cur.checked_at);
 end if;
 if cur.ship_date is not null and cur.order_lines=p_order_lines then
   update welstory_private.dispatch_latest set checked_at=p_observed,
      excel_b64=coalesce(excel_b64,p_excel), filename=case when excel_b64 is null then p_filename else filename end
   where ship_date=p_date;
   return jsonb_build_object('ok',true,'state','unchanged','checkedAt',p_observed);
 end if;
 select coalesce(jsonb_agg(jsonb_build_object(
   'name', n->>'name', 'center', n->>'center', 'store',n->>'store','unit',n->>'unit',
   'qty', (n->>'qty')::numeric-coalesce((o->>'qty')::numeric,0),
   'kg', ((n->>'qty')::numeric-coalesce((o->>'qty')::numeric,0)) *
      case when n->>'unit'='KG' then 1 else (n->>'boxKg')::numeric end
 ) order by n->>'center',n->>'name',n->>'store'),'[]'::jsonb)
 into changes
 from jsonb_array_elements(p_order_lines) n
 left join jsonb_array_elements(coalesce(cur.order_lines,'[]'::jsonb)) o on o->>'key'=n->>'key'
 where cur.ship_date is not null and (n->>'qty')::numeric>coalesce((o->>'qty')::numeric,0);
 insert into welstory_private.dispatch_latest(ship_date,observed_at,checked_at,summary,order_lines,additions,total_kg,excel_b64,filename)
 values(p_date,p_observed,p_observed,p_summary,p_order_lines,changes,p_total_kg,p_excel,p_filename)
 on conflict(ship_date) do update set observed_at=excluded.observed_at,checked_at=excluded.checked_at,
   summary=excluded.summary,order_lines=excluded.order_lines,additions=excluded.additions,
   total_kg=excluded.total_kg,excel_b64=excluded.excel_b64,filename=excluded.filename;
 return jsonb_build_object('ok',true,'state','replaced','checkedAt',p_observed,'added',jsonb_array_length(changes));
end;
$$;

create function welstory_private.read_dispatch(p_token text,p_ship_date date,p_excel boolean)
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
 return jsonb_build_object('ok',true,'snapshot',snap,'excel',case when p_excel then item.excel_b64 else null end,
    'filename',case when p_excel then item.filename else null end);
end;
$$;

create function public.dbmt_erp_get_welstory_dispatch(p_token text,p_ship_date date,p_excel boolean default false)
returns jsonb language sql security invoker set search_path='' as $$
 select welstory_private.read_dispatch(p_token,p_ship_date,p_excel)
$$;
revoke all on function welstory_private.publish_dispatch(date,timestamptz,jsonb,jsonb,numeric,text,text) from public,anon,authenticated,service_role;
revoke all on function welstory_private.read_dispatch(text,date,boolean),public.dbmt_erp_get_welstory_dispatch(text,date,boolean) from public,anon,authenticated,service_role;
grant execute on function welstory_private.read_dispatch(text,date,boolean),public.dbmt_erp_get_welstory_dispatch(text,date,boolean) to anon,authenticated;
notify pgrst,'reload schema';
