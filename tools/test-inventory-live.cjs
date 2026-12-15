/* Open two isolated ERP clients. Intercept every network request, including on a Pages smoke test. */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const published=process.argv[2];
const url=new URL(published?'https://dongbumt.github.io/dongbu-inventory/':'https://inventory.test/');
const receipt={id:'test-only-1',type:'생산입고',stockRowId:'sourceA',product:'목전지',lot:'QA-1215',origin:'미국산',
  date:'2026-12-10',proddate:'2026-12-10',stockLocation:'가공장',price:4400,weight:349.89,boxCount:20};
const store={version:1,rows:[],failed:false,checks:0,loads:0,writes:0,conflict:false};
async function serve(route){
  const req=route.request(),u=new URL(req.url());
  if(req.method()!=='GET' || u.origin!==url.origin || !u.pathname.startsWith(url.pathname))return route.abort();
  const name=u.pathname.slice(url.pathname.length)||'index.html';
  if(name==='m02-auth.js')return route.fulfill({contentType:'text/javascript',body:
    "window.DBMTAuth={isPersonal:()=>true,canOpenPage:()=>true,getSessionToken:()=>'test',can:()=>true,canAction:()=>true,auditIdentity:()=>({userId:'qa',displayName:'QA'})}"});
  if(published)return route.continue();
  const file=path.resolve(root,name);
  return file.startsWith(root+path.sep)&&fs.existsSync(file)?route.fulfill({path:file}):route.abort();
}
async function rpc(name,args){
  if(name==='dbmt_erp_check_inventory'){
    store.checks++;
    if(store.failed)throw Error('test offline');
    const revision=String(store.version),unchanged=args.p_revision===revision;
    if(!unchanged)store.loads++;
    return {ok:true,revision,unchanged,transactions:unchanged?null:store.rows,prod:unchanged?null:[]};
  }
  if(name==='dbmt_erp_get_manual_split_stock')return {ok:true,rows:[]};
  if(name==='dbmt_erp_save_transactions_checked'){
    if(store.conflict){store.version++;store.conflict=false;}
    if(args.p_revision!==String(store.version))return {ok:false,code:'inventory_changed',message:'테스트 재고 변경'};
    store.rows.push(...args.p_rows);store.version++;store.writes++;
    return {ok:true};
  }
  throw Error('Unexpected: '+name);
}
async function client(browser,id,errors){
  const page=await browser.newPage({viewport:{width:1350,height:940},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>dialog.accept());
  await page.route('**/*',serve);
  await page.exposeFunction('testLedger',rpc);
  await page.goto(url.href+'?qa='+(published||'dev'));
  await page.evaluate(id=>{
    document.body.classList.remove('erp-auth-locked');
    document.getElementById('m02-login-modal').classList.add('hidden');
    document.querySelectorAll('.tab-panel').forEach(panel=>panel.classList.toggle('active',panel.id===id));
    localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
    window.DBMTProductCatalog=undefined;
    window.sbRpc=(name,args)=>testLedger(name,args);
    DBMTInventorySync.start();
  },id);
  await ready(page);
  return page;
}
const ready=page=>page.waitForFunction(()=>DBMTInventorySync.state()==='ready');
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const errors=[];
    const [stock,sale]=await Promise.all(['p-stock','p-transactions'].map(id=>client(browser,id,errors)));
    await stock.locator('#stock-search').fill('목전지');
    await stock.locator('#stock-search-btn').click();
    await stock.locator('#stock-body').getByText('항목 없음').waitFor();
    await sale.locator('#t-type').selectOption('출고');
    await sale.locator('#t-date').fill('2026-12-15');
    await sale.locator('#t-stock-search-wrap button').click();
    await ready(sale);
    assert.equal(store.loads,2);
    store.rows=[receipt];store.version++;
    // No clicks or calls to the controller here. Both clients should poll on their own.
    await Promise.all([stock.locator('#stock-body').getByText('349.89',{exact:false}).first().waitFor(),
      sale.locator('#tsp-result-body tr[data-tsp-index]').first().waitFor()]);
    assert.equal(await stock.locator('#stock-search').inputValue(),'목전지');
    assert.match(await stock.locator('#inventory-sync-status').innerText(),/최신.*\d\d:\d\d:\d\d/);
    await sale.locator('#tsp-result-body tr[data-tsp-index]').first().dblclick();
    await sale.locator('#t-trader').fill('가상 거래처');
    await sale.locator('#t-weight').fill('30');
    await sale.locator('#t-box-count').fill('2');
    await sale.locator('#t-note').fill('작성 중');
    await sale.evaluate(()=>{
      initProdForm();
      document.getElementById('prod-note').value='생산일보 작성 중';
    });
    store.rows[0]={...receipt,weight:99,boxCount:5};store.version++;
    await sale.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await ready(sale);
    assert.equal(await sale.locator('#t-note').inputValue(),'작성 중');
    assert.equal(await sale.locator('#prod-note').inputValue(),'생산일보 작성 중');
    assert.equal(await sale.locator('#t-weight').inputValue(),'30');
    assert.match(await sale.locator('#t-stock-search').inputValue(),/99.00KG/);
    store.failed=true;
    await stock.locator('#stock-search-btn').click();
    await stock.locator('#stock-recheck').getByText(/확인하지 못했습니다/).waitFor();
    assert.doesNotMatch(await stock.locator('#stock-body').textContent(),/항목 없음/);
    await sale.evaluate(()=>addTransaction());
    assert.equal(store.writes,0);
    assert.equal(await sale.locator('#t-note').inputValue(),'작성 중');
    store.failed=false;
    for(const page of [stock,sale])await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await Promise.all([ready(stock),ready(sale)]);
    assert.match(await stock.locator('#stock-body').textContent(),/99.00/);
    store.conflict=true;
    await sale.evaluate(()=>addTransaction());
    assert.equal(store.writes,0);
    assert.equal(await sale.locator('#t-note').inputValue(),'작성 중');
    await ready(sale);
    await sale.evaluate(()=>addTransaction());
    assert.equal(store.writes,1);
    await stock.waitForFunction(()=>stockQuerySnapshot?.rows[0]?.stock===69);
    assert.equal(store.rows.length,2);
    assert.deepEqual(errors,[]);
    console.log('PASS: two clients, automatic receipt and sale, focus, draft preservation, network recovery, conflict and retry',published||'local');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
