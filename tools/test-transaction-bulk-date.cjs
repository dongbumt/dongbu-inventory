// Exercise the ERP list and date-save handlers with fictional records and a local RPC stand-in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const oldDate = '2026-12-08', newDate = '2026-12-09';
const base = {
  date:oldDate, type:'출고', product:'가상 목전지', stockRowId:'fixture-stock', stockLocation:'가공장',
  proddate:'2026-10-01', expdate:'2027-10-01', boxCount:2, weight:10, stockUnitPrice:1300,
  price:2000, amount:20000, trader:'가상 거래처', note:'저장된 메모', _isUser:true
};
const rows = [
  {...base,id:'manual-a',lot:'TEST-A'},
  {...base,id:'manual-b',lot:'TEST-B',type:'입고',stockRowId:'fixture-stock-b'},
  {...base,id:'manual-c',lot:'TEST-C',date:'2026-12-07'},
  {...base,id:'linked',lot:'TEST-P',type:'생산입고',_prodId:'test-production'},
  {...base,id:'linked-pda',lot:'TEST-PDA',_pdaAction:'ship',_pdaRequestId:'request',_pdaLabelId:'box'},
  {...base,id:'linked-baseline',lot:'TEST-COUNT',type:'박스기준',boxCountAfter:3}
];
const imported = {...base,id:'imported',lot:'TEST-IMPORT',_isUser:false};

function functionSource(name) {
  const match = html.match(new RegExp('(?:async )?function '+name+'\\([^]*?\\n\\}'));
  assert(match,'Missing function '+name);
  return match[0];
}

(async () => {
  const chrome = path.join(process.env.ProgramFiles || '', 'Google/Chrome/Application/chrome.exe');
  const browser = await chromium.launch({headless:true,...(fs.existsSync(chrome)?{executablePath:chrome}:{})});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => route.request().resourceType()==='document'
      ? route.fulfill({contentType:'text/html',body:'<!doctype html><main></main>'}) : route.abort());
    await page.goto('http://stock-fixture.test/');
    await page.evaluate(markup => {
      const tpl=document.createElement('template');
      tpl.innerHTML=markup;
      const panel=tpl.content.querySelector('#p-transactions');
      panel.classList.add('active');
      document.querySelector('main').append(panel);
    },html);
    await page.addStyleTag({path:path.join(root,'styles/main.css')});
    for(const file of ['stock-locations.js','stock-ledger.js','pda-transaction-summary.js','transaction-bulk-date.js']){
      await page.addScriptTag({path:path.join(root,file)});
    }
    const search=html.slice(html.indexOf('let transactionListQueryActive = false;'),html.indexOf('function renderTransactions(){'));
    const functions=['localDateString','htmlEscape','jsArg','parseOptionalBoxCount','boxCountDisplay',
      'normalizeStockLocation','getTxnStockLocation','transactionDisplayRows','renderTransactions',
      'isBulkDateEditableTransaction','personalServerWriteToken','assertPersonalServerResult','saveBulkTransactionDate'];
    await page.addScriptTag({content:[
      'const originals='+JSON.stringify(rows)+', EXCEL_TRANSACTIONS=['+JSON.stringify(imported)+'];',
      'let userTransactions=structuredClone(originals),transactions=[...EXCEL_TRANSACTIONS,...userTransactions];',
      `const control={canUpdate:true,fail:false,accept:true,requests:[],messages:[],confirmations:[],cache:{}};
       const STOCK_LOCATION_DEFAULT='가공장',SUPABASE_ENABLED_KEY='fixture-enabled',transactionPricePendingIds=new Set();
       let _editTxnId=null, transactionWritePending=0, productionWritePending=0, inventoryRefreshPromise=null;
       const DBMTAuth={can:(menu,action)=>menu==='transactions'&&(action==='view'||(action==='update'&&control.canUpdate)),isPersonal:()=>true,getSessionToken:()=>'test-token'};
       const toast=message=>control.messages.push(String(message));
       window.alert=toast;
       window.confirm=message=>{control.confirmations.push(message);return control.accept;};
       localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
       const safeLocalStorageSet=(key,value)=>{control.cache[key]=value;};
       const markLocalCoreChanged=()=>{},recordDataChange=()=>{};
       function refreshInventoryData(menu,filters){transactionAppliedFilters=filters;renderTransactions();}
       async function sbRpc(name,body){
         if(name!=='dbmt_erp_update_transaction_dates')throw Error('Unexpected RPC '+name);
         control.requests.push({name,body:structuredClone(body)});
         if(control.fail)throw Error('가상 서버 충돌');
         if(control.hold)await new Promise(resolve=>{control.release=resolve;});
         const saved=body.p_rows.map(({id,date})=>{
           const stored=originals.find(row=>row.id===id);
           if(!stored||stored.date!==date)throw Error('Stale fixture');
           return {...stored,date:body.p_date,...(id==='manual-a'?{note:'서버의 최신 메모'}:{})};
         });
         return {ok:true,transactions:saved,updatedCount:saved.length};
       }`,
      search,...functions.map(functionSource),
      "document.querySelector('#t-search-date').value='"+oldDate+"';prepareTransactionList();"
    ].join('\n')});

    const save=page.locator('#txn-bulk-date-save');
    const date=page.locator('#txn-bulk-date');
    const all=page.locator('#txn-date-select-all');
    const selected=page.locator('#t-body .txn-date-select-row:checked');
    const visible=page.locator('#t-body .txn-date-select-row:enabled');
    const rowFor=lot=>page.locator('#t-body tr').filter({has:page.getByText(lot,{exact:true})});
    const balance=date=>page.evaluate(asOfDate=>DBMTStockLedger.rows(DBMTStockLedger.calculate(transactions,{asOfDate}))
      .find(row=>row.stockRowId==='fixture-stock-b')?.stock||0,date);
    assert.equal(await visible.count(),2,'Only editable transactions on the requested date may be checked');
    assert.equal(await balance(oldDate),10);
    assert(await save.isDisabled());
    await rowFor('TEST-A').locator('.txn-date-select-row').check();
    assert.equal(await all.evaluate(el=>el.indeterminate),true);
    await all.check();
    assert.equal(await selected.count(),2);
    await date.fill(newDate);
    await page.evaluate(()=>{control.accept=false;});
    await save.click();
    assert.equal(await page.evaluate(()=>control.requests.length),0,'Canceling the confirmation must not write');
    await page.evaluate(()=>{control.accept=true;control.fail=true;});
    await save.click();
    await page.waitForFunction(()=>control.messages.some(message=>message.includes('가상 서버 충돌')));
    assert.deepEqual(await page.evaluate(()=>userTransactions),rows);
    assert.equal(await selected.count(),2,'A failed save leaves the selection available for retry');
    await page.evaluate(()=>{control.fail=false;control.hold=true;});
    await save.click();
    await page.waitForFunction(()=>Boolean(control.release));
    assert(await save.isDisabled());
    await page.evaluate(()=>DBMTTransactionDateSelection.submit());
    assert.equal(await page.evaluate(()=>control.requests.length),2,'Repeated submission during a write must be ignored');
    await page.evaluate(()=>control.release());
    await page.waitForFunction(()=>userTransactions.find(row=>row.id==='manual-a')?.date==='2026-12-09');
    const expected=rows.map(row=>['manual-a','manual-b'].includes(row.id)?{...row,date:newDate}:row);
    expected.find(row=>row.id==='manual-a').note='서버의 최신 메모';
    const requests=await page.evaluate(()=>control.requests);
    assert.equal(requests.length,2,'Each confirmed attempt submits one batch');
    assert.deepEqual(requests[1].body.p_rows.sort((a,b)=>a.id.localeCompare(b.id)),[
      {id:'manual-a',date:oldDate},{id:'manual-b',date:oldDate}]);
    assert.deepEqual(await page.evaluate(()=>userTransactions),expected);
    assert.deepEqual(await page.evaluate(()=>JSON.parse(control.cache.dbmt_user_transactions)),expected);
    assert.deepEqual(await page.evaluate(()=>EXCEL_TRANSACTIONS[0]),imported);
    assert.equal(await balance(oldDate),0,'As-of stock must use the updated receipt date');
    assert.equal(await balance(newDate),10);
    assert.equal(await selected.count(),0);
    assert.equal(await rowFor('TEST-A').count(),0,'Changed transactions leave the old specific-date result');
    await page.locator('#t-search-date').fill(newDate);
    await page.getByRole('button',{name:'특정일 조회',exact:true}).click();
    assert.equal(await visible.count(),2);
    await all.check();
    await page.locator('#t-search-lot').fill('TEST-A');
    await page.getByRole('button',{name:'조건 조회',exact:true}).click();
    assert.equal(await selected.count(),0,'Applying a different filter must clear old selections');
    assert.equal(await visible.count(),1);
    await page.evaluate(()=>{control.canUpdate=false;renderTransactions();});
    assert.equal(await page.locator('#t-body .txn-date-select-row:enabled:visible').count(),0);
    assert.match(await page.evaluate(()=>saveBulkTransactionDate([{id:'manual-a',date:'2026-12-09'}],'2026-12-10')
      .then(()=>'',error=>error.message)),/권한/,'Direct calls must also honor permissions');
    await page.evaluate(()=>{
      control.canUpdate=true;
      userTransactions=Array.from({length:501},(_,i)=>({...originals[0],id:'bulk-'+i}));
      transactions=[...userTransactions];
      document.querySelector('#t-search-date').value='';
      document.querySelector('#t-search-lot').value='';
      transactionAppliedFilters=readTransactionSearchFilters();
      renderTransactions();
    });
    await all.check();
    await date.fill(newDate);
    assert(await save.isDisabled(),'Oversized selections must be rejected without a partial write');
    assert.match(await page.locator('#txn-bulk-date-count').innerText(),/501.*500/);
    await visible.first().uncheck();
    assert(await save.isEnabled(),'Exactly 500 rows can be submitted');
    assert.deepEqual(errors,[]);
    console.log('PASS: selected transaction dates, confirmation, retry, source fields, permissions and filters');
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
