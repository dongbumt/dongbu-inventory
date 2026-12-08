-- Extend the deployed functions in place, retaining their existing permissions,
-- duplicate identity checks, catalog lock and immutable print-log update path.
do $migration$
declare
  patch record;
  definition text;
begin
  for patch in select * from (values
    ('public.dbmt_erp_save_label_product(text,jsonb)'::regprocedure,
      $sql$'isActive','ingredientDetails'$sql$,
      $sql$'isActive','ingredientDetails','useSpec'$sql$),
    ('public.dbmt_erp_save_label_product(text,jsonb)'::regprocedure,
      $sql$v_ingredient_details text;$sql$,
      $sql$v_ingredient_details text;
  v_use_spec text;$sql$),
    ('public.dbmt_erp_save_label_product(text,jsonb)'::regprocedure,
      $sql$  v_name := btrim(coalesce(p_record->>'name',''));$sql$,
      $sql$  if p_record ? 'useSpec' and jsonb_typeof(p_record->'useSpec') <> 'string' then
    raise exception '용도및스펙은 글자로 입력해주세요.';
  end if;
  v_use_spec := case when p_record ? 'useSpec'
    then regexp_replace(p_record->>'useSpec','^[[:space:]]+|[[:space:]]+$','','g')
    else coalesce(v_before->>'useSpec','') end;
  if char_length(v_use_spec)>40 then
    raise exception '용도및스펙은 40자 이내로 입력해주세요.';
  end if;
  v_name := btrim(coalesce(p_record->>'name',''));$sql$),
    ('public.dbmt_erp_save_label_product(text,jsonb)'::regprocedure,
      $sql$'ingredientDetails',v_ingredient_details$sql$,
      $sql$'ingredientDetails',v_ingredient_details,'useSpec',v_use_spec$sql$),
    ('public.dbmt_label_selected_product_order(jsonb,jsonb)'::regprocedure,
      $sql$'productSelectionVersion',1,'product',p_product->>'name'$sql$,
      $sql$'productSelectionVersion',1,'product',p_product->>'name','useSpec',coalesce(p_product->>'useSpec','')$sql$),
    ('label_print_private.save_log_batch(text,jsonb,text)'::regprocedure,
      $sql$      perform label_print_private.validate_blend_label_snapshot(v_order,v_new->'workOrderSnapshot');$sql$,
      $sql$      -- Both the default and explicitly selected product paths resolved v_product by ID above.
      -- An existing but now blank catalog field clears any spec cached on the order.
      if (v_new#>'{workOrderSnapshot,useSpec}' is not null and
          jsonb_typeof(v_new#>'{workOrderSnapshot,useSpec}') <> 'string')
        or coalesce(v_new#>>'{workOrderSnapshot,useSpec}','') <>
           coalesce(case when v_product is null then v_order->>'useSpec' else v_product->>'useSpec' end,'') then
        raise exception '생산품목의 용도및스펙이 변경되었습니다. 새로고침 후 다시 출력해주세요.';
      end if;
      perform label_print_private.validate_blend_label_snapshot(v_order,v_new->'workOrderSnapshot');$sql$)
  ) as patches(signature,anchor,replacement)
  loop
    definition := pg_get_functiondef(patch.signature);
    if strpos(definition,patch.replacement)>0 then continue; end if;
    if length(definition)-length(replace(definition,patch.anchor,''))<>length(patch.anchor) then
      raise exception 'Unexpected function definition for outer label use/spec: %',patch.signature;
    end if;
    execute replace(definition,patch.anchor,patch.replacement);
  end loop;
end;
$migration$;
