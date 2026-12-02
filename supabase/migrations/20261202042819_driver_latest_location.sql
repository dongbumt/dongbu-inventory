-- Retain one automatic on-duty location per driver, with the original shift identity.
create schema driver_tracking_private;
revoke all on schema driver_tracking_private from public, anon, authenticated, service_role;

create table driver_tracking_private.latest_locations (
  account_id uuid primary key references public.driver_accounts(id) on delete cascade,
  attendance_id uuid not null references public.driver_attendance(id) on delete cascade,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_m double precision not null check (accuracy_m >= 0 and accuracy_m < 'Infinity'::double precision),
  recorded_at timestamptz not null
);

alter table driver_tracking_private.latest_locations enable row level security;
revoke all on driver_tracking_private.latest_locations from public, anon, authenticated, service_role;

create function public.dbmt_driver_record_location(
  p_token text, p_attendance_id uuid, p_latitude double precision,
  p_longitude double precision, p_accuracy_m double precision
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $dbmt$
declare
  v_received_at timestamptz := clock_timestamp();
  v_account_id uuid := public.dbmt_driver_session_account(p_token);
  v_saved_at timestamptz;
  v_recorded boolean;
begin
  if v_account_id is null then
    return jsonb_build_object('ok', false, 'code', 'session_expired', 'message', '로그인이 만료되었습니다.');
  end if;
  if (p_latitude between -90 and 90 and p_longitude between -180 and 180
      and p_accuracy_m >= 0 and p_accuracy_m < 'Infinity'::double precision) is not true then
    return jsonb_build_object('ok', false, 'code', 'invalid_location', 'message', 'GPS 위치를 확인할 수 없습니다.');
  end if;

  -- Serialize against clock-out and the administrator's attendance corrections.
  perform 1 from public.driver_attendance d
    where d.id = p_attendance_id and d.account_id = v_account_id
      and d.end_at is null and d.deleted_at is null and d.start_at <= v_received_at
      and d.source in ('mobile', 'mobile_edited')
    for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'inactive_shift', 'message', '웹에서 출근을 등록한 근무 중에만 위치를 기록합니다.');
  end if;
  if public.dbmt_driver_session_account(p_token) is distinct from v_account_id then
    return jsonb_build_object('ok', false, 'code', 'session_expired', 'message', '로그인이 만료되었습니다.');
  end if;

  insert into driver_tracking_private.latest_locations as last_record (
    account_id, attendance_id, latitude, longitude, accuracy_m, recorded_at
  ) values (v_account_id, p_attendance_id, p_latitude, p_longitude, p_accuracy_m, v_received_at)
  on conflict (account_id) do update set
    attendance_id = excluded.attendance_id, latitude = excluded.latitude, longitude = excluded.longitude,
    accuracy_m = excluded.accuracy_m, recorded_at = excluded.recorded_at
  where last_record.recorded_at < excluded.recorded_at
    and (last_record.attendance_id <> excluded.attendance_id
      or last_record.recorded_at <= excluded.recorded_at - interval '30 seconds')
  returning recorded_at into v_saved_at;
  v_recorded := found;
  if not v_recorded then
    select recorded_at into v_saved_at from driver_tracking_private.latest_locations where account_id = v_account_id;
  end if;
  return jsonb_build_object('ok', true, 'recorded', v_recorded, 'recordedAt', v_saved_at);
end;
$dbmt$;

create function public.dbmt_erp_driver_latest_locations(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $dbmt$
begin
  if public.dbmt_erp_has_permission(p_token, 'driver_attendance', 'view') is not true then
    raise exception '배송기사근태 조회 권한이 없습니다.' using errcode = '42501';
  end if;
  return jsonb_build_object('locations', coalesce((
    select jsonb_agg(jsonb_build_object(
      'account_id', a.id, 'employee_name', a.employee_name, 'attendance_id', p.attendance_id,
      'latitude', p.latitude, 'longitude', p.longitude, 'accuracy_m', p.accuracy_m, 'recorded_at', p.recorded_at
    ) order by a.employee_name, a.id)
    from public.driver_accounts a
    left join (
      select l.* from driver_tracking_private.latest_locations l
      join public.driver_attendance d on d.id = l.attendance_id and d.account_id = l.account_id
        and d.deleted_at is null and d.start_at <= l.recorded_at
        and (d.end_at is null or l.recorded_at <= d.end_at)
    ) p on p.account_id = a.id
    where a.active
  ), '[]'::jsonb));
end;
$dbmt$;

revoke all on function public.dbmt_driver_record_location(text, uuid, double precision, double precision, double precision),
  public.dbmt_erp_driver_latest_locations(text) from public, anon, authenticated, service_role;
grant execute on function public.dbmt_driver_record_location(text, uuid, double precision, double precision, double precision),
  public.dbmt_erp_driver_latest_locations(text) to anon, authenticated;

notify pgrst, 'reload schema';
