// Offline only. Install @electric-sql/pglite locally or expose it via NODE_PATH.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {PGlite} = require('@electric-sql/pglite');

const sqlDir = path.join(__dirname, '..', 'supabase');
const readSql = file => fs.readFileSync(path.join(sqlDir, file), 'utf8');
const stubs = `
  create role anon;
  create role authenticated;
  create schema welstory_private;
  create function public.dbmt_erp_session_user(text) returns uuid language sql as $$
    select case when $1 <> 'expired' then '00000000-0000-0000-0000-000000000001'::uuid end
  $$;
  create function public.dbmt_erp_has_permission(text,text,text) returns boolean language sql as $$
    select case
      when $2='production' and $3='view' then $1 <> 'no-view'
      when $2='production' and $3='update' then $1 <> 'no-update'
      when $2 in ('stock','transactions') and $3='view' then $1 in ('full',$2)
      else false end
  $$;
  create function public.dbmt_erp_permission_denied(uuid,text,text) returns jsonb language sql as $$
    select jsonb_build_object('ok',false,'code','permission_denied')
  $$;
`;

async function test(db) {
  await db.exec(readSql('schema-core.sql'));
  await db.exec(stubs);
  const migration = fs.readdirSync(path.join(sqlDir, 'migrations')).find(f => f.endsWith('_production_output_note.sql'));
  await db.exec(readSql(path.join('migrations', migration)));

  const output = {product:'가상 상품', origin:'미국산', lot:'TEST', qty:4, boxCount:1, price:1000, amount:4000, note:'이전'};
  const receipt = (o, id, extra={}) => ({
    id, _prodId:'qa', _isProdOut:true, type:'생산입고', product:o.product, lot:o.lot, origin:o.origin,
    weight:o.qty, price:o.price, amount:o.amount, boxCount:o.boxCount, stockNote:o.note, note:'거래 공통',
    ...(o.stockRowId ? {stockRowId:o.stockRowId} : {}), ...extra
  });
  async function seed(outputs, rows) {
    await db.exec('truncate production_entries, transactions, change_logs');
    const entry = {id:'qa', _isUser:true, date:'2026/12/20', note:'공통', inputs:[{product:'투입',qty:9}], outputs};
    await db.query("insert into production_entries(id,raw) values ('qa',$1)", [JSON.stringify(entry)]);
    for (const row of rows) {
      await db.query(`insert into transactions(id,prod_id,type,product,lot,weight,is_prod_out,raw)
        values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [row.id,row._prodId,row.type,row.product,row.lot,row.weight,JSON.stringify(row)]);
    }
    return entry;
  }
  async function state() {
    return (await db.query(`select (select raw from production_entries where id='qa') as entry,
      (select jsonb_agg(raw order by id) from transactions) as receipts,
      (select count(*)::int from change_logs) as logs`)).rows[0];
  }
  async function save(previous, note, index=0, token='full') {
    return (await db.query(`select public.dbmt_erp_save_production_output_note($1,'qa',$2,$3::jsonb,$4) as result`,
      [token,index,JSON.stringify(previous),note])).rows[0].result;
  }
  async function rejected(...args) {
    const before = await state();
    try {
      assert.equal((await save(...args)).ok, false);
    } catch (error) {
      if (error.code !== 'P0001') throw error; // Only explicit PL/pgSQL rejections count.
    }
    assert.deepEqual(await state(),before,'Rejected edits must be atomic');
  }

  const a = {...output,stockRowId:'a'}, b = {...output,stockRowId:'b'};
  const first = receipt(a,'a'), second = receipt(b,'b');
  const entry = await seed([a,b],[first,second]);
  for (const token of ['expired','no-view','no-update']) await rejected(b,'금지',1,token);
  await rejected(b,'범위 밖',-1);
  await rejected(b,'가'.repeat(161),1);
  await rejected(b,'여러\n줄',1);
  const edited = {...b,note:'새 메모'}, updated = {...second,stockNote:edited.note};
  const result = await save(b,edited.note,1);
  assert.equal(result.ok,true);
  assert.deepEqual(result.entry,{...entry,outputs:[a,edited]});
  assert.deepEqual(result.rows,[updated]);
  const after = await state();
  assert.deepEqual(after.entry,result.entry);
  assert.deepEqual(after.receipts,[first,updated]);
  assert.equal(after.logs,1);
  await rejected(b,'오래된 화면',1);
  const cleared = await save(edited,'',1,'production-only');
  assert.equal(cleared.ok,true);
  assert.deepEqual(cleared.rows,[]);
  assert.equal(cleared.entry.outputs[1].note,'');
  assert.equal((await state()).receipts[1].stockNote,'');

  const linked = {...a,welstorySpecId:'spec-old'};
  const manual = {...first,stockNote:'별도 재고 비고',_stockNoteEdited:true,_stockNoteBeforeEdit:a.note,
    welstorySpecId:'spec-manual',_welstorySpecIdBeforeEdit:linked.welstorySpecId};
  await seed([linked],[manual]);
  const changed = await save(linked,'일보 변경',0,'stock');
  assert.equal(changed.ok,true);
  const kept = await state();
  assert.deepEqual(kept.entry.outputs[0],{...a,note:'일보 변경'});
  assert.deepEqual(kept.receipts,[{...manual,_stockNoteBeforeEdit:'일보 변경',_welstorySpecIdBeforeEdit:''}]);
  assert.deepEqual(changed.rows,kept.receipts);
  await seed([a],[second]);
  await rejected(a,'다른 재고행');

  const old = receipt(output,'old'), other = receipt({...output,qty:3},'other');
  await seed([output],[old,other]);
  await db.exec("update production_entries set raw=raw-'note'");
  const legacy = await save(output,'기존 자료',0,'transactions');
  assert.equal(legacy.ok,true);
  assert.equal(legacy.entry.note,output.note);
  assert.deepEqual(legacy.rows,[{...old,stockNote:'기존 자료'}]);
  assert.deepEqual((await state()).receipts,[{...old,stockNote:'기존 자료'},other]);
  await seed([output],[old,{...old,id:'ambiguous'}]);
  await rejected(output,'중복');
  await seed([output,output],[old]);
  await rejected(output,'생산품 중복');
  await seed([output],[other]);
  await rejected(output,'불일치');
  console.log('PASS: production output note SQL, permissions, stale edits, overrides and legacy matching');
}

(async () => {
  const db = new PGlite();
  try { await test(db); } finally { await db.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
