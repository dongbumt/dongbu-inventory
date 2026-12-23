-- Synthetic fixtures only, in a disposable PostgreSQL database.
begin;
do $test$
declare
  d date := date '2020-01-03';
  at_seven timestamptz := (d+time '07:00') at time zone 'Asia/Seoul';
  sample jsonb := '{"name":"Synthetic item","itemCode":"003","store":"Same name","center":"Gimhae 2","qty":1,"unit":"BOX","boxKg":5}';
  a jsonb := sample || jsonb_build_object('key',repeat('a',64));
  b jsonb := sample || jsonb_build_object('key',repeat('b',64));
  c jsonb := sample || jsonb_build_object('key',repeat('c',64));
  meta jsonb := '{"centerCode":"E300","siteCode":"0007","due":"2020-01-06"}';
  sums jsonb := '[{"name":"Synthetic item","qty":2,"unit":"BOX","kg":10}]';
  previous welstory_private.dispatch_latest%rowtype;
  latest welstory_private.dispatch_latest%rowtype;
  result jsonb;
begin
  if exists(select from welstory_private.dispatch_latest where ship_date=d) then
    raise exception 'Synthetic fixture date already exists';
  end if;
  perform welstory_private.publish_dispatch(d,at_seven-interval '1 hour',jsonb_build_array(a),
    '[{"name":"Synthetic item","qty":1,"unit":"BOX","kg":5}]',5,null,null);
  perform welstory_private.publish_dispatch_am(d,at_seven,jsonb_build_array(a,b),sums,10,'UEsDold','old.xlsx',0);
  select * into strict previous from welstory_private.dispatch_latest where ship_date=d;
  if jsonb_array_length(previous.additions)<>1 then raise exception 'Fixture missing additions'; end if;

  -- Reverse the order and add codes only. Never replace the original summary,
  -- additions or file with the incoming payload for an unchanged order.
  result:=welstory_private.publish_dispatch_am(d,at_seven+interval '30 min',
    jsonb_build_array(b||meta||'{"siteCode":"0008"}'::jsonb,a||meta),sums,'10','UEsDnew','new.xlsx',1);
  select * into strict latest from welstory_private.dispatch_latest where ship_date=d;
  if result->>'state' is distinct from 'unchanged'
    or latest.checked_at<>at_seven+interval '30 min'
    or (to_jsonb(latest)-'checked_at'-'order_lines') is distinct from (to_jsonb(previous)-'checked_at'-'order_lines')
    or latest.order_lines->0 is distinct from (a||meta)
    or latest.order_lines#>>'{1,siteCode}' is distinct from '0008'
  then raise exception 'Metadata-only update damaged the active dispatch'; end if;

  result:=welstory_private.publish_dispatch_am(d,at_seven+interval '60 min',jsonb_build_array(a,b),sums,10,null,null,2);
  if result->>'state' is distinct from 'unchanged'
    or not exists(select from welstory_private.dispatch_latest where ship_date=d and order_lines=latest.order_lines
      and additions=previous.additions and observed_at=at_seven)
    or not exists(select from welstory_private.dispatch_am_round where ship_date=d and slot=2 and lines=latest.order_lines)
    or welstory_private.dispatch_am_history(d)->'events' is distinct from '[]'::jsonb
  then raise exception 'Old writer erased codes or generated a false morning change'; end if;

  result:=welstory_private.publish_dispatch(d,at_seven,jsonb_build_array(a),sums,10,null,null);
  if result->>'state' is distinct from 'ignored' then raise exception 'Stale upload accepted'; end if;
  result:=welstory_private.publish_dispatch_am(d,at_seven+interval '90 min',
    jsonb_build_array(b,a||'{"qty":2}'::jsonb),'[{"name":"Synthetic item","qty":3,"unit":"BOX","kg":15}]',15,null,null,3);
  select * into strict latest from welstory_private.dispatch_latest where ship_date=d;
  if result->>'state' is distinct from 'replaced'
    or latest.total_kg<>15 or latest.additions#>>'{0,qty}' is distinct from '1'
    or latest.order_lines->0 is distinct from (a||meta||'{"qty":2}'::jsonb)
    or jsonb_array_length(welstory_private.dispatch_am_history(d)->'events')<>1
  then raise exception 'Real quantity change not retained with codes'; end if;

  -- A different key with the same display fields cannot inherit codes.
  result:=welstory_private.publish_dispatch(d,at_seven+interval '2 hours',jsonb_build_array(c,b),sums,10,null,null);
  if result->>'state' is distinct from 'replaced' or not exists (
    select from welstory_private.dispatch_latest where ship_date=d and order_lines->1=c and order_lines#>>'{0,siteCode}'='0008'
  ) then raise exception 'New key inherited a same-name site'; end if;
  result:=welstory_private.publish_dispatch(d,at_seven+interval '3 hours','[]','[]',0,null,null);
  if result->>'state' is distinct from 'replaced' or not exists (
    select from welstory_private.dispatch_latest where ship_date=d and order_lines='[]'::jsonb and total_kg=0
  ) then raise exception 'Removed lines were not cleared'; end if;
end;
$test$;
rollback;
