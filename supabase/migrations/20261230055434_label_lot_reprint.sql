-- LOT corrections update the stock assignment and production output together.
-- Project only their current differences from the original outer-label print.
-- Keep the immutable log and upper package barcode intact.
create function label_print_private.reprint_lots(p_order_id text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare lots jsonb; invalid boolean;
begin
  if p_order_id is null then return '[]'::jsonb; end if;
  -- Use the live completion, not a cancelled generation of the same order.
  -- An assignment can move to another output when the user regroups again.
  select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'code',l.code,
      'lot',a.row_identity->>'lot')
      order by l.seq),'[]'::jsonb),
    bool_or(l.id is null or l.work_order_id is distinct from p_order_id
      or not (c.log_ids ? a.label_id)
      or l.code is distinct from a.label_snapshot->>'code'
      or a.label_snapshot is distinct from label_stock_private.log_snapshot(l.data)
      or a.weight is distinct from public.dbmt_safe_numeric(l.data->>'labelWeight')
      or coalesce(length(btrim(a.row_identity->>'lot')),0) not between 1 and 100
      or 1<>(select count(*) from jsonb_array_elements(p.raw->'outputs') o
        where o->>'stockRowId'=a.stock_row_id and a.row_identity=label_stock_private.identity(o)))
    into lots,invalid
    from public.label_production_completions c
    join public.production_entries p on p.id=c.production_id and p.deleted_at is null
    join public.label_stock_assignments a on a.production_id=c.production_id
    left join label_print_private.outer_print_logs l on l.id=a.label_id
    where c.work_order_id=p_order_id and coalesce(l.data->>'status','active')<>'void'
      -- Use the same fallback as labelDataFromLog for older snapshots.
      and a.row_identity->>'lot' is distinct from
        coalesce(nullif(l.data#>>'{workOrderSnapshot,lot}',''),l.data->>'lot','')
      and not exists(select 1 from pda_private.weight_splits s where s.parent_label_id=a.label_id);
  if invalid then
    raise exception '정정한 이력번호와 원본 라벨 연결을 확인할 수 없습니다. 생산일보를 확인해주세요.';
  end if;
  return lots;
end;
$$;
revoke all on function label_print_private.reprint_lots(text) from public,anon,authenticated;

do $patch$
declare d text; a text; b text; target regprocedure;
begin
  -- A production edit does not advance the print revision. Return all
  -- current corrections even on delta saves, including [] after a reversal.
  foreach target in array array[
    'public.dbmt_label_print_get_data(text,text)'::regprocedure,
    'public.dbmt_label_print_save_logs(text,jsonb,text)'::regprocedure,
    'public.dbmt_label_print_save_logs_delta(text,jsonb,text,bigint)'::regprocedure
  ] loop
    d:=pg_get_functiondef(target);
    a:=$s$'reprintProducts',label_print_private.reprint_products(p_work_order_id),$s$;
    b:=$s$'reprintLots',label_print_private.reprint_lots(p_work_order_id),
    $s$||a;
    if (length(d)-length(replace(d,a,'')))<>length(a) then
      raise exception 'Unexpected scoped print response in %',target;
    end if;
    execute replace(d,a,b);
  end loop;
end;
$patch$;
notify pgrst,'reload schema';
