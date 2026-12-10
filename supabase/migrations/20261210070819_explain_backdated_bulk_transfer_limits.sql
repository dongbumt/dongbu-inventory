-- Report which submitted source is short and on which closing date. Keep the
-- existing daily-balance calculation, reservation guards, locks and retry path.
do $migration$
declare
  definition text := pg_get_functiondef('public.dbmt_erp_save_stock_transfer_batch(text,uuid,jsonb,text)'::regprocedure);
  patch record;
begin
  for patch in select * from (values
    ('  weight_floor numeric;',
     '  weight_floor numeric;
  limiting_day date;
  entry_number integer := 0;
  entry_label text;'),
    ('    for entry in select e from jsonb_array_elements(p_rows) e loop',
     $new$    for entry,entry_number in select e,n from jsonb_array_elements(p_rows) with ordinality as r(e,n) order by n loop
      entry_label := format('%s번째 항목 · %s (LOT %s)',entry_number,entry->>'product',coalesce(nullif(entry->>'lot',''),'미기록'));$new$),
    ($old$raise exception '% 재고의 이동일 기준 중량이 부족합니다.',entry->>'product';$old$,
     $new$raise exception '%의 이동일 기준 중량이 부족합니다. %까지 입고 또는 이동으로 증가한 중량 % kg, 요청 % kg.',entry_label,move_day,trim_scale(weight_floor),trim_scale(quantity);$new$),
    ($old$select sum(sum(delta)) over(order by movement_date) balance from daily group by movement_date
      ) select min(balance) into weight_floor from running;$old$,
     $new$select movement_date,sum(sum(delta)) over(order by movement_date) balance from daily group by movement_date
      ) select balance,movement_date into weight_floor,limiting_day from running order by balance,movement_date limit 1;$new$),
    ($old$raise exception '%의 이동일 이후 재고 중량이 부족합니다. 중량을 다시 확인해주세요.',entry->>'product';$old$,
     $new$raise exception '%의 이동일 이후 재고 중량이 부족합니다. % % 마감 재고 % kg, 요청 % kg.%',
          entry_label,from_site,limiting_day,trim_scale(weight_floor),trim_scale(quantity),
          case when origin_row.type='생산입고' and origin_row.proddate is not null then format(' 생산일 %s · 원장 입고일 %s.',origin_row.proddate,origin_row.date)
               when origin_row.date is not null then format(' 원장 입고일 %s.',origin_row.date) else '' end;$new$),
    ($old$if boxes>pda_private.erp_transfer_box_floor(source,from_site,move_day) then
          raise exception '%의 이동일 이후 재고 박스수가 부족합니다. 박스수를 확인해주세요.',entry->>'product';$old$,
     $new$box_balance:=pda_private.erp_transfer_box_floor(source,from_site,move_day);
        if boxes>box_balance then
          raise exception '%의 이동일 이후 재고 박스수가 부족합니다. %부터 %의 최소 확인 재고 %박스, 요청 %박스.',
            entry_label,move_day,from_site,box_balance,boxes;$new$)
  ) changes(before_text,after_text)
  loop
    if length(definition)-length(replace(definition,patch.before_text,''))<>length(patch.before_text) then
      raise exception 'Unexpected bulk transfer RPC definition';
    end if;
    definition:=replace(definition,patch.before_text,patch.after_text);
  end loop;
  execute definition;
end;
$migration$;
