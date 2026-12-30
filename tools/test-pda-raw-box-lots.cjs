// Run with an optional deployment SHA. Only static assets can leave this process.
// All ERP and PDA calls, including login and retry after a lost response, are mocked.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),sha=process.argv[2],base='http://qa.test/';
const web='https://dongbumt.github.io/dongbu-inventory/';
const product={id:'qa-pork',name:'가상 삼겹살',origin:'독일산',kind:'원료육',storage:'냉동'};
const partner={id:'qa-trader',name:'가상 매입처',tradeType:'매입'};
const lots=['001299757342','801091101169','L12610134894005'];
const codes=['01040199194722001126031231020017261052476119',
  '0190045310554488320100049211260618219217003319','0190045310554488320100049211260618219217003320'];
const fixedCodes=['7','8'].map(suffix=>codes[0].slice(0,-1)+suffix);
const weights=[17.26,22.32,22.32];

async function assets(){
  const files=new Map();
  await Promise.all(['pda-raw.html','pda-raw.js','styles/pda.css','styles/pda-kind.css'].map(async name=>{
    const local=fs.readFileSync(path.join(root,name),'utf8').replace(/\r\n/g,'\n');
    let text=local;
    if(sha){
      const response=await fetch(web+name+'?qa='+encodeURIComponent(sha),{signal:AbortSignal.timeout(30000)});
      assert.ok(response.ok,name+' HTTP '+response.status);
      text=(await response.text()).replace(/\r\n/g,'\n');
      assert.ok(text===local,'Published file differs from checkout: '+name);
    }
    files.set('/'+name,text);
  }));
  return files;
}

async function run(browser,files){
  const context=await browser.newContext({viewport:{width:360,height:740},isMobile:true,hasTouch:true,
    serviceWorkers:'block',timezoneId:'Asia/Seoul'});
  const page=await context.newPage(),errors=[],lookups=[],commits=[];
  page.setDefaultTimeout(5500);
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>dialog.accept());
  let loseResponse=false,holdLookup,corrupt;
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==='GET'&&url.origin+'/'===base){
      const file=path.resolve(root,url.pathname.slice(1));
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});
      if(!files.has(url.pathname))return route.fulfill({path:file});
      const contentType={'.js':'text/javascript','.html':'text/html','.css':'text/css'}[path.extname(file)];
      return route.fulfill({contentType,body:files.get(url.pathname)});
    }
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'apikey,authorization,content-type',
      'access-control-allow-methods':'POST,OPTIONS'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    if(req.method()!=='POST'||!url.pathname.startsWith('/rest/v1/rpc/')){
      errors.push(req.method()+' '+url.pathname);return route.abort();
    }
    const name=url.pathname.split('/').at(-1),body=req.postDataJSON();
    const reply=data=>route.fulfill({headers,json:{ok:true,...data}});
    const fail=message=>route.fulfill({status:400,headers,json:{code:'P0001',message}});
    if(name==='dbmt_erp_login'||name==='dbmt_erp_session')
      return reply({token:'qa-token',user:{id:'qa-worker',displayName:'가상 PDA'}});
    if(name==='dbmt_pda_raw_bootstrap')
      return reply({canSave:true,locations:['가공장','물류창고'],products:[product],partners:[partner],rules:[]});
    if(name==='dbmt_pda_raw_sources')
      return reply({rows:[{id:'qa-source',date:'2026-12-15',lot:'QA-SOURCE',available:100}]});
    if(name==='dbmt_pda_raw_resolve'){
      lookups.push(body);
      if(holdLookup)await holdLookup;
      const i=fixedCodes.includes(body.p_code)?0:codes.indexOf(body.p_code);
      if(i<0)return fail('검증된 원료육 박스 바코드가 아닙니다.');
      return reply({item:{id:'qa-box-'+body.p_code,code:body.p_code,rule:i?'GS1 3201':'GS1 3102',ruleKey:'gs1',
        registered:false,revision:0,weight:weights[i],calculatedWeight:weights[i],barcodeLot:'52476119'}});
    }
    if(name==='dbmt_pda_raw_commit'){
      commits.push(body);
      if(loseResponse){loseResponse=false;return route.abort();}
      const items=body.p_items.map((row,index)=>({action:'receive',product:product.name,weight:row.labelWeight,
        id:row.rule==='manual:v1'?'stored-qa-'+index:'qa-box-'+row.barcode,
        lot:row.lot??body.p_lot,barcode:row.barcode,transactionId:'qa-'+index,
        ...(row.rule==='manual:v1'?{entryKind:'manual',manualWeight:row.manualWeight,manualUnit:row.manualUnit}:{})}));
      const weight=items.reduce((n,row)=>n+row.weight,0);
      if(corrupt)items[0][corrupt]=items[1][corrupt];
      return reply({requestId:body.p_request_id,count:items.length,items,weight,savedAt:new Date().toISOString()});
    }
    errors.push(name);return route.abort();
  });

  const el=id=>page.locator('#'+id),rows=page.locator('#items li');
  const scan=async code=>{
    await page.keyboard.insertText(code);
    await page.keyboard.press('Enter');
  };
  const paste=code=>el('barcode').evaluate((input,code)=>{
    const clipboardData=new DataTransfer();clipboardData.setData('text',code);
    input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,cancelable:true,bubbles:true}));
  },code);
  const count=n=>page.waitForFunction(num=>document.querySelectorAll('#items li').length===num,n);
  const focused=id=>page.waitForFunction(id=>document.activeElement.id===id,id);
  const status=s=>page.waitForFunction(s=>document.querySelector('#status').textContent.includes(s),s);
  const waiting=lot=>page.waitForFunction(lot=>document.querySelector('#lot-step').textContent.includes(lot),lot);
  const retry=()=>page.waitForFunction(()=>document.querySelector('#save').textContent==='같은 요청 재시도');
  const fits=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'PDA overflows');
  await page.goto(base+'pda-raw.html');
  await el('login-id').fill('qa');await el('login-password').fill('0123');await el('login-submit').click();
  await el('workspace').waitFor({state:'visible'});
  await el('partner').selectOption(partner.id);await el('product').selectOption(product.id);
  await el('unit-price').fill('5200');await fits();

  // Default flow retains one separately scanned LOT for every subsequent box.
  assert(await el('lot-mode-shared').isChecked());
  await el('lot').focus();await scan(lots[0]);await focused('barcode');
  await scan(fixedCodes[0]);await count(1);await focused('barcode');
  await scan(fixedCodes[1]);await count(2);
  await el('save').click();await count(0);
  assert.equal(commits.length,1);
  assert.equal(commits[0].p_lot,lots[0]);
  assert.deepEqual(commits[0].p_items.map(row=>row.barcode),fixedCodes);
  assert.ok(commits[0].p_items.every(row=>!Object.hasOwn(row,'lot')),'Fixed LOT keeps its existing payload');

  // Entering per-box mode must discard the old LOT, even immediately after a fixed receipt.
  await page.locator('label:has(#lot-mode-box)').click();
  await focused('barcode');assert(await el('lot').isHidden());
  assert(!(await el('lot-step').innerText()).includes(lots[0]));
  const previous=lookups.length;
  await scan(codes[0]);await status('이력번호부터 스캔');
  assert(await el('lot-reset').isHidden());assert.equal(await rows.count(),0);
  await scan(lots[2]);await waiting(lots[2]);
  await el('product').selectOption('');
  assert(await el('lot-reset').isHidden(),'Changing products clears an unmatched LOT');
  await el('product').selectOption(product.id);await el('barcode').focus();
  await scan(']C0'+lots[0]);await waiting(lots[0]);
  await scan(lots[0]);await status('이력번호가 다시');await waiting(lots[0]);
  assert.equal(lookups.length,previous,'Never look up a domestic LOT as a weight barcode');
  let release;
  holdLookup=new Promise(resolve=>{release=resolve;});
  try{
    // Scanner writes a second pair before the first box lookup has returned.
    await scan(codes[0]);await scan(lots[1]);await scan(codes[1]);
    assert(await el('save').isDisabled());
    assert.equal(commits.length,1);
  }finally{release();holdLookup=null;}
  await count(2);await focused('barcode');
  assert.deepEqual(lookups.slice(previous).map(row=>row.p_code),codes.slice(0,2));
  for(const id of ['product','partner','unit-price','lot-mode-shared'])assert(await el(id).isDisabled(),id);
  assert.equal(await el('partner').inputValue(),partner.id);
  assert.equal(await el('product').inputValue(),product.id);
  assert.equal(await el('unit-price').inputValue(),'5200');
  assert.equal(await el('total').textContent(),'2박스 · 39.58 KG');
  await fits();

  // A delayed failure must never overwrite an already scanned next LOT.
  holdLookup=new Promise(resolve=>{release=resolve;});
  try{
    await scan(lots[0]);await scan('07662300206004601597009456');
    await page.keyboard.insertText(lots[2]);await page.keyboard.press('Tab');
  }finally{release();holdLookup=null;}
  await status('검증된 원료육');await waiting(lots[2]);
  assert((await el('status').textContent()).includes(lots[0]),'Report which LOT failed');
  assert.equal(await rows.count(),2);
  await el('lot-reset').click();await focused('barcode');

  // An unfinished pair blocks save. Duplicate or unknown boxes must not discard its LOT.
  await paste(lots[2]);await waiting(lots[2]);
  if(process.env.DBMT_BOXLOT_SCREENSHOT)await page.screenshot({path:process.env.DBMT_BOXLOT_SCREENSHOT});
  assert(await el('save').isDisabled());
  await scan(codes[1]);await status('이미 목록');await waiting(lots[2]);await focused('barcode');
  assert.equal(await rows.count(),2);
  await el('lot-reset').click();await focused('barcode');
  assert(!(await el('lot-step').innerText()).includes(lots[2]));
  assert(await el('save').isEnabled());
  await el('barcode').fill(lots[2]);await el('scan-submit').click();await waiting(lots[2]);
  await paste('07662300206004601597009456');await status('검증된 원료육');await waiting(lots[2]);
  assert(await el('save').isDisabled());assert.equal(await rows.count(),2);
  await paste(codes[2]);await count(3);await focused('barcode');
  for(let i=0;i<3;i++){
    const text=await rows.nth(i).innerText();
    assert(text.includes(codes[i])&&text.includes(lots[i]),'Correct barcode and LOT on row '+i);
    assert(!(await rows.nth(i).locator('.scan-meta').innerText()).includes('52476119'),'GS1 LOT is not the domestic LOT');
  }
  assert.equal(await el('total').textContent(),'3박스 · 61.90 KG');
  assert.equal(commits.length,1,'No automatic saves while scanning');

  // The interrupted request and every per-box association survive a full page reload.
  await el('note').fill('검증용 입고');loseResponse=true;
  await el('save').click();await retry();
  assert.equal(commits.length,2);
  const batch=commits[1];
  assert.equal(batch.p_product_id,product.id);assert.equal(batch.p_trader_id,partner.id);
  assert.equal(batch.p_mode,'inbound');assert.equal(batch.p_lot,'');assert.equal(batch.p_source_id,null);
  assert.equal(batch.p_note,'검증용 입고');assert.equal(batch.p_price,5200);
  assert.deepEqual(batch.p_items.map(row=>[row.barcode,row.lot,row.labelWeight]),codes.map((code,i)=>[code,lots[i],weights[i]]));
  assert.notEqual(batch.p_request_id,commits[0].p_request_id);
  await page.reload();await retry();await count(3);
  assert(await el('barcode').isDisabled());assert(await el('lot-mode-box').isChecked());
  // A valid request ID and count alone are insufficient proof of successful pairing.
  for(const field of ['lot','weight','id']){
    corrupt=field;
    await el('save').click();await retry();
    assert.match(await el('status').innerText(),/저장된 박스별 이력번호/);
    assert.equal(await rows.count(),3);
    assert.deepEqual(commits.at(-1),batch);
  }
  corrupt=null;
  await el('save').click();await count(0);
  assert.equal(commits.length,6);assert.deepEqual(commits.at(-1),batch);
  await focused('barcode');await fits();
  assert(!(await el('lot-step').innerText()).includes(lots[2]));
  assert.equal(await el('partner').inputValue(),partner.id);
  assert.equal(await el('product').inputValue(),product.id);

  // A damaged box should bind to the LOT entered specifically for that box.
  await scan(lots[1]);await waiting(lots[1]);await el('damaged-open').click();
  assert((await el('damaged-meta').innerText()).includes(lots[1]));
  await el('damaged-weight').fill('5.75');await el('damaged-add').click();await count(1);await focused('barcode');
  assert(await el('save').isEnabled());await el('save').click();await count(0);
  const manual=commits.at(-1).p_items[0];
  assert.equal(manual.lot,lots[1]);assert.equal(manual.labelWeight,5.75);assert.equal(manual.rule,'manual:v1');
  await el('manual-labels-open').click();assert((await el('manual-label-list').innerText()).includes(lots[1]));
  await el('manual-labels-close').click();
  await el('receive-kind').selectOption('bind');assert(await el('lot-modes').isHidden());
  await el('source').selectOption('qa-source');
  assert.equal(await el('lot').inputValue(),'QA-SOURCE');assert(await el('lot').isVisible());
  for(const mode of ['outbound','transfer']){
    await page.locator('[name="mode"][value="'+mode+'"]').check();
    assert(await el('lot-modes').isHidden());
  }
  assert.deepEqual(errors,[]);
}

(async()=>{
  const files=await assets();
  const browser=await chromium.launch({headless:true,args:['--mute-audio'],
    executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    await run(browser,files);
    console.log('PASS:',sha?'Pages':'local','PDA fixed and per-box LOTs, queued pairs, retry and reset, manual box, request replay, mode isolation');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
