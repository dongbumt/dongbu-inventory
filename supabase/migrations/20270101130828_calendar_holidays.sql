-- Official calendar snapshots and explicit administrator decisions have independent lifetimes.
create schema if not exists erp_calendar_private;
revoke all on schema erp_calendar_private from public, anon, authenticated;
grant usage on schema erp_calendar_private to anon, authenticated, service_role;

create table erp_calendar_private.snapshot (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 0,
  notices jsonb not null default '{}',
  annual jsonb not null default '{}',
  last_success timestamptz, last_attempt timestamptz,
  source text not null default '',
  sync_result jsonb not null default '{}'
);
insert into erp_calendar_private.snapshot default values;

create table erp_calendar_private.overrides (
  day date primary key check(day between date '2000-01-01' and date '2099-12-31'),
  enabled boolean not null,
  name text not null check(case when enabled then length(btrim(name)) between 1 and 80 else name='' end),
  updated_by uuid not null,
  updated_at timestamptz not null default clock_timestamp()
);
alter table erp_calendar_private.snapshot enable row level security;
alter table erp_calendar_private.overrides enable row level security;
revoke all on erp_calendar_private.snapshot, erp_calendar_private.overrides from public, anon, authenticated;
create policy no_direct_access on erp_calendar_private.snapshot as restrictive for all to anon,authenticated using(false) with check(false);
create policy no_direct_access on erp_calendar_private.overrides as restrictive for all to anon,authenticated using(false) with check(false);
create trigger dbmt_collect_write_session after insert or update or delete on erp_calendar_private.overrides
  for each row execute function erp_session_private.collect_write_session();
create constraint trigger dbmt_commit_write_sessions after insert or update or delete on erp_calendar_private.overrides
  deferrable initially deferred for each row execute function erp_session_private.commit_write_sessions();

create function erp_calendar_private.read_days(p_token text) returns jsonb
language plpgsql security definer set search_path='' as $fn$
begin
  if not (public.dbmt_erp_has_permission(p_token,'schedule','view') is true
       or public.dbmt_erp_has_permission(p_token,'attendance','view') is true) then
    return jsonb_build_object('ok',false,'message','공휴일 조회 권한이 없습니다.');
  end if;
  return (select jsonb_build_object(
    'ok',true, 'revision',s.revision, 'publicDays',s.notices || s.annual,
    'overrides',coalesce((select jsonb_object_agg(to_char(day,'YYYY-MM-DD'),jsonb_build_object('enabled',enabled,'name',name))
                         from erp_calendar_private.overrides),'{}'::jsonb),
    'lastSuccess',s.last_success, 'source',s.source,
    'status',case when s.last_attempt is null then 'pending'
                  when s.last_success is null or s.last_success<s.last_attempt or s.last_success<now()-interval '36 hours' then 'error'
                  else 'ok' end
  ) from erp_calendar_private.snapshot s where singleton);
end
$fn$;

create function erp_calendar_private.set_day(p_token text,p_date date,p_action text,p_name text,p_revision bigint)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  label text:=btrim(coalesce(p_name,''));
  old_value jsonb;
  current_revision bigint;
begin
  perform 1 from public.erp_users u join public.erp_roles r on r.id=u.role_id
    where u.id=actor and u.active and r.active and r.code='system_admin' for share of u,r;
  if not found or not (public.dbmt_erp_has_permission(p_token,'schedule','view') is true
                   or public.dbmt_erp_has_permission(p_token,'attendance','view') is true) then
    return jsonb_build_object('ok',false,'message','시스템 관리자만 공휴일을 변경할 수 있습니다.');
  end if;
  if p_date is null or p_date not between date '2000-01-01' and date '2099-12-31'
     or p_action is null or p_action not in ('add','remove','reset')
     or (p_action='add' and (label !~ '[^[:space:]]' or length(label)>80 or label ~ '[[:cntrl:]]')) then
    return jsonb_build_object('ok',false,'message','공휴일 날짜와 이름을 확인해 주세요.');
  end if;
  select revision into current_revision from erp_calendar_private.snapshot where singleton for update;
  if current_revision is distinct from p_revision then
    return jsonb_build_object('ok',false,'message','다른 관리자가 공휴일을 변경했습니다. 새로고침 후 다시 확인해 주세요.');
  end if;
  select jsonb_build_object('enabled',enabled,'name',name) into old_value from erp_calendar_private.overrides where day=p_date;
  if p_action='reset' then
    delete from erp_calendar_private.overrides where day=p_date;
  else
    insert into erp_calendar_private.overrides(day,enabled,name,updated_by)
      values(p_date,p_action='add',case when p_action='add' then label else '' end,actor)
    on conflict(day) do update set enabled=excluded.enabled,name=excluded.name,updated_by=actor,updated_at=clock_timestamp();
  end if;
  update erp_calendar_private.snapshot set revision=revision+1 where singleton;
  insert into public.change_logs(entity,action,entity_id,summary,payload)
    values('공휴일',case p_action when 'add' then '등록' when 'remove' then '해제' else '자동 복원' end,
      p_date::text,p_date::text||case when p_action='add' then ' '||label else '' end,
      jsonb_build_object('userId',actor,'before',old_value,'action',p_action,'name',case when p_action='add' then label end));
  return erp_calendar_private.read_days(p_token);
end
$fn$;

create function public.dbmt_erp_read_calendar_holidays(p_token text) returns jsonb
language sql security invoker set search_path='' as $$ select erp_calendar_private.read_days(p_token) $$;
create function public.dbmt_erp_set_calendar_holiday(p_token text,p_date date,p_action text,p_name text,p_revision bigint) returns jsonb
language sql security invoker set search_path='' as $$ select erp_calendar_private.set_day(p_token,p_date,p_action,p_name,p_revision) $$;
revoke all on function erp_calendar_private.read_days(text),erp_calendar_private.set_day(text,date,text,text,bigint),
  public.dbmt_erp_read_calendar_holidays(text),public.dbmt_erp_set_calendar_holiday(text,date,text,text,bigint) from public,anon,authenticated;
grant execute on function erp_calendar_private.read_days(text),erp_calendar_private.set_day(text,date,text,text,bigint),
  public.dbmt_erp_read_calendar_holidays(text),public.dbmt_erp_set_calendar_holiday(text,date,text,text,bigint) to anon,authenticated;

-- Server scheduling
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- A single-use, short-lived ticket authenticates the cron invocation without embedding any API key.
create table erp_calendar_private.sync_job (
  singleton boolean primary key default true check(singleton),
  ticket uuid not null, queued timestamptz not null, claimed boolean not null default false
);
alter table erp_calendar_private.sync_job enable row level security;
revoke all on erp_calendar_private.sync_job from public,anon,authenticated;
create policy no_direct_access on erp_calendar_private.sync_job as restrictive for all to anon,authenticated using(false) with check(false);

create function erp_calendar_private.queue_sync() returns bigint
language plpgsql security invoker set search_path='' as $fn$
declare job_id uuid:=gen_random_uuid();
begin
  insert into erp_calendar_private.sync_job(ticket,queued) values(job_id,clock_timestamp())
    on conflict(singleton) do update set ticket=excluded.ticket,queued=excluded.queued,claimed=false
    where sync_job.queued<now()-interval '3 minutes';
  if not found then return null; end if;
  update erp_calendar_private.snapshot set last_attempt=clock_timestamp() where singleton;
  return net.http_post(
    url:='https://hdwjwtmbsxfjrlvicgnn.supabase.co/functions/v1/calendar-holidays',
    headers:='{"Content-Type":"application/json"}'::jsonb,
    body:=jsonb_build_object('ticket',job_id),
    timeout_milliseconds:=55000
  );
end
$fn$;
revoke all on function erp_calendar_private.queue_sync() from public,anon,authenticated,service_role;

create function erp_calendar_private.claim(p_ticket uuid) returns boolean
language plpgsql security definer set search_path='' as $fn$
begin
  update erp_calendar_private.sync_job set claimed=true
    where ticket=p_ticket and not claimed and queued>now()-interval '2 minutes';
  return found;
end
$fn$;
create function erp_calendar_private.finish(p_ticket uuid,p_notices jsonb,p_annual jsonb,p_result jsonb) returns boolean
language plpgsql security definer set search_path='' as $fn$
declare
  names text[]:='{}';
  yr text;
  previous jsonb;
begin
  delete from erp_calendar_private.sync_job where ticket=p_ticket and claimed and queued>now()-interval '3 minutes';
  if not found then return false; end if;
  if jsonb_typeof(p_notices) is distinct from 'object' or jsonb_typeof(p_annual) is distinct from 'object'
    or exists(select 1 from jsonb_each_text(p_notices||p_annual)
              where key!~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' or not isfinite(key::date)
                or value is null or length(btrim(value)) not between 1 and 80)
    then raise exception 'Invalid calendar data'; end if;
  select annual into previous from erp_calendar_private.snapshot where singleton for update;
  if p_annual<>'{}'::jsonb then
    for yr in select distinct left(key,4) from jsonb_object_keys(p_annual) as t(key) loop
      if not (p_annual ? (yr||'-01-01') and p_annual ? (yr||'-12-25')) then raise exception 'Incomplete calendar data'; end if;
      select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) into previous from jsonb_each(previous) where left(key,4)<>yr;
    end loop;
    names:=array_append(names,'한국천문연구원');
  end if;
  if p_notices<>'{}'::jsonb then names:=array_append(names,'인사혁신처 공고'); end if;
  update erp_calendar_private.snapshot set
    notices=notices || p_notices, annual=previous || p_annual,
    last_success=case when cardinality(names)>0 then clock_timestamp() else last_success end,
    source=case when cardinality(names)>0 then array_to_string(names,' · ') else source end,
    sync_result=p_result where singleton;
  return true;
end
$fn$;
create function public.dbmt_calendar_sync_claim(p_ticket uuid) returns boolean
language sql security invoker set search_path='' as $$ select erp_calendar_private.claim(p_ticket) $$;
create function public.dbmt_calendar_sync_finish(p_ticket uuid,p_notices jsonb,p_annual jsonb,p_result jsonb) returns boolean
language sql security invoker set search_path='' as $$ select erp_calendar_private.finish(p_ticket,p_notices,p_annual,p_result) $$;
revoke all on function erp_calendar_private.claim(uuid),erp_calendar_private.finish(uuid,jsonb,jsonb,jsonb),
  public.dbmt_calendar_sync_claim(uuid),public.dbmt_calendar_sync_finish(uuid,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function erp_calendar_private.claim(uuid),erp_calendar_private.finish(uuid,jsonb,jsonb,jsonb),
  public.dbmt_calendar_sync_claim(uuid),public.dbmt_calendar_sync_finish(uuid,jsonb,jsonb,jsonb) to service_role;

-- Daily at 03:15 Korea time. Retry at 06:15 if no fresh data has arrived.
select cron.schedule('dbmt-calendar-holidays','15 18 * * *','select erp_calendar_private.queue_sync()');
select cron.schedule('dbmt-calendar-holidays-retry','15 21 * * *',
  $$select erp_calendar_private.queue_sync() from erp_calendar_private.snapshot
    where last_success is null or last_success<now()-interval '6 hours'$$);
notify pgrst,'reload schema';
