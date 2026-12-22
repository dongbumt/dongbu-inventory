-- Run only in a disposable PostgreSQL database with the ERP migrations applied.
-- All fixtures are synthetic and rolled back.
begin;
do $test$
declare
 d date := (statement_timestamp() at time zone 'Asia/Seoul')::date;
 old_at timestamptz := statement_timestamp()-interval '5 minutes';
 new_at timestamptz := statement_timestamp()-interval '2 minutes';
 after_at timestamptz := statement_timestamp()-interval '1 minute';
 old_key text:=repeat('a',64);
 new_key text:=repeat('b',64);
 row_base jsonb:=jsonb_build_object('name','Synthetic item','center','Synthetic center','store','Synthetic outlet','qty',5,'unit','KG','boxKg',null);
 sums jsonb:=jsonb_build_array(jsonb_build_object('name','Synthetic item','qty',5,'unit','KG','kg',5));
 old_lines jsonb:=jsonb_build_array(row_base||jsonb_build_object('key',old_key));
 new_lines jsonb:=jsonb_build_array(row_base||jsonb_build_object('key',new_key));
 evidence jsonb;
 got jsonb;
begin
 if exists (select 1 from welstory_private.dispatch_latest where ship_date=d) then
   raise exception 'Unsafe test database: synthetic fixture date already exists';
 end if;
 select jsonb_agg(jsonb_build_object('due',x.day,'round',r,'count',1,'sha256',repeat('1',64)))
 into evidence
 from (values(d+1),(d+case when extract(isodow from d)=5 then 3 else 2 end)) x(day)
 cross join (values(1),(2)) rounds(r);
 perform welstory_private.publish_dispatch(d,old_at,old_lines,sums,5,'UEsDsynthetic','old.xlsx');
 insert into welstory_private.dispatch_am_round values(d,0,old_at,old_lines);
 got:=welstory_private.register_dispatch_baseline(d,old_at-interval '1 second',new_at,new_lines,sums,5,'UEsDsynthetic','new.xlsx',evidence);
 if got->>'state' is distinct from 'revision_conflict' then raise exception 'Race was not refused'; end if;
 begin
  perform welstory_private.register_dispatch_baseline(d,old_at,new_at,new_lines,sums,5,'UEsDsynthetic','new.xlsx',evidence-0);
  raise exception 'fixture missing evidence was not refused';
 exception when others then
  if sqlerrm <> 'Incomplete dispatch source rounds' then raise; end if;
 end;
 begin
  perform welstory_private.register_dispatch_baseline(d,old_at,new_at,new_lines,sums,6,'UEsDsynthetic','new.xlsx',evidence);
  raise exception 'fixture bad total was not refused';
 exception when others then
  if sqlerrm <> 'Dispatch item totals do not reconcile' then raise; end if;
 end;
 if exists(select 1 from welstory_private.dispatch_latest where ship_date=d and checked_at<>old_at)
    or exists(select 1 from welstory_private.dispatch_baseline_audit where ship_date=d)
 then raise exception 'Failed verification left data behind'; end if;
 got:=welstory_private.register_dispatch_baseline(d,old_at,new_at,new_lines,sums,5,'UEsDsynthetic','new.xlsx',evidence);
 if got->>'state' is distinct from 'baseline_registered' then raise exception 'Registration failed'; end if;
 if not exists(select 1 from welstory_private.dispatch_baseline_audit where ship_date=d and baseline_lines=new_lines
    and previous_snapshot->'order_lines'=old_lines) then raise exception 'Audit mismatch'; end if;
 if not exists(select 1 from welstory_private.dispatch_latest where ship_date=d and additions='[]'::jsonb and filename='new.xlsx') then raise exception 'Latest snapshot mismatch'; end if;
 insert into welstory_private.dispatch_am_round values(d,1,after_at,new_lines);
 got:=welstory_private.dispatch_am_history(d);
 if jsonb_array_length(got->'events')<>0 then raise exception 'False change across new baseline'; end if;
 insert into welstory_private.dispatch_am_round values(d,2,statement_timestamp(),'[]'::jsonb);
 got:=welstory_private.dispatch_am_history(d);
 if jsonb_array_length(got->'events')<>1 or got->'events'->0->>'kind' is distinct from 'removed'
 then raise exception 'True cancellation missing'; end if;
 if has_function_privilege('anon','welstory_private.register_dispatch_baseline(date,timestamptz,timestamptz,jsonb,jsonb,numeric,text,text,jsonb)','EXECUTE')
 or has_function_privilege('authenticated','welstory_private.register_dispatch_baseline(date,timestamptz,timestamptz,jsonb,jsonb,numeric,text,text,jsonb)','EXECUTE')
 or has_function_privilege('service_role','welstory_private.register_dispatch_baseline(date,timestamptz,timestamptz,jsonb,jsonb,numeric,text,text,jsonb)','EXECUTE')
 then raise exception 'Recovery function permissions are too broad'; end if;
end
$test$;
rollback;
