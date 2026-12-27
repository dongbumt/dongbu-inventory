-- Work-order editor: reserve real cartons with the existing PDA work-input
-- journal. No inventory transaction is written until label completion.
set local lock_timeout='4s';

create function work_pick_private.material_pool(sources jsonb)
returns table(src text,arrival text,barcode text,kind text,kg numeric,rev text,unit text,scan text)
language sql stable security invoker set search_path='' as $$
  with wanted as materialized (
    select distinct s->>'stockRowId' src,coalesce(s->>'stockArrivalDate','') arrival
    from jsonb_array_elements(sources) s where nullif(s->>'stockRowId','') is not null
  ), candidates as (
    select u.source_stock_row_id src,pda_private.repack_arrival(u.label_id,u.source_stock_row_id,'가공장') arrival,
      coalesce(c.print_code,case when u.code ~ '-0[0-9A-Z]+$' then u.code else pda_private.print_code(u.code) end) barcode,
      case when c.label_id is null then 'regular' else 'split' end kind,u.weight kg,u.revision::text rev,
      'p:'||u.label_id unit,u.code scan
    from public.pda_packages u left join pda_private.weight_split_labels c on c.label_id=u.label_id
    where u.source_stock_row_id in(select src from wanted) and u.location='가공장'
      and u.state='in_stock' and u.production_id is not null
    union all
    select r.source_id,coalesce((select t.date::text from public.transactions t
      where t.deleted_at is null and t.type='재고이동' and t.raw->>'stockRowId'=r.source_id
        and coalesce(t.to_location,t.raw->>'toLocation')='가공장'
        and (t.raw->>'_pdaRawPackageId'=r.id or t.raw->'_pdaRawBoxes' @> jsonb_build_array(jsonb_build_object('id',r.id)))
      order by t.date desc,t.updated_at desc limit 1),''),r.barcode,'raw',r.weight,r.revision::text,'r:'||r.id,r.barcode
    from pda_private.raw_packages r where r.source_id in(select src from wanted)
      and r.location='가공장' and r.state='in_stock'
  )
  select c.* from candidates c join wanted w using(src,arrival)
    where not exists(select 1 from work_pick_private.picks p where p.code=c.scan)
$$;

create function work_pick_private.material_boxes(tok text,sources jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if public.dbmt_erp_has_permission(tok,'workorders','view') is not true or
    (public.dbmt_erp_has_permission(tok,'workorders','create') is not true and
     public.dbmt_erp_has_permission(tok,'workorders','update') is not true)
    then raise exception '작업지시 등록 또는 수정 권한을 확인해주세요.';end if;
  if jsonb_typeof(sources) is distinct from 'array' or jsonb_array_length(sources)>500
    then raise exception '원료육 조회는 한 번에 500건까지 가능합니다.';end if;
  with requested as (
    select distinct s->>'stockRowId' src,coalesce(s->>'stockArrivalDate','') arrival
    from jsonb_array_elements(sources) s where nullif(s->>'stockRowId','') is not null
  ), available as (
    select src,arrival,sum(kg) held,jsonb_agg(jsonb_build_object('barcode',barcode,'kind',kind,
      'weight',kg,'revision',rev) order by kind,barcode) items
    from work_pick_private.material_pool(sources) group by src,arrival
  ), reserved as (
    select p.source src,coalesce(p.info->>'stockArrivalDate','') arrival,sum(p.reserved_kg+p.remaining) held
    from work_pick_private.open_boxes() p where p.source in(select src from requested)
    group by 1,2 having sum(p.reserved_kg+p.remaining)>0
  )
  select coalesce(jsonb_agg(jsonb_build_object('stockRowId',r.src,'stockArrivalDate',r.arrival,
      'quantity',pda_private.balance(r.src,'가공장')-work_pick_private.reserved(r.src),
      'reserved',coalesce(p.held,0),'heldWeight',coalesce(b.held,0),'packages',coalesce(b.items,'[]'))),'[]')
    into result from requested r left join available b using(src,arrival) left join reserved p using(src,arrival)
    where b.items is not null or p.held is not null;
  return jsonb_build_object('ok',true,'rows',result);
end;
$$;

create function work_pick_private.write_with_boxes(tok text,w jsonb,expected text,rid uuid,boxes_json jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid:=public.dbmt_erp_session_user(tok); wid text:=w->>'id';
  request_body jsonb:=jsonb_build_object('row',w,'version',expected,'boxes',boxes_json);
  prior work_pick_private.requests%rowtype; rows_json jsonb; old_order jsonb; saved jsonb; result jsonb;
  items jsonb; picked record; inputs jsonb; input jsonb; info jsonb; new_inputs jsonb:='[]';
  entry_count int; matched int:=0; total numeric; total_boxes int;
begin
  if actor_id is null or public.dbmt_erp_has_permission(tok,'workorders','view') is not true or
    public.dbmt_erp_has_permission(tok,'workorders',case when expected is null then 'create' else 'update' end) is not true
    then raise exception '작업지시 등록 또는 수정 권한을 확인해주세요.';end if;
  if rid is null or nullif(wid,'') is null or jsonb_typeof(boxes_json) is distinct from 'array'
    or jsonb_array_length(boxes_json) not between 1 and 200 or octet_length(request_body::text)>300000
    then raise exception '요청번호와 선택한 투입 박스(1~200개)를 확인해주세요.';end if;
  perform pg_advisory_xact_lock(36100910);
  select payload into rows_json from public.app_data where key='workOrders' for update;
  select * into prior from work_pick_private.requests where id=rid;
  if found then
    if prior.actor<>actor_id or prior.action<>'erp_material' or prior.body<>request_body
      then raise exception '다른 저장 요청에 사용된 번호입니다.';end if;
    return public.dbmt_work_order_snapshot(rows_json)||prior.result||'{"alreadySaved":true}'::jsonb;
  end if;
  select o into old_order from jsonb_array_elements(rows_json) o where o->>'id'=wid;
  if md5(old_order::text) is distinct from expected then
    raise exception '작업지시가 변경되었습니다. 최신 작업지시를 다시 열어주세요.';end if;
  if w ?| array['pdaWaiting','_carryoverFrom','_carryoverTo','blendRecipe'] or w->>'product'='우민찌(지방15%)'
    or old_order ?| array['_carryoverFrom','_carryoverTo','blendRecipe']
    or exists(select 1 from public.label_production_completions where work_order_id=wid)
    or exists(select 1 from work_pick_private.picks where order_id=wid)
    then raise exception '투입 대기·이월·배합·생산완료 또는 이미 PDA 투입된 작업지시를 확인해주세요.';end if;

  -- Run the ordinary permission, version, product and printed LOT validations.
  -- Any subsequent error also rolls this write back.
  saved:=public.dbmt_erp_write_work_order(tok,w,expected,false);
  if saved->>'ok' is distinct from 'true' then raise exception '%',coalesce(saved->>'message','작업지시 저장 실패');end if;
  rows_json:=saved->'rows';
  select o into w from jsonb_array_elements(rows_json) o where o->>'id'=wid;
  inputs:=public.dbmt_work_order_source_inputs(w);
  select jsonb_agg(jsonb_build_object('code',p.scan,'unit',p.unit,'revision',p.rev,'kg',p.kg,
    'source',p.src,'arrival',p.arrival))
    into items from work_pick_private.material_pool(boxes_json) p
    join jsonb_array_elements(boxes_json) b on p.src=b->>'stockRowId'
      and p.arrival=coalesce(b->>'stockArrivalDate','') and p.barcode=b->>'barcode' and p.rev=b->>'revision';
  if jsonb_array_length(items) is distinct from jsonb_array_length(boxes_json) then
    raise exception '선택한 PDA 박스가 변경되었거나 다른 지점·입고일의 박스입니다. 박스를 다시 선택해주세요.';end if;
  -- Stage one batch under the same transaction. Bind it in place instead of
  -- appending the same kilograms to the order or clearing printed inputs.
  result:=work_pick_private.submit(actor_id,rid,null,jsonb_build_object('items',items,'name',wid));
  for input in select value from jsonb_array_elements(inputs) loop
    info:=input->'sourceStock';
    if not exists(select 1 from work_pick_private.picks k where k.batch=rid and k.source=info->>'stockRowId') then
      new_inputs:=new_inputs||jsonb_build_array(input); continue;
    end if;
    select count(*) n,sum(k.kg) kg,(jsonb_agg(k.snapshot order by k.created)->0) snap
      into picked from work_pick_private.picks k join jsonb_array_elements(items) b
        on k.unit=b->>'unit' and k.source=b->>'source' and b->>'arrival'=coalesce(info->>'stockArrivalDate','')
      where k.batch=rid and k.source=info->>'stockRowId' and k.order_id is null;
    if picked.n=0 or picked.kg is distinct from (input->>'inputWeight')::numeric
      or picked.n is distinct from (input->>'boxCount')::bigint or coalesce(nullif(info->>'stockLocation',''),'가공장')<>'가공장'
      or info->>'lot' is distinct from picked.snap->>'lot' or info->>'product' is distinct from picked.snap->>'product'
      then raise exception '선택한 박스의 원료육·입고일·중량·박스수가 입력 내용과 다릅니다.';end if;
    if greatest((picked.snap->>'inboundDate')::date,nullif(info->>'stockArrivalDate','')::date)>(w->>'date')::date then
      raise exception '작업일보다 나중에 입고된 박스입니다.';end if;
    if picked.kg>(select kg from pda_private.erp_transfer_arrival_limits(info->>'stockRowId','가공장',
        (w->>'date')::date,coalesce(info->>'stockArrivalDate',''))) then
      raise exception '해당 입고일의 작업일 이후 재고가 부족합니다. 투입일과 입고분을 확인해주세요.';end if;
    info:=picked.snap||jsonb_build_object('stock',pda_private.balance(info->>'stockRowId','가공장'),'stockBoxes',null,
      'stockArrivalDate',coalesce(info->>'stockArrivalDate',''),'key',split_part(picked.snap->>'key','|arrival|',1)||
      coalesce('|arrival|'||nullif(info->>'stockArrivalDate',''),''));
    update work_pick_private.picks k set order_id=wid,snapshot=info
      where k.batch=rid and k.source=info->>'stockRowId' and k.order_id is null
        and exists(select 1 from jsonb_array_elements(items) b
          where b->>'unit'=k.unit and b->>'source'=k.source and b->>'arrival'=info->>'stockArrivalDate');
    get diagnostics entry_count=row_count;
    if entry_count<>picked.n then raise exception '투입 박스 구성이 변경되었습니다.';end if;
    matched:=matched+entry_count;
    new_inputs:=new_inputs||jsonb_build_array(jsonb_build_object('_pdaPick',true,'sourceStock',info,
      'sourceStockKey',info->>'key','inputWeight',picked.kg,'boxCount',picked.n));
  end loop;
  select sum((i->>'inputWeight')::numeric),case when count(i->>'boxCount')=count(*) then sum((i->>'boxCount')::int) end
    into total,total_boxes from jsonb_array_elements(new_inputs) i;
  if matched<>jsonb_array_length(items) or total is distinct from (w->>'inputWeight')::numeric
    then raise exception '선택한 박스와 작업지시의 투입 합계가 일치하지 않습니다.';end if;
  w:=w||jsonb_build_object('sourceInputs',new_inputs,'inputBoxCount',total_boxes,
    'sourceStock',new_inputs#>'{0,sourceStock}','sourceStockKey',new_inputs#>'{0,sourceStockKey}');
  perform public.dbmt_work_order_source_inputs(w);
  perform public.dbmt_validate_work_order_output_lots(w,old_order);
  if octet_length(w::text)>200000 then raise exception '작업지시 입력 한도를 초과했습니다.';end if;
  select jsonb_agg(case when o->>'id'=wid then w else o end order by n)
    into rows_json from jsonb_array_elements(rows_json) with ordinality a(o,n);
  update public.app_data set payload=rows_json,updated_at=now() where key='workOrders';
  result:=result||jsonb_build_object('id',wid,'ok',true,'requestId',rid);
  insert into work_pick_private.requests(id,actor,action,body,result) values(rid,actor_id,'erp_material',request_body,result);
  insert into public.change_logs(entity,action,entity_id,summary,payload) values('PDA 작업지시','erp_material',wid,
    '작업지시 등록 박스 투입',jsonb_build_object('userId',actor_id,'result',result));
  return public.dbmt_work_order_snapshot(rows_json)||result;
end;
$$;

create function public.dbmt_erp_work_material_boxes(p_token text,p_sources jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select work_pick_private.material_boxes(p_token,p_sources)
$$;
create function public.dbmt_erp_write_work_order_boxes(p_token text,p_row jsonb,p_expected_version text,p_request_id uuid,p_boxes jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select work_pick_private.write_with_boxes(p_token,p_row,p_expected_version,p_request_id,p_boxes)
$$;
revoke all on function work_pick_private.material_pool(jsonb) from public,anon,authenticated,service_role;
revoke all on function work_pick_private.material_boxes(text,jsonb),work_pick_private.write_with_boxes(text,jsonb,text,uuid,jsonb),
  public.dbmt_erp_work_material_boxes(text,jsonb),public.dbmt_erp_write_work_order_boxes(text,jsonb,text,uuid,jsonb) from public;
grant execute on function work_pick_private.material_boxes(text,jsonb),work_pick_private.write_with_boxes(text,jsonb,text,uuid,jsonb),
  public.dbmt_erp_work_material_boxes(text,jsonb),public.dbmt_erp_write_work_order_boxes(text,jsonb,text,uuid,jsonb) to anon,authenticated;
notify pgrst,'reload schema';
