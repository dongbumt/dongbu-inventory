// Offline, deterministic checks for the shared product catalog scheduler.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'..','product-catalog-sync.js'),'utf8');

async function fixture(t){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  const calls=[],browser=new EventTarget(),document=new EventTarget();
  const server={failed:false,held:false};
  document.getElementById=()=>null;
  const client=vm.createContext({
    Date,setTimeout,clearTimeout,AbortController,Event,document,labelProducts:[],
    addEventListener:browser.addEventListener.bind(browser),
    DBMTAuth:{isPersonal:()=>true,getSessionToken:()=>'fixture'},
    DBMTSyncActivity:{idle:()=>client.idle},idle:false,
    async sbRpc(name,args,{signal}){
      calls.push({name,revision:args.p_revision,signal});
      if(server.held)await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
      if(server.failed)throw Error('network error');
      return {ok:true,revision:'1',unchanged:true};
    }
  });
  client.window=client;
  vm.runInContext(source,client);
  const catalog=client.DBMTProductCatalog;
  await catalog.start('1');
  assert.equal(calls.length,0);
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(resolve=>setImmediate(resolve));};
  const visible=value=>{document.hidden=!value;document.dispatchEvent(new Event('visibilitychange'));};
  const emit=name=>browser.dispatchEvent(new Event(name));
  return {catalog,calls,server,client,tick,visible,emit};
}

test('one-minute active polling, three minutes idle, immediate resume and no hidden polls',async t=>{
  const {calls,client,tick,visible,emit}=await fixture(t);
  await tick(59999);assert.equal(calls.length,0);
  await tick(1);assert.equal(calls.length,1);assert.equal(calls[0].revision,'1');
  client.idle=true;
  await tick(60000);await tick(119999);assert.equal(calls.length,1);
  await tick(1);assert.equal(calls.length,2);
  client.idle=false;emit('dbmt-sync-active');emit('focus');await tick(0);
  assert.equal(calls.length,3,'simultaneous events share the read');
  visible(false);emit('online');await tick(300000);assert.equal(calls.length,3);
  visible(true);await tick(0);assert.equal(calls.length,4);
});

test('failure backoff, immediate manual verification and healthy polling recovery',async t=>{
  const {catalog,calls,server,tick}=await fixture(t);
  server.failed=true;
  assert.equal(await catalog.refresh(),false);
  await tick(119999);assert.equal(calls.length,1);
  await tick(1);assert.equal(calls.length,2);
  await tick(239999);assert.equal(calls.length,2);
  await tick(1);assert.equal(calls.length,3);
  server.failed=false;assert.equal(await catalog.refresh(),true);assert.equal(calls.length,4);
  await tick(60000);assert.equal(calls.length,5);
});

test('slow requests time out once, never overlap and stop cannot revive polling',async t=>{
  const {catalog,calls,server,tick,emit}=await fixture(t);
  server.held=true;
  const read=catalog.refresh();emit('focus');assert.equal(catalog.refresh(),read);
  await tick(30000);assert.equal(await read,false);
  assert.equal(calls.length,1);assert.equal(calls[0].signal.aborted,true);
  await tick(120000);assert.equal(calls.length,2);
  catalog.stop();await tick(0);emit('online');await tick(600000);
  assert.equal(calls[1].signal.aborted,true);assert.equal(calls.length,2);
});
