// Offline PGlite only. The users, sessions, PIN and shipment guard are fixtures.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const sql=file=>fs.readFileSync(path.join(__dirname,'..','supabase',file),'utf8');

async function test(db){
  await db.exec(sql('schema-core.sql'));
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema pda_private;
    create table erp_roles(id int primary key,code text,active boolean default true);
    create table erp_users(id uuid primary key default gen_random_uuid(),login_id text,display_name text,
      role_id int,active boolean default true,failed_attempts int default 0);
    insert into erp_roles(id,code) values (1,'system_admin'),(2,'staff');
    insert into erp_users(login_id,display_name,role_id) values ('boss','테스트 관리자',1),('staff','테스트 직원',2);
    create table erp_user_sessions(token text primary key,user_id uuid);
    insert into erp_user_sessions select 'existing-session',id from erp_users where login_id='boss';
    create function public.dbmt_erp_login(text,text) returns jsonb language plpgsql as $$
    begin
      if $2 is distinct from '8372' then
        update public.erp_users set failed_attempts=failed_attempts+1 where login_id=$1;
        return jsonb_build_object('ok',false,'message','인증 실패');
      end if;
      insert into public.erp_user_sessions select 'temporary-token',id from public.erp_users where login_id=$1;
      return jsonb_build_object('ok',true,'token','temporary-token');
    end $$;
    create function public.dbmt_erp_session_user(text) returns uuid language sql as $$
      select user_id from public.erp_user_sessions where token=$1 $$;
    create function public.dbmt_erp_logout(text) returns boolean language sql as $$
      delete from public.erp_user_sessions where token=$1 returning true $$;
    create function public.dbmt_check_label_print_pin(text) returns boolean language sql as $$ select $1='9461' $$;
    create function public.dbmt_safe_numeric(text) returns numeric language sql as $$ select $1::numeric $$;
    create table label_production_completions(work_order_id text primary key,production_id text);
    create table submaterial_usages(id text,production_id text,qty numeric,updated_at timestamptz default now(),deleted_at timestamptz);
    create function public.dbmt_label_completion_status() returns jsonb language sql as $$ select '[]'::jsonb $$;
    create function public.dbmt_validate_production_stock_rows(jsonb,text) returns void language plpgsql as $$
    begin
      if exists(select from transactions where prod_id=$2 and type='출고' and deleted_at is null) then
        raise exception '출고된 재고입니다.';
      end if;
    end $$;
    insert into production_entries(id,work_date,raw) values
      ('prod','2026-12-21','{"job_no":4,"outputs":[{"product":"후지","qty":10,"lot":"A","boxCount":1},
        {"product":"돈민찌","qty":"5.84","lot":"B","boxCount":1}]}');
    insert into label_production_completions values ('order','prod');
    insert into transactions(id,prod_id,type) values ('stock','prod','입고');
    insert into submaterial_usages(id,production_id,qty) values ('usage','prod',1);
  `);
  // Use the original soft-delete routine without installing unrelated triggers or the PDA stack.
  const legacy=sql('migrations/20260915090000_label_production_cancel.sql');
  await db.exec(legacy.slice(legacy.indexOf('create or replace function public.dbmt_label_cancel_production('),
    legacy.indexOf('revoke all on function public.dbmt_submaterial_write_lock')));
  await db.exec(sql('migrations/20261222061202_label_cancel_admin_approval.sql'));
  const rows=async(q,params=[])=>(await db.query(q,params)).rows;
  async function rpc(name,args){
    await db.exec('set role anon');
    try{
      const params=args.map((_,i)=>'$'+(i+1)).join(',');
      return (await rows(`select public.dbmt_label_cancel_${name}(${params}) result`,args))[0].result;
    }finally{await db.exec('reset role');}
  }
  const target=['9461','order','prod'];
  const preview=()=>rpc('preview',target);
  const approve=(version,user='boss',password='8372')=>rpc('production_approved',[...target,version,user,password]);
  const checkSessions=async()=>assert.deepEqual(await rows('select token from erp_user_sessions'),[{token:'existing-session'}]);
  async function unchanged(){
    for(const table of ['production_entries','transactions','submaterial_usages']){
      assert.deepEqual(await rows(`select id from ${table} where deleted_at is not null`),[]);
    }
    assert.deepEqual(await rows('select action from change_logs'),[]);
    await checkSessions();
  }
  for(const role of ['anon','authenticated']){
    const [priv]=await rows("select has_function_privilege($1,'pda_private.dbmt_label_cancel_production(text,text,text)','execute') allowed",[role]);
    assert.equal(priv.allowed,false);
  }
  const outputs=[{product:'후지',qty:10,lot:'A',boxCount:1},{product:'돈민찌',qty:5.84,lot:'B',boxCount:1}];
  const initial=await preview();
  assert.ok(initial.version);
  assert.deepEqual(initial,{ok:true,workOrderId:'order',productionId:'prod',date:'2026-12-21',jobNo:'4',outputs,version:initial.version});
  await assert.rejects(()=>rpc('production',target),/시스템 관리자 승인/);
  await assert.rejects(()=>rpc('preview',['bad','order','prod']),/PIN/);
  await assert.rejects(()=>rpc('preview',['9461','order','other']),/전송 상태/);
  await assert.rejects(()=>rpc('production_approved',['bad','order','prod',initial.version,'boss','8372']),/PIN/);
  await assert.rejects(()=>approve(''),/먼저 확인/);
  assert.deepEqual(await approve(initial.version,'boss','0000'),{ok:false,message:'인증 실패'});
  assert.deepEqual(await rows("select failed_attempts from erp_users where login_id='boss'"),[{failed_attempts:1}]);
  const denied=await approve(initial.version,'staff');
  assert.equal(denied.ok,false);assert.match(denied.message,/시스템 관리자/);
  await unchanged();
  await db.exec("update production_entries set raw=jsonb_set(raw,'{job_no}','5')");
  await assert.rejects(()=>approve(initial.version),/변경되었습니다/);
  const revised=await preview();
  await db.exec('update submaterial_usages set qty=2');
  await assert.rejects(()=>approve(revised.version),/변경되었습니다/);
  const latest=await preview();
  await db.exec("insert into transactions(id,prod_id,type) values ('ship','prod','출고')");
  await assert.rejects(()=>approve(latest.version),/출고된 재고/);
  await unchanged();
  await db.exec("delete from transactions where id='ship'");
  const result=await approve(latest.version);
  assert.equal(result.ok,true);assert.equal(result.productionId,'prod');
  assert.equal(result.deletedTransactions,1);assert.equal(result.deletedUsages,1);
  for(const table of ['production_entries','transactions','submaterial_usages']){
    assert.deepEqual(await rows(`select deleted_at is not null as removed from ${table}`),[{removed:true}]);
  }
  await assert.rejects(()=>approve(latest.version),/전송 상태/);
  await checkSessions();
  const [admin]=await rows("select id from erp_users where login_id='boss'");
  const logs=await rows("select entity_id,summary,payload from change_logs where action='라벨 전송 취소 승인'");
  assert.equal(logs.length,1);assert.equal(logs[0].entity_id,'prod');assert.match(logs[0].summary,/2026-12-21 #5/);
  assert.deepEqual(logs[0].payload,{userId:admin.id,loginId:'boss',displayName:'테스트 관리자',roleCode:'system_admin',
    authMode:'label_admin_approval',workOrderId:'order',productionId:'prod',outputs});
  assert.doesNotMatch(JSON.stringify([logs,result,denied]),/temporary-token|existing-session|"8372"|"9461"|"password"|"pin"|"token"/i);
  console.log('PASS: cancellation preview, old API and role blocks, login failure, stale production/usage, shipment, approval, audit and session cleanup');
}
const db=new PGlite();
test(db).catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>db.close());
