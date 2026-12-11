-- Compare the same LOTs the office replayed, while the batch owns the transaction
-- table lock. The prior all-ledger revision remains supported for older clients.
create function pda_private.erp_transfer_lot_revision(p_lots text[])
returns text language sql stable security invoker set search_path='' as $$
  select 'lots:'||md5(coalesce(string_agg(t.id||':'||t.xmin::text,',' order by t.id),''))
  from public.transactions t where t.deleted_at is null and coalesce(btrim(t.lot),'')=any(p_lots);
$$;
revoke all on function pda_private.erp_transfer_lot_revision(text[]) from public,anon,authenticated;

create function public.dbmt_erp_get_transfer_lot_snapshot(p_token text,p_lots text[])
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform public.dbmt_erp_authorize_legacy(p_token,'transactions','view');
  perform public.dbmt_erp_authorize_legacy(p_token,'transactions','create');
  if coalesce(cardinality(p_lots),0) not between 1 and 500 then raise exception '이동할 이력번호를 확인해주세요.'; end if;
  return (select jsonb_build_object('ok',true,'legacyRevision',pda_private.erp_transfer_lot_revision(p_lots),
    'transactions',coalesce(jsonb_agg(t.raw||jsonb_build_object('id',t.id) order by t.date nulls last,t.id),'[]'::jsonb))
    from public.transactions t where t.deleted_at is null and coalesce(btrim(t.lot),'')=any(p_lots));
end;
$$;
revoke all on function public.dbmt_erp_get_transfer_lot_snapshot(text,text[]) from public,anon,authenticated;
grant execute on function public.dbmt_erp_get_transfer_lot_snapshot(text,text[]) to anon,authenticated;

-- Bound tracked arrivals independently. Older debits without a selection can
-- be charged unambiguously while only one arrival exists. The shared ledger
-- replays the remaining historical FIFO allocations on the locked LOT revision.
create function pda_private.erp_transfer_arrival_limits(p_source text,p_site text,p_day date,p_arrival text)
returns table(kg numeric,boxes numeric) language sql stable security invoker set search_path='' as $$
  with movement as materialized (
    select t.date,t.type,t.raw,pda_private.movement_delta(to_jsonb(t),p_site) as delta,
      case when t.type='재고이동' then t.date::text else '' end as credit_arrival
    from public.transactions t where t.deleted_at is null and coalesce(t.raw->>'stockRowId','')<>''
      and t.raw->>'stockRowId'=p_source and t.raw->'_pdaProvisional' is distinct from 'true'::jsonb
      and ((t.type in('입고','생산입고','출고','사용','재고조정','박스기준') and coalesce(nullif(t.stock_location,''),'가공장')=p_site)
        or (t.type='재고이동' and p_site in(t.from_location,t.to_location)))
  ), other_arrival as (
    select min(date) as first_day from movement
    where (type in('입고','생산입고','재고이동') and delta>0 and credit_arrival<>p_arrival)
      or (type='재고조정' and delta>0 and raw->>'stockArrivalDate' is distinct from p_arrival)
  ), attributed as (
    select m.* from movement m cross join other_arrival o where
      case when m.type='재고조정' and m.delta>0 then coalesce(m.raw->>'stockArrivalDate',p_arrival)=p_arrival
           when m.delta>0 then m.credit_arrival=p_arrival
           when m.type='박스기준' or (m.type='재고조정' and m.delta=0) then true
           when m.raw ? 'stockArrivalDate' then m.raw->>'stockArrivalDate'=p_arrival
           else o.first_day is null or m.date<o.first_day end
  ), daily as (
    select greatest(date,p_day) as day,sum(delta) as weight_delta,
      sum(case when raw->>'boxCount'~'^[0-9]{1,12}(\.0+)?$' then sign(delta)*(raw->>'boxCount')::numeric end) as box_delta,
      bool_or(type='박스기준' or (type='재고조정' and delta=0) or coalesce(raw->>'boxCount','')!~'^[0-9]{1,12}(\.0+)?$') as unknown
    from attributed group by 1
    union all select p_day,0,0,false
  ), balances as (
    select sum(sum(weight_delta)) over(order by day) as weight_balance,
      sum(sum(box_delta)) over(order by day) as box_balance,bool_or(unknown) as unknown
    from daily group by day
  )
  select min(weight_balance),case when not bool_or(unknown) then min(box_balance) end from balances;
$$;
revoke all on function pda_private.erp_transfer_arrival_limits(text,text,date,text) from public,anon,authenticated;

do $migration$
declare
  definition text := pg_get_functiondef('public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text)'::regprocedure);
  patch record;
begin
  for patch in select * from (values
    ('  quantity numeric;', '  quantity numeric;
  source_quantity numeric;
  source_boxes numeric;
  uses_arrivals boolean;
  selected_lots text[];'),
    ($old$    if exists(select 1 from jsonb_array_elements(p_rows) e group by e->>'id' having count(*)>1)$old$,
     $new$    select bool_or(e ? 'stockArrivalDate'),array_agg(distinct coalesce(btrim(e->>'lot'),'')) into uses_arrivals,selected_lots
      from jsonb_array_elements(p_rows) e;
    if uses_arrivals and exists(select from jsonb_array_elements(p_rows) e
      where jsonb_typeof(e->'stockArrivalDate') is distinct from 'string' or nullif(btrim(e->>'transferSourceLedgerKey'),'') is null
        or (e->>'stockArrivalDate'<>'' and (public.dbmt_safe_date(e->>'stockArrivalDate') is null
          or public.dbmt_safe_date(e->>'stockArrivalDate')::text<>e->>'stockArrivalDate'
          or public.dbmt_safe_date(e->>'stockArrivalDate')>move_day))) then
      raise exception '선택한 재고의 지점 입고일을 확인해주세요.';
    end if;
    if exists(select 1 from jsonb_array_elements(p_rows) e group by e->>'id' having count(*)>1)$new$),
    ($old$coalesce(nullif(e->>'stockRowId',''),e->>'transferSourceLedgerKey') having count(*)>1$old$,
     $new$coalesce(nullif(e->>'stockRowId',''),e->>'transferSourceLedgerKey'),e->>'stockArrivalDate' having count(*)>1$new$),
    ($old$if exists(select 1 from jsonb_array_elements(p_rows) e where nullif(e->>'stockRowId','') is null)
      and p_legacy_revision is distinct from pda_private.erp_transfer_stock_revision() then$old$,
     $new$if (uses_arrivals and p_legacy_revision is distinct from pda_private.erp_transfer_lot_revision(selected_lots))
      or (not uses_arrivals and exists(select 1 from jsonb_array_elements(p_rows) e where nullif(e->>'stockRowId','') is null)
        and p_legacy_revision is distinct from pda_private.erp_transfer_stock_revision()) then$new$),
    ($old$for entry,entry_number in select e,n from jsonb_array_elements(p_rows) with ordinality as r(e,n) order by n loop$old$,
     $new$for entry,entry_number,source_quantity,source_boxes in
      select e,n,sum((e->>'weight')::numeric) over same_source,sum(nullif(e->>'boxCount','')::numeric) over same_source
      from jsonb_array_elements(p_rows) with ordinality as r(e,n)
      window same_source as (partition by nullif(e->>'stockRowId',''),
        case when nullif(e->>'stockRowId','') is null then jsonb_build_array(btrim(e->>'product'),coalesce(btrim(e->>'lot'),'')) end)
      order by n loop$new$),
    ('if quantity>weight_floor then','if source_quantity>weight_floor then'),
    ('trim_scale(weight_floor),trim_scale(quantity);','trim_scale(weight_floor),trim_scale(source_quantity);'),
    ('if quantity>weight_floor+0.005 then','if source_quantity>weight_floor+0.005 then'),
    ('limiting_day,trim_scale(weight_floor),trim_scale(quantity),','limiting_day,trim_scale(weight_floor),trim_scale(source_quantity),'),
    ('if quantity+reserved_weight>pda_private.balance','if source_quantity+reserved_weight>pda_private.balance'),
    ('if boxes>box_balance then','if source_boxes>box_balance then'),
    ('entry_label,move_day,from_site,box_balance,boxes;','entry_label,move_day,from_site,box_balance,source_boxes;'),
    ('if boxes>greatest(0,box_balance-reserved_boxes)','if source_boxes>greatest(0,box_balance-reserved_boxes)'),
    ($old$      writes:=writes||jsonb_build_array(entry);
    end loop;$old$,
     $new$      if uses_arrivals then
        select lim.kg,lim.boxes into weight_floor,box_balance
          from pda_private.erp_transfer_arrival_limits(source,from_site,move_day,entry->>'stockArrivalDate') lim;
        if quantity>weight_floor+0.005 or (boxes is not null and boxes>box_balance) then
          raise exception '%의 선택한 입고분 수량이 부족합니다. 입고일 %의 중량과 박스수를 확인해주세요.',
            entry_label,coalesce(nullif(entry->>'stockArrivalDate',''),origin_row.date::text);
        end if;
      end if;
      writes:=writes||jsonb_build_array(entry);
    end loop;$new$)
  ) changes(before_text,after_text)
  loop
    if length(definition)-length(replace(definition,patch.before_text,''))<>length(patch.before_text) then
      raise exception 'Unexpected bulk transfer RPC definition near %',left(patch.before_text,48);
    end if;
    definition:=replace(definition,patch.before_text,patch.after_text);
  end loop;
  execute definition;
end;
$migration$;
notify pgrst,'reload schema';
