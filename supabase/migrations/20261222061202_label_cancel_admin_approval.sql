-- Preserve all existing PDA, carryover, stock and submaterial checks. Only the
-- approved operation below can call the former PIN-only cancellation routine.
alter function public.dbmt_label_cancel_production(text,text,text) set schema pda_private;
revoke all on function pda_private.dbmt_label_cancel_production(text,text,text) from public,anon,authenticated;

-- Older open tabs must fail closed and give the operator a way to recover.
create function public.dbmt_label_cancel_production(p_pin text,p_work_order_id text,p_production_id text)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
begin
  raise exception '생산일보 전송 취소에는 시스템 관리자 승인이 필요합니다. 라벨전용 화면을 새로고침해주세요.';
end;
$fn$;

-- Read the actual posted outputs. The editable work order and printed labels
-- may no longer match corrections made to the production journal.
create function public.dbmt_label_cancel_preview(p_pin text,p_work_order_id text,p_production_id text)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  entry public.production_entries%rowtype;
  products jsonb;
  job_no text;
  version text;
begin
  if public.dbmt_check_label_print_pin(p_pin) is not true then
    raise exception '라벨전용 PIN이 맞지 않습니다.';
  end if;
  select p.* into entry
    from public.label_production_completions c
    join public.production_entries p on p.id=c.production_id
    where c.work_order_id=p_work_order_id and c.production_id=p_production_id and p.deleted_at is null;
  if not found then
    raise exception '연결된 생산일보가 없거나 전송 상태가 변경되었습니다. 새로고침해주세요.';
  end if;
  job_no:=coalesce(nullif(entry.raw->>'job_no',''),nullif(entry.raw->>'jobNo',''),entry.raw#>>'{key,1}','');
  if entry.work_date is null or btrim(job_no)=''
     or jsonb_typeof(entry.raw->'outputs') is distinct from 'array'
     or jsonb_array_length(entry.raw->'outputs')=0
     or exists(select from jsonb_array_elements(entry.raw->'outputs') o
        where coalesce(btrim(o->>'product'),'')='' or coalesce(public.dbmt_safe_numeric(o->>'qty'),0)<=0)
  then raise exception '생산일보의 작업일·작업번호·생산품명·중량을 확인해주세요.'; end if;
  select jsonb_agg(jsonb_build_object('product',o->>'product','qty',public.dbmt_safe_numeric(o->>'qty'),
           'lot',o->>'lot','boxCount',o->'boxCount') order by pos)
    into products from jsonb_array_elements(entry.raw->'outputs') with ordinality as rows(o,pos);
  version:=md5(jsonb_build_array(entry.id,entry.work_date,extract(epoch from entry.updated_at),
    entry.raw,(select jsonb_agg(jsonb_build_array(s.id,extract(epoch from s.updated_at),s.qty) order by s.id)
      from public.submaterial_usages s where s.production_id=entry.id and s.deleted_at is null))::text);
  return jsonb_build_object('ok',true,'workOrderId',p_work_order_id,'productionId',entry.id,'version',version,
    'date',to_char(entry.work_date,'YYYY-MM-DD'),'jobNo',job_no,'outputs',products);
end;
$fn$;

create function public.dbmt_label_cancel_production_approved(
  p_pin text,p_work_order_id text,p_production_id text,p_version text,p_login_id text,p_login_password text
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  auth_result jsonb;
  actor_id uuid;
  approver jsonb;
  reviewed jsonb;
  result jsonb;
begin
  if public.dbmt_check_label_print_pin(p_pin) is not true then
    raise exception '라벨전용 PIN이 맞지 않습니다.';
  end if;
  if nullif(btrim(p_version),'') is null or nullif(btrim(p_work_order_id),'') is null
     or nullif(btrim(p_production_id),'') is null then
    raise exception '취소할 생산일보를 먼저 확인해주세요.';
  end if;
  -- Use normal ERP login throttling. Do not roll back failed-attempt counters.
  -- The approval session is consumed inside this transaction, never returned.
  auth_result:=public.dbmt_erp_login(p_login_id,p_login_password);
  if auth_result->>'ok' is distinct from 'true' or nullif(auth_result->>'token','') is null then
    return jsonb_build_object('ok',false,'message',coalesce(auth_result->>'message','관리자 인증에 실패했습니다.'));
  end if;
  actor_id:=public.dbmt_erp_session_user(auth_result->>'token');
  if public.dbmt_erp_logout(auth_result->>'token') is not true then
    raise exception '승인용 로그인을 종료할 수 없습니다.';
  end if;
  select jsonb_build_object('userId',u.id,'loginId',u.login_id,'displayName',u.display_name,'roleCode',r.code)
    into approver from public.erp_users u join public.erp_roles r on r.id=u.role_id
    where u.id=actor_id and u.active and r.active and r.code='system_admin' for share of u,r;
  if not found then
    return jsonb_build_object('ok',false,'message','ERP 시스템 관리자 계정으로 승인해주세요.');
  end if;
  -- Match the existing cancellation lock order and check the reviewed version
  -- again under lock. A replacement production can never inherit approval.
  perform pg_advisory_xact_lock(36100910);
  perform pg_advisory_xact_lock(40100914);
  perform 1 from public.label_production_completions where work_order_id=p_work_order_id for update;
  perform 1 from public.production_entries where id=p_production_id for update;
  reviewed:=public.dbmt_label_cancel_preview(p_pin,p_work_order_id,p_production_id);
  if reviewed->>'version' is distinct from p_version then
    raise exception '확인 후 생산일보나 부자재 사용 내역이 변경되었습니다. 다시 확인하고 승인해주세요.';
  end if;
  result:=pda_private.dbmt_label_cancel_production(p_pin,p_work_order_id,p_production_id);
  if result->>'ok' is distinct from 'true' or result->>'productionId' is distinct from p_production_id
     or not exists(select from public.production_entries where id=p_production_id and deleted_at is not null)
  then raise exception '생산일보 전송 취소 결과가 일치하지 않습니다.'; end if;
  insert into public.change_logs(entity,action,entity_id,summary,payload)
    values('생산일보','라벨 전송 취소 승인',p_production_id,
      concat(reviewed->>'date',' #',reviewed->>'jobNo',' 전송 취소 승인 · ',approver->>'displayName'),
      approver || jsonb_build_object('authMode','label_admin_approval','workOrderId',p_work_order_id,
        'productionId',p_production_id,'outputs',reviewed->'outputs'));
  return result;
end;
$fn$;
revoke all on function public.dbmt_label_cancel_production(text,text,text),
  public.dbmt_label_cancel_preview(text,text,text),
  public.dbmt_label_cancel_production_approved(text,text,text,text,text,text) from public;
grant execute on function public.dbmt_label_cancel_production(text,text,text),
  public.dbmt_label_cancel_preview(text,text,text),
  public.dbmt_label_cancel_production_approved(text,text,text,text,text,text) to anon,authenticated;
notify pgrst,'reload schema';
