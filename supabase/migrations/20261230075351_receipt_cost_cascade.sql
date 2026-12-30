-- Corrections flow only along persistent receipt/output IDs, never by product, date or LOT.
-- All helpers run inside the already authorized transaction writer. No historical write on install.
create function erp_ledger_private.reprice_order(w jsonb, costs jsonb)
returns jsonb language plpgsql immutable set search_path='' as $$
declare src text; lines jsonb;
begin
  src:=w#>>'{sourceStock,stockRowId}';
  if costs ? src then
    w:=jsonb_set(w,'{sourceStock,price}',costs->src);
  end if;
  if jsonb_typeof(w->'sourceInputs')='array' then
    select jsonb_agg(case when costs ? (i#>>'{sourceStock,stockRowId}')
      then jsonb_set(i,'{sourceStock,price}',costs->(i#>>'{sourceStock,stockRowId}')) else i end order by pos)
    into lines from jsonb_array_elements(w->'sourceInputs') with ordinality v(i,pos);
    if lines is not null then w:=jsonb_set(w,'{sourceInputs}',lines);end if;
  end if;
  return w;
end;
$$;

-- Match each input to every upstream job, including the new stock IDs assigned on a PDA return.
-- UNION on source IDs bounds recursion even on a corrupt cycle. The caller sorts the resulting
-- jobs by dependency, not document date, so a batch affecting multiple branches runs each job once.
create function erp_ledger_private.reprice_dependencies(roots jsonb)
returns jsonb language sql stable set search_path='' as $$
  with recursive
  inputs as materialized (
    select distinct p.id,i->>'stockRowId' src
      from public.production_entries p cross join lateral jsonb_array_elements(p.raw->'inputs') i
      where p.deleted_at is null and nullif(i->>'stockRowId','') is not null
  ), outputs as materialized (
    select p.id,o->>'stockRowId' src
      from public.production_entries p cross join lateral jsonb_array_elements(p.raw->'outputs') o
      where p.deleted_at is null and nullif(o->>'stockRowId','') is not null
    union
    select u.production_id,t.raw->>'stockRowId'
      from public.transactions t join public.pda_packages u on u.label_id=t.raw->>'_pdaLabelId'
      where t.deleted_at is null and t.type='입고' and u.production_id is not null
        and nullif(t.raw->>'stockRowId','') is not null
  ), reachable(src) as (
    select jsonb_object_keys(roots)
    union
    select o.src from reachable r join inputs i on i.src=r.src join outputs o on o.id=i.id
  ), parents as (
    select i.id,coalesce(jsonb_agg(distinct o.id) filter(where o.id is not null),'[]'::jsonb) deps
      from inputs i join reachable r on r.src=i.src left join outputs o on o.src=i.src group by i.id
  )
  select coalesce(jsonb_object_agg(id,deps),'{}'::jsonb) from parents
$$;

-- One production entry, including multiple products, has one new unit cost. Use actual
-- input quantities and the ERP's existing won ceiling. Do not reallocate boxes or labels.
create function erp_ledger_private.reprice_job(pid text, costs jsonb, actor_id uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  journal jsonb; ins jsonb; outs jsonb; total numeric; kg numeric; unit numeric; products jsonb;
begin
  select p.raw into strict journal from public.production_entries p where p.id=pid and p.deleted_at is null for update;
  select jsonb_agg(case when costs ? (i->>'stockRowId') then
      i||jsonb_build_object('price',costs->(i->>'stockRowId'),'stockUnitPrice',costs->(i->>'stockRowId'),
        'amount',(i->>'qty')::numeric*(costs->>(i->>'stockRowId'))::numeric)
      else i end order by pos)
    into ins from jsonb_array_elements(journal->'inputs') with ordinality v(i,pos);
  select sum(coalesce(nullif(i->>'amount','')::numeric,(i->>'qty')::numeric*public.dbmt_safe_numeric(i->>'price')))
    into total from jsonb_array_elements(ins) i;
  select sum((o->>'qty')::numeric) into kg from jsonb_array_elements(journal->'outputs') o;
  if total is null or total<0 or (kg is not null and kg<=0) then
    raise exception '생산일보 %의 투입금액 또는 생산량을 확인해주세요.',pid;
  end if;
  if exists(select 1 from jsonb_array_elements(journal->'outputs') o where nullif(o->>'stockRowId','') is null) then
    raise exception '생산일보 %의 생산품 재고원본 번호가 없어 원가를 연결할 수 없습니다.',pid;
  end if;
  unit:=ceil(total/nullif(kg,0));
  select coalesce(jsonb_agg(o||jsonb_build_object('price',unit,'amount',round(unit*(o->>'qty')::numeric))
      ||case when o?'stockUnitPrice' then jsonb_build_object('stockUnitPrice',unit) else '{}'::jsonb end order by pos),'[]'::jsonb)
    into outs from jsonb_array_elements(journal->'outputs') with ordinality v(o,pos);

  insert into pda_private.product_cost_context(transaction_id,production_id,mode,actor)
    values(txid_current(),pid,'edit',actor_id);
  insert into pda_private.raw_production_context(transaction_id,mode,production_id,actor,previous_inputs)
    values(txid_current(),'erp',pid,actor_id,'[]');
  update public.production_entries set raw=journal||jsonb_build_object('inputs',ins,'outputs',outs),updated_at=clock_timestamp()
    where id=pid and (journal->'inputs' is distinct from ins or journal->'outputs' is distinct from outs);
  update public.transactions t set
      price=(costs->>(t.raw->>'stockRowId'))::numeric,
      stock_unit_price=(costs->>(t.raw->>'stockRowId'))::numeric,
      amount=t.weight*(costs->>(t.raw->>'stockRowId'))::numeric,
      raw=t.raw||jsonb_build_object('price',costs->(t.raw->>'stockRowId'),'stockUnitPrice',costs->(t.raw->>'stockRowId'),
        'amount',t.weight*(costs->>(t.raw->>'stockRowId'))::numeric),updated_at=clock_timestamp()
    where t.deleted_at is null and t.type='사용' and coalesce(nullif(t.prod_id,''),t.raw->>'_prodId')=pid
      and costs ? (t.raw->>'stockRowId') and (t.price is distinct from (costs->>(t.raw->>'stockRowId'))::numeric
        or t.stock_unit_price is distinct from (costs->>(t.raw->>'stockRowId'))::numeric
        or t.raw->'stockUnitPrice' is distinct from costs->(t.raw->>'stockRowId')
        or t.amount is distinct from t.weight*(costs->>(t.raw->>'stockRowId'))::numeric);
  -- Handles labels, production receipts, outbound cost snapshots, transfers and returns.
  perform pda_private.sync_product_costs(pid);
  delete from pda_private.raw_production_context where transaction_id=txid_current();
  delete from pda_private.product_cost_context where transaction_id=txid_current();
  select coalesce(jsonb_object_agg(source_id,unit),'{}'::jsonb) into products from pda_private.product_cost_sources(pid);
  return products;
end;
$$;

-- Direct raw-material shipments do not necessarily have a production entry. Keep
-- their revenue untouched and invalidate an old ERP shipment revision on correction.
create function erp_ledger_private.reprice_raw_postings(roots jsonb)
returns void language plpgsql set search_path='' as $$
declare r record; v numeric; m jsonb;
begin
  for r in select * from public.transactions t where t.deleted_at is null
      and t.type in ('출고','재고이동','재고조정','사용') and roots ? (t.raw->>'stockRowId')
      and (t.type<>'사용' or coalesce(nullif(t.prod_id,''),t.raw->>'_prodId','')='')
      order by t.id for update loop
    v:=(roots->>(r.raw->>'stockRowId'))::numeric;
    m:=r.raw||jsonb_build_object('stockUnitPrice',v);
    if m?'productionCost' then m:=m||jsonb_build_object('productionCost',v);end if;
    if m?'productionCostAmount' then m:=m||jsonb_build_object('productionCostAmount',round(v*r.weight));end if;
    if m?'stockPrice' then m:=m||jsonb_build_object('stockPrice',v);end if;
    if m?'sourceStockPrice' then m:=m||jsonb_build_object('sourceStockPrice',v);end if;
    if r.type<>'출고' then m:=m||jsonb_build_object('price',v,'amount',round(v*r.weight));end if;
    if m=r.raw and r.stock_unit_price=v then continue;end if;
    if r.raw?'_erpRawOutboundRevision' then
      m:=m||jsonb_build_object('_erpRawOutboundRevision',(r.raw->>'_erpRawOutboundRevision')::bigint+1,
        '_erpRawOutboundHash',encode(extensions.digest((m-array['_erpRawOutbound','_erpRawOutboundRevision',
          '_erpRawOutboundHash','_erpRawOutboundPostedAt','_serverAudit'])::text,'sha256'),'hex'));
    end if;
    insert into pda_private.erp_raw_outbound_context(xid,sale_id,old_source,new_source)
      values(txid_current(),r.id,r.raw->>'stockRowId',r.raw->>'stockRowId');
    update public.transactions set stock_unit_price=v,raw=m,updated_at=clock_timestamp(),
        price=case when type='출고' then price else v end,
        amount=case when type='출고' then amount else round(v*weight) end where id=r.id;
    delete from pda_private.erp_raw_outbound_context where xid=txid_current() and sale_id=r.id;
  end loop;
end;
$$;

create function erp_ledger_private.reprice_receipts(roots jsonb,actor_id uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  costs jsonb:=roots; pending jsonb; pid text; done text[]:='{}'; orders jsonb; revised jsonb;
  order_count int:=0; sales int; summary jsonb;
begin
  perform pg_advisory_xact_lock(36100910);
  pending:=erp_ledger_private.reprice_dependencies(roots);
  perform erp_ledger_private.reprice_raw_postings(roots);
  -- Check the immutable carryover inputs at the time of each approved cost edit.
  if pending<>'{}' then
    set constraints public.trg_dbmt_carried_production immediate;
    while pending<>'{}' loop
      select d.key into pid from jsonb_each(pending) d
        where not exists(select 1 from jsonb_array_elements_text(d.value) parent where pending ? parent)
        order by d.key limit 1;
      if pid is null then raise exception '생산 원료가 서로 순환 연결되어 매입단가를 저장하지 못했습니다. 생산일보를 확인해주세요.';end if;
      costs:=costs||erp_ledger_private.reprice_job(pid,costs,actor_id);
      pending:=pending-pid;
      done:=array_append(done,pid);
    end loop;
    set constraints public.trg_dbmt_carried_production deferred;
  end if;

  select payload into orders from public.app_data where key='workOrders' for update;
  if jsonb_typeof(orders)='array' then
    with changes as materialized (
      select pos,w,erp_ledger_private.reprice_order(w,costs) as corrected
        from jsonb_array_elements(orders) with ordinality e(w,pos)
    )
    select jsonb_agg(corrected order by pos),count(*) filter(where w is distinct from corrected)
      into revised,order_count from changes;
    if order_count>0 then
      update public.app_data set payload=revised,updated_at=clock_timestamp() where key='workOrders';
    end if;
  end if;
  select count(*) into sales from public.transactions t where t.type='출고' and t.deleted_at is null
    and (costs ? (t.raw->>'stockRowId') or t.raw->>'_productionCostProductionId'=any(done));
  summary:=jsonb_build_object('sources',(select count(*) from jsonb_object_keys(roots)),
    'productions',cardinality(done),'shipments',sales,'orders',order_count);
  insert into public.change_logs(entity,action,entity_id,summary,payload)
    values('생산원가','매입단가 연동',txid_current()::text,
      format('매입 %s건 · 생산 %s건 · 출고 %s건 · 작업지시 %s건',summary->>'sources',cardinality(done),sales,order_count),
      summary||jsonb_build_object('actor',actor_id,'sourcePrices',roots,'productionsAffected',done));
  return summary;
end;
$$;

-- Preserve the existing guards. Only allow price fields during the narrowly scoped
-- internal write. The original PDA barcode and all quantity checks remain in place.
do $patch$
declare p record; def text;
begin
  for p in select * from (values
    ('pda_private.protect_raw_stock()'::regprocedure,
      $a$if before#>>'{raw,_pdaRawRequestId}' is not null and (tg_op='DELETE' or$a$,
      $b$if tg_op='UPDATE' and old.type in ('출고','재고이동') and old.raw ? '_pdaRawRequestId'
        and exists(select 1 from pda_private.erp_raw_outbound_context c join public.transactions src
          on src.type='입고' and src.deleted_at is null and src.raw->>'stockRowId'=c.old_source
          where c.xid=txid_current() and c.sale_id=old.id and c.old_source=c.new_source
            and c.old_source=old.raw->>'stockRowId' and src.price=new.stock_unit_price)
        and (old.type<>'출고' or (new.price is not distinct from old.price and new.amount is not distinct from old.amount))
      then
        cols:=cols||array['stock_unit_price'];
        fields:=fields||array['stockUnitPrice','stockPrice','sourceStockPrice','productionCost','productionCostAmount'];
      end if;
      if before#>>'{raw,_pdaRawRequestId}' is not null and (tg_op='DELETE' or$b$),
    ('public.dbmt_guard_carried_production()'::regprocedure,
      $a$select * into v_final from public.production_entries where id=old.id;$a$,
      $b$if tg_op='UPDATE' and new.deleted_at is null and new.id=old.id
        and exists(select 1 from pda_private.product_cost_context where transaction_id=txid_current() and production_id=old.id)
        and (select jsonb_agg(i-array['price','amount','stockUnitPrice'] order by n)
          from jsonb_array_elements(old.raw->'inputs') with ordinality v(i,n))
        is not distinct from (select jsonb_agg(i-array['price','amount','stockUnitPrice'] order by n)
          from jsonb_array_elements(new.raw->'inputs') with ordinality v(i,n))
      then return null;end if;
      select * into v_final from public.production_entries where id=old.id;$b$),
    ('public.dbmt_stock_row_write_lock()'::regprocedure,
      $a$if coalesce(v_result_stock,0)<-0.005 and not exists$a$,
      $b$if coalesce(v_result_stock,0)<-0.005 and new.weight is distinct from old.weight and not exists$b$),
    ('public.dbmt_label_complete_production_before_pda_cost(text,text,jsonb,jsonb)'::regprocedure,
      $a$if v_source_input->'_pdaPick'='true'::jsonb then$a$,
      $b$if v_source_input->'_pdaPick'='true'::jsonb or nullif(v_source->>'stockRowId','') is not null then$b$),
    ('work_pick_private.refresh_order(text,text)'::regprocedure,
      $a$'sourceStock',s||jsonb_build_object('stock',pda_private.balance(src,'가공장'),'stockBoxes',null)$a$,
      $b$'sourceStock',s||jsonb_build_object('stock',pda_private.balance(src,'가공장'),'stockBoxes',null,
        'price',work_pick_private.source_info(src)->'price')$b$),
    ('pda_private.sync_product_costs(text)'::regprocedure,
      $a$if posting.type<>'출고' then meta:=$a$,
      $b$if not (posting.raw ?| array['_pdaRequestId','_pdaProvisional']) then meta:=meta-'_pdaProvisional';end if;
      if posting.type<>'출고' then meta:=$b$)
  ) changes(fn,anchor,replacement) loop
    def:=pg_get_functiondef(p.fn);
    if array_length(string_to_array(def,p.anchor),1)<>2 then
      raise exception 'Repricing guard version changed: %',p.fn;
    end if;
    execute replace(def,p.anchor,p.replacement);
  end loop;
end;
$patch$;

-- Keep the public function OID, ACL and the checked-save endpoint intact.
do $copy$
declare def text:=pg_get_functiondef('public.dbmt_erp_save_transactions(text,jsonb,jsonb)'::regprocedure);
begin
  if position('pda_private.save_before_erp_raw_outbound' in def)=0 then
    raise exception 'Transaction writer version changed';
  end if;
  execute replace(def,'FUNCTION public.dbmt_erp_save_transactions(',
    'FUNCTION erp_ledger_private.save_before_receipt_repricing(');
end;
$copy$;

revoke all on function erp_ledger_private.reprice_order(jsonb,jsonb),
  erp_ledger_private.reprice_dependencies(jsonb),
  erp_ledger_private.reprice_job(text,jsonb,uuid),
  erp_ledger_private.reprice_raw_postings(jsonb),
  erp_ledger_private.reprice_receipts(jsonb,uuid),
  erp_ledger_private.save_before_receipt_repricing(text,jsonb,jsonb)
  from public,anon,authenticated;

create or replace function public.dbmt_erp_save_transactions(p_token text,p_rows jsonb default '[]'::jsonb,
  p_delete_ids jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid:=public.dbmt_erp_session_user(p_token);
  previous jsonb; roots jsonb; summary jsonb; result jsonb; unlinked int;
begin
  if actor_id is null or jsonb_typeof(p_rows) is distinct from 'array' then
    return erp_ledger_private.save_before_receipt_repricing(p_token,p_rows,p_delete_ids);
  end if;
  if jsonb_array_length(p_rows)>500 then raise exception '거래내역은 한 번에 500건까지 처리해주세요.';end if;
  if exists(select 1 from jsonb_array_elements(p_rows) e where e->>'type'='입고') then
    perform pg_advisory_xact_lock(36100910);
    select jsonb_object_agg(t.id,jsonb_build_object('price',t.price,'source',t.raw->>'stockRowId',
      'force',coalesce(e->'_recalculateReceiptCost'='true'::jsonb,false)))
      into previous from jsonb_array_elements(p_rows)e join public.transactions t on t.id=e->>'id'
      where t.deleted_at is null and t.type='입고' and e->>'type'='입고'
        and not (t.raw ? '_pdaRequestId') and coalesce(t.raw->>'_prodId','')='';
  end if;
  if exists(select 1 from jsonb_array_elements(p_rows)e where e?'_recalculateReceiptCost') then
    select jsonb_agg(e-'_recalculateReceiptCost' order by n) into p_rows
      from jsonb_array_elements(p_rows) with ordinality v(e,n);
  end if;
  result:=erp_ledger_private.save_before_receipt_repricing(p_token,p_rows,p_delete_ids);
  if previous is null or result->>'ok' is distinct from 'true' then return result;end if;
  -- Read persisted values only. The client cannot supply extra target IDs or costs.
  with corrected as (
    select nullif(t.raw->>'stockRowId','') src,coalesce(t.price,0) price
    from jsonb_each(previous) old join public.transactions t on t.id=old.key
    where t.deleted_at is null and t.type='입고' and t.raw->>'stockRowId' is not distinct from old.value->>'source'
      and (old.value->'force'='true'::jsonb or t.price is distinct from (old.value->>'price')::numeric)
  )
  select jsonb_object_agg(src,price) filter(where src is not null),count(*) filter(where src is null)
    into roots,unlinked from corrected;
  if roots is null and unlinked=0 then return result;end if;
  if public.dbmt_erp_has_permission(p_token,'transactions','update') is not true then
    raise exception '매입단가 수정 권한이 없습니다.';
  end if;
  if roots is not null then
    summary:=erp_ledger_private.reprice_receipts(roots,actor_id);
  else
    summary:='{"sources":0,"productions":0,"shipments":0,"orders":0}';
  end if;
  return result||jsonb_build_object('costRecalculated',summary||jsonb_build_object('unlinked',unlinked));
end;
$$;
