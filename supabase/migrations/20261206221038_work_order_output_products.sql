-- Keep candidates on the work order. Printed labels continue to store the selected product snapshot.
create function label_print_private.prepare_output_products(p_old jsonb, p_new jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare
  ids jsonb := p_new->'outputProductIds';
  old_ids jsonb := coalesce(p_old->'outputProductIds','[]'::jsonb);
  primary_id text := nullif(p_new->>'labelProductId','');
  previous_primary text := nullif(p_old->>'labelProductId','');
  catalog jsonb;
  missing text;
begin
  -- Editors predating the shortlist omit this field. Retain the configured extras.
  if ids is null then
    if not coalesce(p_old ? 'outputProductIds', false) then return p_new; end if;
    ids := old_ids;
    if previous_primary is not null and previous_primary is distinct from primary_id then
      ids := ids - previous_primary;
    end if;
  end if;
  if jsonb_typeof(ids) is distinct from 'array' then raise exception '출력 품목 목록을 확인해주세요.'; end if;
  if exists(select 1 from jsonb_array_elements(ids) id
    where jsonb_typeof(id)<>'string' or btrim(id#>>'{}')='' or length(id#>>'{}')>200) then
    raise exception '출력 품목 식별값을 확인해주세요.';
  end if;
  if primary_id is not null then ids := jsonb_build_array(primary_id) || ids; end if;
  select coalesce(jsonb_agg(id order by first_pos),'[]'::jsonb) into ids
    from (select id,min(pos) first_pos from jsonb_array_elements_text(ids) with ordinality a(id,pos) group by id) first_seen;

  -- Removed/deactivated catalog entries may still appear on an old order.
  -- Require an active master record only for newly designated alternatives.
  if exists(select 1 from jsonb_array_elements_text(ids) id
      where id is distinct from primary_id and not (old_ids ? id)) then
    select payload into catalog from public.app_data where key='labelProducts';
    select id into missing from jsonb_array_elements_text(ids) id
      where id is distinct from primary_id and not (old_ids ? id)
        and not exists(select 1 from jsonb_array_elements(catalog) item where item->>'id'=id
          and nullif(btrim(item->>'name'),'') is not null and coalesce(item->>'isActive','true')<>'false')
      limit 1;
    if missing is not null then raise exception '추가할 출력 품목을 사용 중인 등록 품목에서 선택해주세요.'; end if;
    if exists(select 1 from jsonb_array_elements(catalog) item where ids ? (item->>'id')
        and not (old_ids ? (item->>'id')) and (item->>'id') is distinct from primary_id
        and regexp_replace(normalize(item->>'name',NFKC),U&'[[:space:]\FEFF]+','','g')='우민찌(지방15%)') then
      perform label_print_private.validate_blend_label_snapshot(p_new,p_new||'{"product":"우민찌(지방15%)"}'::jsonb);
    end if;
  end if;
  return jsonb_set(p_new,'{outputProductIds}',ids);
end;
$fn$;
revoke all on function label_print_private.prepare_output_products(jsonb,jsonb) from public,anon,authenticated,service_role;

-- Normalize the office submission before the existing exact-retry and optimistic version checks.
do $patch$
declare
  writer regprocedure := 'public.dbmt_erp_write_work_order(text,jsonb,text,boolean)'::regprocedure;
  definition text := pg_get_functiondef(writer);
  anchor text := 'if (not p_delete and v_old=p_row)';
  extra text := 'if not p_delete then p_row:=label_print_private.prepare_output_products(v_old,p_row); end if;';
begin
  if strpos(definition,extra)=0 then
    if length(definition)-length(replace(definition,anchor,''))<>length(anchor) then
      raise exception 'Unexpected work order writer';
    end if;
    execute replace(definition,anchor,extra||E'\n  '||anchor);
  end if;
end;
$patch$;

create function public.dbmt_label_set_output_product(p_pin text,p_work_order_id text,p_product_id text,p_enabled boolean)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  orders jsonb;
  old_order jsonb;
  new_order jsonb;
  current_ids jsonb;
  ids jsonb;
  idx integer;
begin
  if public.dbmt_check_label_print_pin(p_pin) is not true then raise exception '라벨전용 PIN이 맞지 않습니다.'; end if;
  if nullif(btrim(p_work_order_id),'') is null or length(p_work_order_id)>200
    or nullif(btrim(p_product_id),'') is null or length(p_product_id)>200 or p_enabled is null then
    raise exception '작업지시와 출력 품목을 확인해주세요.';
  end if;
  -- The completion/carry operations take this advisory lock before touching the work-order row.
  perform pg_advisory_xact_lock(36100910);
  select payload into orders from public.app_data where key='workOrders' for update;
  select e,n::integer-1 into old_order,idx from jsonb_array_elements(orders) with ordinality a(e,n)
    where e->>'id'=p_work_order_id;
  if old_order is null then raise exception '작업지시를 찾을 수 없습니다. 새로고침해주세요.'; end if;
  if old_order ? '_carryoverTo' or exists(select 1 from public.label_production_completions c
    join public.production_entries p on p.id=c.production_id where c.work_order_id=p_work_order_id and p.deleted_at is null) then
    raise exception '생산완료 또는 이월 처리된 작업지시의 출력 품목은 변경할 수 없습니다.';
  end if;
  if not p_enabled and old_order->>'labelProductId'=p_product_id then
    raise exception '기본 생산품목은 출력 품목 목록에서 뺄 수 없습니다.';
  end if;
  current_ids := coalesce(old_order->'outputProductIds',case when nullif(old_order->>'labelProductId','') is null
    then '[]'::jsonb else jsonb_build_array(old_order->>'labelProductId') end);
  if p_enabled then ids := current_ids || jsonb_build_array(p_product_id);
  else ids := current_ids - p_product_id; end if;
  new_order := label_print_private.prepare_output_products(old_order,jsonb_set(old_order,'{outputProductIds}',ids));
  if new_order->'outputProductIds' is distinct from current_ids then
    if octet_length(new_order::text)>200000 then raise exception '작업지시 입력 내용이 너무 큽니다.'; end if;
    new_order := new_order || jsonb_build_object('updatedAt',now());
    update public.app_data set payload=jsonb_set(orders,array[idx::text],new_order),updated_at=now()
      where key='workOrders';
    insert into public.change_logs(entity,action,summary,payload)
      values('workorders','update','라벨전용화면 출력 품목 변경',jsonb_build_object(
        'workOrderId',p_work_order_id,'productId',p_product_id,'enabled',p_enabled));
  end if;
  return jsonb_build_object('ok',true,'outputProductIds',new_order->'outputProductIds');
end;
$fn$;
revoke all on function public.dbmt_label_set_output_product(text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.dbmt_label_set_output_product(text,text,text,boolean) to anon,authenticated;
notify pgrst,'reload schema';
