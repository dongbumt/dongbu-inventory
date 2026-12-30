-- Run as database owner. Only the synthetic account is exercised, with rollback on success and failure.
do $test$
declare
  test_account uuid;
  fake_login text := 'test-mobile-' || encode(extensions.gen_random_bytes(8),'hex');
  test_pin constant text := '4937';
  pc text;
  phone text;
  device text;
  reply jsonb;
begin
  begin
    insert into public.mobile_admin_accounts(display_name,login_id,pin_hash)
      values ('temporary session verification',fake_login,extensions.crypt(test_pin,extensions.gen_salt('bf')))
      returning id into test_account;

    pc := public.dbmt_mobile_admin_login(fake_login,test_pin)->>'token';
    phone := public.dbmt_mobile_admin_login(fake_login,test_pin)->>'token';
    if pc is null or phone is null or pc=phone then
      raise exception 'two logins must issue distinct tokens';
    end if;
    foreach device in array array[pc,phone] loop
      reply := public.dbmt_mobile_admin_section(device,'session');
      if reply#>>'{account,id}' is distinct from test_account::text
         or (reply->>'expiresAt')::timestamptz is distinct from now()+interval '90 days' then
        raise exception 'device could not resume its own session';
      end if;
    end loop;
    if (select count(*) from public.mobile_admin_sessions
        where account_id=test_account and expires_at=now()+interval '90 days') <> 2 then
      raise exception 'expected two independent 90-day sessions';
    end if;

    if public.dbmt_mobile_admin_logout(pc) is not true then raise exception 'PC logout failed'; end if;
    if public.dbmt_mobile_admin_session_account(pc) is not null
       or public.dbmt_mobile_admin_session_account(phone) is distinct from test_account then
      raise exception 'logout must revoke only the calling device';
    end if;

    update public.mobile_admin_sessions set expires_at=now()
      where account_id=test_account and token_hash=encode(extensions.digest(phone,'sha256'),'hex');
    begin
      perform public.dbmt_mobile_admin_section(phone,'session');
      raise exception 'expired session accepted';
    exception when sqlstate '28000' then null; end;
    pc := public.dbmt_mobile_admin_login(fake_login,test_pin)->>'token';
    if exists(select 1 from public.mobile_admin_sessions where account_id=test_account and expires_at<=now()) then
      raise exception 'expired session not cleaned up on login';
    end if;
    phone := public.dbmt_mobile_admin_login(fake_login,test_pin)->>'token';
    if public.dbmt_mobile_admin_session_account(pc) is distinct from test_account
       or public.dbmt_mobile_admin_session_account(phone) is distinct from test_account then
      raise exception 'could not restore both devices';
    end if;

    update public.mobile_admin_accounts set active=false where id=test_account;
    foreach device in array array[pc,phone] loop
      begin
        perform public.dbmt_mobile_admin_section(device,'session');
        raise exception 'disabled account retained access';
      exception when sqlstate '28000' then null; end;
    end loop;

    raise exception 'test rollback' using errcode='Z9999';
  exception when sqlstate 'Z9999' then
    if exists(select 1 from public.mobile_admin_accounts where id=test_account)
       or exists(select 1 from public.mobile_admin_sessions where account_id=test_account) then
      raise exception 'temporary account or session not rolled back';
    end if;
  end;
end;
$test$;
