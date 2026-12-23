-- Dispatch additions describe real changes in orders. Enriching the private
-- rows for weight adjustment must not reset those additions or the Excel file.
-- Keep the deployed validation, freshness lock, normal change logic and ACLs.
do $patch$
declare
  original text := replace(pg_get_functiondef(
    'welstory_private.publish_dispatch(date,timestamptz,jsonb,jsonb,numeric,text,text)'::regprocedure
  ), chr(13), '');
  marker text := $old$if cur.ship_date is not null and cur.order_lines=p_order_lines then
   update welstory_private.dispatch_latest set checked_at=p_observed,
      excel_b64=coalesce(excel_b64,p_excel), filename=case when excel_b64 is null then p_filename else filename end
   where ship_date=p_date;
   return jsonb_build_object('ok',true,'state','unchanged','checkedAt',p_observed);
 end if;$old$;
begin
  if strpos(original,'weight_fields_only')>0 then return; end if;
  if strpos(original,marker)=0 then raise exception 'Unexpected dispatch snapshot comparison'; end if;
  execute replace(original,marker,$new$if cur.ship_date is not null then
  declare
    fields constant text[] := array['centerCode','siteCode','due'];
    weight_fields_only boolean := true;
  begin
    if cur.order_lines is distinct from p_order_lines then
      -- The existing private key includes the center, gate, site, SKU and
      -- unit. Never infer metadata by matching display names or positions.
      -- Older writers can update quantities without erasing verified codes.
      select coalesce(jsonb_agg(
        jsonb_strip_nulls(jsonb_build_object('centerCode',o->'centerCode',
          'siteCode',o->'siteCode','due',o->'due')) || n order by n->>'key'
      ),'[]'::jsonb),
        jsonb_array_length(cur.order_lines)=jsonb_array_length(p_order_lines)
        and coalesce(bool_and(o is not null and (n-fields)=(o-fields)),true)
      into p_order_lines,weight_fields_only
      from jsonb_array_elements(p_order_lines) n
      left join jsonb_array_elements(cur.order_lines) o on o->>'key'=n->>'key';
    end if;
    if weight_fields_only then
      update welstory_private.dispatch_latest set order_lines=p_order_lines, checked_at=p_observed,
        excel_b64=coalesce(excel_b64,p_excel), filename=case when excel_b64 is null then p_filename else filename end
      where ship_date=p_date;
      return jsonb_build_object('ok',true,'state','unchanged','checkedAt',p_observed);
    end if;
  end;
 end if;$new$);
end;
$patch$;
