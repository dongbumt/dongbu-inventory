// Run locally with @electric-sql/pglite. No remote connection or real employee records.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const sql=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261231071820_leave_batch_payment_guard.sql'),'utf8');

async function run(db){
  await db.exec(`
    create role anon;
    create role authenticated;
    create table public.app_data(key text primary key,payload jsonb);
    create function public.dbmt_erp_session_user(text) returns int language sql as
      $$ select case when $1 in ('writer','reader') then 1 end $$;
    create function public.dbmt_erp_has_permission(text,text,text) returns boolean language sql as
      $$ select $1='writer' or $3='view' $$;
    create function public.dbmt_erp_save_app_data(text,jsonb) returns jsonb language plpgsql as $$
      begin
        update public.app_data set payload=$2->'employees' where key='employees';
        return jsonb_build_object('ok',current_setting('fixture.fail',true) is distinct from 'yes');
      end $$;
  `);
  // The local clock may still be in December. Exercise the January payroll boundary.
  await db.exec(sql.replace("(now() at time zone 'Asia/Seoul')::date","date '2027-01-05'"));
  const initial={employees:['a','b','c'].map(id=>({id,hireDate:'2025-01-10',leaveBook:{rates:[{from:'2025-01-10',hours:8,rate:10000}]}})),
    leaveRecs:[],leaveDeductRecs:[]};
  initial.employees[0].leaveBook.history=[{label:'prior'}];
  initial.employees[0].leaveBook.payments=[{id:'prior',key:'2026-annual',amount:40000,date:'2026-12-31'}];
  initial.employees[0].leaveBook.rates.push({from:'2027-01-01',hours:8,rate:13000});
  const changes=['a','b'].map(id=>({id,entries:[{id:id+'1',key:'2025-monthly',date:'2027-01-05',expires:'2026-01-09',
    type:'정산',amount:80000,days:1,terms:initial.employees[0].leaveBook.rates[0]}],audit:{label:'test'}}));
  changes[0].entries.push({...changes[0].entries[0],id:'a2',key:'2026-annual',expires:'2026-12-31',amount:40000});
  for(const [key,value] of Object.entries(initial))
    await db.query('insert into app_data values ($1,$2::jsonb)',[key,JSON.stringify(value)]);
  const read=async()=> (await db.query("select payload from app_data where key='employees'")).rows[0].payload;
  const save=async(token,rows=changes,expected=initial,date='2027-01-05')=>
    (await db.query('select public.dbmt_erp_record_leave_batch($1,$2,$3,$4,2026) as result',
      [token,JSON.stringify(expected),JSON.stringify(rows),date])).rows[0].result;
  await assert.rejects(save('reader'),/권한/);
  await assert.rejects(save('writer',changes,initial,'2999-01-01'),/지급일/);
  await assert.rejects(save('writer',changes,{...initial,leaveRecs:[{}]}),/변경/);
  const broken=structuredClone(changes);
  broken[1].entries[0].amount=-1;
  await assert.rejects(save('writer',broken),/지급액/);
  broken[1].entries[0].amount=160000;
  await assert.rejects(save('writer',broken),/지급액/);
  await assert.rejects(save('writer',[changes[0],changes[0]]),/지급 대상/);
  await db.exec("set fixture.fail='yes'");
  await assert.rejects(save('writer'),/저장/);
  assert.deepEqual(await read(),initial.employees);
  await db.exec("set fixture.fail='no'; set role anon");
  assert.deepEqual(await save('writer'),{ok:true,count:3});
  await assert.rejects(save('writer'),/변경/);
  await db.exec('reset role');
  const result=await read();
  const duplicated=structuredClone(changes);
  duplicated[0].entries[0].id='another';
  await assert.rejects(save('writer',[duplicated[0]],{...initial,employees:result}),/지급액/);
  assert.deepEqual(result[2],initial.employees[2]);
  assert.deepEqual(result[0].leaveBook.history,[{label:'prior'},{label:'test'}]);
  assert.deepEqual(result[0].leaveBook.payments,[...initial.employees[0].leaveBook.payments,...changes[0].entries]);
  assert.deepEqual(result[1].leaveBook.payments,changes[1].entries);
  console.log('Batch RPC permissions, stale snapshot, duplicate, all-or-nothing rollback and scoped append passed');
}

const db=new PGlite();
run(db).catch(e=>{console.error(e.message,e.where);process.exitCode=1}).finally(()=>db.close());
