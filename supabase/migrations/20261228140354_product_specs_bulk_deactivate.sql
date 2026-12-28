-- Use the existing personal session and product-spec permissions. No direct
-- table access is granted and no shipping or inventory rows are rewritten.
create schema product_spec_private;
revoke all on schema product_spec_private from public,anon,authenticated;
grant usage on schema product_spec_private to anon,authenticated;

create function product_spec_private.deactivate_selected(p_token text,p_items jsonb)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  expected integer;
  saved jsonb;
begin
  if actor is null then
    return jsonb_build_object('ok',false,'message','개인 사용자 로그인이 만료되었습니다.');
  end if;
  if public.dbmt_erp_has_permission(p_token,'product_specs','view') is not true then
    return public.dbmt_erp_permission_denied(actor,'product_specs','view');
  end if;
  if public.dbmt_erp_has_permission(p_token,'product_specs','update') is not true then
    return public.dbmt_erp_permission_denied(actor,'product_specs','update');
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception '선택한 제품스펙 목록을 확인해주세요.';
  end if;
  expected:=jsonb_array_length(p_items);
  if expected not between 1 and 1000 or exists(
    select 1 from jsonb_array_elements(p_items) t(i)
    where jsonb_typeof(i->'id') is distinct from 'string'
      or i->>'id' !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      or jsonb_typeof(i->'revision') is distinct from 'number'
      or i->>'revision' !~ '^[1-9][0-9]{0,9}$'
  ) then raise exception '미사용 처리할 제품스펙을 1~1,000건 선택해주세요.';end if;

  -- IN selects each primary key at most once. Check the number of locked
  -- versions before updating so stale, missing or duplicate targets fail together.
  with locked as materialized (
    select s.* from public.product_specs s
    where s.is_active and (s.id,s.revision) in (
      select i.id,i.revision from jsonb_to_recordset(p_items) as i(id uuid,revision bigint)
    )
    order by s.id for update of s
  ), changed as (
    update public.product_specs s set is_active=false,revision=s.revision+1,updated_at=statement_timestamp()
    from locked l where s.id=l.id and s.revision=l.revision and (select count(*) from locked)=expected
    returning to_jsonb(l) as prior,to_jsonb(s) as item
  ), logged as (
    insert into public.change_logs(entity,action,entity_id,summary,payload)
    select '제품스펙','수정',item->>'id',(item->>'trader')||' / '||(item->>'material')||' 일괄 미사용',
      jsonb_build_object('userId',actor,'authMode','personal_session','before',prior,'after',item)
    from changed
  )
  select jsonb_agg(item||jsonb_build_object('packaging_spec',item->'inner_packaging_spec')) into saved from changed;
  if jsonb_array_length(saved) is distinct from expected then
    raise exception '선택한 스펙 중 변경되거나 중복된 항목이 있어 처리하지 않았습니다. 새로고침 후 다시 선택해주세요.';
  end if;
  return jsonb_build_object('ok',true,'specs',saved);
end;
$fn$;

create function public.dbmt_erp_deactivate_product_specs(p_token text,p_items jsonb)
returns jsonb language sql security invoker set search_path='' as $fn$
  select product_spec_private.deactivate_selected(p_token,p_items)
$fn$;
revoke all on function product_spec_private.deactivate_selected(text,jsonb),
  public.dbmt_erp_deactivate_product_specs(text,jsonb) from public,anon,authenticated;
grant execute on function product_spec_private.deactivate_selected(text,jsonb),
  public.dbmt_erp_deactivate_product_specs(text,jsonb) to anon,authenticated;
notify pgrst,'reload schema';
