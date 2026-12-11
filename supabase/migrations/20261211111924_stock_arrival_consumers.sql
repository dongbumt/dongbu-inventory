-- Preserve the selected receipt on office adjustments, label-station production
-- inputs and limited stock snapshots. Historical records have no selection.
create function label_print_private.work_order_arrival_key(source_id text, source_key text, arrival_day text)
returns text language sql immutable security invoker set search_path='' as $$
  select case when nullif(source_id,'') is null then nullif(source_key,'')
              when nullif(arrival_day,'') is null then source_id
              else jsonb_build_array(source_id,arrival_day)::text end
$$;
revoke all on function label_print_private.work_order_arrival_key(text,text,text) from public,anon,authenticated,service_role;

do $migration$
declare
  patch record;
  definition text;
begin
  for patch in select * from (values
    ('public.dbmt_erp_save_stock_adjust(text,jsonb)'::regprocedure,
      $old$'stockRowId', coalesce(p_record->>'stockRowId',''),$old$,
      $new$'stockRowId', coalesce(p_record->>'stockRowId',''), 'stockArrivalDate', p_record->'stockArrivalDate',$new$,1),
    ('welstory_private.snapshot(text,boolean)'::regprocedure,
      $old$'transferSourceLedgerKey',raw->'transferSourceLedgerKey',$old$,
      $new$'transferSourceLedgerKey',raw->'transferSourceLedgerKey','stockArrivalDate',raw->'stockArrivalDate',
        '_pdaLabelId',md5(raw->>'_pdaLabelId'),'_pdaRawPackageId',md5(raw->>'_pdaRawPackageId'),
        '_pdaRawBoxes',case when jsonb_typeof(raw->'_pdaRawBoxes')='array' then
          (select jsonb_agg(jsonb_build_object('id',md5(b->>'id'),'weight',b->'weight') order by n)
             from jsonb_array_elements(raw->'_pdaRawBoxes') with ordinality as boxes(b,n) where b->>'id' is not null)
          end,$new$,1),
    ('public.dbmt_label_complete_production_before_pda_cost(text,text,jsonb,jsonb)'::regprocedure,
      $old$group by coalesce(nullif(e#>>'{sourceStock,stockRowId}',''),e#>>'{sourceStock,key}')$old$,
      $new$group by label_print_private.work_order_arrival_key(e#>>'{sourceStock,stockRowId}',e#>>'{sourceStock,key}',e#>>'{sourceStock,stockArrivalDate}')$new$,1),
    ('public.dbmt_label_complete_production_before_pda_cost(text,text,jsonb,jsonb)'::regprocedure,
      $old$case when v_source_input ? 'boxCount' then jsonb_build_object('boxCount',v_source_input->'boxCount') else '{}'::jsonb end);$old$,
      $new$case when v_source_input ? 'boxCount' then jsonb_build_object('boxCount',v_source_input->'boxCount') else '{}'::jsonb end ||
      case when v_source ? 'stockArrivalDate' then jsonb_build_object('stockArrivalDate',v_source->'stockArrivalDate') else '{}'::jsonb end);$new$,1),
    ('public.dbmt_work_order_carry_state(text)'::regprocedure,
      $old$coalesce(nullif(v_source#>>'{sourceStock,stockRowId}',''),nullif(v_source#>>'{sourceStock,key}',''),nullif(v_source->>'sourceStockKey',''))$old$,
      $new$label_print_private.work_order_arrival_key(v_source#>>'{sourceStock,stockRowId}',coalesce(nullif(v_source#>>'{sourceStock,key}',''),v_source->>'sourceStockKey'),v_source#>>'{sourceStock,stockArrivalDate}')$new$,1),
    ('public.dbmt_work_order_carry_state(text)'::regprocedure,
      $old$coalesce(nullif(e->>'stockRowId',''),nullif(e->>'sourceStockKey',''))$old$,
      $new$label_print_private.work_order_arrival_key(e->>'stockRowId',e->>'sourceStockKey',e->>'stockArrivalDate')$new$,2),
    ('public.dbmt_prepare_work_order_carry_edit(jsonb,jsonb,boolean)'::regprocedure,
      $old$(values (s#>>'{sourceStock,stockRowId}'),(s#>>'{sourceStock,key}'))$old$,
      $new$(values (label_print_private.work_order_arrival_key(s#>>'{sourceStock,stockRowId}',null,s#>>'{sourceStock,stockArrivalDate}')),(s#>>'{sourceStock,key}'))$new$,1)
  ) as edits(signature,old_part,new_part,expected_matches)
  loop
    definition:=pg_get_functiondef(patch.signature);
    if length(definition)-length(replace(definition,patch.old_part,'')) <> patch.expected_matches*length(patch.old_part) then
      raise exception 'Unexpected function body in stock arrival migration: %',patch.signature;
    end if;
    execute replace(definition,patch.old_part,patch.new_part);
  end loop;
end;
$migration$;
