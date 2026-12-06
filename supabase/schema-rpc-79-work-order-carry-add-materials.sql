-- A carry fixes the inherited prefix. New materials belong to this work day.
create or replace function public.dbmt_prepare_work_order_carry_edit(p_old jsonb,p_new jsonb,p_delete boolean)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
  old_link jsonb:=p_old->'_carryoverFrom';
  new_link jsonb:=p_new->'_carryoverFrom';
  old_inputs jsonb;
  new_inputs jsonb;
  locked_count integer;
  input_row jsonb;
  kg numeric;
  total_kg numeric:=0;
  total_boxes numeric:=0;
  i integer;
begin
  if p_old ? '_carryoverTo' then
    raise exception '잔량을 이월한 원 작업지시는 수정·삭제할 수 없습니다. 연결된 다음 작업지시를 사용해주세요.';
  end if;
  if p_new ? '_carryoverTo' or (old_link is null and new_link is not null) then
    raise exception '이월 연결은 잔량 이월 기능에서 등록해주세요.';
  end if;
  if old_link is null then return p_new; end if;
  if p_delete then
    raise exception '이월로 연결된 작업지시는 삭제할 수 없습니다. 작업일을 수정하거나 다음 작업일로 이월해주세요.';
  end if;

  old_inputs:=public.dbmt_work_order_source_inputs(p_old);
  -- Prior to this migration every source on a carried order was immutable.
  locked_count:=coalesce((old_link->>'lockedSourceCount')::integer,jsonb_array_length(old_inputs));
  if locked_count not between 1 and jsonb_array_length(old_inputs)
    or (new_link-'lockedSourceCount') is distinct from (old_link-'lockedSourceCount')
    or (new_link ? 'lockedSourceCount' and new_link->'lockedSourceCount' is distinct from to_jsonb(locked_count)) then
    raise exception '이월 작업의 연결 정보와 이월 원료 수는 변경할 수 없습니다.';
  end if;
  new_inputs:=public.dbmt_work_order_source_inputs(p_new);
  if jsonb_array_length(new_inputs)<locked_count
    or p_new->'sourceStock' is distinct from p_old->'sourceStock'
    or p_new->'sourceStockKey' is distinct from p_old->'sourceStockKey' then
    raise exception '이월된 원료와 중량·박스수는 이월 등록값을 유지해주세요.';
  end if;
  for i in 0..jsonb_array_length(new_inputs)-1 loop
    input_row:=new_inputs->i;
    kg:=public.dbmt_safe_numeric(input_row->>'inputWeight');
    if i<locked_count then
      if input_row is distinct from old_inputs->i then
        raise exception '이월된 원료와 중량·박스수는 이월 등록값을 유지해주세요.';
      end if;
    else
      if nullif(btrim(input_row#>>'{sourceStock,product}'),'') is null
        or nullif(btrim(input_row#>>'{sourceStock,key}'),'') is null
        or input_row->>'sourceStockKey' is distinct from input_row#>>'{sourceStock,key}' then
        raise exception '추가할 원료육을 현재고에서 선택해주세요.';
      end if;
      if jsonb_typeof(input_row->'inputWeight') is distinct from 'number'
        or kg<=0 or kg>999999999 or round(kg,2)<>kg then
        raise exception '추가 원료의 투입량은 0보다 크게, 소수 둘째 자리까지 입력해주세요.';
      end if;
    end if;
    total_kg:=total_kg+kg;
    -- A single unrecorded box count leaves the work-order total unrecorded.
    total_boxes:=total_boxes+(input_row->>'boxCount')::numeric;
  end loop;
  if exists(select 1 from jsonb_array_elements(new_inputs) s
    cross join lateral (select distinct k from (values (s#>>'{sourceStock,stockRowId}'),(s#>>'{sourceStock,key}')) ids(k)
      where nullif(k,'') is not null) stock_ids
    group by stock_ids.k having count(*)>1) then
    raise exception '같은 재고를 두 번 투입할 수 없습니다.';
  end if;
  if p_new->'inputWeight' is distinct from to_jsonb(total_kg)
    or coalesce(p_new->'inputBoxCount','null'::jsonb) is distinct from coalesce(to_jsonb(total_boxes),'null'::jsonb) then
    raise exception '원료별 투입량·박스수와 작업지시 합계가 일치하지 않습니다.';
  end if;
  -- Canonicalize before the writer compares an exact retry with the saved row.
  return jsonb_set(p_new,'{_carryoverFrom,lockedSourceCount}',to_jsonb(locked_count));
end;
$fn$;
revoke all on function public.dbmt_prepare_work_order_carry_edit(jsonb,jsonb,boolean) from public,anon,authenticated;

do $patch$
declare
  writer regprocedure:='public.dbmt_erp_write_work_order(text,jsonb,text,boolean)'::regprocedure;
  carry regprocedure:='public.dbmt_erp_carry_work_order(text,text,date,jsonb,text,uuid)'::regprocedure;
  signature regprocedure;
  old_sql text;
  new_sql text;
  def text;
begin
  for signature,old_sql,new_sql in values
    (writer, 'perform public.dbmt_guard_work_order_carry_edit(v_old,p_row,p_delete);',
             'p_row:=public.dbmt_prepare_work_order_carry_edit(v_old,p_row,p_delete);'),
    (carry, $old$'rootId',coalesce(v_order#>>'{_carryoverFrom,rootId}',p_id),'requestId',p_request_id)$old$,
            $new$'rootId',coalesce(v_order#>>'{_carryoverFrom,rootId}',p_id),'requestId',p_request_id,'lockedSourceCount',jsonb_array_length(v_inputs))$new$)
  loop
    select pg_get_functiondef(signature) into def;
    if strpos(def,new_sql)>0 then continue; end if;
    if (length(def)-length(replace(def,old_sql,'')))<>length(old_sql) then
      raise exception 'Unexpected definition of %', signature;
    end if;
    execute replace(def,old_sql,new_sql);
  end loop;
end;
$patch$;
drop function if exists public.dbmt_guard_work_order_carry_edit(jsonb,jsonb,boolean);
notify pgrst,'reload schema';
