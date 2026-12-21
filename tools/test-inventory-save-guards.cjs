// Exercise the ERP save handlers against a delayed fixture ledger. Published
// checks may read the static site only. All accounts and postings are fictional.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '..');
const published=process.argv[2];
const base=new URL(published?'https://dongbumt.github.io/dongbu-inventory/':'https://inventory-guards.test/');
const check = 'dbmt_erp_check_inventory_changes';

async function fixture(route) {
  const request = route.request(), url = new URL(request.url());
  if (request.method() !== 'GET' || url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return route.abort();
  const name = url.pathname.slice(base.pathname.length) || 'index.html';
  if (name === 'm02-auth.js') return route.fulfill({contentType:'text/javascript', body:`
    window.DBMTAuth={isPersonal:()=>true, canOpenPage:()=>true, getSessionToken:()=>'qa',
      can:()=>true, canAction:()=>true, auditIdentity:()=>({userId:'qa',displayName:'QA'})};
  `});
  if(published)return route.continue();
  const filename = path.resolve(root, name);
  if (!filename.startsWith(root + path.sep) || !fs.existsSync(filename)) return route.abort();
  return route.fulfill({path:filename});
}

async function openForm(browser, form) {
  const page = await browser.newPage({timezoneId:'Asia/Seoul', serviceWorkers:'block'});
  page.setDefaultTimeout(7000);
  await page.route('**/*', fixture);
  await page.goto(base.href+'?qa='+(published||'local'),{timeout:35000});
  await page.evaluate(({form, check}) => {
    const el = id => document.getElementById(id);
    const active = form === 'production' ? 'p-production' : 'p-transactions';
    document.body.classList.remove('erp-auth-locked');
    el('m02-login-modal').classList.add('hidden');
    document.querySelectorAll('.tab-panel').forEach(p=>p.classList.toggle('active', p.id===active));
    localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
    const qa = window.qa = {revision:'1', calls:[], notices:[]};
    const date = '2026-12-10';
    const receipt = {id:'receipt-a', type:'생산입고', stockRowId:'stock-a', product:'테스트 목전지', lot:'QA-001',
      date, proddate:date, stockLocation:'가공장', origin:'국내산', weight:100, boxCount:10, price:4500};
    if (form.startsWith('raw-')) Object.assign(receipt,{type:'입고',_pdaAction:'receive',_pdaRawRequestId:'qa-raw'});
    window.confirm = ()=>true;
    window.alert = window.toast = message=>qa.notices.push(message);
    window.recordTransactionChange = window.recordProductionChange = window.openSubMaterialUsageModal = ()=>{};
    window.sbRpc = async (name, args)=>{
      const revision = qa.revision;
      qa.calls.push({name, revision:args.p_revision, lotRevision:args.p_legacy_revision});
      if (name === check) {
        const wait = qa.wait;
        qa.wait = null;
        if (wait) await wait;
        if (qa.failed) throw Error('Simulated timeout');
        if (args.p_revision === revision) return {ok:true, revision, unchanged:true};
        const updated = qa.shortage ? {...receipt,weight:3} : receipt;
        const latest=qa.depleted?[receipt,{...receipt,id:'already-sold',type:'출고',stockUnitPrice:receipt.price,boxCount:0}]:[updated];
        return {ok:true, revision, unchanged:false, transactions:latest, prod:[],
          ...(args.p_revision && !qa.depleted ? {delta:true, baseRevision:args.p_revision, transactionIds:[receipt.id],
            transactionPositions:{[receipt.id]:0},productionIds:[]} : {})};
      }
      if (name === 'dbmt_erp_get_manual_split_stock') return {ok:true, rows:[]};
      if (name === 'dbmt_erp_get_bulk_outbound_raw_stock') {
        return {ok:true, rows:[{...receipt,isPdaRaw:true,bookWeight:receipt.weight,bookBoxes:receipt.boxCount}]};
      }
      if (name === 'dbmt_erp_get_transfer_lot_snapshot') {
        return {ok:true, transactions:[qa.shortage?{...receipt,weight:3}:receipt], legacyRevision:'lot-'+revision};
      }
      if (name === 'dbmt_erp_save_stock_transfer_batch' || name === 'dbmt_erp_create_outbound_batch_checked') {
        return {ok:true, rows:args.p_rows, transactions:args.p_rows.length};
      }
      if (name === 'dbmt_erp_save_transactions_checked' || name === 'dbmt_erp_save_production_checked') return {ok:true};
      throw Error('Unexpected RPC '+name);
    };
    qa.delayNextCheck = ()=>{ qa.wait = new Promise(resolve=>{ qa.release = resolve; }); };
    userTransactions = [receipt];
    transactions = [...EXCEL_TRANSACTIONS,...userTransactions];
    userProdEntries = [];
    invalidateStockMap();
    DBMTInventorySync.start({inventoryRevision:qa.revision, transactions:userTransactions, prod:userProdEntries});
  }, {form, check});
  await page.waitForFunction(()=>DBMTInventorySync.state()==='ready');
  await page.evaluate(form=>{
    const el = id=>document.getElementById(id);
    const stock = bulkOutboundStockOptions().find(s=>s.stockRowId==='stock-a');
    const date = '2026-12-10';
    if (form==='production') {
      initProdForm();
      el('prod-date').value = date;
      selectProdInputStock(1, stock.product, stock.lot, stock.origin, '', stock.stock, stock.source,
        stock.price, stock.proddate, stock.price, stock.stockLocation, stock.key, stock.stockRowId);
      qa.input = el('prod-in-qty-1');
      qa.save = saveProdEntry;
    } else if (form==='bulk-transfer') {
      DBMTBulkTransfer.init();
      el('bulk-transfer-date').value = date;
      const row = el('bulk-transfer-tbody').rows[0];
      const input = row.querySelector('.bulk-transfer-stock');
      DBMTBulkTransfer.selectStock(input, DBMTBulkTransfer.stockOptions(input).find(s=>s.stockRowId===stock.stockRowId));
      row.querySelector('.bulk-transfer-boxes').value = '1';
      qa.input = row.querySelector('.bulk-transfer-weight');
      qa.save = saveBulkTransfer;
    } else if (form.endsWith('bulk-outbound')) {
      el('bulk-out-date').value = date;
      el('bulk-outbound-tbody').innerHTML = '';
      addBulkOutboundRow();
      const row = el('bulk-outbound-tbody').rows[0];
      selectBulkOutboundStock(row.querySelector('.bulk-out-stock-input'), stock.key);
      row.querySelector('.bulk-out-trader').value = '테스트 거래처';
      row.querySelector('.bulk-out-box-count').value = '1';
      row.querySelector('.bulk-out-price-input').value = '6500';
      qa.input = row.querySelector('.bulk-out-weight');
      qa.save = saveBulkOutbound;
    } else {
      el('t-date').value = date;
      el('t-type').value = form==='transfer' ? '재고이동' : '출고';
      selectTxnStock(stock.key);
      el('t-move-to').value = '물류창고';
      el('t-trader').value = '테스트 거래처';
      el('t-price').value = '6500';
      el('t-box-count').value = '1';
      qa.input = el('t-weight');
      qa.save = addTransaction;
    }
    qa.input.value = '10';
    qa.calls = [];
  }, form);
  return page;
}

async function verify(browser, form, expectedWrite) {
  const page = await openForm(browser, form);
  try {
    const failed = await page.evaluate(async()=>{
      qa.failed = true;
      await qa.save();
      return {calls:qa.calls.map(c=>c.name), quantity:qa.input.value};
    });
    assert.deepEqual(failed, {calls:[check], quantity:'10'}, form+' must preserve the draft on failure');
    if (form==='production') {
      const shortage = await page.evaluate(async()=>{
        qa.failed = false;
        qa.calls = [];
        qa.shortage = true;
        qa.revision = '2';
        await qa.save();
        return {calls:qa.calls.map(c=>c.name), available:userTransactions[0].weight, quantity:qa.input.value};
      });
      assert.deepEqual(shortage,{calls:[check], available:3, quantity:'10'}, form+' must reject 10 KG after a 3 KG update');
    }
    const delayed = await page.evaluate(async form=>{
      qa.failed = false;
      qa.shortage = form!=='production'&&!form.startsWith('raw-');
      qa.calls = [];
      qa.revision = '3';
      qa.delayNextCheck();
      qa.saving = qa.save();
      await Promise.resolve();
      return {calls:qa.calls.map(c=>c.name), quantity:qa.input.value};
    }, form);
    assert.deepEqual(delayed, {calls:[check], quantity:'10'}, form+' must wait before writing');
    const {calls, notices} = await page.evaluate(async()=>{
      qa.release();
      await qa.saving;
      return {calls:qa.calls, notices:qa.notices};
    });
    const names = calls.map(c=>c.name).filter(name=>name!=='dbmt_erp_get_manual_split_stock');
    if (form === 'bulk-transfer') {
      assert.deepEqual(names, [check, 'dbmt_erp_get_transfer_lot_snapshot', expectedWrite], JSON.stringify(notices));
      assert.equal(calls.at(-1).lotRevision, 'lot-3');
    } else {
      const extra = form.startsWith('raw-') ? ['dbmt_erp_get_bulk_outbound_raw_stock'] : [];
      assert.deepEqual(names, [check, ...extra, expectedWrite], form+' '+JSON.stringify(notices));
      assert.equal(calls.at(-1).revision, '3', form+' must pass the fresh revision');
    }
    if(form!=='production'&&!form.startsWith('raw-')){
      const balances=await page.evaluate(()=>Object.values(getStockMap()).filter(s=>s.stockRowId==='stock-a').map(s=>[s.stockLocation,s.stock,s.stockBoxes]).sort());
      assert.deepEqual(balances,form.includes('transfer')?[['가공장',-7,9],['물류창고',10,1]]:[['가공장',-7,9]],form+' must post 10 KG against the refreshed 3 KG');
    }
    console.log('PASS:', form, 'blocks on failure, waits for live data and submits once with server validation');
  } finally {
    await page.close();
  }
}

async function verifyDepletedSelection(browser,form){
  const page=await openForm(browser,form);
  try{
    const result=await page.evaluate(async()=>{
      qa.depleted=true;qa.revision='2';
      await qa.save();
      return {balance:Object.values(getStockMap()).find(s=>s.stockRowId==='stock-a'&&s.stockLocation==='가공장')?.stock,
        writes:qa.calls.filter(c=>c.name==='dbmt_erp_save_transactions_checked').length};
    });
    assert.deepEqual(result,{balance:-10,writes:1},form+' retains the selected receipt when another user consumes its last kg');
  } finally {await page.close();}
}

async function verifyPendingRead(browser) {
  const page = await openForm(browser, 'outbound');
  try {
    const calls = await page.evaluate(async()=>{
      qa.delayNextCheck();
      const background = DBMTInventorySync.check(true);
      // Another terminal changes stock after the background read started but before Save.
      qa.revision = '2';
      const saving = qa.save();
      qa.release();
      await Promise.all([background, saving]);
      return qa.calls;
    });
    assert.equal(calls.filter(c=>c.name===check).length, 2, 'save needs a fresh read after a pending poll');
    assert.equal(calls.at(-1).name, 'dbmt_erp_save_transactions_checked');
    assert.equal(calls.at(-1).revision, '2');
    console.log('PASS: a check started before Save cannot supply its revision to the write');
    const stopped = await page.evaluate(async()=>{
      DBMTInventorySync.stop();
      return Promise.all(['single','bulk','transfer','production'].map(kind=>DBMTInventorySync.beforeSave(kind)));
    });
    assert.deepEqual(stopped, [false,false,false,false]);
    console.log('PASS: an online ERP session cannot save when inventory checks are stopped');
  } finally {
    await page.close();
  }
}

async function verifyPdaShipmentEdit(browser){
  const page=await openForm(browser,'outbound');
  try{
    const edits=await page.evaluate(async()=>{
      const row={...userTransactions[0],id:'pda-shipment-1',type:'출고',weight:10,
        _pdaRequestId:'qa-shipment',_pdaLabelId:'qa-label',trader:'QA'};
      userTransactions.push(row);
      transactions=[...EXCEL_TRANSACTIONS,...userTransactions];
      pdaShipmentEditRows=[{...row}];
      _editTxnId=row.id;
      qa.failed=true;
      await addTransaction();
      const failed=qa.calls.splice(0).map(c=>c.name);
      qa.failed=false;
      row.price++;
      await addTransaction();
      const conflict=qa.calls.splice(0).map(c=>c.name);
      pdaShipmentEditRows=[{...row}];
      await addTransaction();
      return {failed,conflict,saved:qa.calls};
    });
    assert.deepEqual(edits.failed,[check]);
    assert.deepEqual(edits.conflict,[check]);
    assert.deepEqual(edits.saved.map(c=>c.name),[check,'dbmt_erp_save_transactions_checked']);
    assert.equal(edits.saved[1].revision,'1');
    console.log('PASS: PDA shipment edits recheck inventory and reject stale box records');
  }finally{await page.close();}
}

async function main() {
  const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try {
    for (const form of ['outbound','bulk-outbound','transfer']) await verify(browser, form, 'dbmt_erp_save_transactions_checked');
    for (const form of ['raw-outbound','raw-bulk-outbound']) await verify(browser, form, 'dbmt_erp_create_outbound_batch_checked');
    await verify(browser, 'bulk-transfer', 'dbmt_erp_save_stock_transfer_batch');
    await verify(browser, 'production', 'dbmt_erp_save_production_checked');
    for(const form of ['outbound','bulk-outbound','transfer'])await verifyDepletedSelection(browser,form);
    await verifyPendingRead(browser);
    await verifyPdaShipmentEdit(browser);
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
