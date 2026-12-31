-- Guard an all-or-nothing append against changes from another payroll or attendance screen.
create schema if not exists dbmt_payroll;
revoke all on schema dbmt_payroll from public;
grant usage on schema dbmt_payroll to anon, authenticated;

create or replace function dbmt_payroll.record_leave_batch(
  p_token text, p_expected jsonb, p_changes jsonb, p_date date, p_year integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  snapshot jsonb;
  staff jsonb;
  change jsonb;
  person jsonb;
  receipt jsonb;
  book jsonb;
  terms jsonb;
  paid numeric;
  pos int;
  result jsonb;
  n int := 0;
begin
  if public.dbmt_erp_session_user(p_token) is null or
     public.dbmt_erp_has_permission(p_token,'employees','view') is not true or
     public.dbmt_erp_has_permission(p_token,'employees','update') is not true or
     public.dbmt_erp_has_permission(p_token,'attendance','view') is not true then
    raise exception '연차수당 지급 기록 권한을 확인하세요.';
  end if;
  if p_date is null or p_date > (now() at time zone 'Asia/Seoul')::date or
     p_year is null or p_year < 2026 or p_year > extract(year from p_date) or
     jsonb_typeof(p_changes) is distinct from 'array' or jsonb_array_length(p_changes)=0 or
     (select count(distinct c->>'id') from jsonb_array_elements(p_changes) c) <> jsonb_array_length(p_changes) then
    raise exception '지급일과 지급 대상을 확인하세요.';
  end if;

  perform 1 from public.app_data where key in ('employees','leaveRecs','leaveDeductRecs') order by key for update;
  select jsonb_object_agg(key,payload) into snapshot from public.app_data
    where key in ('employees','leaveRecs','leaveDeductRecs');
  if snapshot is distinct from p_expected or snapshot->'employees' is null then
    raise exception '직원 또는 근태 자료가 변경되었습니다. 새로고침 후 다시 확인하세요.';
  end if;
  staff := snapshot->'employees';
  for change in select value from jsonb_array_elements(p_changes) loop
    select e, ord-1 into strict person, pos
      from jsonb_array_elements(staff) with ordinality x(e,ord) where e->>'id'=change->>'id';
    book := person->'leaveBook';
    if jsonb_typeof(book) is distinct from 'object' or coalesce(person->>'resignDate','')<>'' or
       coalesce((person->>'hireDate')::date > p_date,true) or
       jsonb_typeof(change->'audit') is distinct from 'object' or
       jsonb_typeof(change->'entries') is distinct from 'array' or jsonb_array_length(change->'entries')=0 or
       (select count(distinct r->>'key') from jsonb_array_elements(change->'entries') r) <> jsonb_array_length(change->'entries') then
      raise exception '직원별 정산 내역을 확인하세요.';
    end if;
    for receipt in select value from jsonb_array_elements(change->'entries') loop
      -- A payroll date can be later than a rate change. Price at expiry, not at entry.
      select r into terms from jsonb_array_elements(book->'rates') with ordinality x(r,ord)
        where r->>'from' <= receipt->>'expires' order by r->>'from' desc, ord desc limit 1;
      select coalesce(sum((prev->>'amount')::numeric),0) into paid
        from jsonb_array_elements(book->'payments') prev where prev->>'key'=receipt->>'key';
      if (receipt->>'date') is distinct from p_date::text or (receipt->>'type') is distinct from '정산' or
         receipt->>'key' !~ '^[0-9]{4}-(monthly|annual)$' or receipt ? 'voidOf' or
         (receipt->>'key' like '%-annual' and
             (receipt->>'key' <> p_year||'-annual' or receipt->>'expires' <> p_year||'-12-31')) or
         terms is null or terms is distinct from receipt->'terms' or
         jsonb_typeof(receipt->'days') is distinct from 'number' or (receipt->>'days')::numeric<=0 or
         round((terms->>'rate')::numeric * (terms->>'hours')::numeric * (receipt->>'days')::numeric)
           is distinct from paid + (receipt->>'amount')::numeric or
         coalesce(receipt->>'id','')='' or jsonb_typeof(receipt->'amount') is distinct from 'number' or
         receipt->>'amount' !~ '^[1-9][0-9]*$' or
         coalesce((receipt->>'expires')::date >= p_date,true) or
         extract(year from (receipt->>'expires')::date) <> p_year or
         exists(select 1 from jsonb_array_elements(book->'payments') prev where prev->>'id'=receipt->>'id') then
        raise exception '지급일, 만료일 및 지급액을 확인하세요.';
      end if;
      n := n + 1;
    end loop;
    book := book || jsonb_build_object(
      'payments',coalesce(book->'payments','[]'::jsonb) || (change->'entries'),
      'history',coalesce(book->'history','[]'::jsonb) || jsonb_build_array(change->'audit'));
    staff := jsonb_set(staff,array[pos::text,'leaveBook'],book,false);
  end loop;
  result := public.dbmt_erp_save_app_data(p_token,jsonb_build_object('employees',staff));
  if result->>'ok' is distinct from 'true' or
     (select payload from public.app_data where key='employees') is distinct from staff then
    raise exception '지급 기록을 저장하지 못했습니다.';
  end if;
  return jsonb_build_object('ok',true,'count',n);
end;
$$;

create or replace function public.dbmt_erp_record_leave_batch(
  p_token text, p_expected jsonb, p_changes jsonb, p_date date, p_year integer
) returns jsonb language sql security invoker set search_path = '' as $$
  select dbmt_payroll.record_leave_batch(p_token,p_expected,p_changes,p_date,p_year);
$$;
revoke all on function dbmt_payroll.record_leave_batch(text,jsonb,jsonb,date,integer) from public;
revoke all on function public.dbmt_erp_record_leave_batch(text,jsonb,jsonb,date,integer) from public;
grant execute on function dbmt_payroll.record_leave_batch(text,jsonb,jsonb,date,integer) to anon, authenticated;
grant execute on function public.dbmt_erp_record_leave_batch(text,jsonb,jsonb,date,integer) to anon, authenticated;
