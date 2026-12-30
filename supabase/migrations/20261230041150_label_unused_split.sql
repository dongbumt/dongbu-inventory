-- Production journal row split: only unused ORIGINAL labels may move.
-- Weight-split descendants remain PDA units on the old receipt. They are
-- never counted a second time as original output labels.
create function label_stock_private.is_weight_split_posting(
  t public.transactions, p_production text, p_source text
) returns boolean language sql stable security invoker set search_path='' as $$
  select exists(
    select 1 from pda_private.weight_splits s
    join public.pda_packages p on p.label_id=s.parent_label_id
    cross join lateral (
      select count(*) n,sum(u.weight) kg, jsonb_agg(c.label_id) ids,
        bool_and(u.production_id=p_production and u.original_stock_row_id=p_source) same_origin
      from pda_private.weight_split_labels c join public.pda_packages u on u.label_id=c.label_id
      where c.split_id=s.id
    ) children
    where t.type='재고조정' and t.deleted_at is null and t.weight=0 and t.amount=0
      and t.raw->>'_labelWeightSplitId'=s.id::text and not (t.raw ? '_labelWeightMergeId')
      and t.id='tx_label_split_'||replace(s.id::text,'-','')
      and t.raw->>'_productionCostProductionId'=p_production and t.raw->>'_productionCostSourceId'=p_source
      and t.raw->>'stockRowId'=p.source_stock_row_id and t.stock_location=s.request->>'location'
      and p.production_id=p_production and p.original_stock_row_id=p_source and p.state='split'
      and s.request->>'code'=p.code and s.result->>'parentId'=p.label_id
      and s.result#>>'{transaction,id}'=t.id and s.result->>'rootId'=s.root_label_id
      and children.same_origin and children.n between 2 and 50 and children.kg=p.weight
      and t.raw->>'boxCount'=(children.n-1)::text and jsonb_array_length(s.result->'labels')=children.n
      -- Earlier split postings predate _labelWeightChildIds. Verify the immutable
      -- split result as well as the explicit child list where present.
      and (select jsonb_agg(l->>'id') from jsonb_array_elements(s.result->'labels') l) @> children.ids
      and (not (t.raw ? '_labelWeightChildIds') or
        ((t.raw->'_labelWeightChildIds') @> children.ids and children.ids @> (t.raw->'_labelWeightChildIds')))
  );
$$;
revoke all on function label_stock_private.is_weight_split_posting(public.transactions,text,text)
  from public,anon,authenticated;

create or replace function label_stock_private.pda_split_problem(p_production text,p_source text)
returns text language plpgsql stable security invoker set search_path='' as $$
begin
  -- Every retired parent must still have its own verified adjustment. A
  -- missing adjustment must not turn a retired parent into an ordinary box.
  if exists(select 1 from public.pda_packages p
    left join pda_private.weight_splits s on s.parent_label_id=p.label_id
    where p.production_id=p_production and p.original_stock_row_id=p_source
      and (p.state='split' or s.id is not null)
      and not exists(select 1 from public.transactions t
        where t.id='tx_label_split_'||replace(s.id::text,'-','')
          and label_stock_private.is_weight_split_posting(t,p_production,p_source))) then
    return '라벨 중량분할·합치기 이력과 재고 조정 내역을 확인해주세요.';
  end if;
  if exists(with originals as materialized(
      select a.label from label_stock_private.assignments(p_production) a
      where a.problem is null and a.stock_row_id=p_source)
    select 1 from public.pda_packages p
    where p.production_id=p_production and p.original_stock_row_id=p_source
    and not exists(select 1 from originals a where a.label->>'id'=p.label_id
      and a.label->>'code'=p.code and a.label->'workOrderSnapshot'=p.label_snapshot
      and public.dbmt_safe_numeric(a.label->>'labelWeight')=p.weight)
    and not exists(
      select 1 from pda_private.weight_split_labels c
      join pda_private.weight_splits s on s.id=c.split_id
      join public.pda_packages parent on parent.label_id=s.parent_label_id
      join public.pda_packages root on root.label_id=s.root_label_id
      join originals a on a.label->>'id'=root.label_id
      where c.label_id=p.label_id and c.code=p.code and c.log->>'code'=p.code
        and c.log->>'id'=p.label_id and c.log->'workOrderSnapshot'=p.label_snapshot
        and public.dbmt_safe_numeric(c.log->>'labelWeight')=p.weight
        and c.log->>'splitRootId'=root.label_id and c.log->>'splitParentId'=parent.label_id
        and parent.state='split' and parent.production_id=p_production and parent.original_stock_row_id=p_source
        and root.state='split' and root.production_id=p_production and root.original_stock_row_id=p_source
        and p.label_snapshot=parent.label_snapshot and p.label_snapshot=root.label_snapshot)) then
    return 'PDA 바코드와 생산품 라벨 연결정보가 일치하지 않습니다. 최신 내역을 확인해주세요.';
  end if;
  return null;
end;
$$;

-- A client may have loaded its local inventory before the weight split was
-- recorded on another device. Return those zero-kg box deltas with movements
-- so it can refresh both by transaction ID without duplicating a posting.
create or replace function label_stock_private.linked_transactions(p_token text,p_production text)
returns jsonb language sql stable security invoker set search_path='' as $$
  select case when public.dbmt_erp_has_permission(p_token,'transactions','view') then
    coalesce((select jsonb_agg(r.raw order by r.id) from (
      select t.id,t.raw from public.transactions t
      join public.pda_packages p on p.label_id=t.raw->>'_pdaLabelId'
      where t.deleted_at is null and t.raw ? '_pdaLabelId' and p.production_id=p_production
      union
      select t.id,t.raw from public.pda_packages p
      join pda_private.weight_splits s on s.parent_label_id=p.label_id
      join public.transactions t on t.id='tx_label_split_'||replace(s.id::text,'-','')
      where p.production_id=p_production and t.deleted_at is null and t.type='재고조정'
        and t.weight=0 and t.raw->>'_labelWeightSplitId'=s.id::text
    ) r),'[]'::jsonb) else '[]'::jsonb end;
$$;

-- Keep the current assignment, completion, stock, permission and version checks.
-- Abort the migration if the underlying RPCs have changed.
do $patch$
declare d text; a text; b text;
begin
  d:=replace(pg_get_functiondef('label_stock_private.snapshot(text,text)'::regprocedure),E'\r\n',E'\n');
  a:=$a$'pdaState',(select p.state from public.pda_packages p where p.label_id=e#>>'{label,id}'))$a$;
  b:=$b$'pdaState',p.state,'selectable',reason.locked='','lockReason',reason.locked)$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected split label format'; end if;
  d:=replace(d,a,b);
  a:=$a$into v_labels,v_total from jsonb_array_elements(v_all) e where e->>'stockRowId'=p_stock_row_id;$a$;
  b:=$b$into v_labels,v_total from jsonb_array_elements(v_all) e
    left join public.pda_packages p on p.label_id=e#>>'{label,id}'
    left join pda_private.weight_splits s on s.parent_label_id=p.label_id
    cross join lateral (select case
      when s.request->>'operation'='merge' then '합치기완료'
      when p.state='split' or s.id is not null then '분할완료'
      when p.state='shipped' then '출고'
      when p.label_id is not null and (p.state is distinct from 'in_stock'
        or p.production_id is distinct from p_production_id or p.original_stock_row_id is distinct from p_stock_row_id
        or p.source_stock_row_id is distinct from p_stock_row_id
        or p.location is distinct from coalesce(nullif(v_row->>'stockLocation',''),'가공장')) then '사용 이력'
      when exists(select 1 from public.pda_package_events ev where ev.label_id=e#>>'{label,id}' and ev.action<>'receive')
        or exists(select 1 from public.transactions t where t.raw ? '_pdaLabelId'
          and t.raw->>'_pdaLabelId'=e#>>'{label,id}' and t.deleted_at is null) then '사용 이력'
      else '' end as locked) reason
    where e->>'stockRowId'=p_stock_row_id;$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected split selection'; end if;
  d:=replace(d,a,b);
  a:=$a$and p.original_stock_row_id=p_stock_row_id and t.raw ? '_pdaRequestId'))) then$a$;
  b:=$b$and p.original_stock_row_id=p_stock_row_id and t.raw ? '_pdaRequestId'))
    and not(t.type='재고조정' and t.raw ? '_labelWeightSplitId'
      and label_stock_private.is_weight_split_posting(t,p_production_id,p_stock_row_id))) then$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected split dependency check'; end if;
  d:=replace(d,a,b);
  a:=$a$if v_reason is null then v_reason:=label_stock_private.pda_split_problem(p_production_id,p_stock_row_id);end if;$a$;
  b:=a||$b$
  if v_reason is null and exists(select 1 from work_pick_private.picks k
    where k.source=p_stock_row_id or exists(select 1 from jsonb_array_elements(v_labels) l
      where k.unit='p:'||(l->>'id') or k.code=l->>'code')) then
    v_reason:='작업지시 투입 대기 또는 사용 이력이 있는 생산품은 분할할 수 없습니다.';
  end if;
  if v_reason is null and not exists(select 1 from jsonb_array_elements(v_labels) l where l->>'selectable'='true') then
    v_reason:='분리할 수 있는 미사용 라벨이 없습니다.';
  end if;$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected split PDA check'; end if;
  execute replace(d,a,b);

  d:=replace(pg_get_functiondef('public.dbmt_erp_split_label_stock(text,text,text,jsonb,text,uuid)'::regprocedure),E'\r\n',E'\n');
  -- Only inspect eligible originals after taking the shared PDA/production
  -- locks and checking the request's version. Reject a mixed list atomically.
  a:=$a$select sum(public.dbmt_safe_numeric(l->>'weight')),count(*) into v_selected,v_boxes$a$;
  b:=$b$if exists(select 1 from jsonb_array_elements(v_state->'labels') l
    where v_ids ? (l->>'id') and l->>'selectable' is distinct from 'true') then
    raise exception '이미 처리한 라벨은 기존 생산품에 남겨야 합니다. 미사용 라벨만 선택해주세요.';
  end if;
  $b$||a;
  if strpos(d,a)=0 then raise exception 'Unexpected split writer selection'; end if;
  execute replace(d,a,b);

  d:=replace(pg_get_functiondef('label_stock_private.save_pda_split(text,jsonb,text,text,text,jsonb)'::regprocedure),E'\r\n',E'\n');
  a:=$a$stamp timestamptz:=clock_timestamp();$a$;
  b:=a||$b$
  loc text; kg_before numeric; boxes_before numeric; kg_after numeric; boxes_after numeric;$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected split receipt variables'; end if;
  d:=replace(d,a,b);
  a:=$a$insert into label_stock_private.pda_split_context$a$;
  b:=$b$loc:=coalesce(nullif(receipt.stock_location,''),'가공장');
  kg_before:=pda_private.balance(p_source,loc);
  boxes_before:=pda_private.product_transfer_box_balance(p_source,loc);
  if receipt.price is distinct from (remaining->>'price')::numeric or receipt.raw->>'_pdaProvisional'='true'
    or kg_before is null or boxes_before is null
    or kg_before<(selected->>'qty')::numeric or boxes_before<(selected->>'boxCount')::numeric then
    raise exception '원본 생산품의 확정 원가와 재고 중량·박스 수를 확인해주세요.';
  end if;
  $b$||a;
  if strpos(d,a)=0 then raise exception 'Unexpected split receipt context'; end if;
  d:=replace(d,a,b);
  a:=$a$  -- Returns retain their own receipt source; only their original production/cost attribution moves.
  update public.pda_packages set original_stock_row_id=p_target,
    source_stock_row_id=case when source_stock_row_id=p_source then p_target else source_stock_row_id end,
    revision=revision+1,updated_at=stamp
    where production_id=p_production and original_stock_row_id=p_source and p_ids ? label_id;
  update public.transactions set raw=raw
    ||case when raw->>'stockRowId'=p_source then jsonb_build_object('stockRowId',p_target) else '{}'::jsonb end
    ||case when raw->>'_productionCostSourceId'=p_source then jsonb_build_object('_productionCostSourceId',p_target) else '{}'::jsonb end,
    updated_at=stamp
    where deleted_at is null and p_ids ? (raw->>'_pdaLabelId')
      and (raw->>'stockRowId'=p_source or raw->>'_productionCostSourceId'=p_source);
  perform pda_private.sync_product_costs(p_production);$a$;
  b:=$b$  -- Only an unused, receipt-confirmed original can need a PDA binding
  -- update. Never move shipments, returns, transfer rows or split children.
  update public.pda_packages set original_stock_row_id=p_target,source_stock_row_id=p_target,
    revision=revision+1,updated_at=stamp
    where production_id=p_production and original_stock_row_id=p_source and p_ids ? label_id
      and state='in_stock' and source_stock_row_id=p_source and location=loc;
  if exists(select 1 from public.pda_packages p where p_ids ? p.label_id
    and (p.original_stock_row_id is distinct from p_target or p.source_stock_row_id is distinct from p_target)) then
    raise exception '선택한 라벨의 PDA 재고 연결이 변경되었습니다. 다시 조회해주세요.';
  end if;

  -- This is a quantity partition, not a cost edit. Do not rewrite linked
  -- movements or the cost metadata of unrelated production outputs.
  perform pda_private.check_product_balances(p_production);
  kg_after:=pda_private.balance(p_source,loc);
  boxes_after:=pda_private.product_transfer_box_balance(p_source,loc);
  if kg_after is distinct from kg_before-(selected->>'qty')::numeric
    or boxes_after is distinct from boxes_before-(selected->>'boxCount')::numeric
    or pda_private.balance(p_target,loc) is distinct from (selected->>'qty')::numeric
    or pda_private.product_transfer_box_balance(p_target,loc) is distinct from (selected->>'boxCount')::numeric
    or exists(select 1 from public.pda_packages p where p.source_stock_row_id=p_source
      and p.location=loc and p.state='in_stock' having sum(p.weight)>kg_after or count(*)>boxes_after) then
    raise exception '분할 전후의 재고 중량·박스 수가 일치하지 않아 분할을 취소했습니다.';
  end if;$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected split movement writer'; end if;
  execute replace(d,a,b);
end;
$patch$;
notify pgrst,'reload schema';
