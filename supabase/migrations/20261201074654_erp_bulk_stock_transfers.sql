-- Receipts outlive edits and deletions of the individual ledger entries.
create table pda_private.erp_stock_transfer_batches (
  request_id uuid primary key,
  actor_id uuid not null,
  rows_hash text not null,
  saved_at timestamptz not null default now()
);
revoke all on pda_private.erp_stock_transfer_batches from public, anon, authenticated;

-- Legacy rows have no persistent stock ID. The ERP stock ledger replays them
-- in the snapshot's order, including old FIFO allocations and box baselines.
-- Only bulk transfers involving those rows need this optimistic revision.
create function pda_private.erp_transfer_stock_revision()
returns text language sql stable set search_path='' as $$
  select md5(coalesce(string_agg(t.id||':'||t.xmin::text,',' order by t.id),''))
  from public.transactions t where t.deleted_at is null;
$$;
revoke all on function pda_private.erp_transfer_stock_revision() from public, anon, authenticated;

-- Minimum known closing box balance on and after a proposed transfer date.
-- Unknown counts stay unknown until an explicit box baseline establishes them.
create function pda_private.erp_transfer_box_floor(p_source text,p_site text,p_date date)
returns numeric language plpgsql stable set search_path='' as $$
declare
  posting record;
  running numeric:=0;
  minimum numeric;
  previous_day date;
begin
  for posting in
    select coalesce(t.date,p_date) as movement_day,t.type,t.weight,
      case when t.type='박스기준' then t.raw->>'boxCountAfter' else t.raw->>'boxCount' end as boxes,
      coalesce(nullif(t.from_location,''),'가공장') as from_site
    from public.transactions t where t.deleted_at is null and coalesce(t.raw->>'stockRowId','')<>''
      and t.raw->>'stockRowId'=p_source and t.raw->'_pdaProvisional' is distinct from 'true'::jsonb and (
        (t.type in ('입고','생산입고','재고조정','박스기준','출고','사용') and coalesce(nullif(t.stock_location,''),'가공장')=p_site)
        or (t.type='재고이동' and p_site in (t.from_location,t.to_location)))
    order by 1,(t.type not in ('입고','생산입고')),coalesce(
      case when pg_input_is_valid(t.raw->>'transferBatchSavedAt','timestamptz') then (t.raw->>'transferBatchSavedAt')::timestamptz end,
      case when pg_input_is_valid(t.raw#>>'{_serverAudit,savedAt}','timestamptz') then (t.raw#>>'{_serverAudit,savedAt}')::timestamptz end,t.updated_at),t.id
  loop
    if posting.movement_day>p_date and posting.movement_day is distinct from previous_day then
      minimum:=least(minimum,running);
    end if;
    previous_day:=posting.movement_day;
    if posting.type='박스기준' then
      if coalesce(posting.boxes,'')~'^[0-9]{1,12}(\.0+)?$' then running:=posting.boxes::numeric; end if;
    elsif coalesce(posting.boxes,'')!~'^[0-9]{1,12}(\.0+)?$' then
      running:=null;
    elsif posting.type in ('출고','사용') or (posting.type='재고조정' and posting.weight<0)
      or (posting.type='재고이동' and posting.from_site=p_site) then
      running:=running-posting.boxes::numeric;
      if running<0 then running:=null; end if;
    else
      running:=running+posting.boxes::numeric;
    end if;
  end loop;
  return least(minimum,running);
end;
$$;
revoke all on function pda_private.erp_transfer_box_floor(text,text,date) from public,anon,authenticated;

create function public.dbmt_erp_get_transfer_legacy_snapshot(p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform public.dbmt_erp_authorize_legacy(p_token,'transactions','view');
  perform public.dbmt_erp_authorize_legacy(p_token,'transactions','create');
  return (select jsonb_build_object('ok',true,'legacyRevision',pda_private.erp_transfer_stock_revision(),
    'transactions',coalesce(jsonb_agg(t.raw||jsonb_build_object('id',t.id) order by t.date nulls last,t.id),'[]'::jsonb))
    from public.transactions t where t.deleted_at is null);
end;
$$;

create function public.dbmt_erp_save_stock_transfer_batch(p_token text,p_request_id uuid,p_rows jsonb,p_legacy_revision text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=public.dbmt_erp_session_user(p_token);
  receipt pda_private.erp_stock_transfer_batches%rowtype;
  row_hash text;
  batch_saved_at timestamptz;
  move_day date;
  from_site text;
  to_site text;
  entry jsonb;
  source text;
  origin_row public.transactions%rowtype;
  unit_cost numeric;
  quantity numeric;
  boxes numeric;
  box_balance numeric;
  weight_floor numeric;
  reserved_weight numeric;
  reserved_boxes numeric;
  saved_rows jsonb;
  writes jsonb:='[]'::jsonb;
  result jsonb;
  replay boolean;
begin
  if actor is null then
    return jsonb_build_object('ok',false,'code','session_expired','message','개인 사용자 로그인이 만료되었습니다.');
  end if;
  if public.dbmt_erp_has_permission(p_token,'transactions','view') is not true then
    return public.dbmt_erp_permission_denied(actor,'transactions','view');
  end if;
  if public.dbmt_erp_has_permission(p_token,'transactions','create') is not true then
    return public.dbmt_erp_permission_denied(actor,'transactions','create');
  end if;
  if p_request_id is null or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception '재고이동 요청번호와 이동 목록을 확인해주세요.';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 500 then
    raise exception '이동할 재고를 1~500건 선택해주세요.';
  end if;

  row_hash:=encode(extensions.digest(p_rows::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(36100910);
  select * into receipt from pda_private.erp_stock_transfer_batches where request_id=p_request_id;
  replay:=found;
  if replay then
    if receipt.actor_id<>actor or receipt.rows_hash<>row_hash then
      raise exception '이미 사용한 요청번호입니다. 같은 재고이동만 다시 확인할 수 있습니다.';
    end if;
  else
    move_day:=public.dbmt_safe_date(p_rows#>>'{0,date}');
    from_site:=nullif(btrim(p_rows#>>'{0,fromLocation}'),'');
    to_site:=nullif(btrim(p_rows#>>'{0,toLocation}'),'');
    if move_day is null or from_site is null or to_site is null or from_site=to_site
       or '물류창고(한국푸드)' in (from_site,to_site) then
      raise exception '이동일과 서로 다른 출발·도착 지점을 선택해주세요.';
    end if;
    if exists(select 1 from jsonb_array_elements(p_rows) e where jsonb_typeof(e) is distinct from 'object'
      or coalesce(length(btrim(e->>'id')),0) not between 1 and 120
      or nullif(btrim(e->>'product'),'') is null or nullif(btrim(e->>'sourceStockKey'),'') is null
      or (nullif(e->>'stockRowId','') is null and nullif(e->>'transferSourceLedgerKey','') is null)
      or e->>'type' is distinct from '재고이동' or e->>'date' is distinct from move_day::text
      or e->>'stockLocation' is distinct from from_site or e->>'fromLocation' is distinct from from_site
      or e->>'toLocation' is distinct from to_site
      or jsonb_typeof(e->'weight') is distinct from 'number'
      or public.dbmt_safe_numeric(e->>'weight')<=0
      or public.dbmt_safe_numeric(e->>'weight')<>round(public.dbmt_safe_numeric(e->>'weight'),2)
      or (nullif(e->>'boxCount','') is not null and coalesce(e->>'boxCount','')!~'^[0-9]{1,12}(\.0+)?$')
      or exists(select 1 from jsonb_object_keys(e) k where left(k,1)='_' and k<>'_isUser')) then
      raise exception '재고이동의 품목·이동일·지점·중량·박스수를 확인해주세요.';
    end if;
    if exists(select 1 from jsonb_array_elements(p_rows) e group by e->>'id' having count(*)>1)
      or exists(select 1 from jsonb_array_elements(p_rows) e group by
        coalesce(nullif(e->>'stockRowId',''),e->>'transferSourceLedgerKey') having count(*)>1) then
      raise exception '같은 원본 재고를 중복 선택했습니다. 이동 목록을 확인해주세요.';
    end if;

    -- Older, untagged writes do not take the barcode advisory lock. The table
    -- lock also protects the create-only ID check against ordinary upserts.
    -- A concurrent writer may already hold its DML lock and await our PDA lock.
    begin
      lock table public.transactions in share row exclusive mode nowait;
    exception when lock_not_available then
      raise exception '다른 재고를 저장 중입니다. 잠시 후 다시 저장해주세요.';
    end;
    if exists(select 1 from jsonb_array_elements(p_rows) e join public.transactions t on t.id=e->>'id') then
      raise exception '이미 사용 중인 거래번호가 있습니다. 이동 목록을 다시 확인해주세요.';
    end if;
    if exists(select 1 from jsonb_array_elements(p_rows) e where nullif(e->>'stockRowId','') is null)
      and p_legacy_revision is distinct from pda_private.erp_transfer_stock_revision() then
      raise exception '원본 재고가 변경되었습니다. 재고를 다시 확인하고 저장해주세요.';
    end if;

    batch_saved_at:=clock_timestamp();
    for entry in select e from jsonb_array_elements(p_rows) e loop
      entry:=entry||jsonb_build_object('transferBatchId',p_request_id,'transferBatchSavedAt',batch_saved_at);
      quantity:=(entry->>'weight')::numeric;
      boxes:=nullif(entry->>'boxCount','')::numeric;
      source:=nullif(entry->>'stockRowId','');
      if source is null then
        -- Additionally bound legacy debits by the actual positive postings
        -- for this material and LOT. Exact bucket/box allocation is calculated
        -- on the matching, locked revision by the shared stock ledger.
        select coalesce(sum(greatest(0,pda_private.movement_delta(to_jsonb(t),from_site))),0)
          into weight_floor from public.transactions t
          where t.deleted_at is null and coalesce(t.raw->>'stockRowId','')=''
            and btrim(t.product)=btrim(entry->>'product') and coalesce(btrim(t.lot),'')=coalesce(btrim(entry->>'lot'),'')
            and t.date<=move_day;
        if quantity>weight_floor then
          raise exception '% 재고의 이동일 기준 중량이 부족합니다.',entry->>'product';
        end if;
        writes:=writes||jsonb_build_array(entry);
        continue;
      end if;

      select t.* into origin_row from public.transactions t where t.deleted_at is null
        and t.type in ('입고','생산입고') and coalesce(t.raw->>'stockRowId','')<>'' and t.raw->>'stockRowId'=source
        and btrim(t.product)=btrim(entry->>'product') and coalesce(btrim(t.lot),'')=coalesce(btrim(entry->>'lot'),'');
      if not found then
        raise exception '%의 재고원본이 변경되었습니다. 재고를 다시 선택해주세요.',entry->>'product';
      end if;
      unit_cost:=case when origin_row.price>0 then origin_row.price else coalesce(
        replace(substring(origin_row.note from '(?:입고단가|단가)\s*[:：]?\s*([0-9,]+)'),',','')::numeric,
        round(greatest(0,origin_row.amount)/nullif(origin_row.weight,0)),0) end;
      entry:=entry||jsonb_build_object('price',unit_cost,'stockUnitPrice',unit_cost,'amount',round(unit_cost*quantity),
        'origin',coalesce(origin_row.origin,''),'packunit',coalesce(origin_row.packunit,''))
        || coalesce((select jsonb_object_agg(k,origin_row.raw->k) from unnest(array[
          'brand','grade','factoryNo','labelProductId','productCode','nationalPartCode','nationalPartName','taxType']) k
          where nullif(btrim(origin_row.raw->>k),'') is not null),'{}'::jsonb);
      with daily as (
        select greatest(t.date,move_day) as movement_date,sum(pda_private.movement_delta(to_jsonb(t),from_site)) delta
        from public.transactions t where t.deleted_at is null and t.raw->>'stockRowId'=source
          and coalesce(t.raw->>'stockRowId','')<>'' and t.raw->'_pdaProvisional' is distinct from 'true'::jsonb
        group by 1
        union all select move_day,0::numeric
      ), running as (
        select sum(sum(delta)) over(order by movement_date) balance from daily group by movement_date
      ) select min(balance) into weight_floor from running;
      select coalesce(sum(p.weight),0),count(*) into reserved_weight,reserved_boxes from (
        select r.weight from pda_private.raw_packages r where r.source_id=source and r.location=from_site and r.state='in_stock'
        union all select u.weight from public.pda_packages u where u.source_stock_row_id=source and u.location=from_site and u.state='in_stock'
      ) p;
      if quantity>weight_floor+0.005 then
        raise exception '%의 이동일 이후 재고 중량이 부족합니다. 중량을 다시 확인해주세요.',entry->>'product';
      end if;
      if quantity+reserved_weight>pda_private.balance(source,from_site)+0.005 then
        raise exception '%의 PDA 등록 박스는 PDA에서 이동해주세요. 이동 가능한 중량을 확인해주세요.',entry->>'product';
      end if;
      if boxes is not null then
        if boxes>pda_private.erp_transfer_box_floor(source,from_site,move_day) then
          raise exception '%의 이동일 이후 재고 박스수가 부족합니다. 박스수를 확인해주세요.',entry->>'product';
        end if;
        box_balance:=pda_private.product_transfer_box_balance(source,from_site);
        if boxes>greatest(0,box_balance-reserved_boxes) and box_balance is not null then
          raise exception '%의 이동 가능한 박스수가 부족합니다. 박스수를 확인해주세요.',entry->>'product';
        end if;
      end if;
      writes:=writes||jsonb_build_array(entry);
    end loop;

    result:=public.dbmt_erp_save_transactions(p_token,writes,'[]'::jsonb);
    if result->>'ok' is distinct from 'true' then return result; end if;
    insert into pda_private.erp_stock_transfer_batches(request_id,actor_id,rows_hash)
      values(p_request_id,actor,row_hash);
  end if;
  select coalesce(jsonb_agg(t.raw||jsonb_build_object('id',t.id) order by n),'[]'::jsonb) into saved_rows
    from jsonb_array_elements(p_rows) with ordinality a(e,n)
    join public.transactions t on t.id=e->>'id' and t.deleted_at is null;
  return jsonb_build_object('ok',true,'transactions',jsonb_array_length(p_rows),'rows',saved_rows,'alreadySaved',replay);
end;
$$;
revoke all on function public.dbmt_erp_get_transfer_legacy_snapshot(text),
  public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.dbmt_erp_get_transfer_legacy_snapshot(text),
  public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text) to anon,authenticated;
notify pgrst,'reload schema';
