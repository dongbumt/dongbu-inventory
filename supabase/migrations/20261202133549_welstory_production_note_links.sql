-- A customer/spec chosen beside the production output note may change after a
-- carton was scanned. Retain the full existing comparison of physical fields.
do $migration$
declare
  def text:=pg_get_functiondef('pda_private.protect_production()'::regprocedure);
  fields text:=$key$array['price','amount','note','stockUnitPrice']$key$;
  allowed text:=$key$array['price','amount','note','stockUnitPrice','welstorySpecId']$key$;
begin
  if (length(def)-length(replace(def,fields,'')))/length(fields)<>2 then
    raise exception 'Unexpected production output comparison; review the installed PDA guard';
  end if;
  execute replace(def,fields,allowed);
end;
$migration$;
