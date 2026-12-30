-- A formally voided shipment can release a product correction, not a stock
-- split. Keep the original PDA events, cancellation evidence and label IDs.
do $patch$
declare
  d text;
  a text;
  b text;
begin
  d:=replace(pg_get_functiondef('label_stock_private.snapshot(text,text)'::regprocedure),E'\r\n',E'\n');

  -- The preceding checks already require the current package to be in stock
  -- on this production's original row and at its original site. Every use
  -- must be a matching, cancelled shipment. A return is not a cancellation.
  a:=$a$      when exists(select 1 from public.pda_package_events ev where ev.label_id=e#>>'{label,id}' and ev.action<>'receive')
        or exists(select 1 from public.transactions t where t.raw ? '_pdaLabelId'
          and t.raw->>'_pdaLabelId'=e#>>'{label,id}' and t.deleted_at is null) then '사용 이력'$a$;
  b:=$b$      when exists(select 1 from public.pda_package_events ev
        where ev.label_id=e#>>'{label,id}' and ev.action<>'receive'
          and not exists(
            select 1 from pda_private.product_shipment_cancellations c
            join public.transactions t on t.id=c.transaction_id
            where ev.action='ship' and ev.label_id=p.label_id
              and c.event_id=ev.id and c.transaction_id=ev.transaction_id and c.batch_id=ev.batch_id
              and t.type='출고' and t.deleted_at is not null
              and t.raw->>'_pdaLabelId'=ev.label_id and t.raw->>'_pdaRequestId'=ev.batch_id::text
              and c.after_package->>'label_id'=p.label_id and c.after_package->>'state'='in_stock'
              and c.after_package->>'location'=p.location
              and c.after_package->>'source_stock_row_id'=c.after_package->>'original_stock_row_id'))
        or exists(select 1 from public.transactions t where t.raw ? '_pdaLabelId'
          and t.raw->>'_pdaLabelId'=e#>>'{label,id}' and t.deleted_at is null) then '사용 이력'
      when exists(select 1 from public.pda_package_events ev where ev.label_id=p.label_id and ev.action='ship')
        then '출고 취소'$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected label event check'; end if;
  d:=replace(d,a,b);

  a:=$a$'selectable',reason.locked='','lockReason',reason.locked$a$;
  b:=a||$b$,
      'productChangeAllowed',reason.locked in ('','출고 취소')$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected label flags'; end if;
  d:=replace(d,a,b);

  -- Preserve every shared guard (receipt, quantities, active movements,
  -- work orders and picks) before applying the split-only checks.
  a:=$a$  if v_reason is null and not exists(select 1 from jsonb_array_elements(v_labels) l where l->>'selectable'='true') then
    v_reason:='분리할 수 있는 미사용 라벨이 없습니다.';
  end if;$a$;
  if strpos(d,a)=0 or strpos(d,'  v_product_reason:=v_reason;')=0 then
    raise exception 'Unexpected shared label guard';
  end if;
  d:=replace(d,'  v_product_reason:=v_reason;', '');
  d:=replace(d,a,'  v_product_reason:=v_reason;'||E'\n'||a);

  a:=$a$if exists(select 1 from jsonb_array_elements(v_labels) l where l->>'selectable' is distinct from 'true') then$a$;
  b:=$b$if jsonb_array_length(v_labels)=0 or exists(select 1 from jsonb_array_elements(v_labels) l
      where l->>'productChangeAllowed' is distinct from 'true') then$b$;
  if strpos(d,a)=0 then raise exception 'Unexpected product change eligibility check'; end if;
  d:=replace(d,a,b);
  d:=replace(d,'이미 출고·이동·반품·중량분할 등으로 처리된 라벨입니다. 이 행에 품목을 변경할 수 있는 미사용 라벨이 없습니다.',
               '출고·이동·반품·중량분할 등으로 사용 중이거나 원래 재고로 복원이 확인되지 않은 라벨이 있어 품목을 변경할 수 없습니다.');
  execute d;

  -- The writer rebuilds the snapshot under the production/inventory locks.
  -- Never trust a client-supplied eligibility flag.
  d:=replace(pg_get_functiondef('label_stock_private.change_products(text,jsonb,text)'::regprocedure),E'\r\n',E'\n');
  a:=$a$where l->>'selectable' is distinct from 'true' or not exists($a$;
  b:=$b$where l->>'productChangeAllowed' is distinct from 'true' or not exists($b$;
  if strpos(d,a)=0 then raise exception 'Unexpected product change write guard'; end if;
  d:=replace(d,a,b);
  d:=replace(d,'분할 생산품에 연결된 미사용 라벨을 모두 확인할 수 없습니다.','분할 생산품의 모든 라벨이 품목 변경 가능한지 확인해주세요.');
  d:=replace(d,'생산입고 원본과 미사용 재고의','생산입고 원본과 현재 재고의');
  d:=replace(d,'미사용 라벨 생산품 %s건 변경','라벨 생산품 %s건 변경');
  execute d;
end;
$patch$;
