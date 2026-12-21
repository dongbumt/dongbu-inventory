/* Open two isolated ERP clients. Intercept every network request, including on a Pages smoke test. */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const published=process.argv[2];
const url=new URL(published?'https://dongbumt.github.io/dongbu-inventory/':'https://inventory.test/');
const receipt={id:'test-only-1',type:'생산입고',stockRowId:'sourceA',product:'목전지',lot:'QA-1215',origin:'미국산',
  date:'2026-12-10',proddate:'2026-12-10',stockLocation:'가공장',price:4400,weight:349.89,boxCount:20};
const store={version:1,rows:[],failed:false,checks:0,loads:0,writes:0,conflict:false};
const history=new Map([['1',[]]]);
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
  if(name==='dbmt_work_pick' && args.p_action==='stock')return {ok:true,rows:[]};
  if(name==='dbmt_erp_append_change_logs')return {ok:true};
  if(name==='dbmt_erp_get_label_products')return {ok:true,revision:'cat1',unchanged:true};
  if(name==='dbmt_erp_check_inventory_changes'){
    store.checks++;
    if(store.failed)throw Error('test offline');
    const revision=String(store.version),unchanged=args.p_revision===revision;
    const prior=history.get(args.p_revision);
    history.set(revision,structuredClone(store.rows));
    if(!unchanged && prior){
      const now=new Map(store.rows.map(row=>[String(row.id),row]));
      const then=new Map(prior.map(row=>[String(row.id),row]));
      const ids=[...new Set([...now.keys(),...then.keys()])].filter(id=>JSON.stringify(now.get(id))!==JSON.stringify(then.get(id)));
      return {ok:true,revision,unchanged,delta:true,baseRevision:args.p_revision,
        transactionIds:ids,transactions:ids.map(id=>now.get(id)).filter(Boolean),
        transactionPositions:Object.fromEntries(store.rows.map((r,i)=>[String(r.id),i])),
        transactionRegistrationTimes:store.times,productionIds:[],prod:[]};
    }
    if(!unchanged)store.loads++;
    return {ok:true,revision,unchanged,transactions:unchanged?null:store.rows,transactionRegistrationTimes:unchanged?null:store.times,prod:unchanged?null:[]};
  }
  if(name==='dbmt_erp_save_transactions'){
    const corrected=args.p_rows.map(row=>({...row,_serverAudit:{savedAt:'2026-12-16T18:00:00Z'}}));
    store.rows=store.rows.filter(row=>!corrected.some(edit=>edit.id===row.id)).concat(corrected);
    store.version++;
    return {ok:true,updatedRawReceipts:corrected};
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
  page.setDefaultTimeout(25000);
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>{if(process.env.QA_DEBUG)console.log(dialog.message());return dialog.accept();});
  if(process.env.QA_DEBUG)page.on('console',m=>{if(['warning','error'].includes(m.type()))console.log(m.text().slice(0,165));});
  await page.route('**/*',serve);
  await page.exposeFunction('testLedger',rpc);
  await page.goto(url.href+'?qa='+(published||'dev'));
  const boot=await page.evaluate(async id=>{
    document.body.classList.remove('erp-auth-locked');
    document.getElementById('m02-login-modal').classList.add('hidden');
    document.querySelectorAll('.tab-panel').forEach(panel=>panel.classList.toggle('active',panel.id===id));
    localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
    const calls=[];
    window.sbRpc=async (name,args)=>{
      calls.push([name,args.p_revision]);
      if(name==='dbmt_erp_get_all')return {inventoryRevision:'1',transactions:[],prod:[],prices:[],
        productCatalogRevision:'cat1',appData:{labelProducts:[],workOrders:[]}};
      if(name==='dbmt_erp_get_submaterial_usages')return [];
      if(name.includes('company'))return {ok:true,rows:[]};
      return testLedger(name,args);
    };
    await window.startAuthenticatedErp();
    return calls.filter(([name])=>/get_all|inventory|get_label_products|get_work_orders/.test(name));
  },id);
  assert.deepEqual(boot,[['dbmt_erp_get_all',undefined],['dbmt_erp_check_inventory_changes','1']]);
  await ready(page);
  return page;
}
const ready=page=>page.waitForFunction(()=>DBMTInventorySync.state()==='ready');
async function testProductionRefresh(page){
  await page.evaluate(()=>{
    document.querySelectorAll('.tab-panel').forEach(panel=>panel.classList.toggle('active',panel.id==='p-production'));
    document.getElementById('prod-note').value='생산일보 작성 중';
    window.productionChecks=[];
    const gate=new Promise(resolve=>{window.releaseProduction=resolve;});
    window.sbRpc=async(name,args,options)=>{
      productionChecks.push([name,args.p_menu,!!options?.signal]);
      await gate;
      return testLedger(name,args);
    };
    window.productionRefresh=refreshProductionList();
    void DBMTInventorySync.check();
  });
  const button=page.locator('#prod-refresh-btn');
  assert.equal(await button.isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>productionChecks),[['dbmt_erp_check_inventory_changes','production',true]]);
  assert.equal(await page.evaluate(()=>{releaseProduction();return productionRefresh;}),true);
  assert.equal(await button.isDisabled(),false);
  assert.equal(await page.locator('#prod-note').inputValue(),'생산일보 작성 중');
  store.failed=true;
  assert.equal(await page.evaluate(()=>refreshProductionList()),false);
  assert.equal(await button.isDisabled(),false);
  assert.equal(await page.evaluate(()=>DBMTInventorySync.state()),'error');
  store.failed=false;
  store.version++;
  await page.evaluate(()=>{
    window.sbRpc=(name,args)=>testLedger(name,args);
    productionWritePending++;
    markLocalCoreChanged();
  });
  assert.match(await page.locator('#inventory-sync-status').textContent(),/생산일보 저장 중/);
  await page.evaluate(()=>productionWritePending--);
  await page.waitForFunction(()=>DBMTInventorySync.state()==='ready',null,{timeout:2500});
  assert.equal(await page.locator('#prod-note').inputValue(),'생산일보 작성 중');
}
async function testBundleRefresh(page){
  const raw=(id,weight)=>({...receipt,id,stockRowId:id,type:'입고',weight,boxCount:1,
    _pdaRawRequestId:'qa-receive',_pdaAction:'receive'});
  async function refresh(rows){
    store.rows=rows;store.version++;
    await page.evaluate(()=>DBMTInventorySync.check());
    await ready(page);
  }
  await refresh([raw('a',20),raw('b',10)]);
  await page.evaluate(()=>{
    initProdForm();
    resetWorkOrderForm();
    const group=workOrderStockOptions().find(s=>s.lot==='QA-1215');
    selectWorkOrderStock(group.key,workOrderSourceRows()[0].querySelector('.wo-stock-search'));
    selectProdInputStockGroup(1,group);
    document.getElementById('prod-in-qty-1').value='7';
  });
  // A newly received third row belongs to the same display group but neither draft selected it.
  await refresh([raw('a',19),raw('b',10),raw('c',40)]);
  assert.match(await page.locator('.wo-source-summary').first().textContent(),/29\.00KG/);
  assert.match(await page.locator('#prod-in-sel-1').inputValue(),/29\.00KG/);
  assert.equal(await page.locator('#prod-in-qty-1').inputValue(),'7');
}
async function testTransactionQuery(page){
  const panel=page.locator('#p-transactions');
  const query=panel.getByRole('button',{name:'조건 조회',exact:true});
  const type=panel.locator('#t-filter-type');
  const rows=panel.locator('#t-body .txn-col-type');
  store.rows=Array.from({length:39},(_,i)=>({
    ...receipt,id:'qa-'+i,stockRowId:'row-'+i,date:'2026-12-15',lot:'LOT-'+i,
    type:i<27?'출고':'입고',_isUser:true,
    ...(i>=35?{_pdaRawRequestId:'raw-'+i,_pdaAction:'receive',_pdaRawBoxes:[{weight:20}]}:{})
  }));
  store.version++;
  await page.evaluate(()=>DBMTInventorySync.check());
  await panel.locator('#t-search-date').fill('2026-12-15');
  await type.selectOption('출고');
  await query.click();
  await ready(page);
  assert.deepEqual(await rows.allTextContents(),Array(27).fill('출고'));
  await page.evaluate(()=>{_editProdId='qa-draft';});
  await type.selectOption('입고');
  assert.equal(await rows.count(),27,'Changing the draft alone does not submit it');
  await query.click();
  assert.deepEqual(await rows.allTextContents(),Array(12).fill('입고'),'An open production edit cannot block filtering');
  await ready(page);
  assert.equal(await page.evaluate(()=>_editProdId),'qa-draft');
  assert.equal(await page.locator('#prod-note').inputValue(),'생산일보 작성 중');
  await page.evaluate(()=>{_editProdId=null;});
  store.failed=true;
  await type.selectOption('출고');
  await query.click();
  await panel.locator('#t-search-status').getByText(/최신.*확인하지 못/).waitFor();
  assert.deepEqual(await rows.allTextContents(),Array(27).fill('출고'));
  store.failed=false;
  // Hold one server check across two submissions and a newer, unsubmitted draft.
  await page.evaluate(()=>{
    const gate=new Promise(resolve=>{window.releaseCheck=resolve;});
    window.sbRpc=async(name,args)=>{await gate;return testLedger(name,args);};
  });
  store.rows.push({...store.rows[27],id:'qa-new',lot:'LOT-new',stockRowId:'new'});
  store.version++;
  await query.click();
  await type.selectOption('입고');
  await query.click();
  assert.deepEqual(await rows.allTextContents(),Array(12).fill('입고'));
  await panel.locator('#t-search-lot').fill('LOT-new');
  await page.evaluate(()=>releaseCheck());
  await ready(page);
  assert.deepEqual(await rows.allTextContents(),Array(13).fill('입고'));
  assert.match(await panel.locator('#t-search-status').textContent(),/조회 버튼/);
  await panel.locator('#t-search-lot').press('Enter');
  await ready(page);
  assert.equal(await panel.locator('#t-search-status').textContent(),'');
  assert.deepEqual(await rows.allTextContents(),['입고']);
  assert.equal(await panel.locator('#t-body .txn-col-lot').textContent(),'LOT-new');
  await page.evaluate(()=>{transactionWritePending=true;});
  await type.selectOption('출고');
  await query.click();
  assert.equal(await rows.count(),0);
  assert.match(await panel.locator('#t-search-status').textContent(),/갱신 대기/);
  await page.evaluate(()=>{transactionWritePending=false;window.dispatchEvent(new Event('online'));});
  await ready(page);
  assert.equal(await panel.locator('#t-search-status').textContent(),'');
}
async function testRegistrationOrder(page){
  const time=Date.parse('2026-12-15T10:00:00+09:00');
  const row=(id,lot)=>({...receipt,id,lot,stockRowId:lot,date:'2026-12-15',type:'입고',_isUser:true});
  store.rows=[{...row('tx_raw_qa','PDA'),_pdaRawRequestId:'qa',_pdaAction:'receive'},
    row(time+1,'NEW'),row(time-1,'OLD')];
  store.times={tx_raw_qa:time};store.version++;
  await page.evaluate(()=>DBMTInventorySync.check());
  const panel=page.locator('#p-transactions');
  await panel.locator('#t-filter-type').selectOption('입고');
  await panel.locator('#t-search-lot').fill('');
  await panel.getByRole('button',{name:'조건 조회',exact:true}).click();
  await ready(page);
  const lots=()=>panel.locator('#t-body .txn-col-lot').allTextContents();
  const expected=['NEW','PDA','OLD'];
  assert.deepEqual(await lots(),expected);
  const price=panel.locator('#t-body tr').nth(1).locator('input[type=number]');
  await price.fill('5500');await price.press('Tab');
  await page.waitForFunction(()=>!transactionWritePending&&userTransactions.some(t=>t.id==='tx_raw_qa'&&t.price===5500));
  assert.equal(store.rows.at(-1).price,5500);
  assert.deepEqual(await lots(),expected,'PDA correction keeps the original registration position');
  await page.evaluate(()=>DBMTInventorySync.check());
  assert.deepEqual(await lots(),expected,'Changed server order must not move a corrected receipt');
}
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
    assert.equal(store.loads,0,'Reuse the snapshot received at login on both clients');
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
    await sale.locator('#t-price').fill('7500');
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
    await stock.evaluate(()=>DBMTInventorySync.check());
    assert.match(await stock.locator('#stock-body').textContent(),/99\.00/);
    store.failed=true;
    await stock.locator('#stock-search-btn').click();
    await stock.locator('#stock-recheck').getByText(/확인하지 못했습니다/).waitFor();
    assert.match(await stock.locator('#stock-body').textContent(),/이전 조회 결과 표시 중/);
    assert.match(await stock.locator('#stock-body').textContent(),/99\.00/);
    assert.equal(await stock.locator('#stock-csv-btn').isDisabled(),true);
    assert.doesNotMatch(await stock.locator('#stock-body').textContent(),/항목 없음/);
    await sale.evaluate(()=>addTransaction());
    assert.equal(store.writes,0);
    assert.equal(await sale.locator('#t-note').inputValue(),'작성 중');
    store.failed=false;
    for(const page of [stock,sale])await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await Promise.all([ready(stock),ready(sale)]);
    assert.match(await stock.locator('#stock-body').textContent(),/99.00/);
    assert.equal(await stock.locator('#stock-recheck').count(),0);
    store.conflict=true;
    await sale.evaluate(()=>addTransaction());
    assert.equal(store.writes,0);
    assert.equal(await sale.locator('#t-note').inputValue(),'작성 중');
    await ready(sale);
    await sale.evaluate(()=>addTransaction());
    assert.equal(store.writes,1,JSON.stringify(await sale.evaluate(()=>({
      revision:DBMTInventorySync.current(),notice:document.getElementById('t-save-status')?.innerText
    }))));
    await stock.waitForFunction(()=>stockQuerySnapshot?.rows[0]?.stock===69);
    assert.equal(store.rows.length,2);
    await testTransactionQuery(sale);
    await testRegistrationOrder(sale);
    await testProductionRefresh(sale);
    await testBundleRefresh(sale);
    assert.equal(store.loads,0,'Local saves and remote changes should not force a full download');
    assert.deepEqual(errors,[]);
    console.log('PASS: two clients, automatic receipt and sale, focus, draft preservation, network recovery, conflict, retry and transaction filtering',published||'local');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
