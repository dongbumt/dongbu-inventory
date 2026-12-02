-- The public entry points always specify a mode. Also guard direct private
-- invocations by database roles with USAGE on this invoker-wrapper schema.
alter function welstory_private.snapshot(text,boolean) returns null on null input;
create or replace function public.dbmt_erp_get_welstory_management(p_token text)
returns jsonb language sql security invoker set search_path='' as $$select welstory_private.snapshot(coalesce(p_token,''),false);$$;
create or replace function public.dbmt_erp_get_welstory_presets(p_token text)
returns jsonb language sql security invoker set search_path='' as $$select welstory_private.snapshot(coalesce(p_token,''),true);$$;
notify pgrst,'reload schema';
