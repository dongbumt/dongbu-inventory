// Offline only. Resolve @electric-sql/pglite via NODE_PATH or a local install.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const sql=file=>fs.readFileSync(path.join(__dirname,'..','supabase','migrations',file),'utf8');

async function test(db){
  await db.exec(`
    create role anon;
    create role authenticated;
    create table public.app_data(key text primary key,payload jsonb,updated_at timestamptz);
    create table public.label_production_completions(work_order_id text primary key,production_id text);
    create table public.production_entries(id text primary key,deleted_at timestamptz);
    create table public.change_logs(entity text,action text,summary text,payload jsonb);
    create function public.dbmt_erp_has_permission(text,text,text) returns boolean language sql as $$ select true $$;
    create function public.dbmt_erp_session_user(text) returns text language sql as $$ select 'qa'::text $$;
    create function public.dbmt_work_order_source_inputs(jsonb) returns jsonb language sql as $$ select '[]'::jsonb $$;
    insert into public.production_entries values ('prod',null),('legacy-prod',null),('missing-prod',null);
    insert into public.label_production_completions values ('done','prod'),('legacy','legacy-prod'),('missing','missing-prod');
    insert into public.app_data(key,payload) values ('workOrders','[]'),('other','[]');
  `);
  // Reuse the row writer without the unrelated bulk-import function patch.
  await db.exec(sql('20261019061037_work_order_row_sync.sql').split('do $migration$')[0]);
  await db.exec(sql('20261222061157_lock_completed_work_order_products.sql'));
  const done={id:'done',date:'2026-12-21',product:'후지(작업)',labelProductId:'p1',outputProductIds:['p1','p2']};
  const legacy={id:'legacy',date:done.date,product:done.product,labelProductId:'p1'};
  const other={...done,id:'other'};
  const read=async()=> (await db.query("select payload from public.app_data where key='workOrders'")).rows[0]?.payload;
  const replace=rows=>db.query("update public.app_data set payload=$1::jsonb where key='workOrders'",[JSON.stringify(rows)]);
  async function write(row,remove=false){
    const {rows:[{result}]}=await db.query(`select public.dbmt_erp_write_work_order('qa',$1::jsonb,
      public.dbmt_work_order_snapshot(payload)->'versions'->>($1::jsonb->>'id'),$2) result
      from public.app_data where key='workOrders'`,[JSON.stringify(row),remove]);
    assert.equal(result.ok,true);
  }
  async function blocked(action){
    const before=await read();
    await assert.rejects(action,/생산완료된 작업지시/);
    assert.deepEqual(await read(),before);
  }
  await replace([done,legacy,other]);
  await blocked(()=>write({...done,product:'다른 제품'}));
  await blocked(()=>write({...done,labelProductId:'p2'}));
  await blocked(()=>write({...done,outputProductIds:['p1']}));
  await blocked(()=>write({...done,outputProductIds:['p1','p2','p3']}));
  await blocked(()=>write(done,true));
  await blocked(()=>replace([other,legacy]));
  await blocked(()=>replace([other,legacy,{...done,product:'다른 제품'}]));
  await blocked(()=>db.exec("delete from public.app_data where key='workOrders'"));
  await write({...legacy,outputProductIds:['p1']});
  await write({...done,title:'작업명 수정',sourceInputs:[{inputWeight:3}]});
  await write({...other,product:'다른 제품'});
  await write(other,true);
  await db.exec("update public.app_data set payload='{}' where key='other'");
  assert.equal((await read()).find(row=>row.id==='done').title,'작업명 수정');
  await db.exec("update public.production_entries set deleted_at=now() where id='prod'");
  await write({...done,product:'취소 후 변경',labelProductId:'p3',outputProductIds:['p3']});
  await write(done,true);
  assert.deepEqual((await read()).map(row=>row.id),['legacy']);
  console.log('PASS: completed product/name/primary/extra/delete locks, row and bulk writes, metadata edits, unrelated rows, historical omissions, cancellation');
}
const db=new PGlite();
test(db).catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>db.close());
