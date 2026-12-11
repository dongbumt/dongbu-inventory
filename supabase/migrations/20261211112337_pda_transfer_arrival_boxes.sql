-- Carry the identities of the weighed boxes into the same immutable movement
-- as its KG and box count, so a later scan can consume the correct arrival.
do $migration$
declare
  definition text:=pg_get_functiondef('public.dbmt_pda_raw_transfer(text,uuid,date,jsonb,text,text,text,text,text,text)'::regprocedure);
  before_text text:=$before$'_pdaRawRequestId',p_request_id,'_serverAudit',jsonb_build_object$before$;
  after_text text:=$after$'_pdaRawRequestId',p_request_id,
    '_pdaRawBoxes',(select jsonb_agg(jsonb_build_object('id',p.id,'weight',p.weight) order by ids.n)
      from unnest(package_ids) with ordinality ids(id,n)
      join pda_private.raw_packages p on p.id=ids.id),
    '_serverAudit',jsonb_build_object$after$;
begin
  if length(definition)-length(replace(definition,before_text,''))<>length(before_text) then
    raise exception 'Unexpected PDA raw transfer transaction payload';
  end if;
  execute replace(definition,before_text,after_text);
end;
$migration$;
