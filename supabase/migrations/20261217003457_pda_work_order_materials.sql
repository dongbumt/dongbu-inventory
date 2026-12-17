-- Each active line owns a portion of one physical box. Production is still
-- the only writer of "사용"; reservations never post a second stock movement.
set local lock_timeout='3s';
create schema work_pick_private;
revoke all on schema work_pick_private from public,anon,authenticated;
create table work_pick_private.picks(
  id uuid primary key default gen_random_uuid(),
  batch uuid not null, order_id text, journal text, actor uuid not null,
  name text not null, unit text not null, code text not null, alias text not null,
  source text not null, snapshot jsonb not null, original numeric not null check(original>0),
  kg numeric not null check(kg>0 and kg<=original and kg=round(kg,2)),
  boxes int not null check(boxes in(0,1)), opened date, created timestamptz not null default clock_timestamp(),
  unique(batch,unit)
);
create index pick_unit on work_pick_private.picks(unit);
create index pick_alias on work_pick_private.picks(alias);
create index pick_code on work_pick_private.picks(code);
create index pick_source on work_pick_private.picks(source);
create index pick_order on work_pick_private.picks(order_id);
create index pick_journal on work_pick_private.picks(journal) where journal is not null;
create table work_pick_private.requests(
  id uuid primary key, actor uuid not null, action text not null, body jsonb not null, result jsonb not null,
  created timestamptz not null default now()
);
create table work_pick_private.prints(
  id uuid primary key default gen_random_uuid(), unit text not null unique,
  requested timestamptz not null default clock_timestamp(), claimed timestamptz
);
alter table work_pick_private.picks enable row level security;
alter table work_pick_private.requests enable row level security;
alter table work_pick_private.prints enable row level security;
revoke all on all tables in schema work_pick_private from public,anon,authenticated;

-- A managed box is excluded from legacy whole-box selection (including the
-- automatic assignment for a different production on the same source).
alter table pda_private.raw_packages drop constraint raw_packages_state_check,
  add constraint raw_packages_state_check check(state in('in_stock','used','cancelled','shipped','work_input'));
alter table public.pda_packages drop constraint pda_packages_state_check,
  add constraint pda_packages_state_check check(state in('in_stock','shipped','split','work_input'));

create function work_pick_private.reserved(src text)
returns numeric language sql stable set search_path='' as $$
  select coalesce(sum(b.kg),0) from (
    select max(original)-sum(case when journal is not null then kg else 0 end) kg
    from work_pick_private.picks where source=src group by unit
  ) b
$$;

create function work_pick_private.source_info(src text)
returns jsonb language plpgsql stable set search_path='' as $$
declare t public.transactions%rowtype; cost numeric;
begin
  select * into strict t from public.transactions where deleted_at is null and type in ('입고','생산입고')
    and raw->>'stockRowId'=src;
  cost:=case when t.type='생산입고' then coalesce(t.stock_unit_price,t.price) else t.price end;
  return jsonb_build_object('key','row|'||replace(replace(src,'%','%25'),':','%3A')||'|가공장',
    'stockRowId',src,'stockLocation','가공장','product',t.product,
    'lot',coalesce(t.lot,''),'origin',coalesce(t.origin,''),'packunit',coalesce(t.packunit,''),
    'storage',coalesce(t.storage,t.raw->>'storage',t.raw->>'temptype',''),'brand',t.raw->>'brand',
    'factoryNo',t.raw->>'factoryNo','grade',t.raw->>'grade','labelProductId',t.raw->>'labelProductId',
    'stockNote',coalesce(t.raw->>'stockNote',t.note,''),'proddate',t.proddate,'inboundDate',t.date,
    'price',coalesce(cost,0),'expdate',t.raw->>'expdate','source',t.type);
exception when no_data_found or too_many_rows then raise exception '입고 재고원본을 확인할 수 없습니다.';
end;
$$;

create function work_pick_private.lookup(scan text, manual_kg numeric default null)
returns jsonb language plpgsql set search_path='' as $$
declare
  c text:=btrim(scan,E' \r\n\t'); u text; src text; info jsonb; original numeric; n numeric;
  r pda_private.raw_packages%rowtype; last_pick work_pick_private.picks%rowtype;
  data jsonb; rev text; place text; tag text; arrival date; ref text;
begin
  if c is null or length(c) not between 1 and 300 then raise exception '박스 바코드를 확인하세요.'; end if;
  if left(c,3) in (']C1',']C0',']Q3',']d2',']I0') then c:=substr(c,4); end if;
  if c ~ '^(98[0-9]{20}|DB[0-9]{10}-[0-9A-Z]{1,6})$' then c:=pda_private.decode_code(c);
  elsif left(c,4)<>'MAN:' and c !~ '^WR[0-9A-F]{16}$' then c:=pda_private.raw_code(c); end if;
  select * into last_pick from work_pick_private.picks where code=c or alias=c order by created desc limit 1;
  if found then
    u:=last_pick.unit; src:=last_pick.source; original:=last_pick.original;
    c:=last_pick.code; tag:=last_pick.alias; info:=last_pick.snapshot;
    select max(p.original)-sum(p.kg) into n from work_pick_private.picks p where p.unit=u;
    if n<=0 then
      select coalesce(o->>'title',o->>'product',p.name) into ref from work_pick_private.picks p
        left join public.app_data a on a.key='workOrders'
        left join lateral jsonb_array_elements(a.payload) o on o->>'id'=p.order_id
        where p.unit=u and p.journal is null order by p.created desc limit 1;
      if found then raise exception '이미 투입 예약된 박스입니다: %',ref; end if;
      raise exception '이미 전량 사용한 박스입니다.';
    end if;
    info:=info||jsonb_build_object('price',work_pick_private.source_info(src)->'price');
    rev:=last_pick.id::text;
  else
    if left(c,4)='MAN:' then
      src:=substr(c,5);
      if manual_kg is null or manual_kg<=0 or manual_kg<>round(manual_kg,2) then raise exception '실제 박스 중량을 확인해주세요.';end if;
      if exists(select 1 from pda_private.raw_packages where source_id=src and state<>'cancelled')
        or exists(select 1 from public.pda_packages where source_stock_row_id=src)
        or exists(select 1 from public.transactions t join public.label_production_completions l on l.production_id=t.prod_id
          where t.raw->>'stockRowId'=src and t.type='생산입고') then
        raise exception '바코드 재고입니다. 박스별 목록에서 선택해주세요.';end if;
      u:='m:'||gen_random_uuid(); original:=manual_kg; place:='가공장'; c:=u; rev:='manual';
    elsif left(c,2)='DB' then
      data:=pda_private.resolve(c);
      if data->>'productionPending'='true' then raise exception '생산완료 후 원가가 확정된 제품만 투입할 수 있습니다.';end if;
      if data->>'state' is distinct from 'in_stock' then raise exception '이미 출고되었거나 사용할 수 없는 제품입니다.';end if;
      u:='p:'||(data->>'labelId'); src:=data->>'stockRowId'; original:=(data->>'weight')::numeric;
      place:=data->>'location'; rev:=data->>'revision';
    else
      select * into r from pda_private.raw_packages where barcode=c and state<>'cancelled';
      if not found then raise exception '입고된 박스 바코드를 읽어주세요. 이력번호만으로는 투입할 수 없습니다.';end if;
      if r.state<>'in_stock' then raise exception '이미 출고 또는 사용한 원료육입니다.';end if;
      u:='r:'||r.id; src:=r.source_id; original:=r.weight; place:=r.location; rev:=r.revision::text;
    end if;
    if place is distinct from '가공장' then raise exception '% 재고입니다. 가공장으로 이동 후 투입해주세요.',place; end if;
    n:=original; info:=work_pick_private.source_info(src);
    select t.date into arrival from public.transactions t where t.deleted_at is null and t.type='재고이동'
      and t.raw->>'stockRowId'=src and coalesce(t.to_location,t.raw->>'toLocation')='가공장'
      and (t.raw->>'_pdaLabelId'=substr(u,3) or t.raw->>'_pdaRawPackageId'=substr(u,3)
        or t.raw->'_pdaRawBoxes' @> jsonb_build_array(jsonb_build_object('id',substr(u,3))))
      order by t.date desc,t.updated_at desc limit 1;
    if arrival is not null then info:=info||jsonb_build_object('stockArrivalDate',arrival,'key',(info->>'key')||'|arrival|'||arrival); end if;
    if data is not null then info:=info||jsonb_strip_nulls(jsonb_build_object('expdate',data->>'expdate','storage',data->>'storage')); end if;
    if r.id is not null then info:=info||jsonb_strip_nulls(jsonb_build_object('expdate',r.snapshot->>'expdate','proddate',r.snapshot->>'mfgdate'));end if;
  end if;
  if nullif(info->>'lot','') is null then raise exception '이력번호가 없는 재고입니다. 입고 내역을 확인해주세요.';end if;
  return jsonb_build_object('unit',u,'code',c,'alias',tag,'source',src,'original',original,'available',n,
    'revision',rev,'info',info,'opened',last_pick.opened);
end;
$$; -- lookup

-- Rebuild only the scan-owned portion. Keep unscanned inputs, output choices
-- and the exact underlying receipt/arrival for production costing.
create function work_pick_private.refresh_order(oid_text text, expected text)
returns void language plpgsql set search_path='' as $$
declare rows_json jsonb; w jsonb; inputs jsonb; add_rows jsonb; lots jsonb; old_lots jsonb;
  amount numeric; box_total int; first_lot text; was_empty boolean;
begin
  select payload into rows_json from public.app_data where key='workOrders' for update;
  select o into w from jsonb_array_elements(rows_json) o where o->>'id'=oid_text;
  if w is null or expected is distinct from md5(w::text) then raise exception '작업지시가 변경되었습니다. 목록을 갱신하고 다시 선택해주세요.';end if;
  if w ? '_carryoverTo' or exists(select 1 from public.label_production_completions where work_order_id=oid_text) then
    raise exception '이미 이월 또는 생산완료된 작업지시입니다.';end if;
  if w ? '_carryoverFrom' or w ? 'blendRecipe' or w->>'product'='우민찌(지방15%)' then
    raise exception '이월·배합 작업은 기존 작업지시 화면에서 원료를 지정해주세요.';end if;
  select coalesce(jsonb_agg(i order by k),'[]') into inputs
    from jsonb_array_elements(public.dbmt_work_order_source_inputs(w)) with ordinality s(i,k)
    where not(i ? '_pdaPick');
  was_empty:=coalesce((w->>'pdaWaiting')::boolean,false);
  if exists(select 1 from work_pick_private.picks p join jsonb_array_elements(inputs) i on p.source=i#>>'{sourceStock,stockRowId}'
    where p.order_id=oid_text) then raise exception '같은 재고가 수기로 지정되어 있습니다. 기존 수기 투입을 제거하고 PDA 투입 대기로 저장해주세요.';end if;
  if exists(select 1 from work_pick_private.picks p where p.order_id=oid_text
      and greatest((p.snapshot->>'inboundDate')::date,(p.snapshot->>'stockArrivalDate')::date)>(w->>'date')::date)
    then raise exception '작업일보다 나중에 입고된 원료입니다.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('_pdaPick',true,'sourceStockKey',s->>'key',
    'sourceStock',s||jsonb_build_object('stock',pda_private.balance(src,'가공장'),'stockBoxes',null),
    'inputWeight',kg,'boxCount',boxes) order by dt),'[]') into add_rows from (
    select p.source src,(jsonb_agg(p.snapshot order by p.created)->0) s,
      sum(p.kg) kg,sum(p.boxes) boxes,min(p.created) dt
    from work_pick_private.picks p where p.order_id=oid_text group by p.source,p.snapshot->>'key'
  ) g;
  inputs:=inputs||add_rows;
  select sum((i->>'inputWeight')::numeric),case when count(*)=count(i->>'boxCount') then sum((i->>'boxCount')::int) end
    into amount,box_total from jsonb_array_elements(inputs) i;
  if jsonb_array_length(inputs)=0 then
    if exists(select 1 from label_print_private.outer_print_logs where work_order_id=oid_text and data->>'status' is distinct from 'void') then
      raise exception '출력 라벨이 있어 마지막 원료를 해제할 수 없습니다.';end if;
    w:=(w-array['outputLots','defaultOutputLot','outputLotSelectionVersion','sourceStock','sourceStockKey','porkSlaughterhouses'])
        ||'{"lot":"","pdaWaiting":true}'::jsonb;
  else
    select jsonb_agg(lot order by pos) into lots from (
      select i#>>'{sourceStock,lot}' lot,min(k) pos from jsonb_array_elements(inputs) with ordinality a(i,k)
      where nullif(i#>>'{sourceStock,lot}','') is not null group by 1 order by 2 limit 3) z;
    old_lots:=coalesce(w->'outputLots',jsonb_build_array(w->>'lot'));
    if was_empty or exists(select 1 from jsonb_array_elements_text(old_lots) t where not exists(
        select 1 from jsonb_array_elements(inputs) i where i#>>'{sourceStock,lot}'=t)) then
      if not was_empty and exists(select 1 from label_print_private.outer_print_logs where work_order_id=oid_text and data->>'status' is distinct from 'void') then
        raise exception '기존 라벨에 연결된 이력번호는 제거할 수 없습니다.';end if;
      first_lot:=lots->>0;
      w:=w||jsonb_build_object('lot',first_lot,'defaultOutputLot',first_lot,'outputLotSelectionVersion',1,'outputLots',lots);
    elsif w->>'outputLotSelectionVersion'='1' and not exists(select 1 from label_print_private.outer_print_logs where work_order_id=oid_text) then
      w:=jsonb_set(w,'{outputLots}',(select jsonb_agg(v order by k) from (
        select v,min(i) k from jsonb_array_elements_text(old_lots||lots) with ordinality a(v,i) group by v order by 2 limit 3) z));
    end if;
    w:=(w-'pdaWaiting')||jsonb_build_object('sourceStockKey',inputs#>'{0,sourceStockKey}','sourceStock',inputs#>'{0,sourceStock}');
    if was_empty and nullif(w->>'origin','') is null then w:=w||jsonb_build_object('origin',inputs#>'{0,sourceStock,origin}');end if;
  end if;
  w:=w||jsonb_build_object('sourceInputs',inputs,'inputWeight',coalesce(amount,0),'inputBoxCount',box_total,'updatedAt',clock_timestamp());
  perform public.dbmt_work_order_source_inputs(w);
  perform public.dbmt_validate_work_order_output_lots(w);
  if octet_length(w::text)>200000 then raise exception '작업지시 입력 한도를 초과했습니다.';end if;
  update public.app_data set payload=(select jsonb_agg(case when o->>'id'=oid_text then w else o end order by k)
     from jsonb_array_elements(rows_json) with ordinality a(o,k)),updated_at=now() where key='workOrders';
end;
$$;

create function work_pick_private.guard_order(before_row jsonb, after_row jsonb, removing boolean)
returns void language plpgsql stable set search_path='' as $$
begin
  if exists(select 1 from work_pick_private.picks where order_id=before_row->>'id') then
    if removing or after_row->'sourceInputs' is distinct from before_row->'sourceInputs'
      or after_row->'inputWeight' is distinct from before_row->'inputWeight'
      or after_row->'date' is distinct from before_row->'date' or after_row ? 'pdaWaiting'
    then raise exception 'PDA 투입 내역을 먼저 해제해주세요. 작업일·투입량은 임의 변경할 수 없습니다.';end if;
  elsif not removing and jsonb_typeof(after_row->'sourceInputs')='array' and exists(
    select 1 from jsonb_array_elements(after_row->'sourceInputs') i where i ? '_pdaPick')
    then raise exception 'PDA 투입은 바코드 화면에서 등록해주세요.';
  end if;
  if not removing and after_row ? 'pdaWaiting' and (after_row->'pdaWaiting' is distinct from 'true'::jsonb
      or after_row->'sourceInputs' is distinct from '[]'::jsonb or after_row->'inputWeight' is distinct from '0'::jsonb
      or exists(select 1 from label_print_private.outer_print_logs where work_order_id=after_row->>'id' and data->>'status' is distinct from 'void'))
    then raise exception '투입 대기는 출력 전 빈 작업지시에만 사용합니다.';end if;
end;
$$;

-- Package state is a lock for legacy routes. A product may never have been
-- registered by PDA; block its first shipment/transfer/split as well.
create function work_pick_private.protect_unit()
returns trigger language plpgsql security definer set search_path='' as $$
declare u text;
begin
  if tg_table_name='raw_packages' then u:='r:'||old.id;
  elsif tg_table_name='weight_splits' then u:='p:'||new.parent_label_id;
  else u:='p:'||case when tg_op='INSERT' then new.label_id else old.label_id end; end if;
  if exists(select 1 from work_pick_private.picks where unit=u) then
    raise exception '작업지시에 예약되었거나 이미 투입한 박스입니다. 작업지시 투입 내역을 확인해주세요.';
  end if;
  if tg_op='DELETE' then return old;end if;return new;
end;
$$;
create trigger guard_raw_pick before update or delete on pda_private.raw_packages
  for each row execute function work_pick_private.protect_unit();
create trigger guard_product_pick before insert or update or delete on public.pda_packages
  for each row execute function work_pick_private.protect_unit();
create trigger guard_split_pick before insert on pda_private.weight_splits
  for each row execute function work_pick_private.protect_unit();

-- Check the final ledger after all lines, including any cancel/replacement,
-- have settled. Open remainders cannot be silently consumed as loose stock.
create function work_pick_private.floor_check()
returns trigger language plpgsql security definer set search_path='' as $$
declare s text; held numeric;
begin
  for s in select distinct k from unnest(array[old.raw->>'stockRowId',new.raw->>'stockRowId']) k
    where k<>'' and exists(select 1 from work_pick_private.picks p where p.source=k)
  loop
    held:=work_pick_private.reserved(s);
    if held>0 and pda_private.balance(s,'가공장')<held then
      raise exception '작업지시 예약 및 개봉 잔량 % KG을 제외하면 재고가 부족합니다.',held;end if;
    if not exists(select 1 from public.transactions t where t.deleted_at is null and t.type in('입고','생산입고') and t.raw->>'stockRowId'=s)
      then raise exception 'PDA 투입에 연결된 재고원본입니다.'; end if;
  end loop;
  return null;
end;
$$;
create constraint trigger check_pick_floor after insert or update or delete on public.transactions
  deferrable initially deferred for each row execute function work_pick_private.floor_check();

-- Only skip automatic box assignment for sources explicitly supplied by
-- this journal. Quantity and box totals must still match the exact ledger.
create function work_pick_private.sync_journal(pid text)
returns void language plpgsql set search_path='' as $$
declare ctx pda_private.raw_production_context%rowtype; g record; wid text; t_kg numeric; t_boxes numeric;
begin
  select * into ctx from pda_private.raw_production_context where transaction_id=txid_current();
  wid:=coalesce(ctx.work_order_id,(select order_id from work_pick_private.picks where journal=pid limit 1));
  if wid is null then return; end if;
  if ctx.mode='cancel' then
    update work_pick_private.picks set journal=null where journal=pid and order_id=wid;
    return;
  end if;
  for g in select source,sum(kg) kg,sum(boxes) boxes from work_pick_private.picks where order_id=wid group by source loop
    select sum(t.weight),sum((t.raw->>'boxCount')::numeric) into t_kg,t_boxes from public.transactions t
      where t.type='사용' and t.deleted_at is null and coalesce(t.prod_id,t.raw->>'_prodId')=pid
        and t.raw->>'stockRowId'=g.source and coalesce(nullif(t.stock_location,''),'가공장')='가공장';
    if t_kg is distinct from g.kg or t_boxes is distinct from g.boxes then
      raise exception 'PDA 투입량·박스수는 라벨 생산완료 취소 후 작업지시에서 수정해주세요.';end if;
  end loop;
  update work_pick_private.picks set journal=pid where order_id=wid and journal is null;
end;
$$; -- sync_journal

do $integrate$
declare p record; d text;
begin
  for p in select * from (values
    ('public.dbmt_work_order_source_inputs(jsonb)'::regprocedure,
      $a$if p_order ? 'sourceInputs' then$a$,
      $b$if p_order->'pdaWaiting'='true'::jsonb and p_order->'sourceInputs'='[]'::jsonb and p_order->'inputWeight'='0'::jsonb
        then return '[]'::jsonb;end if;
      if p_order ? 'sourceInputs' then$b$),
    ('public.dbmt_erp_write_work_order(text,jsonb,text,boolean)'::regprocedure,
      $a$p_row:=public.dbmt_prepare_work_order_carry_edit$a$,
      $b$perform work_pick_private.guard_order(v_old,p_row,p_delete);
      p_row:=public.dbmt_prepare_work_order_carry_edit$b$),
    ('public.dbmt_erp_write_work_order(text,jsonb,text,boolean)'::regprocedure,
      $a$perform public.dbmt_validate_work_order_output_lots(p_row,v_old);$a$,
      $b$perform public.dbmt_validate_work_order_output_lots(p_row,case when p_row->'pdaWaiting'='true'::jsonb then null else v_old end);$b$),
    ('public.dbmt_label_complete_production_before_pda_cost(text,text,jsonb,jsonb)'::regprocedure,
      $a$v_source:=v_source_input->'sourceStock';$a$,
      $b$v_source:=v_source_input->'sourceStock';
      if v_source_input->'_pdaPick'='true'::jsonb then
        v_source:=v_source||jsonb_build_object('price',work_pick_private.source_info(v_source->>'stockRowId')->'price');
      end if;$b$),
    ('public.dbmt_erp_carry_work_order(text,text,date,jsonb,text,uuid)'::regprocedure,
      $a$perform pg_advisory_xact_lock(40100914);$a$,
      $b$perform pg_advisory_xact_lock(40100914);
      if exists(select 1 from work_pick_private.picks where order_id=p_id) then
        raise exception 'PDA 개봉 잔량은 다음 날 같은 바코드로 투입합니다. 작업 전체는 투입 내역에서 미지정으로 돌린 후 연결해주세요.';end if;$b$),
    ('pda_private.sync_raw_production(text)'::regprocedure,
      $a$select * into ctx from pda_private.raw_production_context$a$,
      $b$perform work_pick_private.sync_journal(p_production);
      select * into ctx from pda_private.raw_production_context$b$),
    ('pda_private.sync_raw_production(text)'::regprocedure,
      $a$and exists(select 1 from pda_private.raw_packages p where p.source_id=t.raw->>'stockRowId')$a$,
      $b$and exists(select 1 from pda_private.raw_packages p where p.source_id=t.raw->>'stockRowId')
          and not exists(select 1 from work_pick_private.picks x where x.journal=p_production and x.source=t.raw->>'stockRowId')$b$),
    ('pda_private.resolve(text)'::regprocedure,
      $a$select * into child from pda_private.weight_split_labels$a$,
      $b$if exists(select 1 from work_pick_private.picks where code=v_code) then
        raise exception '작업지시 투입 예약 또는 사용된 제품입니다.';end if;
      select * into child from pda_private.weight_split_labels$b$),
    ('public.dbmt_pda_raw_lookup(text,text,text)'::regprocedure,
      $a$if found and pack.state<>'cancelled' then$a$,
      $b$if pack.state='work_input' then raise exception '작업지시 투입 예약 또는 사용된 원료육입니다.';end if;
      if found and pack.state<>'cancelled' then$b$)
  ) as changes(sig,anchor,replacement) loop
    d:=pg_get_functiondef(p.sig);
    if length(d)-length(replace(d,p.anchor,''))<>length(p.anchor) then raise exception 'Unexpected pick integration: %',p.sig; end if;
    execute replace(d,p.anchor,p.replacement);
  end loop;
end;
$integrate$;

create function work_pick_private.open_boxes()
returns table(unit text, alias text, source text, info jsonb, remaining numeric, opened date, reserved_kg numeric, allocated numeric)
language sql stable set search_path='' as $$
  select p.unit,min(p.alias),p.source,(jsonb_agg(p.snapshot order by p.created desc)->0)-'price',
    max(p.original)-sum(p.kg),min(p.opened),coalesce(sum(p.kg) filter(where p.journal is null),0),sum(p.kg)
  from work_pick_private.picks p group by p.unit,p.source
$$;

create function work_pick_private.ask_print(u text)
returns void language plpgsql set search_path='' as $$
begin
  delete from work_pick_private.prints where unit=u;
  if exists(select 1 from work_pick_private.open_boxes() b where b.unit=u and b.remaining>0) then
    insert into work_pick_private.prints(unit) values(u);
  else raise exception '출력할 개봉 잔량이 없습니다.';end if;
end;
$$;

create function work_pick_private.print_queue(pin text, cmd text, job uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if public.dbmt_check_label_print_pin(pin) is not true then raise exception '라벨전용 PIN을 확인해주세요.';end if;
  if cmd='list' then
    return jsonb_build_object('ok',true,'jobs',coalesce((select jsonb_agg(jsonb_build_object(
      'id',q.id,'alias',b.alias,'info',b.info,'kg',b.remaining,'opened',b.opened) order by q.requested)
      from work_pick_private.prints q join work_pick_private.open_boxes() b using(unit)
      where b.remaining>0 and (claimed is null or claimed<now()-interval '2 minutes')),'[]'));
  end if;
  perform pg_advisory_xact_lock(36100910);
  if cmd='claim' then
    update work_pick_private.prints q set claimed=clock_timestamp() from work_pick_private.open_boxes() b
      where q.unit=b.unit and q.id=job and b.remaining>0 and (claimed is null or claimed<now()-interval '2 minutes')
      returning jsonb_build_object('ok',true,'id',q.id,'alias',b.alias,'info',b.info,'kg',b.remaining,'opened',b.opened) into result;
    if not found then raise exception '잔량 또는 출력 요청이 변경되었습니다.';end if;
    return result;
  elsif cmd='done' then delete from work_pick_private.prints where id=job and claimed is not null;
  elsif cmd='retry' then update work_pick_private.prints set claimed=null where id=job;
  else raise exception '출력 요청을 확인해주세요.';end if;
  return '{"ok":true}';
end;
$$;
create function public.dbmt_work_pick_print(p_pin text,p_action text,p_job uuid default null)
returns jsonb language sql security invoker set search_path='' as $$
  select work_pick_private.print_queue(p_pin,p_action,p_job)
$$; -- print endpoint

create function work_pick_private.submit(actor_id uuid,req_id uuid,oid_text text,body jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  item jsonb; x jsonb; u text; src text; q numeric; available numeric; original numeric; tag text;
  total numeric:=0; held numeric; free numeric; opened date; units text[]:='{}'; refs text[]:='{}';
  title text:=left(btrim(coalesce(body->>'name','')),80);
begin
  if jsonb_typeof(body->'items') is distinct from 'array' or jsonb_array_length(body->'items') not between 1 and 200 then
    raise exception '1~200박스씩 투입해주세요.';end if;
  if oid_text is null and title='' then raise exception '미지정 묶음 이름을 입력해주세요.';end if;
  for item in select value from jsonb_array_elements(body->'items') loop
    x:=work_pick_private.lookup(item->>'code',(item->>'manualKg')::numeric);
    u:=x->>'unit'; src:=x->>'source'; q:=(item->>'kg')::numeric;
    available:=(x->>'available')::numeric; original:=(x->>'original')::numeric; tag:=x->>'alias';
    if u=any(units) then raise exception '같은 박스가 중복되었습니다.';end if;
    if x->>'revision' is distinct from item->>'revision' or (left(u,2)<>'m:' and x->>'unit' is distinct from item->>'unit') then
      raise exception '다른 작업자가 처리한 박스입니다. 다시 스캔해주세요: %',x->>'code';end if;
    if q is null or q<=0 or q<>round(q,2) or q>available or original>100000 then raise exception '투입량이 잔여중량과 맞지 않습니다.';end if;
    if tag is null then
      tag:='WR'||upper(left(replace(gen_random_uuid()::text,'-',''),16));
      if left(u,2)='r:' then
        update pda_private.raw_packages set state='work_input',revision=revision+1,updated_at=clock_timestamp()
          where id=substr(u,3) and state='in_stock';
        if not found then raise exception '원료육 박스 상태가 변경되었습니다.';end if;
      elsif left(u,2)='p:' then
        update public.pda_packages set state='work_input',revision=revision+1,updated_at=clock_timestamp()
          where label_id=substr(u,3) and state='in_stock';
      end if;
    end if;
    opened:=case when q<original then coalesce((x->>'opened')::date,(now() at time zone 'Asia/Seoul')::date) end;
    insert into work_pick_private.picks(batch,order_id,actor,name,unit,code,alias,source,snapshot,original,kg,boxes,opened)
    values(req_id,oid_text,actor_id,title,u,x->>'code',tag,src,x->'info',original,q,(q=available)::int,opened);
    delete from work_pick_private.prints where unit=u;
    if item->'print'='true'::jsonb then perform work_pick_private.ask_print(u);end if;
    units:=array_append(units,u); refs:=array_append(refs,src); total:=total+q;
  end loop;
  for src in select distinct unnest(refs) loop
    held:=work_pick_private.reserved(src);
    free:=pda_private.balance(src,'가공장');
    if held>free then raise exception '가공장 사용 가능 중량이 부족합니다. 예약·개봉 포함 % KG / 재고 % KG',held,free;end if;
  end loop;
  if oid_text is not null then perform work_pick_private.refresh_order(oid_text,body->>'version');end if;
  return jsonb_build_object('count',cardinality(units),'kg',total,'batch',req_id);
end;
$$;

create function work_pick_private.change_batch(cmd text,body jsonb)
returns void language plpgsql set search_path='' as $$
declare
  bid uuid:=(body->>'batch')::uuid; oid_text text:=nullif(body->>'orderId','');
  prior text; u text; keys text[]; picked uuid:=(body->>'pickId')::uuid;
begin
  select order_id into prior from work_pick_private.picks where batch=bid limit 1;
  if not found or exists(select 1 from work_pick_private.picks where batch=bid and journal is not null)
    or (cmd='attach' and (prior is not null or oid_text is null))
    or (cmd<>'attach' and prior is distinct from oid_text) then
    raise exception '이미 연결·해제·완료된 묶음입니다. 목록을 갱신해주세요.';end if;
  if cmd='attach' then
    update work_pick_private.picks set order_id=oid_text where batch=bid;
  elsif cmd='detach' then
    update work_pick_private.picks set order_id=null,name=coalesce(nullif(name,''),'작업지시 해제') where batch=bid;
  elsif cmd='release' then
    select array_agg(unit) into keys from work_pick_private.picks where batch=bid and (picked is null or id=picked);
    if keys is null then raise exception '해제할 박스를 다시 선택해주세요.';end if;
    if exists(select 1 from work_pick_private.picks where unit=any(keys) and batch<>bid and boxes=1) then
      raise exception '나머지 전량을 투입한 작업부터 해제해주세요.';end if;
    delete from work_pick_private.picks where batch=bid and unit=any(keys);
    foreach u in array keys loop
      delete from work_pick_private.prints where unit=u;
      if not exists(select 1 from work_pick_private.picks where unit=u) then
        if left(u,2)='r:' then
          update pda_private.raw_packages set state='in_stock',revision=revision+1,updated_at=clock_timestamp()
            where id=substr(u,3) and state='work_input';
        elsif left(u,2)='p:' then
          update public.pda_packages set state='in_stock',revision=revision+1,updated_at=clock_timestamp()
            where label_id=substr(u,3) and state='work_input';
        end if;
      end if;
    end loop;
  end if;
  if oid_text is not null then perform work_pick_private.refresh_order(oid_text,body->>'version'); end if;
end;
$$;

-- Unreadable labels are selected by their original box and weight. Only
-- untracked receipts allow a new manually identified physical box.
create function work_pick_private.search_boxes(term text)
returns jsonb language sql stable set search_path='' as $$
  with candidates as materialized (
    select t.raw->>'stockRowId' src,t.product,t.lot,t.date,t.type,t.prod_id
      from public.transactions t where t.type in ('입고','생산입고') and t.deleted_at is null
      and coalesce(t.raw->>'stockRowId','')<>'' and coalesce(t.lot,'')<>''
      and (t.product||' '||t.lot||' '||coalesce(t.raw->>'brand','')) ilike '%'||term||'%'
      order by t.date desc limit 100
  ), opts as (
    select t.*,r.barcode as code,r.weight kg from candidates t join pda_private.raw_packages r on r.source_id=t.src
      where r.location='가공장' and r.state='in_stock'
    union all
    select t.*,p.code,p.weight from candidates t join public.pda_packages p on p.source_stock_row_id=t.src
      where p.location='가공장' and p.state='in_stock'
    union all
    select t.*,'MAN:'||t.src,pda_private.balance(t.src,'가공장')-work_pick_private.reserved(t.src) from candidates t
      where not exists(select 1 from pda_private.raw_packages r where r.source_id=t.src and r.state<>'cancelled')
      and not exists(select 1 from public.pda_packages p where p.source_stock_row_id=t.src)
      and not exists(select 1 from public.label_production_completions c where c.production_id=t.prod_id)
    union all
    select distinct c.src,l.data#>>'{workOrderSnapshot,product}',l.data#>>'{workOrderSnapshot,lot}',c.date,c.type,c.prod_id,
      l.code,(l.data->>'labelWeight')::numeric from candidates c
      join public.label_production_completions j on j.production_id=c.prod_id
      join label_print_private.outer_print_logs l on l.work_order_id=j.work_order_id and j.log_ids ? l.id
      where l.data#>>'{workOrderSnapshot,product}'=c.product and l.data#>>'{workOrderSnapshot,lot}'=c.lot
      and not exists(select 1 from public.pda_packages p where p.code=l.code)
      and not exists(select 1 from work_pick_private.picks x where x.code=l.code)
  )
  select coalesce(jsonb_agg(to_jsonb(o)-array['src','prod_id']),'[]') from (
    select * from opts where kg>0 order by date desc,product,kg,code limit 300) o
$$;

create function work_pick_private.api(tok text,cmd text,body jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid:=public.dbmt_erp_session_user(tok);
  office boolean:=public.dbmt_erp_has_permission(tok,'workorders','view') is true;
  device boolean:=public.dbmt_erp_has_permission(tok,'pda','view') is true;
  editor boolean:=office and public.dbmt_erp_has_permission(tok,'workorders','update') is true;
  scanner boolean:=device and public.dbmt_erp_has_permission(tok,'pda','create') is true;
  old_req work_pick_private.requests%rowtype; rid uuid; output jsonb:='{}'; entry jsonb;
  order_key text:=nullif(body->>'orderId',''); rows_json jsonb;
begin
  if actor_id is null then raise exception '로그인 후 다시 시도해주세요.';end if;
  if cmd='stock' and (office or public.dbmt_erp_has_permission(tok,'stock','view') is true) then
    return jsonb_build_object('ok',true,'rows',coalesce((select jsonb_agg(to_jsonb(z)) from (
      select source,coalesce(info->>'stockArrivalDate','') arrival,sum(reserved_kg) held,
        sum(remaining) remaining,count(*) filter(where remaining>0) opened
      from work_pick_private.open_boxes() group by 1,2 having sum(reserved_kg)+sum(remaining)>0) z),'[]'));
  end if;
  if not (office or device) then raise exception '작업지시 또는 PDA 조회 권한이 필요합니다.';end if;
  if cmd='list' then
    select coalesce(jsonb_agg(jsonb_build_object('id',o->>'id','product',o->>'product','title',o->>'title',
      'date',o->>'date','kg',o->'inputWeight','waiting',o->'pdaWaiting','version',md5(o::text),
      'done',c.production_id is not null,'picked',o->'sourceInputs' @> '[{"_pdaPick":true}]') order by o->>'updatedAt' desc),'[]')
    into rows_json from public.app_data a cross join lateral jsonb_array_elements(a.payload) o
      left join public.label_production_completions c on c.work_order_id=o->>'id'
      where a.key='workOrders' and (o->>'date'=body->>'date' or o->>'id'=order_key) and not(o ? '_carryoverTo');
    return jsonb_build_object('ok',true,'orders',rows_json,'canScan',scanner,'canEdit',editor,
      'batches',coalesce((select jsonb_agg(to_jsonb(z) order by z.dt desc) from (
        select batch,order_id as "orderId",name,count(*) as count,sum(kg) kg,min(created) dt,
          bool_and(actor=actor_id) mine,bool_or(journal is not null) done
        from work_pick_private.picks where order_id is null or order_id=order_key group by batch,order_id,name) z),'[]'),
      'open',coalesce((select jsonb_agg(to_jsonb(b) order by opened) from work_pick_private.open_boxes() b where remaining>0),'[]'));
  elsif cmd='detail' then
    return jsonb_build_object('ok',true,'items',coalesce((select jsonb_agg(jsonb_build_object('pickId',id,
      'code',code,'kg',kg,'alias',alias,'info',snapshot-'price','original',original) order by created)
      from work_pick_private.picks where batch=(body->>'batch')::uuid),'[]'));
  elsif cmd='lookup' then
    entry:=work_pick_private.lookup(body->>'code',(body->>'manualKg')::numeric);
    return jsonb_build_object('ok',true,'item',jsonb_set(entry,'{info}',(entry->'info')-'price'));
  elsif cmd='search' and length(btrim(body->>'q')) between 1 and 80 then
    return jsonb_build_object('ok',true,'items',work_pick_private.search_boxes(btrim(body->>'q')));
  end if;
  if cmd is null or cmd not in ('submit','attach','detach','release','print') or not (editor or scanner)
    or (cmd='submit' and not scanner) then raise exception 'PDA 등록 또는 작업지시 수정 권한을 확인해주세요.';end if;
  rid:=(body->>'requestId')::uuid;
  if rid is null or octet_length(body::text)>300000 then raise exception '요청번호와 목록을 확인해주세요.';end if;
  perform pg_advisory_xact_lock(36100910);
  select * into old_req from work_pick_private.requests where id=rid;
  if found then
    if old_req.actor<>actor_id or old_req.body<>body or old_req.action<>cmd then raise exception '요청번호가 중복되었습니다.';end if;
    return old_req.result||'{"alreadySaved":true}'::jsonb;
  end if;
  if cmd='submit' then output:=work_pick_private.submit(actor_id,rid,order_key,body);
  elsif cmd='print' then perform work_pick_private.ask_print(body->>'unit');
  else
    if not editor and exists(select 1 from work_pick_private.picks where batch=(body->>'batch')::uuid and actor<>actor_id)
      then raise exception '다른 작업자의 투입 변경은 사무실에서 진행해주세요.';end if;
    perform work_pick_private.change_batch(cmd,body);
  end if;
  output:=output||jsonb_build_object('ok',true,'requestId',rid);
  insert into work_pick_private.requests values(rid,actor_id,cmd,body,output,now());
  insert into public.change_logs(entity,action,entity_id,summary,payload) values('PDA 작업지시',cmd,coalesce(order_key,rid::text),
    coalesce(nullif(body->>'name',''),order_key,'개봉 잔량'),jsonb_build_object('requestId',rid,'userId',actor_id,'result',output));
  return output;
end;
$$;
create function public.dbmt_work_pick(p_token text,p_action text,p_data jsonb default '{}')
returns jsonb language sql security invoker set search_path='' as $$
  select work_pick_private.api(p_token,p_action,p_data)
$$;
revoke all on all functions in schema work_pick_private from public,anon,authenticated;
revoke all on function public.dbmt_work_pick(text,text,jsonb),public.dbmt_work_pick_print(text,text,uuid) from public;
grant usage on schema work_pick_private to anon,authenticated;
grant execute on function work_pick_private.api(text,text,jsonb),work_pick_private.print_queue(text,text,uuid),
  public.dbmt_work_pick(text,text,jsonb),public.dbmt_work_pick_print(text,text,uuid) to anon,authenticated;
notify pgrst,'reload schema';
