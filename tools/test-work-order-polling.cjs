// Browser time is paused. Only the two real ERP panels and mocked requests run here.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const source=file=>fs.readFileSync(path.join(root,file),'utf8');

async function checkPanel(browser,id){
  const page=await browser.newPage({timezoneId:'Asia/Seoul'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>r.abort());
  await page.clock.install({time:new Date('2026-12-17T10:00:00+09:00')});
  await page.clock.pauseAt(new Date('2026-12-17T10:00:02+09:00'));
  await page.evaluate(html=>{
    const tpl=document.createElement('template');tpl.innerHTML=html;
    for(const name of ['p-workorders','p-production-schedule']){
      const node=tpl.content.querySelector('#'+name);
      node.classList.remove('active');document.body.append(node);
    }
    window.qa={hidden:false,failed:false,calls:[],token:'qa'};
    Object.defineProperty(document,'hidden',{get:()=>qa.hidden});
    window.DBMTAuth={isPersonal:()=>Boolean(qa.token),getSessionToken:()=>qa.token,can:()=>true};
    window.getSupabasePassword=()=>qa.token;
    window.workOrders=[];window.renderWorkOrders=()=>{};
    window.sbRpc=async(name,args,{signal})=>{
      qa.calls.push({name,args});
      if(qa.gate)await qa.gate;
      signal.throwIfAborted();
      if(qa.failed)throw new Error('offline');
      if(name==='dbmt_erp_get_production_schedule')return {ok:true,events:[]};
      if(name==='dbmt_erp_write_work_order')return {ok:true,rows:[args.p_row],versions:{qa:'v2'},revision:'two'};
      return args.p_revision?{ok:true,unchanged:true,revision:args.p_revision}:{ok:true,rows:[],versions:{},revision:'one'};
    };
  },source('index.html'));
  for(const file of ['sync-activity.js','work-orders-sync.js','production-schedule.js'])await page.addScriptTag({content:source(file)});
  const calls=()=>page.evaluate(()=>qa.calls.length);
  const tick=ms=>page.clock.runFor(ms);
  const checkWait=async ms=>{
    const before=await calls();
    await tick(ms-1);assert.equal(await calls(),before,'No early or duplicate checks');
    await tick(1);assert.equal(await calls(),before+1,'One check after '+ms+' ms');
  };
  const orders=id==='p-workorders';
  await page.evaluate(()=>DBMTWorkOrders.start());
  assert.equal(await calls(),0,'No duplicate work order fetch on login');
  await page.evaluate(panel=>{
    document.getElementById(panel).classList.add('active');
    window.reloadPanel=panel==='p-workorders'?()=>DBMTWorkOrders.refresh(true):()=>DBMTProductionSchedule.load();
    return panel==='p-workorders'?DBMTWorkOrders.start():DBMTProductionSchedule.init();
  },id);
  assert.equal(await calls(),1);
  await checkWait(15000);
  assert.equal(await page.evaluate(()=>qa.calls.at(-1).name),orders?'dbmt_erp_get_work_orders':'dbmt_erp_get_production_schedule');
  if(orders){
    assert.equal(await page.evaluate(()=>qa.calls.at(-1).args.p_revision),'one');
    await page.evaluate(()=>DBMTWorkOrders.write({id:'qa'},null));
    assert.equal(await calls(),3,'No read after a confirmed snapshot');
    await checkWait(15000);
    assert.equal(await page.evaluate(()=>qa.calls.at(-1).args.p_revision),'two');
  }
  await page.evaluate(()=>window.dispatchEvent(new Event('pointerdown')));
  await tick(285000);
  await checkWait(120000);
  assert.equal(await page.evaluate(()=>DBMTSyncActivity.idle()),true);
  const beforeActivity=await calls();
  await page.evaluate(()=>window.dispatchEvent(new Event('keydown')));
  assert.equal(await calls(),beforeActivity+1,'Activity resumes without waiting for the idle interval');
  const beforeHidden=await calls();
  await page.evaluate(()=>{qa.hidden=true;document.dispatchEvent(new Event('visibilitychange'));});
  await tick(240000);
  assert.equal(await calls(),beforeHidden);
  await page.evaluate(()=>{
    qa.hidden=false;
    qa.gate=new Promise(resolve=>qa.release=resolve);
    document.dispatchEvent(new Event('visibilitychange'));
    for(const name of ['focus','online','dbmt-sync-active'])window.dispatchEvent(new Event(name));
    void reloadPanel();
  });
  assert.equal(await calls(),beforeHidden+1,'Resume events and a same-range manual check share one read');
  await page.evaluate(()=>{qa.release();qa.gate=null;});
  await page.evaluate(()=>{qa.failed=true;});
  for(const wait of [15000,30000,60000,120000,120000])await checkWait(wait);
  const beforeManual=await calls();
  await page.evaluate(()=>{qa.failed=false;window.dispatchEvent(new Event('pointerdown'));return reloadPanel();});
  assert.equal(await calls(),beforeManual+1,'Manual retry is immediate during backoff');
  await checkWait(15000);
  const finalCount=await calls();
  await page.evaluate(panel=>document.getElementById(panel).classList.remove('active'),id);
  await tick(120000);
  assert.equal(await calls(),finalCount,'No polling on a different menu');
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('PASS:',id,'15s polling, 120s idle, pause, resume, coalescing, backoff and recovery');
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{for(const id of ['p-workorders','p-production-schedule'])await checkPanel(browser,id);}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
