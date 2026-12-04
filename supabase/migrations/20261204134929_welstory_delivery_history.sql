-- Report only posted shipments to named Samsung centers, independently of product/spec mappings.
create function welstory_private.delivery_history(p_token text, p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := public.dbmt_erp_session_user(p_token);
  show_amount boolean;
begin
  if actor is null then
    return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자로 로그인해주세요.');
  end if;
  if public.dbmt_erp_has_permission(p_token,'welstory_management','view') is not true then
    return public.dbmt_erp_permission_denied(actor,'welstory_management','view');
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    return jsonb_build_object('ok',false,'code','invalid_period','message','조회 기간을 확인해주세요.');
  end if;
  show_amount := public.dbmt_erp_has_permission(p_token,'transactions','view')
              or public.dbmt_erp_has_permission(p_token,'customer_ledger','view');

  return (
    select jsonb_build_object('ok',true,'transactions',coalesce(jsonb_agg(jsonb_build_object(
      'id',t.id,'type',t.type,'date',t.date,'trader',t.trader,'product',t.product,'lot',t.lot,
      'weight',t.weight,'boxCount',t.raw->'boxCount',
      'amount',case when show_amount then coalesce(t.amount,round(t.price*t.weight)) end
    ) order by t.date,t.id),'[]'::jsonb))
    from public.transactions t
    where t.date between p_from and p_to and t.type='출고' and t.deleted_at is null
      and t.is_prod_use is not true and t.is_prod_out is not true and nullif(t.prod_id,'') is null
      and t.raw->>'_isProdUse' is distinct from 'true' and t.raw->>'_isProdOut' is distinct from 'true'
      and nullif(t.raw->>'_prodId','') is null
      and nullif(t.raw->>'deletedAt','') is null and nullif(t.raw->>'_deletedAt','') is null
      and t.raw->>'_pdaProvisional' is distinct from 'true'
      and welstory_private.match_key(t.trader)
        ~ '^(삼성|삼성웰스토리)([(][^()]+센터[)]|(광주|김해|오산|왜관|용인|평택)센터)$'
  );
end;
$$;

create function public.dbmt_erp_get_welstory_deliveries(p_token text, p_from date, p_to date)
returns jsonb language sql security invoker set search_path='' as $$
  select welstory_private.delivery_history(p_token,p_from,p_to);
$$;
revoke all on function welstory_private.delivery_history(text,date,date),
  public.dbmt_erp_get_welstory_deliveries(text,date,date) from public,anon,authenticated;
grant execute on function welstory_private.delivery_history(text,date,date),
  public.dbmt_erp_get_welstory_deliveries(text,date,date) to anon,authenticated;
notify pgrst,'reload schema';
