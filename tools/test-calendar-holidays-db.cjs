// Offline PostgreSQL regression test. Expose @electric-sql/pglite via NODE_PATH if needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {PGlite} = require('@electric-sql/pglite');

const migration = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations',
  '20270101130828_calendar_holidays.sql'), 'utf8');
const fixture = `
  create role anon;
  create role authenticated;
  create role service_role;
  create schema erp_session_private;
  create function erp_session_private.collect_write_session() returns trigger language plpgsql as
    $$ begin return null; end $$;
  create function erp_session_private.commit_write_sessions() returns trigger language plpgsql as
    $$ begin return null; end $$;
  create table public.change_logs (
    id bigserial primary key, at timestamptz default now(), entity text not null, action text not null,
    entity_id text, summary text, payload jsonb not null default '{}'
  );
  create table public.erp_roles (id uuid primary key, code text, active boolean);
  create table public.erp_users (
    id uuid primary key, login_id text, display_name text, role_id uuid references public.erp_roles, active boolean
  );
  insert into public.erp_roles values
    ('00000000-0000-0000-0000-000000000001','system_admin',true),
    ('00000000-0000-0000-0000-000000000002','staff',true);
  insert into public.erp_users
    select gen_random_uuid(),t.token,'가상 직원',r.id,t.token <> 'inactive'
    from (values ('admin'),('no-view'),('inactive'),('schedule'),('attendance')) t(token)
    join public.erp_roles r on r.code=case when t.token in ('schedule','attendance') then 'staff' else 'system_admin' end;
  create function public.dbmt_erp_session_user(text) returns uuid language sql as $$
    select u.id from public.erp_users u join public.erp_roles r on r.id=u.role_id
    where u.login_id=$1 and u.active and r.active
  $$;
  create function public.dbmt_erp_has_permission(text,text,text) returns boolean language sql as $$
    select public.dbmt_erp_session_user($1) is not null and $3='view'
      and $2 in ('schedule','attendance') and ($1='admin' or $1=$2)
  $$;
  -- Stand-ins capture jobs and requests in memory. No HTTP client or scheduler is started.
  create schema cron;
  create table cron.jobs(id bigserial,job text,spec text,command text);
  create function cron.schedule(text,text,text) returns bigint language sql as $$
    insert into cron.jobs(job,spec,command) values ($1,$2,$3) returning id
  $$;
  create schema net;
  create table net.requests(id bigserial,body jsonb);
  create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int)
    returns bigint language sql as $$
      insert into net.requests(body) values ($3) returning id
    $$;
`;

async function test(db) {
  await db.exec(fixture);
  await db.exec(migration.replace(/^create extension if not exists (pg_cron|pg_net) with schema \w+;/gm,''));
  const rpc = async (sql, params) => (await db.query('select public.' + sql + ' as data', params)).rows[0].data;
  const read = token => rpc('dbmt_erp_read_calendar_holidays($1)', [token]);
  const day = '2027-01-27';
  const save = (token, action, name, revision, date=day) =>
    rpc('dbmt_erp_set_calendar_holiday($1,$2,$3,$4,$5)', [token,date,action,name,revision]);
  const reject = async promise => {
    const result = await promise;
    assert.equal(result.ok, false);
    assert.ok(result.message);
  };
  await db.exec('set role anon');
  const initial = await read('admin');
  assert.equal(initial.ok,true);
  assert.equal(initial.revision,0);
  assert.equal(initial.status,'pending');
  assert.deepEqual(initial.publicDays,{});
  assert.deepEqual(initial.overrides,{});
  for (const token of ['expired','no-view','inactive',null]) await reject(read(token));
  for (const token of ['expired','no-view','inactive',null,'schedule','attendance']) {
    await reject(save(token,'add','권한 없는 등록',0));
  }
  for (const name of [null,'','   ','가'.repeat(81),'두\n줄']) await reject(save('admin','add',name,0));
  await reject(save('admin','bad','잘못된 동작',0));
  await reject(save('admin','add','날짜 누락',0,null));
  await reject(save('admin','add','범위 초과',0,'2100-01-01'));
  await reject(save('admin','add','버전 누락',null));
  assert.deepEqual(await read('admin'),initial,'Rejected writes leave all calendar data untouched');

  const added = await save('admin','add','임시휴무',0);
  assert.equal(added.ok,true);
  assert.equal(added.revision,1);
  assert.deepEqual(added.overrides[day],{enabled:true,name:'임시휴무'});
  assert.deepEqual((await read('schedule')).overrides,added.overrides);
  await reject(save('admin','remove','',0));
  await reject(save('attendance','reset','',1));
  assert.deepEqual((await read('attendance')).overrides,added.overrides);

  await db.exec('set role authenticated');
  const removed = await save('admin','remove','',1);
  assert.equal(removed.ok,true);
  assert.equal(removed.revision,2);
  assert.equal(removed.overrides[day].enabled,false);
  assert.deepEqual((await read('attendance')).overrides,removed.overrides);
  // Run the scheduled SQL with the database owner, then the edge RPCs with the service role.
  const claim = ticket => rpc('dbmt_calendar_sync_claim($1)',[ticket]);
  const finish = (ticket, notices={}, annual={}) => rpc('dbmt_calendar_sync_finish($1,$2,$3,$4)',
    [ticket,JSON.stringify(notices),JSON.stringify(annual),'{}']);
  await db.exec('reset role');
  const jobs = (await db.query('select * from cron.jobs order by id')).rows;
  assert.deepEqual(jobs.map(job=>job.spec),['15 18 * * *','15 21 * * *']);
  async function queue() {
    await db.exec('reset role');
    const id=(await db.query(jobs[0].command)).rows[0].queue_sync;
    assert(id);
    return (await db.query('select body from net.requests where id=$1',[id])).rows[0].body.ticket;
  }
  const first=await queue();
  assert.equal((await db.query(jobs[0].command)).rows[0].queue_sync,null,'No duplicate request in flight');
  const permissionError = {code:'42501'};
  for (const role of ['anon','authenticated']) {
    await db.exec('set role '+role);
    await assert.rejects(claim(first),permissionError);
    await assert.rejects(finish(first),permissionError);
    await assert.rejects(db.query('select erp_calendar_private.queue_sync()'),permissionError);
  }
  await db.exec('set role service_role');
  assert.equal(await finish(first),false,'Ticket must be claimed before publishing');
  assert.equal(await claim(first),true);
  assert.equal(await claim(first),false,'A ticket can only be claimed once');
  const annual={'2027-01-01':'신정','2027-12-25':'성탄절'};
  await assert.rejects(finish(first,{}, {'2027-01-01':'신정'}),/Incomplete calendar data/);
  assert.equal(await finish(first,{[day]:'임시공휴일'},annual),true);
  assert.equal(await finish(first),false,'Consumed ticket cannot be reused');
  await db.exec('reset role');
  assert.equal((await db.query(jobs[1].command)).rows.length,0,'Fresh data skips the retry');
  await db.exec('set role anon');
  const synced=await read('schedule');
  assert.equal(synced.status,'ok');
  assert(synced.lastSuccess);
  assert.deepEqual(synced.publicDays,{...annual,[day]:'임시공휴일'});
  assert.deepEqual(synced.overrides,removed.overrides,'Public refresh must preserve manual exclusions');

  const second=await queue();
  await db.exec('set role service_role');
  assert.equal(await claim(second),true);
  assert.equal(await finish(second),true);
  await db.exec('set role authenticated');
  const failed=await read('attendance');
  assert.equal(failed.status,'error');
  assert.equal(failed.lastSuccess,synced.lastSuccess);
  assert.deepEqual(failed.publicDays,synced.publicDays,'Failure must retain last public snapshot');
  assert.deepEqual(failed.overrides,synced.overrides);
  const reset = await save('admin','reset','',failed.revision);
  assert.equal(reset.ok,true);
  assert.equal(reset.revision,failed.revision+1);
  assert.deepEqual(reset.overrides,{});
  assert.deepEqual(reset.publicDays,synced.publicDays,'Reset restores the automatic holiday');
  assert.deepEqual((await read('schedule')).overrides,{});

  await db.exec('reset role');
  const logs = (await db.query('select * from public.change_logs order by id')).rows;
  assert.equal(logs.length,3,'Only committed manual changes produce audit records');
  assert.deepEqual(logs.map(row=>row.payload.action),['add','remove','reset']);
  assert.deepEqual(logs[1].payload.before,added.overrides[day]);
  const exposed = await db.query(`
    select r.rolname,t.tablename from pg_roles r cross join pg_tables t
    where t.schemaname='erp_calendar_private' and r.rolname in ('anon','authenticated')
      and has_table_privilege(r.rolname,format('%I.%I',t.schemaname,t.tablename),'SELECT,INSERT,UPDATE,DELETE')
  `);
  assert.deepEqual(exposed.rows,[],'Clients must use the permission-checked RPCs');
  console.log('PASS: calendar RPC roles, validation, overrides, conflicts, audit, grants, cron, one-use tickets and cached sync failures');
}

const db = new PGlite();
test(db).catch(error=>{console.error(error.stack,error.where);process.exitCode=1;}).finally(()=>db.close());
