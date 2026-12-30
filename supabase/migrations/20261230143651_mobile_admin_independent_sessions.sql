-- Mobile administrator login. Sessions last 90 days for automatic login.

create or replace function public.dbmt_mobile_admin_login(
  p_login_id text, p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $dbmt$
declare
  v_account public.mobile_admin_accounts%rowtype;
  v_token text;
  v_expires timestamptz := now() + interval '90 days';
begin
  select * into v_account from public.mobile_admin_accounts
  where lower(login_id) = lower(btrim(coalesce(p_login_id,''))) and active
  for update;

  if v_account.id is null then
    return jsonb_build_object('ok', false, 'message', '아이디 또는 비밀번호가 맞지 않습니다.');
  end if;
  if v_account.locked_until is not null and v_account.locked_until > now() then
    return jsonb_build_object('ok', false, 'message', '로그인이 잠시 제한되었습니다. 15분 후 다시 시도하세요.');
  end if;
  if coalesce(p_pin,'') !~ '^[0-9]{4}$'
     or v_account.pin_hash <> extensions.crypt(coalesce(p_pin,''), v_account.pin_hash) then
    update public.mobile_admin_accounts set
      failed_attempts = failed_attempts + 1,
      locked_until = case when failed_attempts + 1 >= 5
        then now() + interval '15 minutes' end,
      updated_at = now()
    where id = v_account.id;
    return jsonb_build_object('ok', false, 'message', '아이디 또는 비밀번호가 맞지 않습니다.');
  end if;

  update public.mobile_admin_accounts set failed_attempts = 0,
    locked_until = null, updated_at = now() where id = v_account.id;
  -- A new login must leave other browsers' valid sessions intact.
  delete from public.mobile_admin_sessions
    where account_id = v_account.id and expires_at <= now();
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.mobile_admin_sessions(token_hash, account_id, expires_at)
  values (encode(extensions.digest(v_token, 'sha256'), 'hex'), v_account.id, v_expires);

  return jsonb_build_object('ok', true, 'token', v_token,
    'displayName', v_account.display_name, 'expiresAt', v_expires);
end;
$dbmt$;

revoke all on function public.dbmt_mobile_admin_login(text,text) from public;
grant execute on function public.dbmt_mobile_admin_login(text,text) to anon, authenticated;

-- Return the server's actual expiry for both existing and new sessions.
-- Reading this deadline does not extend the session.
create or replace function public.dbmt_mobile_admin_section(
  p_token text, p_section text, p_cursor_date date default null,
  p_cursor_id text default null, p_revision text default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_account_id uuid;
  v_result jsonb;
  v_expires_at timestamptz;
begin
  if coalesce(p_token,'') !~ '^[0-9a-f]{64}$' then
    raise exception '로그인이 만료되었습니다.' using errcode = '28000';
  end if;
  v_account_id := public.dbmt_mobile_admin_session_account(p_token);
  if v_account_id is null then
    raise exception '로그인이 만료되었습니다.' using errcode = '28000';
  end if;

  if p_section = 'session' then
    update public.mobile_admin_sessions
       set last_used_at = now()
     where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
       and account_id = v_account_id and expires_at > now()
     returning expires_at into v_expires_at;
    if not found then
      raise exception '로그인이 만료되었습니다.' using errcode = '28000';
    end if;
    return jsonb_build_object('account', (select jsonb_build_object(
      'id', id, 'displayName', display_name, 'loginId', login_id)
      from public.mobile_admin_accounts where id = v_account_id), 'serverTime', now(), 'expiresAt', v_expires_at);
  end if;

  if p_section = 'schedule' then
    return jsonb_build_object('section', p_section,
      'data', coalesce((select payload from public.app_data where key = 'scheduleEvents'), '[]'::jsonb));
  elsif p_section = 'employees' then
    -- Only return directory fields. Payroll also exists inside retirement settlements.
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'name', employee->>'name', 'position', employee->>'position',
      'hireDate', employee->>'hireDate', 'resignDate', employee->>'resignDate',
      'healthExpiry', employee->>'healthExpiry', 'phone', employee->>'phone',
      'addr', employee->>'addr'
    )) order by seq), '[]'::jsonb)
    into v_result
    from public.app_data d
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(d.payload) = 'array' then d.payload else '[]'::jsonb end
    ) with ordinality as directory(employee, seq)
    where d.key = 'employees';
    return jsonb_build_object('section', p_section, 'data', v_result);
  end if;

  if (p_cursor_id is null) <> (p_cursor_date is null)
     or (p_cursor_id is not null and p_revision is null) then
    raise exception '잘못된 조회 위치입니다.' using errcode = '22023';
  end if;

  -- One statement for both revision and page; changes during multi-page reads
  -- are detected before publishing any partially collected data to the UI.
  if p_section = 'transactions' then
    with revision as (
      select md5(coalesce(string_agg(jsonb_build_array(id, xmin::text)::text,
         ',' order by id), '')) v from public.transactions where deleted_at is null
    ), page as materialized (
      select id, coalesce(date, 'infinity'::date) sort_date,
             raw || jsonb_build_object('id', id) as row_data
      from public.transactions
      where deleted_at is null
        and (p_cursor_id is null or (coalesce(date, 'infinity'::date), id) > (p_cursor_date,p_cursor_id))
      order by coalesce(date,'infinity'::date), id limit 500
    )
    select jsonb_build_object('section', p_section, 'revision', revision.v,
      'changed', p_revision is not null and p_revision <> revision.v,
      'rows', coalesce((select jsonb_agg(row_data order by sort_date,id) from page), '[]'::jsonb),
      'next', case when (select count(*) from page) = 500 then
        (select jsonb_build_object('date',sort_date,'id',id)
           from page order by sort_date desc,id desc limit 1) else null end)
    into v_result from revision;
  elsif p_section = 'production' then
    with revision as (
      select md5(coalesce(string_agg(jsonb_build_array(id, xmin::text)::text,
         ',' order by id), '')) v from public.production_entries where deleted_at is null
    ), page as materialized (
      select id, coalesce(work_date, 'infinity'::date) sort_date,
             raw || jsonb_build_object('id', id) as row_data
      from public.production_entries
      where deleted_at is null
        and (p_cursor_id is null or (coalesce(work_date, 'infinity'::date), id) > (p_cursor_date,p_cursor_id))
      order by coalesce(work_date,'infinity'::date), id limit 500
    )
    select jsonb_build_object('section', p_section, 'revision', revision.v,
      'changed', p_revision is not null and p_revision <> revision.v,
      'rows', coalesce((select jsonb_agg(row_data order by sort_date,id) from page), '[]'::jsonb),
      'next', case when (select count(*) from page) = 500 then
        (select jsonb_build_object('date',sort_date,'id',id)
          from page order by sort_date desc,id desc limit 1) else null end)
    into v_result from revision;
  else
    raise exception '지원하지 않는 조회입니다.' using errcode = '22023';
  end if;
  if (v_result->>'changed')::boolean then
    return jsonb_build_object('section', p_section, 'changed', true);
  end if;
  return v_result;
end;
$function$;

revoke all on function public.dbmt_mobile_admin_section(text,text,date,text,text) from public, anon, authenticated;
-- The application uses its existing 256-bit custom session token with the
-- publishable key. Every request is validated above before touching data.
grant execute on function public.dbmt_mobile_admin_section(text,text,date,text,text) to anon, authenticated;

notify pgrst, 'reload schema';
