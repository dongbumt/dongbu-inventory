-- A split is a quantity operation. A product correction is a separate,
-- confirmed edit of an entire unused output. Preserve printed snapshots,
-- stock IDs, sales, receipt IDs, work orders, costs and the original inputs.
alter table public.label_stock_assignments
  add column product_revision integer not null default 0 check(product_revision>=0),
  add column product_meta jsonb;

-- Reuse the split dialog's authoritative dependency and label checks. A
-- single label can be renamed, even though it cannot be split any further.
do $patch$
declare d text; a text; b text; split_only text;
begin
  d:=replace(pg_get_functiondef('label_stock_private.snapshot(text,text)'::regprocedure),E'\r\n',E'\n');
  a:=$s$v_total numeric;$s$;
  if strpos(d,a)=0 then raise exception 'Unexpected label snapshot declaration';end if;
  d:=replace(d,a,a||' v_product_reason text; v_bound boolean;');
  split_only:=$s$  if v_reason is null and v_count<2 then v_reason:='라벨이 2장 이상인 생산품만 분할할 수 있습니다.'; end if;
  if v_reason is null and jsonb_array_length(v_production.raw->'inputs')+jsonb_array_length(v_production.raw->'outputs')>=500 then
    v_reason:='생산일보의 투입·생산 항목은 합계 500건까지만 등록할 수 있습니다.';
  end if;$s$;
  if strpos(d,split_only)=0 then raise exception 'Unexpected split-only checks';end if;
  d:=replace(d,split_only,'');
  a:=$s$  select encode(extensions.digest(jsonb_build_object('entry',v_production.raw$s$;
  b:=$s$  select exists(select 1 from public.label_stock_assignments
    where production_id=p_production_id and stock_row_id=p_stock_row_id) into v_bound;
  v_product_reason:=v_reason;
  if exists(select 1 from jsonb_array_elements(v_labels) l where l->>'selectable' is distinct from 'true') then
    v_product_reason:=case when exists(select 1 from jsonb_array_elements(v_labels) l where l->>'selectable'='true')
      then '사용 이력이 있는 라벨이 섞여 있습니다. [라벨 분할]에서 미사용 라벨만 먼저 분리해주세요.'
      else '이미 출고·이동·반품·중량분할 등으로 처리된 라벨입니다. 이 행에 품목을 변경할 수 있는 미사용 라벨이 없습니다.' end;
  end if;
$s$||replace(split_only,'v_count<2','jsonb_array_length(v_labels)<2')||E'\n'||a;
  if strpos(d,a)=0 then raise exception 'Unexpected label snapshot digest';end if;
  d:=replace(d,a,b);
  a:=$s$'canSplit',v_reason is null,$s$;
  b:=a||$s$'isAssigned',v_bound,'productChangeReason',coalesce(v_product_reason,''),$s$;
  if strpos(d,a)=0 then raise exception 'Unexpected split response';end if;
  execute replace(d,a,b);
end;
$patch$;

create function label_stock_private.change_products(p_token text, p_entry jsonb, p_replace_id text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  pid text:=p_entry->>'id'; changes jsonb:=p_entry->'_labelProductChanges';
  prior jsonb; edited jsonb; old_row jsonb; proposed jsonb; final_row jsonb; rows_after jsonb:='[]';
  proof jsonb; stock_id text; state jsonb; catalog jsonb; item jsonb; meta jsonb;
  posting public.transactions%rowtype; posting_raw jsonb;
  updated_count integer; label_count integer; change_count integer:=0;
  audit jsonb:='[]'; stamp timestamptz:=clock_timestamp();
  identity_fields constant text[]:=array['product','productId','productCode','labelProductId','note',
    'brand','taxType','factoryNo','nationalPartName','nationalPartCode','welstorySpecId'];
  previous_spec constant text[]:=array['welstorySpecId','_welstorySpecIdBeforeEdit','samsung',
    'samsungVendorId','samsungVendorName','samsungProductRowId','samsungProductId','samsungProductName','samsungSpec'];
begin
  if actor is null or public.dbmt_erp_has_permission(p_token,'production','view') is not true
    or public.dbmt_erp_has_permission(p_token,'production','update') is not true then
    raise exception using errcode='42501',message='생산일보 조회·수정 권한이 필요합니다.';
  end if;
  if pid is null or pid is distinct from p_replace_id or jsonb_typeof(changes) is distinct from 'array'
    or jsonb_typeof(p_entry->'outputs') is distinct from 'array' then
    raise exception '품목을 변경할 생산일보를 다시 선택해주세요.';
  end if;
  if jsonb_array_length(changes) not between 1 and 500 or exists(
    select 1 from jsonb_array_elements(changes) c where jsonb_typeof(c)<>'object'
      or coalesce(c->>'stockRowId','')='' or coalesce(c->>'toProductId','')=''
      or coalesce(c->>'version','')='' or not (c ?& array['fromProduct','toProduct','fromProductId'])
      or c-array['stockRowId','fromProduct','fromProductId','toProduct','toProductId','version']<>'{}'::jsonb)
    or exists(select 1 from jsonb_array_elements(changes) c group by c->>'stockRowId' having count(*)>1) then
    raise exception '중복 없이 변경할 생산품과 최신 라벨 정보를 확인해주세요.';
  end if;
  perform pg_advisory_xact_lock(36100910);
  perform pg_advisory_xact_lock(40100914);
  select raw into prior from public.production_entries where id=pid and deleted_at is null for update;
  if prior is null or not exists(select 1 from public.label_production_completions where production_id=pid) then
    raise exception '라벨 생산완료 내역을 다시 확인해주세요.';
  end if;
  if p_entry-array['outputs','_labelProductChanges'] is distinct from prior-'outputs'
      or jsonb_array_length(p_entry->'outputs')<>jsonb_array_length(prior->'outputs') then
    raise exception '분할 품목과 다른 생산 내역은 함께 변경할 수 없습니다. 최신 생산일보를 다시 확인해주세요.';
  end if;
  select payload into catalog from public.app_data where key='labelProducts' for share;

  for old_row,proposed in
    select o,p from jsonb_array_elements(prior->'outputs') with ordinality a(o,i)
    join jsonb_array_elements(p_entry->'outputs') with ordinality b(p,i) using(i) order by i
  loop
    stock_id:=old_row->>'stockRowId';
    select c into proof from jsonb_array_elements(changes) c where c->>'stockRowId'=stock_id;
    if proof is null then
      if old_row is distinct from proposed then raise exception '확인한 품목과 해당 비고만 변경할 수 있습니다.';end if;
      rows_after:=rows_after||jsonb_build_array(old_row);
      continue;
    end if;
    if old_row-identity_fields is distinct from proposed-identity_fields then
      raise exception '품목 변경 시 이력번호·원산지·규격·중량·박스수·단가·재고번호는 함께 변경할 수 없습니다.';
    end if;
    if proof->>'fromProduct' is distinct from old_row->>'product'
      or proof->>'fromProductId' is distinct from coalesce(old_row->>'productId','')
      or proof->>'toProduct' is distinct from proposed->>'product'
      or proof->>'toProductId' is distinct from proposed->>'productId'
      or proof->>'toProductId' is distinct from proposed->>'labelProductId'
      or proof->>'toProductId'=proof->>'fromProductId' then
      raise exception '품목 변경 확인 정보가 일치하지 않습니다. 생산일보를 다시 조회해주세요.';
    end if;
    select count(*),jsonb_agg(m)->0 into updated_count,item from jsonb_array_elements(catalog) m
      where m->>'id'=proof->>'toProductId';
    if updated_count<>1 or item->>'name' is distinct from proof->>'toProduct'
      or coalesce(btrim(item->>'name'),'')='' or item->>'kind' is distinct from '제품'
      or coalesce(item->>'isActive','true')<>'true'
      or coalesce(item->>'productCode','') is distinct from proposed->>'productCode' then
      raise exception '품목관리에서 사용 중인 제품을 다시 선택해주세요.';
    end if;
    if coalesce(jsonb_typeof(proposed->'note'),'string')<>'string' then
      raise exception '생산품 비고를 확인해주세요.';
    end if;
    state:=label_stock_private.snapshot(pid,stock_id);
    if proof->>'version' is distinct from state->>'version' then
      raise exception '조회 후 생산일보 또는 라벨이 변경되었습니다. 최신 자료로 다시 조회해주세요.';
    end if;
    if state->>'isAssigned' is distinct from 'true' then raise exception '분할한 생산품을 다시 확인해주세요.';end if;
    if state->>'productChangeReason' is distinct from '' then
      raise exception '%',coalesce(state->>'productChangeReason','라벨 연결을 확인해주세요.');
    end if;
    label_count:=jsonb_array_length(state->'labels');
    if label_count<1 or exists(select 1 from jsonb_array_elements(state->'labels') l
      where l->>'selectable' is distinct from 'true' or not exists(
        select 1 from public.label_stock_assignments a where a.production_id=pid and a.stock_row_id=stock_id
          and a.label_id=l->>'id' and a.row_identity=label_stock_private.identity(old_row))) then
      raise exception '분할 생산품에 연결된 미사용 라벨을 모두 확인할 수 없습니다.';
    end if;

    -- All labels belong to this one receipt, including receipt-only PDA
    -- confirmations. No stock postings are inserted, deleted or reallocated.
    select * into strict posting from public.transactions t where t.type='생산입고' and t.deleted_at is null
      and coalesce(t.prod_id,t.raw->>'_prodId')=pid and t.raw->>'stockRowId'=stock_id for update;
    if posting.product is distinct from old_row->>'product' or posting.price is distinct from (old_row->>'price')::numeric
      or posting.weight is distinct from (old_row->>'qty')::numeric
      or public.dbmt_safe_numeric(posting.raw->>'boxCount')<>label_count
      or pda_private.balance(stock_id,coalesce(nullif(posting.stock_location,''),'가공장')) is distinct from posting.weight
      or pda_private.product_transfer_box_balance(stock_id,coalesce(nullif(posting.stock_location,''),'가공장')) is distinct from label_count
      or exists(select 1 from public.pda_packages x where (x.source_stock_row_id=stock_id or x.original_stock_row_id=stock_id)
        and (x.production_id is distinct from pid or x.state is distinct from 'in_stock'
          or x.source_stock_row_id is distinct from stock_id or x.original_stock_row_id is distinct from stock_id)) then
      raise exception '생산입고 원본과 미사용 재고의 품목·중량·박스수가 일치하지 않습니다.';
    end if;

    -- Reload all catalog-derived attributes from the single selected ID.
    -- Never infer the target from a name shared by several SKUs.
    meta:=jsonb_build_object('product',item->>'name','productId',item->>'id',
      'labelProductId',item->>'id','productCode',coalesce(item->>'productCode',''),
      'brand',coalesce(item->>'brand',''),'factoryNo',coalesce(item->>'factoryNo',''),
      'nationalPartCode',coalesce(item->>'nationalPartCode',''),'nationalPartName',coalesce(item->>'nationalPartName',''),
      'taxType',case when item->>'taxType'='과세' then '과세' else '면세' end);
    final_row:=(old_row-previous_spec)||meta||jsonb_build_object('note',coalesce(proposed->>'note',''));
    rows_after:=rows_after||jsonb_build_array(final_row);
    posting_raw:=(posting.raw-previous_spec)||meta;
    if old_row->>'note' is distinct from final_row->>'note' or posting.raw->>'_stockNoteEdited' is distinct from 'true' then
      posting_raw:=(posting_raw-array['_stockNoteEdited','_stockNoteBeforeEdit'])||jsonb_build_object('stockNote',final_row->>'note');
    end if;

    update public.label_stock_assignments set row_identity=label_stock_private.identity(final_row),
      product_revision=product_revision+1,product_meta=jsonb_build_object(
        'itemno',item->'itemno','meattype',item->'meattype','ingredientDetails',item->'ingredientDetails'),
      updated_at=stamp where production_id=pid and stock_row_id=stock_id;
    get diagnostics updated_count=row_count;
    if updated_count<>label_count then raise exception '라벨 연결이 변경되었습니다. 다시 조회해주세요.';end if;
    update public.transactions set product=final_row->>'product',raw=posting_raw,updated_at=stamp where id=posting.id;
    update public.pda_packages set revision=revision+1,updated_at=stamp
      where production_id=pid and original_stock_row_id=stock_id;
    change_count:=change_count+1;
    audit:=audit||jsonb_build_array((proof-'version')||jsonb_build_object('fromCode',old_row->'productCode',
      'toCode',final_row->'productCode','fromNote',old_row->'note','toNote',final_row->'note',
      'labelIds',(select jsonb_agg(e->'id') from jsonb_array_elements(state->'labels') e),
      'weight',posting.weight,'boxCount',label_count));
  end loop;
  if change_count<>jsonb_array_length(changes) then raise exception '변경할 생산품 재고행을 다시 선택해주세요.';end if;
  edited:=prior||jsonb_build_object('outputs',rows_after);
  perform public.dbmt_validate_production_stock_rows(edited,pid);
  -- Limit the existing PDA production guard exemption to this one exact
  -- journal update. No movement is permitted under this context.
  insert into label_stock_private.pda_split_context values(txid_current(),pid,'','','[]',edited);
  update public.production_entries set raw=edited,product=edited#>>'{outputs,0,product}',updated_at=stamp where id=pid;
  delete from label_stock_private.pda_split_context where transaction_xid=txid_current();
  insert into public.change_logs(entity,action,entity_id,summary,payload)
    values('생산일보','라벨 품목 변경',pid,format('미사용 라벨 생산품 %s건 변경',change_count),
      jsonb_build_object('userId',actor,'changes',audit,'savedAt',stamp));
  return jsonb_build_object('ok',true,'entry',edited,'transactionRows',coalesce((
    select jsonb_agg(t.raw order by t.id) from public.transactions t where t.deleted_at is null
      and coalesce(t.prod_id,t.raw->>'_prodId')=pid),'[]'::jsonb));
end;
$$;
revoke all on function label_stock_private.change_products(text,jsonb,text) from public,anon,authenticated;

-- Keep the existing checked save's inventory revision and table locks. Other
-- saves, including ordinary unsplit labels and LOT corrections, are unchanged.
do $patch$
declare d text; a text; b text;
begin
  d:=replace(pg_get_functiondef('public.dbmt_erp_save_production(text,jsonb,jsonb,text)'::regprocedure),E'\r\n',E'\n');
  a:=$s$  perform pg_advisory_xact_lock(36100910);$s$;
  b:=a||$s$
  if p_entry ? '_labelProductChanges' then
    return label_stock_private.change_products(p_token,p_entry,p_replace_id);
  end if;$s$;
  if strpos(d,a)=0 then raise exception 'Unexpected production writer';end if;
  execute replace(d,a,b);
end;
$patch$;

-- Original print logs and package snapshots are immutable. The approved
-- assignment supplies the current SKU for PDA movements and NEW repack labels.
create function label_stock_private.current_product_snapshot(printed jsonb,output_row jsonb,meta jsonb)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select printed || jsonb_build_object(
    'product',output_row->>'product','productId',coalesce(output_row->>'productId',''),
    'lot',coalesce(output_row->>'lot',printed->>'lot'),
    'productCode',coalesce(output_row->>'productCode',''),'labelProductId',coalesce(output_row->>'labelProductId',''),
    'brand',coalesce(output_row->>'brand',''),'factoryNo',coalesce(output_row->>'factoryNo',''),
    'taxType',coalesce(output_row->>'taxType',''),'nationalPartCode',coalesce(output_row->>'nationalPartCode',''),
    'nationalPartName',coalesce(output_row->>'nationalPartName',''),
    'itemno',coalesce(meta->>'itemno',''),
    'ingredients',case when btrim(coalesce(meta->>'meattype',''))<>'' then
        btrim(meta->>'meattype')||' 100%'||
        case when btrim(coalesce(meta->>'ingredientDetails',''))<>'' then
          ' ('||btrim(meta->>'ingredientDetails')||')' else '' end
      else '' end);
$$;

-- Keep the issued snapshot even when the first scan is AFTER a correction.
-- Repack children have their own newly issued snapshot and no original assignment.
create function label_stock_private.issued_package_snapshot(d jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce((select a.label_snapshot->'workOrderSnapshot'
    from public.label_stock_assignments a
    where a.production_id=d->>'_productionId' and a.label_id=d->>'labelId'
      and a.product_revision>0),d->'_snapshot');
$$;
revoke all on function label_stock_private.current_product_snapshot(jsonb,jsonb,jsonb),
  label_stock_private.issued_package_snapshot(jsonb) from public,anon,authenticated;

do $scan$
declare d text; a text; b text; patch record;
begin
  d:=replace(pg_get_functiondef('pda_private.resolve_completed(text)'::regprocedure),E'\r\n',E'\n');
  a:=$a$v_source_id text;$a$;
  if strpos(d,a)=0 then raise exception 'Unexpected PDA resolver declarations'; end if;
  d:=replace(d,a,a||' v_link public.label_stock_assignments%rowtype;');
  a:=$a$return jsonb_build_object('labelId',v_log->>'id','code',v_code,'product',v_snap->>'product',$a$;
  b:=$b$select * into v_link from public.label_stock_assignments
    where production_id=v_production.id and label_id=v_log->>'id' and product_revision>0;
  if found then
    if v_link.stock_row_id is distinct from v_row->>'stockRowId'
      or v_link.row_identity is distinct from label_stock_private.identity(v_row)
      or v_link.label_snapshot is distinct from label_stock_private.log_snapshot(v_log)
      or v_link.weight is distinct from public.dbmt_safe_numeric(v_log->>'labelWeight')
      or v_source.product is distinct from v_row->>'product' then
      raise exception '변경된 품목의 라벨과 생산품 재고 연결을 확인해주세요.';
    end if;
    v_snap:=label_stock_private.current_product_snapshot(v_snap,v_row,v_link.product_meta);
  end if;
  $b$||a;
  if strpos(d,a)=0 then raise exception 'Unexpected PDA completed label response'; end if;
  d:=replace(d,a,b);
  -- Unregistered scans previously had revision zero. Invalidate a pending
  -- scan without creating a PDA package or changing the barcode. Use a
  -- separate range from newly registered packages, within the 9-digit API.
  a:=$a$'revision',coalesce(v_unit.revision,0)$a$;
  b:=$b$'revision',coalesce(v_unit.revision,100000000+v_link.product_revision,0)$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected PDA revision'; end if;
  execute replace(d,a,b);

  -- Posting rows use the resolved, current SKU. Only the original package
  -- registration must keep its historical snapshot for future scan checks.
  for patch in select * from (values
    ('public.dbmt_pda_commit(text,uuid,text,text,uuid,date,jsonb,text)'::regprocedure,
      $a$v_data->>'_originalStockRowId',v_source,v_data->'_snapshot',$a$,
      $b$v_data->>'_originalStockRowId',v_source,label_stock_private.issued_package_snapshot(v_data),$b$),
    ('public.dbmt_pda_transfer(text,uuid,text,text,date,jsonb,text)'::regprocedure,
      $a$resolved_source,data->'_snapshot',weight,$a$,
      $b$resolved_source,label_stock_private.issued_package_snapshot(data),weight,$b$),
    ('public.dbmt_label_weight_split(text,text,uuid,text,integer,text,jsonb)'::regprocedure,
      $a$d->>'stockRowId',d->'_snapshot',(d->>'weight')::numeric$a$,
      $b$d->>'stockRowId',label_stock_private.issued_package_snapshot(d),(d->>'weight')::numeric$b$),
    ('public.dbmt_label_weight_merge(text,text,uuid,text,jsonb)'::regprocedure,
      $a$snapshots||jsonb_build_object(d->>'labelId',d->'_snapshot')$a$,
      $b$snapshots||jsonb_build_object(d->>'labelId',label_stock_private.issued_package_snapshot(d))$b$),
    ('public.dbmt_label_weight_merge(text,text,uuid,text,jsonb)'::regprocedure,
      $a$'workOrderSnapshot',(first_item->'_snapshot')||jsonb_build_object('weight',total)$a$,
      $b$'product',first_item->>'product','lot',first_item->>'lot','workOrderSnapshot',(first_item->'_snapshot')||jsonb_build_object('weight',total)$b$),
    ('pda_private.weight_split_stock(text,text)'::regprocedure,
      $a$return d||jsonb_build_object('log',log);$a$,
      $b$if log->'workOrderSnapshot' is distinct from d->'_snapshot' then
    log:=log||jsonb_build_object('product',d->>'product','lot',d->>'lot','workOrderSnapshot',d->'_snapshot');
  end if;
  return d||jsonb_build_object('log',log);$b$)
  ) q(target,old_text,new_text) loop
    d:=replace(pg_get_functiondef(patch.target),E'\r\n',E'\n');
    if strpos(d,patch.old_text)=0 then raise exception 'Unexpected package handling in %',patch.target; end if;
    execute replace(d,patch.old_text,patch.new_text);
  end loop;

  -- Match a lookup's optional item filter against the same SKU the PDA sees.
  d:=replace(pg_get_functiondef('public.dbmt_label_weight_search(text,text,text,text,text,integer)'::regprocedure),E'\r\n',E'\n');
  a:=$a$join public.production_entries p on p.id=c.production_id and p.deleted_at is null$a$;
  if strpos(d,a)=0 then raise exception 'Unexpected repack search source'; end if;
  d:=replace(d,a,a||$b$
        left join public.label_stock_assignments m on m.production_id=p.id and m.label_id=l.id and m.product_revision>0$b$);
  a:=$a$lower(l.data#>>'{workOrderSnapshot,product}')$a$;
  b:=$b$lower(coalesce(m.row_identity->>'product',l.data#>>'{workOrderSnapshot,product}'))$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected repack item filter'; end if;
  execute replace(d,a,b);

  -- Work-order search also lists labels that have never been received on a
  -- PDA. A bound label belongs to only one receipt, even if its old sibling
  -- still has the very same product and LOT printed on the original label.
  d:=replace(pg_get_functiondef('work_pick_private.search_boxes(text)'::regprocedure),E'\r\n',E'\n');
  a:=$a$select distinct c.src,l.data#>>'{workOrderSnapshot,product}',l.data#>>'{workOrderSnapshot,lot}',c.date$a$;
  if strpos(d,a)=0 then raise exception 'Unexpected work order label selection'; end if;
  d:=replace(d,a,'select distinct c.src,c.product,c.lot,c.date');
  a:=$a$where l.data#>>'{workOrderSnapshot,product}'=c.product and l.data#>>'{workOrderSnapshot,lot}'=c.lot$a$;
  b:=$b$left join public.label_stock_assignments m on m.production_id=c.prod_id and m.label_id=l.id
      where case when m.label_id is null then
        l.data#>>'{workOrderSnapshot,product}'=c.product and l.data#>>'{workOrderSnapshot,lot}'=c.lot
      else m.stock_row_id=c.src and m.row_identity->>'product'=c.product and m.row_identity->>'lot'=c.lot
        and m.label_snapshot=label_stock_private.log_snapshot(l.data) end$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected work order label filter'; end if;
  execute replace(d,a,b);

  -- A child issued after correction matches its root's current product but
  -- still carries exactly its original dates, trace number and packaging.
  d:=replace(pg_get_functiondef('label_stock_private.pda_split_problem(text,text)'::regprocedure),E'\r\n',E'\n');
  a:=$a$and p.label_snapshot=parent.label_snapshot and p.label_snapshot=root.label_snapshot$a$;
  b:=$b$and (parent.label_id=root.label_id or p.label_snapshot=parent.label_snapshot)
        and (p.label_snapshot=root.label_snapshot or exists(
          select 1 from public.label_stock_assignments m
          join public.production_entries e on e.id=m.production_id and e.deleted_at is null
          cross join lateral jsonb_array_elements(e.raw->'outputs') o
          where m.production_id=p_production and m.stock_row_id=p_source and m.label_id=root.label_id
            and m.product_revision>0 and o->>'stockRowId'=m.stock_row_id
            and p.label_snapshot=label_stock_private.current_product_snapshot(root.label_snapshot,o,m.product_meta)))$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected split descendant snapshot guard'; end if;
  execute replace(d,a,b);
end;
$scan$;
notify pgrst,'reload schema';
