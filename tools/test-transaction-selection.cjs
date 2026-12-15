// Run against local files or a published revision. All business data and RPCs are fictional.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),published=process.argv[2];
const url=new URL(published?'https://dongbumt.github.io/dongbu-inventory/':'https://selection.test/');

async function serve(route){
  const req=route.request(),u=new URL(req.url());
  if(req.method()!=='GET'||u.origin!==url.origin||!u.pathname.startsWith(url.pathname))return route.abort();
  const name=u.pathname.slice(url.pathname.length)||'index.html';
  if(name==='m02-auth.js')return route.fulfill({contentType:'text/javascript',body:`
    window.rights=['view','update','delete'];
    window.DBMTAuth={isPersonal:()=>true,getSessionToken:()=>'qa',canOpenPage:()=>true,
      can:(menu,action='view')=>menu!=='transactions'||rights.includes(action),
      canAction:(menu,action)=>DBMTAuth.can(menu,action==='write'?'update':action),
      auditIdentity:()=>({userId:'qa',displayName:'QA'})};`});
  if(published)return route.continue();
  const file=path.resolve(root,name);
  return file.startsWith(root+path.sep)&&fs.existsSync(file)?route.fulfill({path:file}):route.abort();
}

async function initialize(page){
  await page.route('**/*',serve);
  await page.goto(url.href+'?qa='+(published||'local'));
  await page.evaluate(async()=>{
    document.body.classList.remove('erp-auth-locked');
    document.getElementById('m02-login-modal').classList.add('hidden');
    document.querySelectorAll('.tab-panel').forEach(p=>p.classList.toggle('active',p.id==='p-transactions'));
    localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
    window.DBMTProductCatalog=undefined;
    const source={type:'생산입고',id:'production',_prodId:'test-prod',stockRowId:'qa-source',product:'가상 등심(작업)',
      origin:'미국산',lot:'QA-1',stockLocation:'가공장',date:'2026-12-13',proddate:'2026-12-13',
      price:5000,weight:100,boxCount:10,amount:500000,_isUser:true};
    const shipment=(id,kg)=>({...source,id,type:'출고',_prodId:'',date:'2026-12-15',stockProddate:source.proddate,
      stockUnitPrice:source.price,price:7000,weight:kg,boxCount:kg/10,amount:kg*7000,trader:'업체'+id,note:'메모'+id});
    window.qa={revision:1,requests:[],unexpected:[],accept:true,confirmations:[],messages:[],rows:[
      source,shipment('a',40),shipment('b',30),{...shipment('c',30),date:'2026-12-14'},
      {...source,type:'입고',_prodId:'',date:'2026-12-15',stockRowId:'qa-independent',id:'receipt',lot:'QA-2'}
    ]};
    window.confirm=message=>{qa.confirmations.push(message);return qa.accept;};
    window.alert=window.toast=message=>qa.messages.push(message);
    window.sbRpc=async(name,args)=>{
      if(name==='dbmt_erp_check_inventory'){
        const revision=String(qa.revision),unchanged=args.p_revision===revision;
        return {ok:true,revision,unchanged,transactions:unchanged?null:structuredClone(qa.rows),prod:unchanged?null:[]};
      }
      if(name==='dbmt_erp_save_transactions_checked'){
        qa.requests.push(structuredClone(args));
        if(qa.hold)await new Promise(resolve=>{qa.release=resolve;});
        if(qa.fail||args.p_revision!==String(qa.revision))return {ok:false,code:'inventory_changed',message:'가상 재고 충돌'};
        qa.rows=qa.rows.filter(row=>!args.p_delete_ids.includes(row.id))
          .map(row=>structuredClone(args.p_rows.find(update=>update.id===row.id)||row));
        qa.revision++;
        return {ok:true};
      }
      if(name==='dbmt_erp_append_change_logs')return {ok:true};
      if(name==='dbmt_erp_get_manual_split_stock')return {ok:true,rows:[]};
      qa.unexpected.push(name);throw Error(name);
    };
    window.qaBalance=()=>Object.values(getStockMap()).filter(s=>s.stockRowId==='qa-source').map(s=>[s.stock,s.stockBoxes]);
    DBMTInventorySync.start();
    await DBMTInventorySync.check();
    initBulkOutbound();
    await runTransactionAllSearch();
  });
}

const checked=(page,id)=>page.locator('#t-body .txn-date-select-row[value="'+id+'"]');
const selected=page=>page.locator('#t-body .txn-date-select-row:checked');
const usable=async button=>await button.isVisible()&&await button.isEnabled();
async function select(page,...ids){
  await page.evaluate(()=>DBMTTransactionDateSelection.clear());
  for(const id of ids)await checked(page,id).check();
}
async function permissions(page,...verbs){
  await page.evaluate(verbs=>{window.rights=['view',...verbs];renderTransactions();},verbs);
}
async function externalChange(page,id){
  await page.evaluate(async id=>{
    qa.rows.find(r=>r.id===id).note+=' 변경';
    qa.revision++;
    await DBMTInventorySync.check();
  },id);
}
async function testDelete(page){
  const del=page.locator('#txn-bulk-delete');
  assert.equal(await checked(page,'production').count(),0);
  assert(!await usable(del));
  await page.evaluate(()=>DBMTTransactionDateSelection.removeSelected());
  assert.equal(await page.evaluate(()=>qa.requests.length),0);
  await permissions(page,'update');
  await select(page,'a');
  assert(!await usable(del));
  await page.evaluate(()=>DBMTTransactionDateSelection.removeSelected());
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Direct calls must also enforce delete permission');
  await permissions(page,'delete');
  await select(page,'receipt','a');
  assert(await usable(del));
  assert(!await usable(page.locator('#txn-bulk-edit')));
  assert(!await usable(page.locator('#txn-bulk-date-save')));
  await page.evaluate(()=>{qa.accept=false;});
  await del.click();
  assert.equal(await page.evaluate(()=>qa.confirmations.length),1);
  assert.equal(await selected(page).count(),2);
  assert.equal(await page.evaluate(()=>qa.requests.length),0);
  await page.evaluate(()=>{qa.accept=true;});
  await externalChange(page,'a');
  await del.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Never delete a remotely changed row from the old selection');
  await permissions(page,'delete');
  await select(page,'receipt','a');
  await page.evaluate(()=>{qa.fail=true;});
  await del.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),1);
  assert.equal(await page.evaluate(()=>userTransactions.length),5,'Conflict must not remove anything locally');
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[0,0]]);
  await page.evaluate(async()=>{qa.fail=false;qa.hold=true;await DBMTInventorySync.check();renderTransactions();});
  await select(page,'receipt','a');
  await del.click();
  await page.waitForFunction(()=>typeof qa.release==='function');
  assert(!await usable(del),'Prevent double submissions during a pending batch');
  await page.evaluate(()=>{void DBMTTransactionDateSelection.removeSelected();});
  await page.evaluate(()=>qa.release());
  await page.waitForFunction(()=>!transactionWritePending);
  const requests=await page.evaluate(()=>qa.requests);
  assert.equal(requests.length,2,'Each confirmed batch submits once');
  assert.deepEqual(requests[1].p_delete_ids.sort(),['a','receipt']);
  assert.deepEqual(requests[1].p_rows,[]);
  assert.equal(requests[1].p_revision,'2');
  assert.deepEqual(await page.evaluate(()=>userTransactions.map(t=>t.id).sort()),['b','c','production']);
  assert.deepEqual(await page.evaluate(()=>transactions.filter(t=>t._isUser).map(t=>t.id).sort()),['b','c','production']);
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[40,4]]);
  assert.equal(await selected(page).count(),0);
  assert.equal(await checked(page,'receipt').count(),0);
}

async function testEdit(page){
  const edit=page.locator('#txn-bulk-edit'),cancel=page.locator('#bulk-out-edit-cancel'),save=page.locator('#bulk-out-edit-save');
  const rows=page.locator('#bulk-outbound-tbody tr');
  await permissions(page,'update');
  for(const pair of [['a','c'],['a','receipt']]){
    await select(page,...pair);
    if(await usable(edit))await edit.click();
    assert(!await usable(save),'Do not silently change unrelated dates or types');
  }
  const draft=rows.first().locator('.bulk-out-trader');
  await draft.evaluate(input=>{input.value='미저장 신규 출고';});
  await select(page,'a','b');
  await edit.click();
  assert(await usable(save));
  assert(!await usable(page.locator('#bulk-out-save-btn')),'The create button must not submit a batch being edited');
  assert.equal(await rows.count(),2);
  assert.equal(await page.locator('#bulk-out-date').inputValue(),'2026-12-15');
  assert(await page.locator('#bulk-out-date').isDisabled());
  assert.equal(await rows.locator('.bulk-out-stock-input').count(),0);
  await cancel.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0);
  assert.equal(await draft.inputValue(),'미저장 신규 출고');
  await select(page,'a','b');
  await edit.click();
  await rows.first().locator('.bulk-out-price-input').fill('7777');
  await externalChange(page,'a');
  await save.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Concurrent edit must not be overwritten');
  if(await usable(cancel))await cancel.click();
  await page.evaluate(()=>renderTransactions());
  await select(page,'a','b');
  await edit.click();
  const firstIsA=await rows.first().locator('.bulk-out-trader').inputValue()==='업체a';
  const a=rows.nth(firstIsA?0:1),b=rows.nth(firstIsA?1:0);
  assert.equal(await a.locator('.bulk-out-edit-note').inputValue(),'메모a 변경');
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[0,0]]);
  await a.locator('.bulk-out-weight').fill('50');
  await save.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Combined stock limits apply across edited rows');
  await a.locator('.bulk-out-weight').fill('20');
  await a.locator('.bulk-out-box-count').fill('5');
  await save.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Combined box limits also apply');
  await a.locator('.bulk-out-box-count').fill('2');
  await a.locator('.bulk-out-trader').fill('변경 거래처');
  await b.locator('.bulk-out-price-input').fill('');
  await save.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'An empty price is not a free shipment');
  await b.locator('.bulk-out-price-input').fill('0');
  await b.locator('.bulk-out-edit-note').fill('변경 메모');
  await save.click();
  const requests=await page.evaluate(()=>qa.requests);
  assert.equal(requests.length,1);
  const sent=requests[0];
  assert.deepEqual(sent.p_delete_ids,[]);
  assert.equal(sent.p_revision,'2');
  assert.deepEqual(sent.p_rows.map(t=>t.id).sort(),['a','b']);
  assert(sent.p_rows.every(t=>t.stockRowId==='qa-source'));
  const updated=await page.evaluate(()=>userTransactions);
  assert.deepEqual(updated.map(t=>t.id).sort(),['a','b','c','production','receipt']);
  const first=updated.find(t=>t.id==='a'),second=updated.find(t=>t.id==='b');
  assert.deepEqual([first.weight,first.boxCount,first.trader,first.amount,first.note],[20,2,'변경 거래처',140000,'메모a 변경']);
  assert.deepEqual([second.price,second.amount,second.note],[0,0,'변경 메모']);
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[20,2]]);
  assert.equal(await draft.inputValue(),'미저장 신규 출고');
  await select(page,'a','b');
  await edit.click();
  const rowId=await rows.first().locator('.bulk-out-trader').inputValue()==='업체b'?'b':'a';
  await rows.first().locator('.bulk-out-edit-note').fill('비고만 수정');
  await save.click();
  assert.deepEqual(await page.evaluate(()=>qa.requests[1].p_rows.map(t=>t.id)),[rowId],'Only edited rows should be written');
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[20,2]]);
}

async function testCommonTrader(page){
  await permissions(page,'update','delete');
  await select(page,'a','b');
  assert(await usable(page.locator('#txn-bulk-delete')));
  await page.locator('#txn-bulk-edit').click();
  const grid=page.locator('#bulk-outbound-tbody');
  const traders=()=>grid.locator('.bulk-out-trader').evaluateAll(inputs=>inputs.map(i=>i.value).sort());
  await page.locator('#bulk-out-trader-common').fill('공통거래처');
  await page.evaluate(()=>{qa.accept=false;});
  await page.locator('#bulk-out-apply-trader').click();
  assert.deepEqual(await traders(),['업체a','업체b']);
  await page.evaluate(()=>{qa.accept=true;});
  await page.locator('#bulk-out-apply-trader').click();
  assert.deepEqual(await traders(),['공통거래처','공통거래처']);
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Applying a common trader edits the draft only');
  await grid.locator('.bulk-out-box-count').first().fill('');
  await page.locator('#bulk-out-edit-save').click();
  await page.waitForFunction(()=>qa.requests.length===1 && !transactionWritePending);
  const saved=await page.evaluate(()=>qa.requests[0].p_rows);
  assert(saved.every(row=>row.trader==='공통거래처' && row.price===7000));
  assert.equal(saved.filter(row=>row.boxCount===null).length,1);
  const restored=saved.find(row=>row.boxCount===null).id==='a'?4:3;
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[0,restored]]);
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    for(const test of [testDelete,testEdit,testCommonTrader]){
      const page=await browser.newPage({viewport:{width:1400,height:960},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
      const errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      page.setDefaultTimeout(6000);
      await initialize(page);
      try{
        await test(page);
        assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
        assert.deepEqual(errors,[]);
        console.log('PASS:',test.name,published||'local');
      }catch(error){
        console.error(errors,await page.evaluate(()=>qa.messages));
        throw error;
      }
      await page.close();
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
