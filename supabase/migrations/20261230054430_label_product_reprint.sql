-- Outer-label reprints use the approved SKU at the time of correction.
-- Never modify an issued snapshot, a label barcode or an inventory posting.
-- The original log remains the only valid input to save_log_batch.
create function label_print_private.reprint_products(p_order_id text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare products jsonb; invalid boolean;
begin
  if p_order_id is null then return '[]'::jsonb; end if;
  -- Use the live completion, not a cancelled generation of the same order.
  -- An assignment can move to another output when the user regroups again.
  select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'code',l.code,
      'product',a.row_identity->>'product','itemno',coalesce(a.product_meta->>'itemno',''))
      order by l.seq),'[]'::jsonb),
    bool_or(l.id is null or l.work_order_id is distinct from p_order_id
      or not (c.log_ids ? a.label_id)
      or l.code is distinct from a.label_snapshot->>'code'
      or a.label_snapshot is distinct from label_stock_private.log_snapshot(l.data)
      or a.weight is distinct from public.dbmt_safe_numeric(l.data->>'labelWeight')
      or coalesce(btrim(a.row_identity->>'product'),'')=''
      or a.product_meta is null or not (a.product_meta ? 'itemno')
      or 1<>(select count(*) from jsonb_array_elements(p.raw->'outputs') o
        where o->>'stockRowId'=a.stock_row_id and a.row_identity=label_stock_private.identity(o)))
    into products,invalid
    from public.label_production_completions c
    join public.production_entries p on p.id=c.production_id and p.deleted_at is null
    join public.label_stock_assignments a on a.production_id=c.production_id and a.product_revision>0
    left join label_print_private.outer_print_logs l on l.id=a.label_id
    where c.work_order_id=p_order_id and coalesce(l.data->>'status','active')<>'void'
      and not exists(select 1 from pda_private.weight_splits s where s.parent_label_id=a.label_id);
  if invalid then
    raise exception '변경된 품목과 원본 라벨 연결을 확인할 수 없습니다. 생산일보를 확인해주세요.';
  end if;
  return products;
end;
$$;
revoke all on function label_print_private.reprint_products(text) from public,anon,authenticated;

do $patch$
declare d text; a text; b text; target regprocedure;
begin
  -- A product correction does not change outer_print_logs.revision. Return the
  -- entire order's small set of corrections even in a delta response. The
  -- writers already hold the same lock as change_products until commit.
  foreach target in array array[
    'public.dbmt_label_print_get_data(text,text)'::regprocedure,
    'public.dbmt_label_print_save_logs(text,jsonb,text)'::regprocedure,
    'public.dbmt_label_print_save_logs_delta(text,jsonb,text,bigint)'::regprocedure
  ] loop
    d:=pg_get_functiondef(target);
    a:=$s$'logScope',jsonb_build_object('workOrderId',p_work_order_id$s$;
    b:=$s$'reprintProducts',label_print_private.reprint_products(p_work_order_id),
    $s$||a;
    if (length(d)-length(replace(d,a,'')))<>length(a) then
      raise exception 'Unexpected scoped print response in %',target;
    end if;
    execute replace(d,a,b);
  end loop;

  -- A stale client can submit a reprint counter already seen by the server.
  -- In that case no UPDATE fires the existing retired-barcode trigger.
  d:=pg_get_functiondef('label_print_private.save_log_batch(text,jsonb,text)'::regprocedure);
  a:=$s$      v_merged := v_old;$s$;
  b:=$s$      if public.dbmt_safe_numeric(v_new->>'reprintCount')>0 and exists(
        select 1 from pda_private.weight_splits s where s.parent_label_id=v_old->>'id') then
        raise exception '중량분할 완료 또는 중량합치기 완료된 원본은 재출력할 수 없습니다. 새 라벨을 확인해주세요.';
      end if;
$s$||a;
  if (length(d)-length(replace(d,a,'')))<>length(a) then raise exception 'Unexpected print log merge'; end if;
  execute replace(d,a,b);
end;
$patch$;
notify pgrst,'reload schema';
