-- Display the purpose saved on each printed outer label, including locked labels.
-- Keep the inventory version stable for split dialogs already open during rollout.
do $migration$
declare
  definition text := pg_get_functiondef('label_stock_private.snapshot(text,text)'::regprocedure);
  printed text := $anchor$'printedAt',e#>>'{label,printedAt}',$anchor$;
  version_labels text := $anchor$'labels',v_labels,'posting',v_all$anchor$;
begin
  if cardinality(string_to_array(definition, printed)) <> 2
     or cardinality(string_to_array(definition, version_labels)) <> 2
     or position('''useSpec''' in definition) > 0 then
    raise exception 'Unexpected label split snapshot definition';
  end if;
  definition := replace(definition, printed, printed || $patch$
      'useSpec',coalesce(e#>>'{label,workOrderSnapshot,useSpec}',''),$patch$);
  definition := replace(definition, version_labels, $patch$'labels',(
      select coalesce(jsonb_agg(item - 'useSpec' order by pos),'[]'::jsonb)
      from jsonb_array_elements(v_labels) with ordinality as labels(item,pos)
    ),'posting',v_all$patch$);
  execute definition;
end;
$migration$;
