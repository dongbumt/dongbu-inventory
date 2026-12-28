// Offline PGlite only. The label PIN and shipment guard are fixtures.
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
    -- Sequences record even rolled-back attempts to start an ERP session.
    create sequence public.login_calls;
    create function public.dbmt_erp_login(text,text) returns jsonb language plpgsql as $$
    begin
      perform nextval('public.login_calls');
      raise exception 'Unexpected ERP login';
    end $$;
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
  const migration=fs.readdirSync(path.join(__dirname,'..','supabase','migrations'))
    .filter(name=>/^\d{14}_label_cancel_without_admin\.sql$/.test(name)).sort().at(-1);
  assert.ok(migration,'Missing label cancellation migration');
  await db.exec(sql('migrations/'+migration));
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
  const confirm=version=>rpc('production_confirmed',[...target,version]);
  const checkNoLogin=async()=>assert.deepEqual(await rows('select is_called from login_calls'),[{is_called:false}]);
  async function unchanged(){
    for(const table of ['production_entries','transactions','submaterial_usages']){
      assert.deepEqual(await rows(`select id from ${table} where deleted_at is not null`),[]);
    }
    assert.deepEqual(await rows('select action from change_logs'),[]);
    await checkNoLogin();
  }
  for(const role of ['anon','authenticated']){
    const [priv]=await rows(`select has_schema_privilege($1,'pda_private','usage') as private_usage,
      has_function_privilege($1,'pda_private.dbmt_label_cancel_production(text,text,text)','execute') as raw_cancel,
      has_function_privilege($1,'public.dbmt_label_cancel_production_confirmed(text,text,text,text)','execute') as confirmed`,[role]);
    assert.deepEqual(priv,{private_usage:false,raw_cancel:false,confirmed:true});
  }
  const outputs=[{product:'후지',qty:10,lot:'A',boxCount:1},{product:'돈민찌',qty:5.84,lot:'B',boxCount:1}];
  const initial=await preview();
  assert.ok(initial.version);
  assert.deepEqual(initial,{ok:true,workOrderId:'order',productionId:'prod',date:'2026-12-21',jobNo:'4',outputs,version:initial.version});
  await assert.rejects(()=>rpc('production',target),/새로고침/);
  await assert.rejects(()=>rpc('preview',['bad','order','prod']),/PIN/);
  await assert.rejects(()=>rpc('preview',['9461','order','other']),/전송 상태/);
  await assert.rejects(()=>rpc('production_confirmed',['bad','order','prod',initial.version]),/PIN/);
  await assert.rejects(()=>rpc('production_confirmed',['9461','order','other',initial.version]),/전송 상태/);
  for(const version of [null,'','   '])await assert.rejects(()=>confirm(version),/확인/);
  await assert.rejects(()=>confirm('wrong'),/변경/);
  await unchanged();
  await db.exec("update production_entries set raw=jsonb_set(raw,'{job_no}','5')");
  await assert.rejects(()=>confirm(initial.version),/변경되었습니다/);
  const revised=await preview();
  await db.exec('update submaterial_usages set qty=2');
  await assert.rejects(()=>confirm(revised.version),/변경되었습니다/);
  const latest=await preview();
  await db.exec("insert into transactions(id,prod_id,type) values ('ship','prod','출고')");
  await assert.rejects(()=>confirm(latest.version),/출고된 재고/);
  await unchanged();
  await db.exec("delete from transactions where id='ship'");
  const result=await confirm(latest.version);
  assert.equal(result.ok,true);assert.equal(result.productionId,'prod');
  assert.equal(result.deletedTransactions,1);assert.equal(result.deletedUsages,1);
  for(const table of ['production_entries','transactions','submaterial_usages']){
    assert.deepEqual(await rows(`select deleted_at is not null as removed from ${table}`),[{removed:true}]);
  }
  await assert.rejects(()=>confirm(latest.version),/전송 상태/);
  await checkNoLogin();
  const logs=await rows('select entity_id,action,payload from change_logs');
  assert.equal(logs.length,1);assert.equal(logs[0].entity_id,'prod');assert.equal(logs[0].action,'라벨 전송 취소');
  const {authMode,workOrderId,transactionIds,submaterialUsageIds}=logs[0].payload;
  assert.deepEqual({authMode,workOrderId,transactionIds,submaterialUsageIds},
    {authMode:'label_pin',workOrderId:'order',transactionIds:['stock'],submaterialUsageIds:['usage']});
  assert.doesNotMatch(JSON.stringify([logs,result]),/"9461"|"password"|"pin"|"token"/i);
  console.log('PASS: cancellation with label PIN and preview only, no ERP login, stale production/usage, shipment guard, one cancellation and audit');
}
const db=new PGlite();
test(db).catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>db.close());
