-- 물류창고 is the existing Korea Food inventory key, including in saved PDA retries.
create function pda_private.transfer_locations()
returns text[] language sql immutable security invoker set search_path='' as $$
  select array['가공장','물류창고','물류창고(동부축산)']::text[];
$$;
revoke all on function pda_private.transfer_locations() from public, anon, authenticated;

create or replace function pda_private.locations()
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(name order by name),'[]'::jsonb) from (
    select unnest(pda_private.transfer_locations()) as name
    union select name from public.business_sites where active and inventory_location
    union select nullif(btrim(v),'') from public.transactions t
      cross join lateral unnest(array[t.stock_location,t.from_location,t.to_location]) v
      where t.deleted_at is null
  ) s where name is not null;
$$;

-- Keep the posted request format, legacy defaults, source checks and all stock
-- protections. Change only the hard-coded two-site eligibility conditions.
do $patch$
declare
  change record;
  definition text;
begin
  for change in select * from (values
    ('pda_private.raw_commit_before_receipt_groups(text,uuid,text,text,uuid,date,jsonb,text,text,text,numeric,text)',
      $old$p_location in ('물류창고','가공장')$old$, 'p_location = any(pda_private.transfer_locations())'),
    ('public.dbmt_pda_raw_transfer_sources(text,text,text)',
      $old$p_from_location not in ('물류창고','가공장')$old$, 'p_from_location <> all(pda_private.transfer_locations())'),
    ('public.dbmt_pda_raw_transfer(text,uuid,date,jsonb,text,text,text,text,text,text)',
      $old$source_location not in ('물류창고','가공장') or target_location not in ('물류창고','가공장')$old$,
      'source_location <> all(pda_private.transfer_locations()) or target_location <> all(pda_private.transfer_locations())'),
    ('public.dbmt_pda_raw_transfer(text,uuid,date,jsonb,text,text,text,text,text,text)',
      '물류창고와 가공장 사이의 이동 방향을 선택해주세요.', '서로 다른 출발 지점과 도착 지점을 선택해주세요.'),
    ('public.dbmt_pda_transfer(text,uuid,text,text,date,jsonb,text)',
      $old$p_from_location not in ('가공장','물류창고') or p_to_location not in ('가공장','물류창고')$old$,
      'p_from_location <> all(pda_private.transfer_locations()) or p_to_location <> all(pda_private.transfer_locations())'),
    ('public.dbmt_pda_transfer(text,uuid,text,text,date,jsonb,text)',
      '가공장과 물류창고 사이의 이동 방향을 선택해주세요.', '서로 다른 출발 지점과 도착 지점을 선택해주세요.')
  ) as changes(signature, previous, replacement)
  loop
    definition := pg_get_functiondef(change.signature::regprocedure);
    if position(change.previous in definition) = 0 then
      raise exception 'Unexpected warehouse eligibility definition in %', change.signature;
    end if;
    execute replace(definition, change.previous, change.replacement);
  end loop;
end;
$patch$;
