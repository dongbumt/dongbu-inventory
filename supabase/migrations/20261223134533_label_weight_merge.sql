-- A repack consumes the same kind of live packages as a weight split.
-- Each original gets one retirement edge (unique parent_label_id). The first
-- edge owns the new label and the only adjustment. All edges name the same
-- merge request so history can follow every ancestor, including split leaves.

-- An initial receipt uses ''. After a transfer use its arrival day, including
-- when this label was derived from a previously transferred label.
create function pda_private.repack_arrival(p_label text,p_source text,p_site text)
returns text language sql stable security invoker set search_path='' as $fn$
  with recursive lineage(id) as (
    select p_label
    union
    select s.parent_label_id from lineage a
      join pda_private.weight_split_labels l on l.label_id=a.id
      join pda_private.weight_splits s on s.id=l.split_id
  )
  select coalesce((select t.date::text
    from lineage l join public.pda_package_events e on e.label_id=l.id
      join public.transactions t on t.id=e.transaction_id and t.deleted_at is null
    where e.action='transfer' and t.type='재고이동' and t.to_location=p_site
      and t.raw->>'stockRowId'=p_source
    order by e.created_at desc,e.id desc limit 1),'');
$fn$;

-- Keep the deployed split, PDA reservation and reprint guards intact.
do $patch$
declare d text; anchor text;
begin
  select pg_get_functiondef('pda_private.resolve(text)'::regprocedure) into d;
  anchor:=$a$raise exception '중량분할 완료된 원본 바코드입니다. 분할된 새 라벨을 사용해주세요.';$a$;
  if strpos(d,anchor)=0 then raise exception 'Unexpected PDA label resolver'; end if;
  execute replace(d,anchor,$b$if exists(select 1 from public.pda_packages u join pda_private.weight_splits s
        on s.parent_label_id=u.label_id where u.code=v_code and s.request->>'operation'='merge') then
      raise exception '중량합치기 완료된 원본 바코드입니다. 합친 새 라벨을 사용해주세요.';
    end if;
    $b$||anchor);
  select pg_get_functiondef('label_print_private.protect_outer_print_log()'::regprocedure) into d;
  anchor:=$a$raise exception '중량분할 완료된 원본 라벨은 변경·재출력할 수 없습니다. 중량분할 이력에서 재고 라벨을 인쇄해주세요.';$a$;
  if strpos(d,anchor)=0 then raise exception 'Unexpected outer label guard'; end if;
  execute replace(d,anchor,$b$if exists(select 1 from pda_private.weight_splits s where s.parent_label_id=old.id
        and s.request->>'operation'='merge') then
        raise exception '중량합치기 완료된 원본은 변경·재출력할 수 없습니다. 합치기 이력에서 새 라벨을 확인해주세요.';
      end if;
      $b$||anchor);
  select pg_get_functiondef('public.dbmt_label_weight_split(text,text,uuid,text,integer,text,jsonb)'::regprocedure) into d;
  anchor:=$a$'_labelWeightSplitId',p_request_id,$a$;
  if strpos(d,anchor)=0 then raise exception 'Unexpected weight split posting'; end if;
  execute replace(d,anchor,anchor||$b$
    'stockArrivalDate',pda_private.repack_arrival(parent,d->>'stockRowId',p_location),
    '_labelWeightChildIds',(select jsonb_agg(v->>'id') from jsonb_array_elements(logs) v),
    '_serverAudit',jsonb_build_object('savedAt',clock_timestamp(),'userId',actor),$b$);
  select pg_get_functiondef('public.dbmt_label_weight_history(text,text,uuid)'::regprocedure) into d;
  anchor:='where p_request_id is null or s.id=p_request_id';
  if strpos(d,anchor)=0 then raise exception 'Unexpected weight split history'; end if;
  execute replace(d,anchor,$b$where s.request->>'operation' is distinct from 'merge' and (p_request_id is null or s.id=p_request_id)$b$);
end;
$patch$;

-- Compare the physical source as well as the printed identity. The box weight,
-- print sequence, and choices made while printing are not product properties.
create function pda_private.merge_candidate(p_code text,p_site text,p_batch boolean default false)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare d jsonb; snap jsonb; arrival text; attrs jsonb; printed jsonb;
begin
  if p_batch then
    -- At save, resolve every package, but reconcile the entire production's
    -- unregistered cartons only once after all stock identities match.
    d:=pda_private.resolve(p_code);
    select l.log into printed from pda_private.weight_split_labels l where l.label_id=d->>'labelId';
    if printed is null then
      select l.data into printed from label_print_private.outer_print_logs l where l.id=d->>'labelId';
    end if;
    d:=d||jsonb_build_object('log',printed);
  else
    begin
      d:=pda_private.weight_split_stock(p_code,p_site);
    exception when raise_exception then
      raise exception '%',replace(sqlerrm,'분할할 수 없습니다','합칠 수 없습니다');
    end;
  end if;
  snap:=d->'_snapshot';
  if d->>'state' is distinct from 'in_stock' or d->>'location' is distinct from p_site
    or d->>'productionPending' is distinct from 'false'
    or nullif(d->>'stockRowId','') is null or nullif(d->>'_productionId','') is null
    or nullif(d->>'_originalStockRowId','') is null or d#>>'{log,id}' is distinct from d->>'labelId'
    or coalesce(d#>>'{log,status}','active')<>'active' or d#>>'{log,packageKind}'='inner'
    or coalesce((d->>'weight')::numeric,0)<=0 or nullif(snap->>'product','') is null
    or nullif(d->>'lot','') is null or d->>'lot' is distinct from snap->>'lot'
    or public.dbmt_safe_date(d->>'mfgdate') is null or public.dbmt_safe_date(d->>'expdate') is null
    or (d->>'weight')::numeric<>round((d->>'weight')::numeric,2)
  then raise exception '정상 생산완료된 외포장 라벨의 이력번호·표시사항·중량을 확인해주세요.';end if;
  arrival:=pda_private.repack_arrival(d->>'labelId',d->>'stockRowId',p_site);
  if arrival>to_char(now() at time zone 'Asia/Seoul','YYYY-MM-DD') then
    raise exception '미래 일자에 이동한 재고는 합칠 수 없습니다.';
  end if;
  attrs:=jsonb_build_array(d->>'_productionId',d->>'_originalStockRowId',d->>'stockRowId',p_site,arrival,
    snap-array['weight','inputWeight','inputBoxCount','sourceStock','sourceInputs','productSelectionVersion',
      'useSpecSelectionVersion','outputLots','defaultOutputLot','outputLotSelectionVersion'],
    d#>>'{log,sizeKey}');
  return d||jsonb_build_object('mergeKey',md5(attrs::text),'stockArrivalDate',arrival,
    'useSpec',coalesce(snap->>'useSpec',''),'grade',snap->>'grade','printCode',pda_private.print_code(d->>'code'));
end;
$fn$;

create function public.dbmt_label_merge_search(
  p_pin text,p_token text,p_query text,p_location text default '가공장',p_product text default '',p_offset integer default 0
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare q text:=btrim(coalesce(p_query,'')); found_rows jsonb:='[]'; m jsonb; v_code text; full_scan boolean;
begin
  perform pda_private.weight_split_auth(p_pin,p_token);
  if p_offset is null or p_offset not between 0 and 100000 or length(coalesce(p_product,''))>100
    or length(q)>100 or p_location is null or not(pda_private.locations() ? p_location) then
    raise exception '조회 지점과 검색조건을 확인해주세요.';end if;
  if q='' then return jsonb_build_object('ok',true,'locations',pda_private.locations(),'rows','[]'::jsonb,'count',0); end if;
  full_scan:=q ~ '^(98[0-9]{20}|DB[0-9]{10}-[0-9A-Z]{1,6}|\]C[01].+)$';
  if full_scan then
    v_code:=pda_private.decode_code(q);
  elsif q !~ '^[0-9]{6,21}$' then
    raise exception '바코드 끝 6자리 이상 또는 전체 제품 바코드를 입력해주세요.';
  end if;
  for v_code in
    select codes.code from (
      select v_code as code where full_scan
      union all
      select l.code from label_print_private.outer_print_logs l
        where not full_scan and l.data->>'status' is distinct from 'void'
          and l.code ~ '^DB[0-9]{10}-[0-9A-Z]{1,6}$' and right(pda_private.print_code(l.code),length(q))=q
      union all
      select l.code from pda_private.weight_split_labels l
        where not full_scan and right(l.print_code,length(q))=q
    ) codes order by codes.code desc
  loop
    begin
      m:=pda_private.merge_candidate(v_code,p_location);
      if coalesce(p_product,'')='' or strpos(lower(m->>'product'),lower(p_product))>0 then
        found_rows:=found_rows||jsonb_build_array(m-array['_source','_snapshot','log']);
      end if;
    exception when raise_exception then
      if full_scan then raise; end if;
    end;
  end loop;
  return jsonb_build_object('ok',true,'locations',pda_private.locations(),'count',jsonb_array_length(found_rows),
    'rows',coalesce((select jsonb_agg(e order by n) from jsonb_array_elements(found_rows) with ordinality a(e,n)
      where n>p_offset and n<=p_offset+50),'[]'::jsonb));
end;
$fn$;

create function public.dbmt_label_weight_merge(
  p_pin text,p_token text,p_request_id uuid,p_location text,p_items jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  actor uuid:=pda_private.weight_split_auth(p_pin,p_token,true);
  mode text:=case when actor is null then 'label_pin' else 'personal_session' end;
  req jsonb; previous pda_private.weight_splits%rowtype; item jsonb; d jsonb; first_item jsonb;
  parents text[]:='{}'; snapshots jsonb:='{}'; inputs jsonb:='[]'; total numeric:=0; n integer;
  link_id uuid; root_id text; new_id text; new_code text; digits text;
  src text; reconcile_code text; qty_before numeric; boxes_before numeric; arrival_kg numeric; arrival_boxes numeric;
  cost numeric; tx text; posting jsonb; stamp timestamptz;
  today date:=(now() at time zone 'Asia/Seoul')::date; new_log jsonb; response jsonb;
begin
  if p_request_id is null or jsonb_typeof(p_items) is distinct from 'array'
      or p_location is null or not(pda_private.locations() ? p_location) then
    raise exception '합칠 라벨과 재고 지점을 확인해주세요.'; end if;
  n:=jsonb_array_length(p_items);
  if n not between 2 and 50 or octet_length(p_items::text)>30000 then
    raise exception '한 번에 2~50장의 라벨을 선택해주세요.'; end if;
  req:=jsonb_build_object('operation','merge','location',p_location,'items',p_items);
  perform pg_advisory_xact_lock(36100910);
  select * into previous from pda_private.weight_splits s where s.id=p_request_id;
  if found then
    if previous.request is distinct from req or previous.user_id is distinct from actor or previous.auth_mode<>mode then
      raise exception '같은 요청번호로 다른 합치기를 저장할 수 없습니다.';
    end if;
    return previous.result||jsonb_build_object('alreadySaved',true);
  end if;

  -- Validate the entire selection before registering any previously unscanned
  -- labels. Each candidate is resolved again under the same lock as PDA writes.
  for item in select value from jsonb_array_elements(p_items) loop
    if coalesce(length(item->>'code'),0) not between 1 and 100 or coalesce(item->>'revision','')!~'^[0-9]+$'
        or jsonb_typeof(item->'weight') is distinct from 'number'
        or coalesce(length(item->>'mergeKey'),0)<>32 then raise exception '선택한 라벨을 다시 조회해주세요.'; end if;
    d:=pda_private.merge_candidate(item->>'code',p_location,true);
    if d->>'labelId'=any(parents) then raise exception '동일한 라벨을 여러 번 합칠 수 없습니다.'; end if;
    if d->>'revision' is distinct from item->>'revision' or d->'weight' is distinct from item->'weight'
      or d->>'mergeKey' is distinct from item->>'mergeKey' then
      raise exception '선택 이후 재고가 변경되었습니다. 라벨을 다시 조회해주세요.'; end if;
    if first_item is null then
      first_item:=d;
    elsif d->>'mergeKey' is distinct from first_item->>'mergeKey' then
      raise exception '생산일보·재고 원본·입고일·제품 표시사항이 같은 라벨만 합칠 수 있습니다.';
    end if;
    if reconcile_code is null or d->>'registered'='false' then reconcile_code:=d->>'code'; end if;
    snapshots:=snapshots||jsonb_build_object(d->>'labelId',d->'_snapshot');
    parents:=array_append(parents,d->>'labelId');
    inputs:=inputs||jsonb_build_array(jsonb_build_object('labelId',d->>'labelId','code',d->>'code',
      'printCode',d->>'printCode','weight',(d->>'weight')::numeric));
    total:=total+(d->>'weight')::numeric;
  end loop;
  -- Choosing an unregistered original whenever present also checks the
  -- total weight of all such originals against the current stock balance.
  begin
    perform pda_private.weight_split_stock(reconcile_code,p_location);
  exception when raise_exception then
    raise exception '%',replace(sqlerrm,'분할할 수 없습니다','합칠 수 없습니다');
  end;
  src:=first_item->>'stockRowId';
  qty_before:=pda_private.balance(src,p_location);
  boxes_before:=pda_private.product_transfer_box_balance(src,p_location);
  select kg,boxes into arrival_kg,arrival_boxes from pda_private.erp_transfer_arrival_limits(
    src,p_location,today,first_item->>'stockArrivalDate');
  if total>100000 or total<=0 or qty_before is null or qty_before<total or boxes_before is null or boxes_before<n
      or arrival_kg is null or arrival_kg<total or arrival_boxes<n then
    raise exception '합칠 중량 또는 현재고 박스 수가 일치하지 않습니다. 재고내역을 확인해주세요.';
  end if;
  stamp:=clock_timestamp();
  new_id:='lwm_'||replace(extensions.gen_random_uuid()::text,'-','');
  loop
    digits:=upper(substr(encode(extensions.gen_random_bytes(4),'hex'),1,6));
    if left(digits,1)='0' then continue; end if;
    new_code:='DB'||to_char(stamp at time zone 'Asia/Seoul','YYMMDDHH24MI')||'-'||digits;
    exit when not exists(select from public.pda_packages p where p.code=new_code)
      and not exists(select from label_print_private.outer_print_logs l where l.code=new_code)
      and not exists(select from label_print_private.inner_print_logs l where l.code=new_code);
  end loop;
  for item in select value from jsonb_array_elements(inputs) loop
    insert into public.pda_packages(label_id,code,production_id,original_stock_row_id,source_stock_row_id,label_snapshot,weight,state,location)
      values(item->>'labelId',item->>'code',first_item->>'_productionId',first_item->>'_originalStockRowId',src,
        snapshots->(item->>'labelId'),(item->>'weight')::numeric,'in_stock',p_location) on conflict(label_id) do nothing;
    select s.root_label_id into root_id from pda_private.weight_split_labels l
      join pda_private.weight_splits s on s.id=l.split_id where l.label_id=item->>'labelId';
    link_id:=case when item->>'labelId'=parents[1] then p_request_id else extensions.gen_random_uuid() end;
    insert into pda_private.weight_splits(id,parent_label_id,root_label_id,user_id,auth_mode,request,result,created_at)
      values(link_id,item->>'labelId',coalesce(root_id,item->>'labelId'),actor,mode,
        case when link_id=p_request_id then req else jsonb_build_object('operation','merge','owner',p_request_id) end,
        jsonb_build_object('requestId',p_request_id,'mergedLabelId',new_id,'mergedCode',new_code),stamp);
    update public.pda_packages set state='split',revision=revision+1,updated_at=stamp
      where label_id=item->>'labelId' and code=item->>'code' and state='in_stock' and location=p_location
        and weight=(item->>'weight')::numeric and source_stock_row_id=src;
    if not found then raise exception '다른 작업자가 처리한 재고입니다. 다시 조회해주세요.'; end if;
  end loop;

  new_log:=((first_item->'log')-array['splitParentId','splitRootId','mergeParentIds','lastReprintedAt'])||jsonb_build_object(
    'id',new_id,'code',new_code,'labelWeight',total,'weightOmitted',false,'status','active','copyNo',1,
    'batchId',p_request_id,'printedAt',stamp,'reprintCount',0,'mergeParentIds',parents,
    'workOrderSnapshot',(first_item->'_snapshot')||jsonb_build_object('weight',total));
  insert into public.pda_packages(label_id,code,production_id,original_stock_row_id,source_stock_row_id,label_snapshot,weight,state,location)
    values(new_id,new_code,first_item->>'_productionId',first_item->>'_originalStockRowId',src,
      new_log->'workOrderSnapshot',total,'in_stock',p_location);
  insert into pda_private.weight_split_labels(label_id,split_id,code,print_code,log)
    values(new_id,p_request_id,new_code,pda_private.print_code(new_code),new_log);

  cost:=coalesce((first_item#>>'{_source,stockUnitPrice}')::numeric,(first_item#>>'{_source,price}')::numeric,0);
  tx:='tx_label_split_'||replace(p_request_id::text,'-','');
  posting:=(first_item->'_snapshot')||jsonb_build_object(
    'id',tx,'date',today,'type','재고조정','product',first_item->>'product','lot',first_item->>'lot',
    'origin',first_item->>'origin','packunit',first_item->>'packunit','proddate',first_item->>'mfgdate','storage',first_item->>'storage',
    'weight',0,'boxCount',1-n,'price',cost,'amount',0,'stockUnitPrice',cost,'stockProddate',first_item->>'mfgdate',
    'stockRowId',src,'stockLocation',p_location,'stockArrivalDate',first_item->>'stockArrivalDate',
    'note',format('라벨 중량합치기 · %s박스 → 1박스',n),'_labelWeightSplitId',p_request_id,'_labelWeightMergeId',p_request_id,
    '_labelWeightMergedLabelId',new_id,'_serverAudit',jsonb_build_object('authMode',mode,'userId',actor,'savedAt',stamp),
    'productionCost',cost,'productionCostAmount',0,'_productionCostStatus','final','_productionCostProductionId',first_item->>'_productionId',
    '_productionCostSourceId',first_item->>'_originalStockRowId','_pdaProvisional',false,'_isUser',false);
  insert into pda_private.weight_split_context values(txid_current(),p_request_id);
  insert into public.transactions(id,date,type,product,origin,packunit,storage,lot,proddate,weight,price,amount,note,stock_unit_price,stock_proddate,stock_location,raw)
    values(tx,today,'재고조정',posting->>'product',posting->>'origin',posting->>'packunit',posting->>'storage',posting->>'lot',
      public.dbmt_safe_date(posting->>'proddate'),0,cost,0,posting->>'note',cost,public.dbmt_safe_date(posting->>'proddate'),p_location,posting);
  delete from pda_private.weight_split_context where transaction_id=txid_current();
  if pda_private.balance(src,p_location) is distinct from qty_before
    or pda_private.product_transfer_box_balance(src,p_location) is distinct from boxes_before+1-n
    or pda_private.resolve(new_code)->>'labelId' is distinct from new_id then
    raise exception '재고 중량·박스 수 또는 신규 바코드를 확인할 수 없어 합치기를 취소했습니다.'; end if;
  response:=jsonb_build_object('ok',true,'requestId',p_request_id,'product',posting->>'product','lot',posting->>'lot',
    'weight',total,'location',p_location,'inputs',inputs,'labels',jsonb_build_array(new_log),
    'mergedCode',new_code,'mergedLabelId',new_id,'transaction',posting,'savedAt',stamp);
  update pda_private.weight_splits set result=response where id=p_request_id;
  insert into public.change_logs(entity,action,entity_id,summary,payload) values('라벨 중량합치기','합치기',new_id,
    format('%s %s / 이력번호 %s / %s KG · %s박스 → 1박스 / %s',today,posting->>'product',posting->>'lot',total,n,p_location),
    jsonb_build_object('userId',actor,'authMode',mode,'productionId',first_item->>'_productionId','stockRowId',src,
      'requestId',p_request_id,'inputs',inputs,'mergedCode',new_code,'transactionId',tx));
  return response;
end;
$fn$;

create function public.dbmt_label_merge_history(p_pin text,p_token text,p_request_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $fn$
begin
  perform pda_private.weight_split_auth(p_pin,p_token);
  return jsonb_build_object('ok',true,'rows',coalesce((select jsonb_agg(r order by r.created_at desc) from (
    select s.id,s.created_at,s.result-'labels'-'transaction' as result,
      case when p.state='in_stock' and not exists(select 1 from work_pick_private.picks k where k.unit='p:'||l.label_id)
        then jsonb_build_array(l.log) else '[]'::jsonb end as labels
    from pda_private.weight_splits s join pda_private.weight_split_labels l on l.split_id=s.id
      join public.pda_packages p on p.label_id=l.label_id
    where s.request->>'operation'='merge' and (p_request_id is null or s.id=p_request_id)
    order by s.created_at desc limit 30) r),'[]'::jsonb));
end;
$fn$;

revoke all on function pda_private.repack_arrival(text,text,text),pda_private.merge_candidate(text,text,boolean)
  from public,anon,authenticated;
revoke all on function public.dbmt_label_merge_search(text,text,text,text,text,integer),
  public.dbmt_label_weight_merge(text,text,uuid,text,jsonb),public.dbmt_label_merge_history(text,text,uuid) from public;
grant execute on function public.dbmt_label_merge_search(text,text,text,text,text,integer),
  public.dbmt_label_weight_merge(text,text,uuid,text,jsonb),public.dbmt_label_merge_history(text,text,uuid) to anon,authenticated;
notify pgrst,'reload schema';
