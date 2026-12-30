-- Run manually only as a database owner. All synthetic account/session writes are rolled back.
do $test$
declare
  test_account uuid;
  token text := encode(extensions.gen_random_bytes(32),'hex');
  fake_login text := 'test-mobile-' || substr(encode(extensions.gen_random_bytes(16),'hex'),1,16);
  data jsonb; ref jsonb; expected jsonb; result_rows jsonb; cur jsonb; rev text; sec text;
  started timestamptz; pages integer; max_ms numeric; elapsed numeric;
begin
  begin
    insert into public.mobile_admin_accounts(display_name,login_id,pin_hash)
      values('temporary rollback verification',fake_login,extensions.crypt('4937',extensions.gen_salt('bf')))
      returning id into test_account;
    insert into public.mobile_admin_sessions(token_hash,account_id,expires_at)
      values(encode(extensions.digest(token,'sha256'),'hex'),test_account,now()+interval '2 minutes');

    started:=clock_timestamp();
    data:=public.dbmt_mobile_admin_section(token,'session');
    if data->'account'->>'id'<>test_account::text or data->>'serverTime' is null then raise exception 'session test failed'; end if;
    if extract(epoch from clock_timestamp()-started)>=3 then raise exception 'session too slow'; end if;

    data:=public.dbmt_mobile_admin_section(token,'schedule');
    select payload into expected from public.app_data where key='scheduleEvents';
    if data->'data' is distinct from coalesce(expected,'[]'::jsonb) then raise exception 'schedule mismatch'; end if;

    begin
      perform public.dbmt_mobile_admin_section(token,'expenses');
      raise exception 'expense section still accessible';
    exception when sqlstate '22023' then null; end;
    data:=public.dbmt_mobile_admin_section(token,'employees');
    select coalesce(jsonb_agg((
      select coalesce(jsonb_object_agg(k, v),'{}'::jsonb)
      from jsonb_each_text(employee) as field(k, v)
      where k in ('name','position','hireDate','resignDate','healthExpiry','phone','addr') and v is not null
    ) order by seq),'[]'::jsonb) into expected
    from public.app_data d cross join lateral jsonb_array_elements(d.payload) with ordinality as directory(employee,seq)
    where d.key='employees';
    if data->'data' is distinct from expected then raise exception 'employee fields mismatch'; end if;
    ref:=public.dbmt_mobile_admin_snapshot(token)->'appData';
    if ref?'expenseList' or ref->'employees' is distinct from expected then raise exception 'legacy snapshot mismatch'; end if;

    foreach sec in array array['transactions','production'] loop
      result_rows:='[]'::jsonb;cur:=null;rev:=null;pages:=0;max_ms:=0;
      loop
        started:=clock_timestamp();
        data:=public.dbmt_mobile_admin_section(token,sec,(cur->>'date')::date,cur->>'id',rev);
        elapsed:=1000*extract(epoch from clock_timestamp()-started);max_ms:=greatest(max_ms,elapsed);
        if coalesce((data->>'changed')::boolean,false) then raise exception 'concurrent change during test, retry later'; end if;
        if rev is not null and rev<>data->>'revision' then raise exception 'revision mismatch'; end if;
        rev:=data->>'revision';result_rows:=result_rows || (data->'rows');cur:=nullif(data->'next','null'::jsonb);pages:=pages+1;
        exit when cur is null;
        if pages>100 then raise exception 'paging loop'; end if;
      end loop;
      if max_ms>=3000 then raise exception 'page exceeds 3s: %',max_ms; end if;
      if sec='transactions' then
        select coalesce(jsonb_agg(raw||jsonb_build_object('id',id) order by date nulls last,id),'[]'::jsonb) into expected from public.transactions where deleted_at is null;
      else
        select coalesce(jsonb_agg(raw||jsonb_build_object('id',id) order by work_date nulls last,id),'[]'::jsonb) into expected from public.production_entries where deleted_at is null;
      end if;
      if result_rows is distinct from expected then raise exception 'full ordered dataset mismatch: %',sec; end if;
      data:=public.dbmt_mobile_admin_section(token,sec,null,null,'intentionally_stale');
      if not coalesce((data->>'changed')::boolean,false) or data?'rows' then raise exception 'stale revision leaked rows'; end if;
      raise notice 'full dataset equality: %; pages %; rows %; max_ms %',sec,pages,jsonb_array_length(result_rows),round(max_ms,1);
    end loop;

    begin
      perform public.dbmt_mobile_admin_section(token,'unlisted');
      raise exception 'unknown section accepted';
    exception when sqlstate '22023' then null; end;
    update public.mobile_admin_accounts set active=false where id=test_account;
    begin
      perform public.dbmt_mobile_admin_section(token,'session');
      raise exception 'inactive account accepted';
    exception when sqlstate '28000' then null; end;
    -- Force rollback of every test account/session write, even on success.
    raise exception 'test rollback' using errcode='Z9999';
  exception when sqlstate 'Z9999' then
    if exists(select 1 from public.mobile_admin_accounts where login_id=fake_login) then raise exception 'test account not rolled back'; end if;
    if exists(select 1 from public.mobile_admin_sessions where token_hash=encode(extensions.digest(token,'sha256'),'hex')) then raise exception 'test session not rolled back'; end if;
  end;
end;
$test$;
