-- Existing allocations are read-only in the editor. Additional picks retain
-- their own batch and only extend the confirmed input for that receipt.
set local lock_timeout='4s';

CREATE OR REPLACE FUNCTION work_pick_private.guard_order(before_row jsonb, after_row jsonb, removing boolean)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  locked_rows jsonb:=before_row->'sourceInputs';
  inputs jsonb:=after_row->'sourceInputs';
  n integer;
  amount numeric;
  box_total numeric;
begin
  if exists(select 1 from work_pick_private.picks where order_id=before_row->>'id') then
    if removing or after_row ? 'pdaWaiting' or after_row->'date' is distinct from before_row->'date'
       or after_row->'sourceStock' is distinct from before_row->'sourceStock'
       or after_row->'sourceStockKey' is distinct from before_row->'sourceStockKey'
       or jsonb_typeof(inputs) is distinct from 'array' or jsonb_typeof(locked_rows) is distinct from 'array'
    then raise exception 'PDA 투입 내역을 먼저 해제해주세요. 작업일·기존 원료는 변경할 수 없습니다.';end if;
    n:=jsonb_array_length(locked_rows);
    if n=0 or jsonb_array_length(inputs)<n or exists(
      select 1 from generate_series(0,n-1) pos where inputs->pos is distinct from locked_rows->pos
    ) then raise exception '기존 PDA 투입 원료·중량·박스수는 변경할 수 없습니다. 새 원료육을 추가해주세요.';end if;
    if jsonb_array_length(inputs)=n then
      if after_row->'inputWeight' is distinct from before_row->'inputWeight'
        or coalesce(after_row->'inputBoxCount','null'::jsonb) is distinct from coalesce(before_row->'inputBoxCount','null'::jsonb)
      then raise exception '기존 PDA 투입량과 박스수는 변경할 수 없습니다.';end if;
    else
      if before_row ?| array['_carryoverFrom','_carryoverTo','blendRecipe']
        or after_row ?| array['_carryoverFrom','_carryoverTo','blendRecipe']
        or after_row->>'product'='우민찌(지방15%)'
        or exists(select 1 from public.label_production_completions where work_order_id=before_row->>'id')
      then raise exception '이월·배합·생산완료된 작업지시에는 원료육을 추가할 수 없습니다.';end if;
      perform public.dbmt_work_order_source_inputs(after_row);
      if exists(select 1 from jsonb_array_elements(inputs) with ordinality a(i,pos) where pos>n and (
        i ? '_pdaPick' or nullif(btrim(i#>>'{sourceStock,product}'),'') is null
        or nullif(btrim(i#>>'{sourceStock,key}'),'') is null
        or i->>'sourceStockKey' is distinct from i#>>'{sourceStock,key}'
        or jsonb_typeof(i->'inputWeight') is distinct from 'number'
        or (i->>'inputWeight')::numeric not between 0.01 and 999999999
        or round((i->>'inputWeight')::numeric,2)<>(i->>'inputWeight')::numeric
        or exists(select 1 from work_pick_private.picks k where k.order_id=before_row->>'id'
          and k.source=i#>>'{sourceStock,stockRowId}')
      )) then raise exception '추가 원료육의 재고와 투입량을 확인해주세요. 이미 PDA로 투입한 재고는 미예약 박스를 선택해주세요.';end if;
      if exists(select 1 from jsonb_array_elements(inputs) i
        group by label_print_private.work_order_arrival_key(i#>>'{sourceStock,stockRowId}',i#>>'{sourceStock,key}',i#>>'{sourceStock,stockArrivalDate}')
        having count(*)>1) then raise exception '같은 입고 재고를 중복 지정할 수 없습니다.';end if;
      select sum((i->>'inputWeight')::numeric),
        case when count(i->>'boxCount')=count(*) then sum((i->>'boxCount')::numeric) end
        into amount,box_total from jsonb_array_elements(inputs) i;
      if after_row->'inputWeight' is distinct from to_jsonb(amount)
        or coalesce(after_row->'inputBoxCount','null'::jsonb) is distinct from coalesce(to_jsonb(box_total),'null'::jsonb)
      then raise exception '추가 원료를 포함한 투입량과 박스수 합계가 일치하지 않습니다.';end if;
    end if;
  elsif not removing and jsonb_typeof(after_row->'sourceInputs')='array' and exists(
    select 1 from jsonb_array_elements(after_row->'sourceInputs') i where i ? '_pdaPick')
    then raise exception 'PDA 투입은 바코드 화면에서 등록해주세요.';
  end if;
  if not removing and after_row ? 'pdaWaiting' and (after_row->'pdaWaiting' is distinct from 'true'::jsonb
      or after_row->'sourceInputs' is distinct from '[]'::jsonb or after_row->'inputWeight' is distinct from '0'::jsonb
      or exists(select 1 from label_print_private.outer_print_logs where work_order_id=after_row->>'id' and data->>'status' is distinct from 'void'))
    then raise exception '투입 대기는 출력 전 빈 작업지시에만 사용합니다.';end if;
end;
$function$
;

CREATE OR REPLACE FUNCTION work_pick_private.write_with_boxes(tok text, w jsonb, expected text, rid uuid, boxes_json jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor_id uuid:=public.dbmt_erp_session_user(tok); wid text:=w->>'id';
  request_body jsonb:=jsonb_build_object('row',w,'version',expected,'boxes',boxes_json);
  prior work_pick_private.requests%rowtype; rows_json jsonb; old_order jsonb; saved jsonb; result jsonb;
  items jsonb; picked record; inputs jsonb; input jsonb; info jsonb; new_inputs jsonb:='[]';
  entry_count int; matched int:=0; total numeric; total_boxes numeric;
  locked_count int:=0; merge_pos int; staged jsonb; old_input jsonb; held_kg numeric;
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
    then raise exception '투입 대기·이월·배합·생산완료된 작업지시를 확인해주세요.';end if;

  inputs:=public.dbmt_work_order_source_inputs(w);
  if exists(select 1 from work_pick_private.picks where order_id=wid) then
    locked_count:=jsonb_array_length(old_order->'sourceInputs');
    if locked_count is null or jsonb_array_length(inputs)<=locked_count then
      raise exception '기존 PDA 투입분은 유지하고 새 원료육을 추가해주세요.';end if;
    -- The ordinary writer must never accept manual kilos against a PDA source.
    -- Keep its locked prefix intact and defer only same-source cartons until
    -- their units, revisions, weights and arrival dates have been verified below.
    staged:='[]';
    for j in 0..jsonb_array_length(inputs)-1 loop
      input:=inputs->j;
      if j>=locked_count then
        info:=input->'sourceStock';
        if input ? '_pdaPick' then raise exception 'PDA 투입 표시는 서버에서만 등록할 수 있습니다.';end if;
        if exists(select 1 from jsonb_array_elements(old_order->'sourceInputs') old
          where old#>>'{sourceStock,stockRowId}'=info->>'stockRowId') then
          if exists(select 1 from jsonb_array_elements(old_order->'sourceInputs') old
              where old#>>'{sourceStock,stockRowId}'=info->>'stockRowId' and not(old ? '_pdaPick'))
            or not exists(select 1 from jsonb_array_elements(boxes_json) b where b->>'stockRowId'=info->>'stockRowId'
              and coalesce(b->>'stockArrivalDate','')=coalesce(info->>'stockArrivalDate',''))
          then raise exception '기존 수기 재고와 중복되거나 추가 PDA 박스를 선택하지 않았습니다.';end if;
          continue;
        end if;
      end if;
      staged:=staged||jsonb_build_array(input);
    end loop;
    if jsonb_array_length(staged)<jsonb_array_length(inputs) then
      select sum((i->>'inputWeight')::numeric),case when count(i->>'boxCount')=count(*) then sum((i->>'boxCount')::numeric) end
        into total,total_boxes from jsonb_array_elements(staged) i;
      w:=w||jsonb_build_object('sourceInputs',staged,'inputWeight',total,'inputBoxCount',total_boxes);
    end if;
    new_inputs:=old_order->'sourceInputs';
  end if;

  -- Run the ordinary permission, version, product and printed LOT validations.
  -- Any subsequent error also rolls this write back.
  saved:=public.dbmt_erp_write_work_order(tok,w,expected,false);
  if saved->>'ok' is distinct from 'true' then raise exception '%',coalesce(saved->>'message','작업지시 저장 실패');end if;
  rows_json:=saved->'rows';
  select o into w from jsonb_array_elements(rows_json) o where o->>'id'=wid;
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
  for input in select i from jsonb_array_elements(inputs) with ordinality a(i,pos) where pos>locked_count order by pos loop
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
    -- Includes this batch now that its arrival has been resolved.
    select sum(b.reserved_kg+b.remaining) into held_kg
      from work_pick_private.open_boxes() b(unit,alias,source,stock_info,remaining,opened,reserved_kg,allocated)
      where b.source=info->>'stockRowId' and coalesce(b.stock_info->>'stockArrivalDate','')=info->>'stockArrivalDate';
    if held_kg>(select kg from pda_private.erp_transfer_arrival_limits(info->>'stockRowId','가공장',
        (w->>'date')::date,info->>'stockArrivalDate')) then
      raise exception '해당 입고일의 작업일 이후 재고가 부족합니다. 투입일과 입고분을 확인해주세요.';end if;
    -- Production consumes one entry per stock row and arrival, while the
    -- individual reservation batches remain distinct and reversible.
    select (pos-1)::int,i into merge_pos,old_input
      from jsonb_array_elements(new_inputs) with ordinality a(i,pos)
      where pos<=locked_count and i->'_pdaPick'='true'::jsonb
        and i#>>'{sourceStock,stockRowId}'=info->>'stockRowId'
        and coalesce(i#>>'{sourceStock,stockArrivalDate}','')=info->>'stockArrivalDate';
    if found then
      new_inputs:=jsonb_set(new_inputs,array[merge_pos::text],old_input||jsonb_build_object(
        'inputWeight',(old_input->>'inputWeight')::numeric+picked.kg,'boxCount',(old_input->>'boxCount')::int+picked.n));
    else
      new_inputs:=new_inputs||jsonb_build_array(jsonb_build_object('_pdaPick',true,'sourceStock',info,
        'sourceStockKey',info->>'key','inputWeight',picked.kg,'boxCount',picked.n));
    end if;
  end loop;
  select sum((i->>'inputWeight')::numeric),case when count(i->>'boxCount')=count(*) then sum((i->>'boxCount')::int) end
    into total,total_boxes from jsonb_array_elements(new_inputs) i;
  if matched<>jsonb_array_length(items) or to_jsonb(total) is distinct from request_body#>'{row,inputWeight}'
    or (locked_count>0 and coalesce(to_jsonb(total_boxes),'null'::jsonb) is distinct from coalesce(request_body#>'{row,inputBoxCount}','null'::jsonb))
    then raise exception '선택한 박스와 작업지시의 투입 합계가 일치하지 않습니다.';end if;
  w:=w||jsonb_build_object('sourceInputs',new_inputs,'inputWeight',total,'inputBoxCount',total_boxes,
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
$function$
;

-- The ERP stores '' on cartons from the original receipt. PDA attachment
-- or removal of a later batch must still be able to rebuild this order.
do $migration$
declare
  def text:=pg_get_functiondef('work_pick_private.refresh_order(text,text)'::regprocedure);
  before_sql text:=$old$(p.snapshot->>'stockArrivalDate')::date$old$;
  after_sql text:=$new$nullif(p.snapshot->>'stockArrivalDate','')::date$new$;
begin
  if strpos(def,before_sql)>0 then execute replace(def,before_sql,after_sql);
  elsif strpos(def,after_sql)=0 then raise exception 'Unexpected refresh_order date check';end if;
end;
$migration$;
