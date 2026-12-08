-- Ordered catalog choices. Older editors send only the first (useSpec) field.
create or replace function label_print_private.product_use_specs(p_record jsonb,p_old jsonb)
returns jsonb language plpgsql immutable security invoker set search_path='' as $fn$
declare
  options jsonb := coalesce(p_old->'useSpecs',jsonb_build_array(coalesce(p_old->>'useSpec','')));
  previous text := coalesce(p_old->>'useSpec','');
  scalar text;
  item jsonb;
  val text;
  result jsonb := '[]';
begin
  if p_record ? 'useSpec' then
    if jsonb_typeof(p_record->'useSpec') <> 'string' then raise exception '용도및스펙은 글자로 입력해주세요.'; end if;
    scalar := regexp_replace(p_record->>'useSpec',U&'^[[:space:]\00A0\FEFF]+|[[:space:]\00A0\FEFF]+$','','g');
    if char_length(scalar)>40 then raise exception '용도및스펙은 문구당 40자 이내로 입력해주세요.'; end if;
  end if;
  if p_record ? 'useSpecs' then
    options := p_record->'useSpecs';
  elsif scalar is not null and (p_old is null or scalar<>previous) then
    options := jsonb_build_array(scalar) || (options - 0);
  end if;
  if jsonb_typeof(options)<>'array' then raise exception '품목의 용도및스펙 목록을 확인해주세요.'; end if;
  for item in select value from jsonb_array_elements(options) loop
    if jsonb_typeof(item)<>'string' then raise exception '용도및스펙은 글자로 입력해주세요.'; end if;
    val := regexp_replace(item#>>'{}',U&'^[[:space:]\00A0\FEFF]+|[[:space:]\00A0\FEFF]+$','','g');
    if char_length(val)>40 then raise exception '용도및스펙은 문구당 40자 이내로 입력해주세요.'; end if;
    if val<>'' and not result ? val then result := result || jsonb_build_array(val); end if;
  end loop;
  -- The previous editor spreads the loaded record, retaining even a stale options
  -- array while editing a single scalar. Keep the other choices from the locked master.
  if p_old is not null and p_record ? 'useSpecs' and scalar is not null and scalar<>coalesce(result->>0,'') then
    return label_print_private.product_use_specs(jsonb_build_object('useSpec',scalar),p_old);
  end if;
  return result;
end;
$fn$;
revoke all on function label_print_private.product_use_specs(jsonb,jsonb) from public,anon,authenticated,service_role;

-- Resolve by product ID on the trusted order. A stored empty string means omit the row.
create or replace function label_print_private.output_use_spec(p_order jsonb,p_product jsonb)
returns text language sql immutable security invoker set search_path='' as $fn$
  select coalesce((p_order->'useSpecByProduct')->>coalesce(p_product->>'id',p_order->>'labelProductId'),
    case when p_product is null then p_order->>'useSpec' else p_product->>'useSpec' end,'')
$fn$;
revoke all on function label_print_private.output_use_spec(jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function label_print_private.prepare_order_use_specs(p_old jsonb,p_new jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare
  old_map jsonb := coalesce(p_old->'useSpecByProduct','{}');
  selections jsonb := coalesce(p_new->'useSpecByProduct',p_old->'useSpecByProduct');
  allowed_ids jsonb := coalesce(p_new->'outputProductIds','[]');
  primary_id text := p_new->>'labelProductId';
  catalog jsonb;
  selection record;
  result jsonb := '{}';
begin
  if selections is null then return p_new; end if;
  if jsonb_typeof(selections)<>'object' then raise exception '작업지시의 품목별 용도및스펙을 확인해주세요.'; end if;
  for selection in select key,value from jsonb_each(selections) loop
    if selection.key is distinct from primary_id and not allowed_ids ? selection.key then
      -- Removing a shortlisted product also removes its selection, including on a label PC.
      if old_map->selection.key=selection.value then continue; end if;
      raise exception '작업지시에 포함된 생산품목의 용도및스펙만 선택해주세요.';
    end if;
    if jsonb_typeof(selection.value)<>'string' then raise exception '작업지시 용도및스펙을 확인해주세요.'; end if;
    -- An existing selection is a snapshot. It remains usable after a catalog edit.
    if selection.value<>to_jsonb(''::text) and old_map->selection.key is distinct from selection.value then
      if catalog is null then select payload into catalog from public.app_data where key='labelProducts'; end if;
      if not exists(select 1 from jsonb_array_elements(catalog) p
          where p->>'id'=selection.key and coalesce(p->'useSpecs',jsonb_build_array(p->>'useSpec')) @> jsonb_build_array(selection.value)) then
        raise exception '품목의 용도및스펙 목록이 바뀌었습니다. 등록된 문구를 다시 선택해주세요.';
      end if;
    end if;
    result := result || jsonb_build_object(selection.key,selection.value);
  end loop;
  if result ? primary_id then p_new:=jsonb_set(p_new,'{useSpec}',result->primary_id); end if;
  return jsonb_set(p_new,'{useSpecByProduct}',result);
end;
$fn$;
revoke all on function label_print_private.prepare_order_use_specs(jsonb,jsonb) from public,anon,authenticated,service_role;

-- Stay inside the existing permission checks, catalog/office locks and exact-retry paths.
do $migration$
declare patch record; signature regprocedure; definition text;
begin
  for patch in select * from (values
    ('public.dbmt_erp_save_label_product(text,jsonb)'::regprocedure,
      $a$'ingredientDetails','useSpec'$a$,$a$'ingredientDetails','useSpec','useSpecs'$a$),
    ('public.dbmt_erp_save_label_product(text,jsonb)'::regprocedure,
      $a$v_use_spec text;$a$,$a$v_use_specs jsonb;$a$),
    ('public.dbmt_erp_save_label_product(text,jsonb)'::regprocedure,
      $a$  if p_record ? 'useSpec' and jsonb_typeof(p_record->'useSpec') <> 'string' then
    raise exception '용도및스펙은 글자로 입력해주세요.';
  end if;
  v_use_spec := case when p_record ? 'useSpec'
    then regexp_replace(p_record->>'useSpec','^[[:space:]]+|[[:space:]]+$','','g')
    else coalesce(v_before->>'useSpec','') end;
  if char_length(v_use_spec)>40 then
    raise exception '용도및스펙은 40자 이내로 입력해주세요.';
  end if;$a$,
      $a$  v_use_specs := label_print_private.product_use_specs(p_record,v_before);$a$),
    ('public.dbmt_erp_save_label_product(text,jsonb)'::regprocedure,
      $a$'useSpec',v_use_spec$a$,$a$'useSpec',coalesce(v_use_specs->>0,''),'useSpecs',v_use_specs$a$),
    ('label_print_private.prepare_output_products(jsonb,jsonb)'::regprocedure,
      $a$then return p_new; end if;$a$,$a$then return label_print_private.prepare_order_use_specs(p_old,p_new); end if;$a$),
    ('label_print_private.prepare_output_products(jsonb,jsonb)'::regprocedure,
      $a$return jsonb_set(p_new,'{outputProductIds}',ids);$a$,$a$return label_print_private.prepare_order_use_specs(p_old,jsonb_set(p_new,'{outputProductIds}',ids));$a$),
    ('public.dbmt_label_set_output_product(text,text,text,boolean)'::regprocedure,
      $a$'outputProductIds',new_order->'outputProductIds');$a$,
      $a$'outputProductIds',new_order->'outputProductIds') || case when new_order ? 'useSpecByProduct'
    then jsonb_build_object('useSpecByProduct',new_order->'useSpecByProduct') else '{}'::jsonb end;$a$),
    ('public.dbmt_label_selected_product_order(jsonb,jsonb)'::regprocedure,
      $a$'useSpec',coalesce(p_product->>'useSpec','')$a$,$a$'useSpec',label_print_private.output_use_spec(p_order,p_product)$a$),
    ('label_print_private.save_log_batch(text,jsonb,text)'::regprocedure,
      $a$coalesce(case when v_product is null then v_order->>'useSpec' else v_product->>'useSpec' end,'')$a$,
      $a$label_print_private.output_use_spec(v_order,v_product)$a$)
  ) anchors(signature,old_text,new_text)
  order by anchors.signature
  loop
    if signature is distinct from patch.signature then
      if signature is not null then execute definition; end if;
      signature:=patch.signature;
      definition:=pg_get_functiondef(signature);
    end if;
    if strpos(definition,patch.new_text)>0 then continue; end if;
    if length(definition)-length(replace(definition,patch.old_text,''))<>length(patch.old_text) then
      raise exception 'Unexpected function definition for multiple label specs: %',patch.signature;
    end if;
    definition:=replace(definition,patch.old_text,patch.new_text);
  end loop;
  execute definition;
end;
$migration$;
