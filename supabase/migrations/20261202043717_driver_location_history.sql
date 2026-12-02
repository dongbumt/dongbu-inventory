create table driver_tracking_private.location_history (
  account_id uuid not null references public.driver_accounts(id) on delete cascade,
  attendance_id uuid not null references public.driver_attendance(id) on delete cascade,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_m double precision not null check (accuracy_m >= 0 and accuracy_m < 'Infinity'::double precision),
  recorded_at timestamptz not null,
  primary key (account_id, recorded_at)
);

create index location_history_attendance_id_idx on driver_tracking_private.location_history (attendance_id);

alter table driver_tracking_private.location_history enable row level security;
revoke all on driver_tracking_private.location_history from public, anon, authenticated, service_role;

create or replace function public.dbmt_driver_record_location(
  p_token text, p_attendance_id uuid, p_latitude double precision,
  p_longitude double precision, p_accuracy_m double precision
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $dbmt$
declare
  v_interval constant interval := interval '10 minutes';
  v_received_at timestamptz := clock_timestamp();
  v_account_id uuid := public.dbmt_driver_session_account(p_token);
  v_saved_at timestamptz;
  v_next_record_at timestamptz;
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
      or last_record.recorded_at <= excluded.recorded_at - v_interval)
  returning recorded_at into v_saved_at;
  v_recorded := found;

  if v_recorded then
    insert into driver_tracking_private.location_history (
      account_id, attendance_id, latitude, longitude, accuracy_m, recorded_at
    ) values (v_account_id, p_attendance_id, p_latitude, p_longitude, p_accuracy_m, v_saved_at);
  else
    select recorded_at into v_saved_at from driver_tracking_private.latest_locations where account_id = v_account_id;
  end if;

  v_next_record_at := v_saved_at + v_interval;
  return jsonb_build_object(
    'ok', true, 'recorded', v_recorded, 'recordedAt', v_saved_at, 'nextRecordAt', v_next_record_at,
    'retryAfterMs', greatest(0, ceil(extract(epoch from v_next_record_at - clock_timestamp()) * 1000))::bigint
  );
end;
$dbmt$;

create function public.dbmt_erp_driver_location_history(p_token text, p_account_id uuid, p_date date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $dbmt$
declare
  v_start_at timestamptz;
  v_end_at timestamptz;
begin
  if public.dbmt_erp_has_permission(p_token, 'driver_attendance', 'view') is not true then
    raise exception '배송기사근태 조회 권한이 없습니다.' using errcode = '42501';
  end if;

  v_start_at := p_date::timestamp at time zone 'Asia/Seoul';
  v_end_at := (p_date + 1)::timestamp at time zone 'Asia/Seoul';

  return jsonb_build_object('locations', coalesce((
    select jsonb_agg(jsonb_build_object(
      'account_id', p.account_id, 'attendance_id', p.attendance_id, 'latitude', p.latitude,
      'longitude', p.longitude, 'accuracy_m', p.accuracy_m, 'recorded_at', p.recorded_at
    ) order by p.recorded_at)
    from driver_tracking_private.location_history p
    join public.driver_attendance d on d.id = p.attendance_id and d.account_id = p.account_id
      and d.deleted_at is null and d.start_at <= p.recorded_at
      and (d.end_at is null or p.recorded_at <= d.end_at)
    where p.account_id = p_account_id and p.recorded_at >= v_start_at and p.recorded_at < v_end_at
  ), '[]'::jsonb));
end;
$dbmt$;

revoke all on function public.dbmt_erp_driver_location_history(text, uuid, date)
  from public, anon, authenticated, service_role;
grant execute on function public.dbmt_erp_driver_location_history(text, uuid, date) to anon, authenticated;

notify pgrst, 'reload schema';
