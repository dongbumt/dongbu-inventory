"""Check automatic driver location through the linked API roles in a rollback."""
import json
import os
import sys
import uuid
from datetime import datetime, time, timedelta, timezone
from pathlib import Path

import psycopg

ROOT = Path(__file__).resolve().parents[1]


def fixture_tests(conn):
    suffix = uuid.uuid4().hex[:12]

    def rpc(query, args=()):
        with conn.transaction():
            conn.execute("set local dbmt.personal_authorized = 'false'")
            conn.execute('set local role anon')
            value = conn.execute(query, args).fetchone()[0]
            conn.execute('set local role postgres')
            return value

    def denied(query, params=()):
        try:
            rpc(query, params)
        except psycopg.errors.InsufficientPrivilege:
            return
        raise AssertionError('Expected insufficient privilege')

    def driver(label):
        login_id = 'qagps' + suffix + label
        account_id = conn.execute("""insert into public.driver_accounts(employee_id,employee_name,login_id,password_hash)
          values (%s,%s,%s,extensions.crypt('0123',extensions.gen_salt('bf'))) returning id""",
          (login_id, 'GPS QA ' + label, login_id)).fetchone()[0]
        session = rpc('select public.dbmt_driver_login(%s,%s)', (login_id, '0123'))
        assert session['ok']
        return account_id, session['token']

    def manager(suffix_extension, can_view):
        login_id = 'qagpsmgr' + suffix + suffix_extension
        role = conn.execute("insert into public.erp_roles(code,name) values (%s,'Driver GPS QA') returning id",
                            (login_id,)).fetchone()[0]
        conn.execute("insert into public.erp_role_permissions(role_id,menu_code,can_view) values (%s,'driver_attendance',%s)",
                     (role, can_view))
        user = conn.execute("""insert into public.erp_users(login_id,display_name,password_hash,role_id)
          values (%s,'Driver GPS QA','fixture',%s) returning id""", (login_id, role)).fetchone()[0]
        token = uuid.uuid4().hex + uuid.uuid4().hex
        conn.execute("""insert into public.erp_user_sessions(token_hash,user_id,expires_at)
          values (encode(extensions.digest(%s,'sha256'),'hex'),%s,now()+interval '10 minutes')""", (token, user))
        return token, role

    first, first_token = driver('one')
    second, second_token = driver('two')
    third, _ = driver('three')
    view_token, view_role = manager('viewer', True)
    denied_token, _ = manager('other', False)
    manager_call = 'select public.dbmt_erp_driver_latest_locations(%s)'
    history_call = 'select public.dbmt_erp_driver_location_history(%s,%s,%s)'
    seoul_day = conn.execute("select (clock_timestamp() at time zone 'Asia/Seoul')::date").fetchone()[0]

    def latest(account_id):
        # Filter to a fixture row inside PostgreSQL, without returning any actual driver data.
        return rpc("""select (select p from jsonb_array_elements(public.dbmt_erp_driver_latest_locations(%s)->'locations') p
          where p->>'account_id'=%s)""", (view_token, str(account_id)))

    def history(account_id, day=seoul_day):
        return rpc(history_call, (view_token, account_id, day))['locations']

    def fixture_history(account_id):
        return [p for day_offset in (-1, 0, 1)
                for p in history(account_id, seoul_day + timedelta(days=day_offset))]

    def clock(token, action):
        result = rpc('select public.dbmt_driver_clock(%s,%s,37.45,126.70,15,60,\'인천\',\'인천시 서구\')', (token, action))
        assert result['ok']
        return result

    def point(attendance_id, token=first_token, latitude=37.45, longitude=126.70, accuracy=15):
        return rpc('select public.dbmt_driver_record_location(%s,%s,%s,%s,%s)',
                   (token, attendance_id, latitude, longitude, accuracy))

    blank = latest(first)
    assert blank['employee_name'] == 'GPS QA one'
    assert all(blank[field] is None for field in ('attendance_id', 'latitude', 'longitude', 'accuracy_m', 'recorded_at'))
    denied(manager_call, (first_token,))
    denied(manager_call, (denied_token,))
    denied(manager_call, ('expired fixture session',))
    denied('select count(*) from driver_tracking_private.latest_locations')
    for unauthorized_token in (first_token, denied_token, 'expired fixture session'):
        denied(history_call, (unauthorized_token, first, seoul_day))
    denied('select count(*) from driver_tracking_private.location_history')
    assert history(first) == []
    assert point(uuid.uuid4(), token=view_token)['code'] == 'session_expired'
    assert point(None)['code'] == 'inactive_shift'

    manual_shift = conn.execute("""insert into public.driver_attendance(account_id,work_date,start_at,source)
      values (%s,current_date,now()-interval '2 hours','admin') returning id""", (second,)).fetchone()[0]
    assert point(manual_shift, token=second_token)['code'] == 'inactive_shift'
    conn.execute('delete from public.driver_attendance where id=%s', (manual_shift,))

    # A point saved by the previous latest-only version remains on the latest card.
    second_shift = clock(second_token, 'start')['attendanceId']
    conn.execute("""insert into driver_tracking_private.latest_locations
      (account_id,attendance_id,latitude,longitude,accuracy_m,recorded_at)
      values (%s,%s,37.48,126.71,15,clock_timestamp())""", (second, second_shift))
    assert latest(second)['latitude'] == 37.48
    assert not point(second_shift, token=second_token)['recorded'] and fixture_history(second) == []

    shift = clock(first_token, 'start')['attendanceId']
    conn.execute("update public.driver_attendance set start_at=now()-interval '2 hours' where id=%s", (shift,))
    assert point(shift, token=second_token)['code'] == 'inactive_shift'
    for coordinates in [(None, 0, 1), (91, 0, 1), (0, -181, 1), (0, 0, -1), (0, 0, float('nan')), (0, 0, float('inf'))]:
        assert point(shift, latitude=coordinates[0], longitude=coordinates[1], accuracy=coordinates[2])['code'] == 'invalid_location'

    first_point = point(shift)
    assert first_point['ok'] and first_point['recorded']
    row = latest(first)
    assert (row['attendance_id'], row['latitude'], row['longitude'], row['accuracy_m'], row['recorded_at']) == (
        shift, 37.45, 126.70, 15, first_point['recordedAt'])
    assert datetime.fromisoformat(first_point['nextRecordAt']) == (
        datetime.fromisoformat(first_point['recordedAt']) + timedelta(minutes=10))
    assert 0 < first_point['retryAfterMs'] <= 600_000
    throttled = point(shift, latitude=37.46)
    assert throttled['ok'] and not throttled['recorded']
    assert throttled['recordedAt'] == first_point['recordedAt'] and throttled['nextRecordAt'] == first_point['nextRecordAt']
    assert 0 < throttled['retryAfterMs'] <= first_point['retryAfterMs']
    assert latest(first) == row
    assert fixture_history(first) == [{key: value for key, value in row.items() if key != 'employee_name'}]

    # Force a future/latest receipt in the fixture to verify out-of-order upsert protection.
    conn.execute("update driver_tracking_private.latest_locations set recorded_at=clock_timestamp()+interval '1 minute' where account_id=%s", (first,))
    assert not point(shift, latitude=37.46)['recorded'] and latest(first)['latitude'] == 37.45
    conn.execute("update driver_tracking_private.latest_locations set recorded_at=clock_timestamp()-interval '9 minutes' where account_id=%s", (first,))
    throttled = point(shift, latitude=37.46)
    assert not throttled['recorded'] and 0 < throttled['retryAfterMs'] <= 60_000
    assert len(fixture_history(first)) == 1
    earlier_at = conn.execute("""update driver_tracking_private.latest_locations
      set recorded_at=clock_timestamp()-interval '11 minutes' where account_id=%s returning recorded_at""", (first,)).fetchone()[0]
    conn.execute('update driver_tracking_private.location_history set recorded_at=%s where account_id=%s', (earlier_at, first))
    second_point = point(shift, latitude=37.46)
    assert second_point['recorded'] and latest(first)['latitude'] == 37.46
    assert [p['latitude'] for p in fixture_history(first)] == [37.45, 37.46]
    assert fixture_history(second) == []
    assert conn.execute('select count(*) from public.driver_events where attendance_id=%s', (shift,)).fetchone()[0] == 0
    assert conn.execute('select count(*) from driver_tracking_private.latest_locations where account_id=%s', (first,)).fetchone()[0] == 1

    # The existing mobile checkout ends recording and preserves the last valid point.
    previous = latest(first)
    clock(first_token, 'end')
    assert point(shift)['code'] == 'inactive_shift'
    # Fixture RPCs share one rollback transaction. Give checkout the wall-clock
    # time it would have in a separate HTTP transaction.
    conn.execute('update public.driver_attendance set end_at=clock_timestamp() where id=%s', (shift,))
    assert latest(first) == previous
    assert [p['attendance_id'] for p in fixture_history(first)] == [shift, shift]
    next_shift = clock(first_token, 'start')['attendanceId']
    assert next_shift != shift and point(shift)['code'] == 'inactive_shift'
    conn.execute("update public.driver_attendance set start_at=now()-interval '2 hours' where id=%s", (next_shift,))
    assert point(next_shift, latitude=37.47)['recorded'] and latest(first)['latitude'] == 37.47
    assert [p['attendance_id'] for p in fixture_history(first)] == [shift, shift, next_shift]

    # Both Seoul midnight boundaries are independent of the database session timezone.
    date_under_test = seoul_day - timedelta(days=3)
    day_start = datetime.combine(date_under_test, time.min, timezone(timedelta(hours=9)))
    following_day = day_start + timedelta(days=1)
    boundary_shift = conn.execute("""insert into public.driver_attendance(account_id,work_date,start_at,end_at,source,status)
      values (%s,%s,%s,%s,'mobile','completed') returning id""",
      (third, date_under_test, day_start - timedelta(hours=1), following_day + timedelta(hours=1))).fetchone()[0]
    boundary_samples = [day_start - timedelta(microseconds=1), day_start,
                        following_day - timedelta(microseconds=1), following_day]
    for index, recorded_at in enumerate(boundary_samples):
        conn.execute("""insert into driver_tracking_private.location_history
          (account_id,attendance_id,latitude,longitude,accuracy_m,recorded_at) values (%s,%s,%s,126.7,15,%s)""",
          (third, boundary_shift, index, recorded_at))
    assert [p['latitude'] for p in history(third, date_under_test - timedelta(days=1))] == [0]
    assert [p['latitude'] for p in history(third, date_under_test)] == [1, 2]
    assert [p['latitude'] for p in history(third, date_under_test + timedelta(days=1))] == [3]
    assert history(first, date_under_test) == []

    with conn.transaction(force_rollback=True):
        conn.execute('update public.driver_attendance set account_id=%s where id=%s', (third, next_shift))
        assert point(next_shift)['code'] == 'inactive_shift'
        assert latest(first)['latitude'] is None and latest(third)['latitude'] is None
        assert [p['attendance_id'] for p in fixture_history(first)] == [shift, shift] and fixture_history(third) == []
    with conn.transaction(force_rollback=True):
        conn.execute('update public.driver_attendance set deleted_at=clock_timestamp() where id=%s', (next_shift,))
        assert point(next_shift)['code'] == 'inactive_shift' and latest(first)['latitude'] is None
        assert [p['attendance_id'] for p in fixture_history(first)] == [shift, shift]
    with conn.transaction(force_rollback=True):
        conn.execute('update public.driver_attendance set end_at=clock_timestamp()-interval \'1 minute\',status=\'completed\' where id=%s', (next_shift,))
        assert point(next_shift)['code'] == 'inactive_shift' and latest(first)['latitude'] is None
        assert [p['attendance_id'] for p in fixture_history(first)] == [shift, shift]
    with conn.transaction(force_rollback=True):
        conn.execute('update public.driver_accounts set active=false where id=%s', (first,))
        assert latest(first) is None and point(next_shift)['code'] == 'session_expired'
        assert [p['attendance_id'] for p in fixture_history(first)] == [shift, shift, next_shift]

    assert rpc('select public.dbmt_driver_logout(%s)', (first_token,))
    assert point(next_shift)['code'] == 'session_expired'
    conn.execute('update public.erp_role_permissions set can_view=false where role_id=%s', (view_role,))
    denied(manager_call, (view_token,))
    denied(history_call, (view_token, first, seoul_day))


def main():
    if 'hdwjwtmbsxfjrlvicgnn' not in os.environ.get('PGUSER', ''):
        raise RuntimeError('Wrong linked database project')
    deployed = '--deployed' in sys.argv
    with psycopg.connect(sslmode='require', connect_timeout=20, autocommit=True, application_name='dbmt_driver_location_qa') as conn:
        with conn.transaction(force_rollback=True):
            conn.execute('set local role postgres')
            conn.execute("set local lock_timeout='5s'")
            conn.execute("set local statement_timeout='60s'")
            if not deployed:
                migration = next((ROOT / 'supabase/migrations').glob('*_driver_location_history.sql'))
                conn.execute(migration.read_text(encoding='utf-8-sig'))
            fixture_tests(conn)
    print(json.dumps(dict(ok=True, deployed=deployed, rolledBack=True,
        checks='open own mobile shift, single latest row, ordered location history, 10-minute server throttle and retry delay, Seoul date boundaries, clockout and administrative corrections, permissions and revoked session')))


if __name__ == '__main__':
    main()
