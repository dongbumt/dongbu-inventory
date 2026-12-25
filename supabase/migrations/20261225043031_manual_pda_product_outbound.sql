-- Keep the existing RPCs, grants and shipment receipt format for both ERP entry modes.
-- Held weight includes even cartons that are not eligible for this picker.
create or replace function public.dbmt_erp_get_manual_split_stock(p_token text,p_sources jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_user uuid:=public.dbmt_erp_session_user(p_token); v_rows jsonb;
begin
  if v_user is null then
    return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자 로그인이 만료되었습니다.');
  end if;
  if public.dbmt_erp_has_permission(p_token,'transactions','create') is not true then
    return public.dbmt_erp_permission_denied(v_user,'transactions','create');
  end if;
  if jsonb_typeof(p_sources) is distinct from 'array' or jsonb_array_length(p_sources)>500 then
    raise exception '출고 재고는 한 번에 500개까지 조회할 수 있습니다.';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('stockRowId',s.source,'location',s.location,
    'quantity',pda_private.balance(s.source,s.location),'heldWeight',p.held,'packages',p.labels)), '[]'::jsonb)
  into v_rows
  from (select distinct e->>'stockRowId' as source,coalesce(nullif(e->>'location',''),'가공장') as location
    from jsonb_array_elements(p_sources) e where nullif(e->>'stockRowId','') is not null) s
  cross join lateral (
    select coalesce(sum(u.weight),0) as held,
      jsonb_agg(jsonb_build_object(
        -- As in label-layout.js, preserve an alphanumeric code with significant leading zeroes.
        'barcode',coalesce(c.print_code,case when u.code ~ '-0[0-9A-Z]+$' then u.code else pda_private.print_code(u.code) end),
        'kind',case when c.label_id is null then 'regular' else 'split' end,
        'weight',u.weight,'revision',u.revision)
        order by c.print_code nulls last,u.code)
        filter(where u.production_id is not null
          and not exists(select 1 from work_pick_private.picks k where k.code=u.code)) as labels
    from public.pda_packages u left join pda_private.weight_split_labels c on c.label_id=u.label_id
    where u.source_stock_row_id=s.source and u.location=s.location and u.state='in_stock'
  ) p where p.labels is not null;
  return jsonb_build_object('ok',true,'rows',v_rows);
end;
$$;

-- Extend only the selected-label validation in the private shipment writer. Preserve
-- its stock lock, retry handling, cost calculation, negative stock rules and event logging.
do $migration$
declare
  target regprocedure:='pda_private.save_before_erp_raw_outbound(text,jsonb,jsonb)'::regprocedure;
  body text:=pg_get_functiondef(target);
  old_guard constant text:=$old$        or not exists(select 1 from pda_private.weight_split_labels c where c.code=pda_private.decode_code(v_target->>'barcode')) then
        raise exception '중량분할 라벨을 다시 선택해주세요.';
      end if;
      v_data:=pda_private.resolve(v_target->>'barcode');
      if v_data->>'state' is distinct from 'in_stock' or v_data->>'stockRowId' is distinct from v_source$old$;
  new_guard constant text:=$new$        or not exists(select 1 from public.pda_packages u
          where u.code=pda_private.decode_code(v_target->>'barcode') and u.state='in_stock'
            and u.production_id is not null and u.source_stock_row_id=v_source and u.location=v_location
            and u.revision::text=v_target->>'revision') then
        raise exception '선택한 PDA 박스의 재고 상태가 변경되었습니다. 재고를 다시 조회해주세요.';
      end if;
      -- A printed but unregistered label can resolve as in_stock. Do not authorize it here.
      v_data:=pda_private.resolve(v_target->>'barcode');
      if v_data->>'registered' is distinct from 'true' or v_data->>'productionPending' is distinct from 'false'
        or v_data->>'state' is distinct from 'in_stock' or v_data->>'stockRowId' is distinct from v_source$new$;
begin
  if strpos(body,new_guard)>0 then return;end if;
  if length(body)-length(replace(body,old_guard,''))<>length(old_guard) then
    raise exception 'Unexpected selected-package guard in %',target;
  end if;
  body:=replace(body,old_guard,new_guard);
  body:=replace(body,'분할 박스','PDA 박스');
  body:=replace(body,'분할 라벨','PDA 라벨');
  execute body;
end;
$migration$;
