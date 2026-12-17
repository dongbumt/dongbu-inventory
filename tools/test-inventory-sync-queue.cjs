// Run offline with node --test tools/test-inventory-sync-queue.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'inventory-sync.js'), 'utf8');
const flush = () => new Promise(resolve=>setImmediate(resolve));

async function fixture(t){
  t.mock.timers.enable({apis:['Date','setInterval','setTimeout'], now:Date.now()});
  const advance = async ms=>{
    // Flush the RPC microtasks between timers, as the browser would.
    while(ms>0){
      const step = Math.min(ms,25);
      t.mock.timers.tick(step);
      await flush();
      ms -= step;
    }
  };
  const calls = [];
  const events = {};
  const server = {revision:'1',failed:false,gate:null};
  const adjust = {open:false, classList:{contains:name=>name==='hidden' && !adjust.open}};
  const client = vm.createContext({
    Date,setTimeout,clearTimeout,setInterval,clearInterval,AbortController,queueMicrotask,structuredClone,
    navigator:{onLine:true},console:{warn(){}},addEventListener(name,fn){events[name]=fn;},
    document:{
      hidden:false,addEventListener(name,fn){events[name]=fn;},querySelectorAll:()=>[],querySelector:()=>null,
      getElementById:id=>id==='stock-adjust-modal' ? adjust : null
    },
    DBMTAuth:{isPersonal:()=>true,getSessionToken:()=>'mock-session',can:()=>true},
    activePageId:()=>'p-production',inventorySyncRefreshPicker(){},toast(){},
    localCoreRevision:0,markLocalCoreChanged(){client.localCoreRevision++;},
    productionWritePending:0,transactionWritePending:0,
    inventoryRefreshPromise:null,labelProductionRefreshPromise:null,
    stockSearchActivated:false,transactionListQueryActive:false,productionListQueryActive:false,
    EXCEL_TRANSACTIONS:[],transactions:[],userTransactions:[],userProdEntries:[],
    _editProdId:null,_editTxnId:null,safeLocalStorageSet(){},isSupabaseServerManagedLocalKey:()=>true,
    async sbRpc(name,params,options={}){
      calls.push({name,signal:options.signal});
      if(server.failed) throw Error('mock network failure');
      // Snapshot at request time. Even a cancelled read may deliver its old response.
      const {revision,gate} = server;
      server.gate = null;
      if(gate) await gate;
      const unchanged = params.p_revision===revision;
      return {ok:true,revision,unchanged,transactions:unchanged?null:[{id:revision}],prod:unchanged?null:[]};
    }
  });
  client.window = client;
  vm.runInContext(source,client,{filename:'inventory-sync.js'});
  const sync = client.DBMTInventorySync;
  sync.start();
  await flush();
  assert.equal(sync.current(),'1');
  function localChange(){
    client.markLocalCoreChanged();
    sync.localChanged?.();
  }
  function holdNextRead(){
    let release;
    server.gate = new Promise(resolve=>{release=resolve;});
    return release;
  }
  return {sync,client,server,calls,adjust,localChange,advance,holdNextRead,events};
}

test('polls at 15s, slows while idle, wakes promptly and skips hidden tabs',async t=>{
  const {sync,client,calls,advance,events} = await fixture(t);
  await advance(14999);
  assert.equal(calls.length,1);
  client.DBMTSyncActivity={idle:()=>true};
  await advance(1);
  assert.equal(calls.length,2);
  await advance(119999);
  assert.equal(calls.length,2);
  await advance(1);
  assert.equal(calls.length,3);
  client.DBMTSyncActivity.idle=()=>false;
  events['dbmt-sync-active']();
  await flush();
  assert.equal(calls.length,4);
  client.document.hidden=true;
  events.visibilitychange();
  await advance(35000);
  assert.equal(calls.length,4);
  client.document.hidden=false;
  events.visibilitychange();
  await flush();
  assert.equal(calls.length,5);
  assert.equal(sync.current(),'1');
});

test('login baseline, edits, deletions, optimistic rollback and corrupt patch recovery',async t=>{
  const {sync,client,localChange,advance}=await fixture(t);
  const seed={inventoryRevision:'9',transactions:[{id:'A',weight:4},{id:'B',weight:1}],prod:[{id:'P'}],
    transactionRegistrationTimes:{A:1,B:2}};
  client.userTransactions=seed.transactions;client.userProdEntries=seed.prod;
  const previous=[];
  let next={ok:true,unchanged:true,revision:'9'};
  client.sbRpc=async(name,args)=>{
    assert.equal(name,'dbmt_erp_check_inventory_changes');
    previous.push(args.p_revision);
    return next;
  };
  sync.start(seed);
  await flush();
  assert.deepEqual(previous,['9']);
  client.userTransactions[0].weight=99;
  client.userProdEntries.push({id:'draft'});
  localChange();
  await advance(300);
  assert.equal(client.userTransactions[0].weight,4);
  assert.equal(client.userProdEntries.length,1);
  next={ok:true,delta:true,unchanged:false,revision:'11',baseRevision:'9',
    transactionIds:['B','C'],productionIds:['P','P2'],transactions:[{id:'C',weight:2}],
    transactionPositions:{C:0},productionPositions:{P2:0},prod:[{id:'P2'}],transactionRegistrationTimes:{C:3}};
  assert.equal(await sync.check(),true);
  assert.equal(client.userTransactions.map(r=>r.id).join(','),'C,A');
  assert.equal(client.userProdEntries.map(r=>r.id).join(','),'P2');
  assert.deepEqual(client.transactionRegistrationTimes,{A:1,C:3});
  next={...next,revision:'12',baseRevision:'8'};
  assert.equal(await sync.beforeSave('production'),false);
  assert.equal(sync.current(),false);
  next={ok:true,unchanged:false,revision:'12',transactions:[{id:'D'}],prod:[]};
  assert.equal(await sync.check(),true);
  assert.equal(previous.at(-1),null);
  assert.equal(client.userTransactions[0].id,'D');
});

test('a production write blocks checks, then triggers one fresh read within 500 ms',async t=>{
  const {sync,client,server,calls,localChange,advance} = await fixture(t);
  client.productionWritePending++;
  localChange();
  assert.equal(await sync.check(),false);
  assert.equal(sync.state(),'pending');
  await advance(700);
  assert.equal(calls.length,1);
  server.revision = '2';
  client.productionWritePending--;
  await advance(500);
  assert.equal(sync.current(),'2');
  assert.equal(calls.length,2);
});

test('beforeSave verifies a newer local change instead of joining an obsolete read',async t=>{
  const {sync,server,client,holdNextRead,advance,localChange} = await fixture(t);
  server.revision = '2';
  const release = holdNextRead();
  const stale = sync.check();
  await flush();
  server.revision = '3';
  localChange();
  const save = sync.beforeSave('production');
  release();
  await advance(500);
  await stale;
  assert.equal(await save,'3');
  assert.equal(client.userTransactions[0].id,'3');
});

test('a change during save validation cannot authorize a stale revision',async t=>{
  const {sync,server,holdNextRead,advance,localChange} = await fixture(t);
  const release = holdNextRead();
  const save = sync.beforeSave('production');
  await flush();
  server.revision = '2';
  localChange();
  release();
  await advance(500);
  assert.ok([false,'2'].includes(await save));
  assert.equal(sync.current(),'2');
});

test('a conflicting stock adjustment resumes on close without submitting any write',async t=>{
  const {sync,adjust,calls,server,advance} = await fixture(t);
  adjust.open = true;
  server.revision = '2';
  sync.conflict();
  await advance(6000);
  assert.equal(sync.state(),'pending');
  assert.equal(calls.length,1);
  adjust.open = false;
  await advance(500);
  assert.equal(sync.current(),'2');
  assert.ok(calls.every(call=>call.name==='dbmt_erp_check_inventory'));
});

test('stop cancels a pending retry and ignores a late response',async t=>{
  const {sync,client,calls,server,holdNextRead,advance} = await fixture(t);
  server.revision = '2';
  const release = holdNextRead();
  const read = sync.check();
  await flush();
  sync.stop();
  assert.equal(calls[1].signal.aborted,true);
  release();
  await read;
  assert.equal(sync.state(),'off');
  assert.equal(client.userTransactions[0].id,'1');
  sync.start();
  await flush();
  client.productionWritePending++;
  await sync.check();
  assert.equal(sync.state(),'pending');
  const count = calls.length;
  sync.stop();
  client.productionWritePending--;
  await advance(12000);
  assert.equal(calls.length,count);
  assert.equal(sync.state(),'off');
});

test('repeated failures slow automatic polling but never delay a manual retry',async t=>{
  const {sync,server,calls,advance} = await fixture(t);
  server.failed = true;
  assert.equal(await sync.check(),false);
  for(let elapsed=0;calls.length<3 && elapsed<60000;elapsed+=100) await advance(100);
  assert.equal(calls.length,3,'automatic retry after first error');
  await advance(59000);
  assert.equal(calls.length,3,'wait 60 seconds after two errors');
  server.failed = false;
  server.revision = '2';
  assert.equal(await sync.check(),true);
  assert.equal(sync.current(),'2');
});

test('a slow background check stops claiming freshness, times out and recovers',async t=>{
  const {sync,client,server,calls,holdNextRead,advance} = await fixture(t);
  const release = holdNextRead();
  server.revision = '2';
  await advance(18500);
  assert.equal(sync.state(),'checking');
  assert.equal(sync.current(),false);
  await advance(17000);
  assert.equal(calls[1].signal.aborted,true);
  release();
  await flush();
  assert.equal(sync.state(),'error');
  assert.equal(client.userTransactions[0].id,'1');
  server.revision = '3';
  await advance(30500);
  assert.equal(sync.current(),'3');
});
