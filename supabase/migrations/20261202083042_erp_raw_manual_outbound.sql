-- ERP book KG and explicit boxes are independent measurements. An active
-- link owns a physical barcode until this sale is changed or cancelled.
create table pda_private.erp_raw_outbound_packages (
  package_id text primary key references pda_private.raw_packages(id),
  sale_id text not null references public.transactions(id),
  previous_work_date date not null,
  linked_revision integer not null
);
create index erp_raw_outbound_packages_sale on pda_private.erp_raw_outbound_packages(sale_id);
create table pda_private.erp_raw_outbound_context (
  xid bigint not null, sale_id text not null, old_source text, new_source text,
  primary key(xid,sale_id)
);
alter table pda_private.erp_raw_outbound_packages enable row level security;
alter table pda_private.erp_raw_outbound_context enable row level security;
revoke all on pda_private.erp_raw_outbound_packages,pda_private.erp_raw_outbound_context from public,anon,authenticated;

create function pda_private.is_erp_raw_outbound_source(p_source text)
returns boolean language sql stable set search_path='' as $$
  select nullif(p_source,'') is not null and exists (
    select 1 from public.transactions t where t.deleted_at is null and t.type='입고'
      and coalesce(t.raw->>'stockRowId','')<>'' and t.raw->>'stockRowId'=p_source
      and (t.raw->>'_pdaAction'='receive' and t.raw ? '_pdaRawRequestId' or
        exists(select 1 from pda_private.raw_packages p where p.source_id=p_source and p.state<>'cancelled'))
      and not exists(select 1 from public.pda_packages p where p.source_stock_row_id=p_source)
  );
$$;
revoke all on function pda_private.is_erp_raw_outbound_source(text) from public,anon,authenticated;

-- Only the authenticated ERP write path may bypass the raw KG reservation
-- for its own raw-source sale. All product, production and movement triggers
-- remain in force. A physical stocktake can reconcile a negative book balance.
do $patch$
declare body text; anchor text:='for loc in select distinct coalesce(nullif(v,';
begin
  select pg_get_functiondef('pda_private.protect_raw_stock()'::regprocedure) into body;
  if position(anchor in body)=0 then raise exception 'Unexpected raw stock guard'; end if;
  body:=replace(body,anchor,$insert$
    if exists(select 1 from pda_private.erp_raw_outbound_context c where c.xid=txid_current()
      and c.sale_id=coalesce(after->>'id',before->>'id') and source in(c.old_source,c.new_source)) then continue;end if;
    if tg_op='INSERT' and ((after->>'type'='재고조정' and after->>'is_stock_adjust'='true')
        or (after->>'type'='박스기준' and public.dbmt_safe_numeric(after->>'weight')=0))
      and exists(select 1 from public.transactions t where t.deleted_at is null and t.type='출고'
        and coalesce(t.raw->>'stockRowId','')<>'' and t.raw->>'stockRowId'=source
        and (t.raw->>'_erpRawOutbound'='true' or (t.raw ? '_pdaRawRequestId' and t.raw->>'_pdaAction'='ship'))
        and coalesce(nullif(t.stock_location,''),'가공장')=coalesce(nullif(after->>'stock_location',''),'가공장')) then
      continue;
    end if;
    $insert$||anchor);
  execute body;
end;
$patch$;

create function pda_private.protect_erp_raw_outbound()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if ((tg_op<>'INSERT' and old.raw ? '_erpRawOutboundRevision') or
      (tg_op<>'DELETE' and new.raw ?| array['_erpRawOutbound','_erpRawOutboundRevision','_erpRawOutboundHash','_erpRawOutboundPostedAt']))
    and not exists(select 1 from pda_private.erp_raw_outbound_context c
      where c.xid=txid_current() and c.sale_id=coalesce(new.id,old.id)) then
    raise exception '연결된 PDA 원료육 출고는 거래내역 메뉴에서 처리해주세요.';
  end if;
  if tg_op='DELETE' then return old;end if;return new;
end;
$$;
revoke all on function pda_private.protect_erp_raw_outbound() from public,anon,authenticated;
create trigger trg_erp_raw_outbound_integrity before insert or update or delete on public.transactions
  for each row execute function pda_private.protect_erp_raw_outbound();

create function pda_private.sync_erp_raw_outbound_packages(p_actor uuid,p_id text,p_old jsonb,p_new jsonb,p_acquire boolean)
returns void language plpgsql set search_path='' as $$
declare
  old_site text:=coalesce(nullif(p_old->>'stockLocation',''),'가공장');
  new_site text:=coalesce(nullif(p_new->>'stockLocation',''),'가공장');
  new_source text:=p_new->>'stockRowId';
  sale_day date:=public.dbmt_safe_date(p_new->>'date');
  same_source boolean:=p_old->>'stockRowId'=new_source and old_site=new_site and p_old->>'type'='출고';
  wanted integer:=case when p_new->>'_erpRawOutbound'='true' then coalesce(nullif(p_new->>'boxCount','')::numeric,0)::integer else 0 end;
  old_count numeric:=coalesce(public.dbmt_safe_numeric(p_old->>'boxCount'),0);
  retained integer;
  keep_limit integer;
  acquire integer;
  item record;
  released jsonb:='[]'::jsonb;
  linked jsonb:='[]'::jsonb;
begin
  select count(*) into retained from pda_private.erp_raw_outbound_packages where sale_id=p_id;
  keep_limit:=case when same_source then least(retained,wanted) else 0 end;
  -- A memo/price edit must never assign boxes that were unlinked historically.
  acquire:=case when same_source then greatest(0,wanted-old_count)::integer else wanted end;
  for item in select a.*,p.barcode,p.weight,p.state,p.revision,p.work_date,
      row_number() over(order by a.previous_work_date,a.package_id) as seq
    from pda_private.erp_raw_outbound_packages a join pda_private.raw_packages p on p.id=a.package_id
    where not p_acquire and a.sale_id=p_id order by a.previous_work_date,a.package_id
  loop
    if item.state<>'shipped' or item.revision<>item.linked_revision then
      raise exception '이미 처리 상태가 변경된 원료육 바코드가 있어 출고를 변경할 수 없습니다.';
    end if;
    if item.seq>keep_limit then
      update pda_private.raw_packages set state='in_stock',revision=revision+1,work_date=item.previous_work_date,
        updated_at=clock_timestamp() where id=item.package_id;
      delete from pda_private.erp_raw_outbound_packages where package_id=item.package_id;
      released:=released||jsonb_build_array(jsonb_build_object('id',item.package_id,'barcode',item.barcode,'kg',item.weight));
    elsif sale_day<item.previous_work_date then
      raise exception '출고일은 연결된 박스의 입고·이동일보다 빠를 수 없습니다.';
    elsif item.work_date<>sale_day then
      update pda_private.raw_packages set work_date=sale_day,revision=revision+1,updated_at=clock_timestamp() where id=item.package_id;
      update pda_private.erp_raw_outbound_packages set linked_revision=item.revision+1 where package_id=item.package_id;
    end if;
  end loop;
  if p_acquire and acquire>0 then
    for item in select id,barcode,weight,work_date,revision from pda_private.raw_packages
      where source_id=new_source and location=new_site and state='in_stock' and work_date<=sale_day
      order by work_date,id limit acquire for update
    loop
      update pda_private.raw_packages set state='shipped',work_date=sale_day,revision=revision+1,updated_at=clock_timestamp()
        where id=item.id;
      insert into pda_private.erp_raw_outbound_packages values(item.id,p_id,item.work_date,item.revision+1);
      linked:=linked||jsonb_build_array(jsonb_build_object('id',item.id,'barcode',item.barcode,'kg',item.weight));
    end loop;
  end if;
  if not p_acquire and p_new is not null and jsonb_array_length(released)=0 then return;end if;
  insert into public.change_logs(entity,action,entity_id,summary,payload)
  values('PDA 원료육',case when p_new is null then 'ERP 출고 취소' when not p_acquire then 'ERP 출고 박스 복원' else 'ERP 출고' end,p_id,
    format('%s / %s → %s KG / 연결 %s·복원 %s박스',coalesce(p_new->>'product',p_old->>'product'),
      coalesce(p_old->>'weight','0'),coalesce(p_new->>'weight','0'),jsonb_array_length(linked),jsonb_array_length(released)),
    jsonb_build_object('userId',p_actor,'before',p_old,'after',p_new,'linked',linked,'released',released));
end;
$$;
revoke all on function pda_private.sync_erp_raw_outbound_packages(uuid,text,jsonb,jsonb,boolean) from public,anon,authenticated;

alter function public.dbmt_erp_save_transactions(text,jsonb,jsonb) rename to save_before_erp_raw_outbound;
alter function public.save_before_erp_raw_outbound(text,jsonb,jsonb) set schema pda_private;
revoke all on function pda_private.save_before_erp_raw_outbound(text,jsonb,jsonb) from public,anon,authenticated;

create function public.dbmt_erp_save_transactions(p_token text,p_rows jsonb default '[]'::jsonb,p_delete_ids jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  rows_in jsonb:=coalesce(p_rows,'[]'::jsonb);
  deletes jsonb:=coalesce(p_delete_ids,'[]'::jsonb);
  row_data jsonb;
  prior public.transactions%rowtype;
  src public.transactions%rowtype;
  row_id text;
  source text;
  place text;
  sale_day date;
  kg numeric;
  has_raw boolean;
  was_raw boolean;
  prior_raw_sale boolean;
  fingerprint text;
  writes jsonb:='[]'::jsonb;
  plans jsonb:='[]'::jsonb;
  response_ids text[]:='{}';
  plan jsonb;
  saved jsonb;
  result jsonb;
begin
  if actor is null then return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자 로그인이 만료되었습니다.');end if;
  if jsonb_typeof(rows_in) is distinct from 'array' or jsonb_typeof(deletes) is distinct from 'array' then
    raise exception '거래 저장 목록을 확인해주세요.';
  end if;
  if jsonb_array_length(rows_in)>500 or jsonb_array_length(deletes)>500 then
    raise exception '거래내역은 한 번에 500건까지 처리해주세요.';
  end if;
  -- Take the same lock as PDA scanning, production assignment and transfers.
  if not exists(select 1 from jsonb_array_elements(rows_in) e where e->>'type'='출고' and nullif(e->>'stockRowId','') is not null
      or e ?| array['erpRawOutbound','_erpRawOutbound','_erpRawOutboundRevision','_erpRawOutboundHash','_erpRawOutboundPostedAt'])
    and not exists(select 1 from public.transactions t join (
        select e->>'id' id from jsonb_array_elements(rows_in)e union all select value from jsonb_array_elements_text(deletes)
      ) x on x.id=t.id where t.raw ? '_erpRawOutboundRevision' or (t.type='출고'
          and not (t.raw ?| array['_pdaRawRequestId','_pdaRequestId']) and pda_private.is_erp_raw_outbound_source(t.raw->>'stockRowId'))) then
    return pda_private.save_before_erp_raw_outbound(p_token,rows_in,deletes);
  end if;
  perform pg_advisory_xact_lock(36100910);
  if exists(select 1 from jsonb_array_elements(rows_in)e group by e->>'id' having count(*)>1)
    or exists(select 1 from jsonb_array_elements(rows_in)e where deletes ? (e->>'id')) then
    raise exception '같은 거래를 중복 저장하거나 수정과 삭제를 동시에 요청할 수 없습니다.';
  end if;
  for row_data in select e from jsonb_array_elements(rows_in)e loop
    row_id:=row_data->>'id';
    select * into prior from public.transactions t where t.id=row_id for update;
    source:=nullif(row_data->>'stockRowId','');
    was_raw:=coalesce(prior.raw ? '_erpRawOutboundRevision',false);
    prior_raw_sale:=prior.type='출고' and not (prior.raw ?| array['_pdaRawRequestId','_pdaRequestId'])
      and pda_private.is_erp_raw_outbound_source(prior.raw->>'stockRowId');
    has_raw:=row_data->>'type'='출고' and not (row_data ?| array['_pdaRawRequestId','_pdaRequestId'])
      and not coalesce(prior.raw ?| array['_pdaRawRequestId','_pdaRequestId'],false)
      and pda_private.is_erp_raw_outbound_source(source);
    if has_raw is not true and not was_raw and prior_raw_sale is not true then
      if row_data ?| array['_erpRawOutbound','_erpRawOutboundRevision','_erpRawOutboundHash','_erpRawOutboundPostedAt']
        or row_data->>'erpRawOutbound'='true' then raise exception 'PDA 원료육 입고원본을 다시 선택해주세요.';end if;
      writes:=writes||jsonb_build_array(row_data-'erpRawOutbound');continue;
    end if;
    if prior.deleted_at is not null then raise exception '이미 삭제한 출고입니다. 내역을 다시 조회해주세요.';end if;
    if (was_raw or prior_raw_sale) and row_data ?| array['_pdaRawRequestId','_pdaRequestId','_pdaRawPackageId',
      '_pdaLabelId','_pdaProvisional','_pdaAction','_labelWeightSplitId','_pdaRawBoxes'] then
      raise exception '수기 출고의 바코드 식별정보는 서버에서만 연결할 수 있습니다.';
    end if;
    if prior.id is not null and prior.type is distinct from '출고' then
      raise exception '기존 재고원본을 출고 거래로 덮어쓸 수 없습니다.';
    end if;
    if was_raw and row_data->>'type' is distinct from '출고' then
      raise exception '원료육 출고의 거래유형을 변경하려면 기존 출고를 취소하고 등록해주세요.';
    end if;
    if public.dbmt_erp_has_permission(p_token,'transactions',case when prior.id is null then 'create' else 'update' end) is not true then
      return public.dbmt_erp_permission_denied(actor,'transactions',case when prior.id is null then 'create' else 'update' end);
    end if;
    row_data:=row_data-'erpRawOutbound';
    fingerprint:=encode(extensions.digest((row_data-array['_erpRawOutbound','_erpRawOutboundRevision','_erpRawOutboundHash','_erpRawOutboundPostedAt','_serverAudit'])::text,'sha256'),'hex');
    if was_raw and fingerprint=prior.raw->>'_erpRawOutboundHash' and actor::text=prior.raw#>>'{_serverAudit,userId}' then
      response_ids:=array_append(response_ids,row_id);continue;
    end if;
    if was_raw and row_data->>'_erpRawOutboundRevision' is distinct from prior.raw->>'_erpRawOutboundRevision' then
      raise exception '다른 사용자가 원료육 출고를 변경했습니다. 다시 조회한 뒤 수정해주세요.';
    end if;
    if not was_raw and prior.id is not null and prior.raw#>>'{_serverAudit,savedAt}' is distinct from row_data#>>'{_serverAudit,savedAt}' then
      raise exception '원료육 출고가 변경되었습니다. 다시 조회한 뒤 수정해주세요.';
    end if;
    if has_raw then
      select t.* into src from public.transactions t where t.deleted_at is null and t.type='입고'
        and t.raw->>'stockRowId'=source and coalesce(t.raw->>'stockRowId','')<>'';
      place:=coalesce(nullif(row_data->>'stockLocation',''),'가공장');
      sale_day:=public.dbmt_safe_date(row_data->>'date');
      if src.product is distinct from row_data->>'product' or coalesce(src.lot,'')<>coalesce(row_data->>'lot','')
        or sale_day is null or sale_day<src.date or not exists(
          select 1 from public.transactions t where t.deleted_at is null and t.date<=sale_day
            and t.raw->>'stockRowId'=source and coalesce(t.raw->>'stockRowId','')<>'' and
            ((t.type='입고' and coalesce(nullif(t.stock_location,''),'가공장')=place) or
              (t.type='재고이동' and t.to_location=place))) then
        raise exception '원료육의 원본·품목·이력번호·출고일·재고 지점을 다시 확인해주세요.';
      end if;
      kg:=public.dbmt_safe_numeric(row_data->>'weight');
      if jsonb_typeof(row_data->'weight') is distinct from 'number' or kg not between 0 and 10000000 or kg<>round(kg,2)
        or (nullif(row_data->>'boxCount','') is not null and row_data->>'boxCount'!~'^[0-9]{1,7}(\.0+)?$')
        or (kg=0 and coalesce(public.dbmt_safe_numeric(row_data->>'boxCount'),0)<=0)
        or jsonb_typeof(row_data->'price') is distinct from 'number' or public.dbmt_safe_numeric(row_data->>'price') not between 0 and 1000000000
        or (kg=0 and public.dbmt_safe_numeric(row_data->>'amount')<>0)
        or row_data ?| array['_pdaRawRequestId','_pdaRequestId','_pdaRawPackageId','_pdaLabelId','_pdaProvisional','_pdaAction',
          '_labelWeightSplitId','_manualSplitLabels','_pdaRawBoxes'] then
        raise exception '원료육 출고의 중량·박스수·단가와 출고 원본을 확인해주세요.';
      end if;
    end if;
    row_data:=(row_data-array['_erpRawOutbound','_erpRawOutboundRevision','_erpRawOutboundHash','_erpRawOutboundPostedAt'])||jsonb_build_object(
      '_erpRawOutbound',coalesce(has_raw,false),'_erpRawOutboundRevision',coalesce((prior.raw->>'_erpRawOutboundRevision')::bigint,0)+1,
      '_erpRawOutboundHash',fingerprint,'_erpRawOutboundPostedAt',coalesce(prior.raw->>'_erpRawOutboundPostedAt',
        prior.raw#>>'{_serverAudit,savedAt}',to_jsonb(clock_timestamp())#>>'{}'));
    writes:=writes||jsonb_build_array(row_data);
    response_ids:=array_append(response_ids,row_id);
    plans:=plans||jsonb_build_array(jsonb_build_object('id',row_id,'old',prior.raw,'new',row_data));
  end loop;
  for row_id in select distinct value from jsonb_array_elements_text(deletes) loop
    select * into prior from public.transactions t where t.id=row_id and t.deleted_at is null and
      (t.raw ? '_erpRawOutboundRevision' or (t.type='출고' and not (t.raw ?| array['_pdaRawRequestId','_pdaRequestId'])
        and pda_private.is_erp_raw_outbound_source(t.raw->>'stockRowId'))) for update;
    if found then plans:=plans||jsonb_build_array(jsonb_build_object('id',row_id,'old',prior.raw));end if;
  end loop;
  insert into pda_private.erp_raw_outbound_context(xid,sale_id,old_source,new_source)
    select txid_current(),p->>'id',p#>>'{old,stockRowId}',
      case when p#>>'{new,_erpRawOutbound}'='true' then p#>>'{new,stockRowId}' end from jsonb_array_elements(plans)p;
  result:=pda_private.save_before_erp_raw_outbound(p_token,writes,deletes);
  if result->>'ok' is distinct from 'true' then
    delete from pda_private.erp_raw_outbound_context where xid=txid_current();
    return result;
  end if;
  for plan in select p from jsonb_array_elements(plans)p loop
    perform pda_private.sync_erp_raw_outbound_packages(actor,plan->>'id',nullif(plan->'old','null'::jsonb),plan->'new',false);
  end loop;
  for plan in select p from jsonb_array_elements(plans)p where p ? 'new' loop
    perform pda_private.sync_erp_raw_outbound_packages(actor,plan->>'id',nullif(plan->'old','null'::jsonb),plan->'new',true);
  end loop;
  delete from pda_private.erp_raw_outbound_context where xid=txid_current();
  select coalesce(jsonb_agg(t.raw||jsonb_build_object('id',t.id) order by n),'[]'::jsonb) into saved
    from unnest(response_ids) with ordinality r(id,n) join public.transactions t on t.id=r.id and t.deleted_at is null;
  return result||jsonb_build_object('updatedErpRawShipments',saved,'transactions',coalesce((result->>'transactions')::integer,0)
    +jsonb_array_length(rows_in)-jsonb_array_length(writes));
end;
$$;
revoke all on function public.dbmt_erp_save_transactions(text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.dbmt_erp_save_transactions(text,jsonb,jsonb) to anon,authenticated;

-- Preserve unknown historical carton counts. A known count can go below
-- zero after an explicit ERP raw sale or a later actual barcode shipment.
create function pda_private.erp_raw_outbound_box_balance(p_source text,p_site text)
returns numeric language plpgsql stable set search_path='' as $$
declare
  t record; running numeric:=0; count_text text; seen_raw boolean:=false;
begin
  for t in select x.type,x.weight,x.from_location,x.raw from public.transactions x where x.deleted_at is null
    and coalesce(x.raw->>'stockRowId','')<>'' and x.raw->>'stockRowId'=p_source and (
      (x.type in('입고','생산입고','재고조정','박스기준','출고','사용') and coalesce(nullif(x.stock_location,''),'가공장')=p_site)
      or (x.type='재고이동' and p_site in(x.from_location,x.to_location)))
    order by x.date,(x.type not in('입고','생산입고')),coalesce(
      case when pg_input_is_valid(x.raw->>'_erpRawOutboundPostedAt','timestamptz') then (x.raw->>'_erpRawOutboundPostedAt')::timestamptz end,
      case when pg_input_is_valid(x.raw->>'transferBatchSavedAt','timestamptz') then (x.raw->>'transferBatchSavedAt')::timestamptz end,
      case when pg_input_is_valid(x.raw#>>'{_serverAudit,savedAt}','timestamptz') then (x.raw#>>'{_serverAudit,savedAt}')::timestamptz end,
      case when pg_input_is_valid(x.raw#>>'{audit,savedAt}','timestamptz') then (x.raw#>>'{audit,savedAt}')::timestamptz end,
      x.updated_at),x.id
  loop
    if t.type='출고' and t.raw->>'_erpRawOutbound'='true' then seen_raw:=true;end if;
    count_text:=case when t.type='박스기준' then t.raw->>'boxCountAfter' else t.raw->>'boxCount' end;
    if seen_raw and t.type='재고조정' and nullif(count_text,'') is null then continue;end if;
    if t.type='박스기준' then
      if coalesce(count_text,'')~'^[0-9]{1,12}(\.0+)?$' then running:=count_text::numeric;end if;
    elsif coalesce(count_text,'')!~'^[0-9]{1,12}(\.0+)?$' then running:=null;
    elsif t.type in('출고','사용') or (t.type='재고조정' and t.weight<0) or (t.type='재고이동' and t.from_location=p_site) then
      if running>=0 and running<count_text::numeric and not seen_raw then running:=null;
      else running:=running-count_text::numeric;end if;
    else running:=running+count_text::numeric;
    end if;
  end loop;
  return running;
end;
$$;
revoke all on function pda_private.erp_raw_outbound_box_balance(text,text) from public,anon,authenticated;

create or replace function public.dbmt_erp_get_bulk_outbound_raw_stock(p_token text,p_sources jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if public.dbmt_erp_session_user(p_token) is null then
    return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자 로그인이 만료되었습니다.');
  end if;
  if public.dbmt_erp_has_permission(p_token,'transactions','view') is not true or
     (public.dbmt_erp_has_permission(p_token,'transactions','create') is not true and
      public.dbmt_erp_has_permission(p_token,'transactions','update') is not true) then
    return jsonb_build_object('ok',false,'code','permission_denied','message','거래내역 조회·등록 또는 수정 권한이 필요합니다.');
  end if;
  if jsonb_typeof(p_sources) is distinct from 'array' then raise exception '출고 재고원본을 올바른 목록으로 조회해주세요.';end if;
  if jsonb_array_length(p_sources)>500 or exists(select 1 from jsonb_array_elements(p_sources) r
    where jsonb_typeof(r) is distinct from 'object' or jsonb_typeof(r->'stockRowId') is distinct from 'string'
      or length(btrim(r->>'stockRowId')) not between 1 and 120
      or (r ? 'stockLocation' and jsonb_typeof(r->'stockLocation') not in ('string','null'))) then
    raise exception '출고 재고원본은 한 번에 500건까지 올바른 목록으로 조회해주세요.';
  end if;
  return (with requested as (
    select distinct btrim(r->>'stockRowId') source,coalesce(nullif(btrim(r->>'stockLocation'),''),'가공장') site
    from jsonb_array_elements(p_sources)r
  ), eligible as (
    select source,site,pda_private.balance(source,site) kg,pda_private.erp_raw_outbound_box_balance(source,site) boxes,
      (select count(*) from pda_private.raw_packages p where p.source_id=source and p.location=site and p.state='in_stock') held
    from requested where pda_private.is_erp_raw_outbound_source(source) and exists(select 1 from public.transactions t
      where t.deleted_at is null and coalesce(t.raw->>'stockRowId','')<>'' and t.raw->>'stockRowId'=source and
        ((t.type='입고' and coalesce(nullif(t.stock_location,''),'가공장')=site) or (t.type='재고이동' and t.to_location=site)))
  ) select jsonb_build_object('ok',true,'rows',coalesce(jsonb_agg(jsonb_build_object(
    'stockRowId',source,'stockLocation',site,'isPdaRaw',true,'bookWeight',kg,'bookBoxes',boxes,'linkedBoxes',held,
    'availableWeight',kg,'reservedBoxes',0) order by source,site),'[]'::jsonb)) from eligible);
end;
$$;
notify pgrst,'reload schema';
