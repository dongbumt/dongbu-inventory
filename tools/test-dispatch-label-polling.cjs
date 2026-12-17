// Isolated DOM, virtual time and fake RPCs. No ERP writes or print actions.
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');

async function verify(browser,label){
  const page=await browser.newPage({timezoneId:'Asia/Seoul'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>route.abort());
  await page.clock.install({time:new Date('2026-12-17T10:00:00+09:00')});
  await page.clock.pauseAt(new Date('2026-12-17T10:00:02+09:00'));
  await page.setContent('<main class="active" id="p-welstory-dispatch"></main><button id="work-pick-print"></button>');
  await page.evaluate(()=>{
    window.qa={calls:0,hidden:false,offline:false,authorized:true};
    window.state={pin:''};
    Object.defineProperty(document,'hidden',{get:()=>qa.hidden});
    window.DBMTAuth={isPersonal:()=>true,can:()=>qa.authorized,getSessionToken:()=>'qa'};
    window.sbRpc=async(name,args,{signal})=>{
      if(args.p_action && args.p_action!=='list')throw Error('unexpected print');
      qa.calls++;
      if(qa.gate)await qa.gate;
      signal.throwIfAborted();
      if(qa.offline)throw Error('offline');
      if(args.p_action)return {jobs:[]};
      return {ok:true,snapshot:{checkedAt:Date.now(),summary:[],totalKg:0}};
    };
  });
  const file=label?'label-work-pick.js':'welstory-dispatch.js';
  await page.addScriptTag({path:path.resolve(__dirname,'..',file)});
  const count=()=>page.evaluate(()=>qa.calls);
  const tick=ms=>page.clock.runFor(ms);
  const poll=async delay=>{
    const prev=await count();
    await tick(delay-1);assert.equal(await count(),prev,'no early retries');
    await tick(1);assert.equal(await count(),prev+1,'one poll after '+delay);
  };
  const interval=label?30000:60000;
  await tick(interval*2);
  assert.equal(await count(),0,'no queries before login or menu entry');
  await page.evaluate(label=>{
    state.pin='0000';
    return label?DBMTWorkPrint.refresh():DBMTWelstoryDispatch.open('menu');
  },label);
  assert.equal(await count(),1);
  await page.evaluate(()=>{qa.offline=true;});
  for(const ms of [interval,interval*2,interval*4,240000,240000])await poll(ms);
  const prev=await count();
  await page.evaluate(label=>{
    qa.offline=false;
    qa.gate=new Promise(resolve=>qa.release=resolve);
    const button=document.querySelector(label?'#work-pick-print':'[data-wsr=refresh]');
    button.click();
    const reload=label?document.querySelector('dialog button'):button;
    reload.click();window.dispatchEvent(new Event('online'));
  },label);
  assert.equal(await count(),prev+1,'manual retry bypasses backoff, concurrent reads coalesce');
  await page.evaluate(()=>{qa.gate=null;qa.release();});
  await poll(interval);
  await page.evaluate(()=>{qa.hidden=true;document.dispatchEvent(new Event('visibilitychange'));});
  await tick(300000);
  assert.equal(await count(),prev+2,'no reads while hidden');
  await page.evaluate(()=>{qa.hidden=false;document.dispatchEvent(new Event('visibilitychange'));});
  assert.equal(await count(),prev+3,'visible again');
  await page.evaluate(label=>{
    if(label)state.pin='';
    else{qa.authorized=false;DBMTWelstoryDispatch.applyPermissions();}
  },label);
  await tick(300000);
  assert.equal(await count(),prev+3,'no polling without permission or PIN');
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('PASS:',file,'normal interval, backoff, deduplication, manual recovery, visibility and permission guards');
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{await verify(browser,false);await verify(browser,true);}
  finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
