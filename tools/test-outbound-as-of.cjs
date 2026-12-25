/* Exercise ERP shipment, transfer and usage forms against local code and synthetic transactions. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const origin = 'https://outbound.test';
const previous = '2026-12-07', asOf = '2026-12-08', later = '2026-12-12', today = '2026-12-14';
const receipt = (stockRowId,date,weight,boxCount) => ({
  id:stockRowId, stockRowId, stockLocation:'가공장', type:'입고', date, lot:stockRowId,
  product:'테스트 목전지', origin:'미국산', brand:'QA', packunit:'10KG', proddate:'2026-12-01',
  weight, boxCount, price:4000, amount:weight*4000, labelProductId:'fixture-product'
});
const shipment = (source,id,date,weight,boxCount) => ({
  ...source, id, type:'출고', date, weight, boxCount, price:7000, amount:weight*7000,
  stockUnitPrice:source.price, stockProddate:source.proddate, trader:'가상 거래처',
  sourceStockKey:'row|'+source.stockRowId+'|가공장'
});
const produced = {...receipt('product',previous,100,10),type:'생산입고',proddate:previous};
const manual = receipt('manual',asOf,40,4);
const raw = (id,weight,boxes)=>({...receipt(id,previous,weight,boxes),lot:'PDA-LOT'});
const first = raw('raw-1',30,3), second = raw('raw-2',20,2);
const seed = [
  produced, shipment(produced,'edit-out',asOf,10,1), shipment(produced,'later-out',later,30,3),
  manual, shipment(manual,'manual-out',later,40,4),
  receipt('recent',later,20,2), receipt('future','2026-12-15',70,7),
  ...[first,second].map(s=>({...s,_pdaRawRequestId:'receive-1',_pdaAction:'receive'})),
  shipment(first,'raw-out-1',later,25,2), shipment(second,'raw-out-2',later,15,1)
];

async function serveFixture(route){
  const url = new URL(route.request().url());
  if(url.origin !== origin) return route.abort();
  const name = url.pathname.slice(1) || 'index.html';
  if(name === 'm02-auth.js') return route.fulfill({contentType:'text/javascript',body:
    "window.DBMTAuth={isPersonal:()=>true,canOpenPage:()=>true,getSessionToken:()=>'test-session',"+
    "can:()=>true,canAction:()=>true,auditIdentity:()=>({userId:'fixture-user',displayName:'QA'})};"});
  const filename = path.resolve(root,name);
  if(!filename.startsWith(root + path.sep) || !fs.existsSync(filename)) return route.fulfill({status:404,body:''});
  return route.fulfill({path:filename});
}

async function checkManualPdaBoxes({page,load,picker,single,bulk}){
  const regular=Array.from({length:17},(_,i)=>({kind:'regular',barcode:'QA-REG-'+String(i+1).padStart(2,'0'),revision:i+2,weight:10}));
  const split=[1,2].map(i=>({kind:'split',barcode:'QA-SPLIT-'+i,revision:i,weight:5}));
  const mixed=[...regular,...split];
  const labels=boxes=>boxes.map(({barcode,revision})=>({barcode,revision})).sort((a,b)=>a.barcode.localeCompare(b.barcode));
  const popup=page.locator('#manual-split-outbound-dialog');
  const submit=popup.locator('[data-split-outbound-submit]');
  const toggle=popup.locator('[data-split-outbound-toggle]');
  const status=popup.locator('[data-split-outbound-status]');
  const regularChecks=popup.locator('[data-package-kind="regular"] input[type=checkbox]');
  const splitChecks=popup.locator('[data-package-kind="split"] input[type=checkbox]');
  const stock={...produced,weight:280,amount:280*produced.price,boxCount:29};
  async function open(form,packages,weight,count){
    await load(form,[stock]);
    await picker(form,stock.lot);
    await form.trader.fill('가상 거래처');
    await form.weight.fill(String(weight));
    await form.boxes.fill(String(count));
    await form.price.fill('6700');
    await page.evaluate(packages=>{window.reviewStock={packages,quantity:280,
      heldWeight:packages.reduce((sum,p)=>sum+p.weight,0)};},packages);
    await page.locator(form===single?'#t-add-btn':'#bulk-out-save-btn').click();
    await popup.waitFor();
  }
  async function save(expected,weight,boxCount){
    assert.ok(await submit.isEnabled(),await status.innerText());
    await submit.click();
    await page.waitForFunction(()=>calls.length===1);
    const [[row]]=await page.evaluate(()=>calls);
    assert.deepEqual([row.weight,row.boxCount,row.amount],[weight,boxCount,weight*6700]);
    if(expected.length) assert.deepEqual(row._manualSplitLabels.sort((a,b)=>a.barcode.localeCompare(b.barcode)),labels(expected));
    else assert.equal(row._manualSplitLabels,undefined);
  }

  // The registered cartons total 180 kg. Another 100 kg has no barcode.
  for(const form of [single,bulk]){
    await open(form,mixed,180,19);
    assert.equal(await regularChecks.count(),17);
    assert.equal(await splitChecks.count(),2);
    assert.equal(await popup.locator('input:checked').count(),0);
    await splitChecks.first().check();
    await splitChecks.last().check();
    assert.ok(await submit.isDisabled(),'Two 5 kg split labels cannot cover 180 kg with only 100 kg unregistered');
    assert.match(await status.innerText(),/100\.00kg.*70\.00kg/);
    if(form===single){
      await page.setViewportSize({width:390,height:680});
      assert.ok(await popup.evaluate(el=>el.scrollWidth<=el.clientWidth),'The popup must fit a narrow screen');
      const bounds=await submit.boundingBox();
      assert.ok(bounds.y>=0 && bounds.y+bounds.height<=680,'The save button must stay on screen');
      await page.setViewportSize({width:1440,height:960});
    }
    await toggle.click();
    assert.equal(await popup.locator('input:checked').count(),19);
    assert.match(await popup.locator('[data-split-outbound-summary]').innerText(),/19박스.*180\.00kg/);
    await toggle.click();
    assert.equal(await popup.locator('input:checked').count(),0);
    await toggle.click();
    await save(mixed,180,19);
  }

  await open(single,regular,10,1);
  await regularChecks.nth(4).check();
  await regularChecks.nth(7).check();
  assert.ok(await submit.isDisabled(),'Do not ship boxes exceeding the requested weight or count');
  await popup.locator('[data-split-outbound-cancel]').click();
  assert.deepEqual(await page.evaluate(()=>calls),[]);
  assert.equal(await single.weight.inputValue(),'10');
  await page.locator('#t-add-btn').click();
  await popup.waitFor();
  assert.equal(await popup.locator('input:checked').count(),0,'Discard cancelled selections');
  await regularChecks.nth(4).check();
  await save([regular[4]],10,1);

  await open(single,mixed,100,10);
  assert.equal(await popup.locator('input:checked').count(),0);
  await save([],100,10);

  // Older servers only supply split labels and omit the kind field.
  await open(bulk,split.map(({kind,...pkg})=>pkg),15,2);
  await splitChecks.first().check();
  await save([split[0]],15,2);

  // If two outbound lines share a source, neither individual selection nor Select All may reuse a barcode.
  await page.evaluate(packages=>{
    const rows=['가상 거래처 A','가상 거래처 B'].map(trader=>({type:'출고',product:'가상 제품',stockRowId:'shared',
      stockLocation:'가공장',weight:10,boxCount:1,trader}));
    window.reviewResult=DBMTManualSplitOutbound.prepare(rows,async sources=>sources.map(source=>({
      ...source,quantity:20,heldWeight:20,packages
    }))).then(ok=>({ok,rows}));
  },regular.slice(0,2));
  await popup.waitFor();
  const lines=popup.locator('fieldset');
  await lines.first().locator('input[type=checkbox]').first().check();
  assert.ok(await lines.last().locator('input[type=checkbox]').first().isDisabled());
  await toggle.last().click();
  assert.equal(await popup.locator('input:checked').count(),2);
  await submit.click();
  const result=await page.evaluate(()=>reviewResult);
  assert.ok(result.ok);
  assert.deepEqual(result.rows.map(r=>r._manualSplitLabels),regular.slice(0,2).map(r=>labels([r])));
  console.log('PASS: single/bulk 19 PDA boxes (180 kg), regular and legacy split labels, cancellation and duplicate protection');
}

async function main(){
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page = await browser.newPage({viewport:{width:1440,height:960},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    await page.clock.setFixedTime(new Date(today+'T03:00:00Z'));
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror',error=>errors.push(error.message));
    page.on('dialog',dialog=>dialog.accept());
    await page.route('**/*',serveFixture);
    const row = page.locator('#bulk-outbound-tbody tr').first();
    const single = {
      date:page.locator('#t-date'), search:page.locator('#t-stock-search-wrap button'),
      key:page.locator('#t-stock-key'), trader:page.locator('#t-trader'), weight:page.locator('#t-weight'),
      boxes:page.locator('#t-box-count'), price:page.locator('#t-price'), save:()=>page.evaluate(()=>addTransaction())
    };
    const bulk = {
      date:page.locator('#bulk-out-date'), search:row.locator('.bulk-out-stock-search button'),
      key:row.locator('.bulk-out-key'), trader:row.locator('.bulk-out-trader'), weight:row.locator('.bulk-out-weight'),
      boxes:row.locator('.bulk-out-box-count'), price:row.locator('.bulk-out-price-input'), save:()=>page.evaluate(()=>saveBulkOutbound())
    };

    const show=form=>page.locator(form===bulk?'[data-txn-mode="outbound"]':'[data-txn-mode="single"]').click();
    async function load(form=single,transactions=seed){
      await page.goto(origin);
      await page.evaluate(seed=>{
        document.body.classList.remove('erp-auth-locked');
        document.getElementById('m02-login-modal').classList.add('hidden');
        document.querySelectorAll('.tab-panel').forEach(panel=>panel.classList.toggle('active',panel.id==='p-transactions'));
        userTransactions = structuredClone(seed);
        transactions = [...userTransactions];
        invalidateStockMap();
        localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
        window.DBMTProductCatalog = undefined;
        window.calls = [];
        window.sbRpc = async (name,body)=>{
          if(name==='dbmt_erp_check_inventory_changes')return {ok:true,revision:'1',unchanged:true};
          if(name==='dbmt_erp_save_transactions_checked' || name==='dbmt_erp_create_outbound_batch_checked'){
            if(body.p_revision!=='1')throw new Error('Missing inventory revision');
            calls.push(structuredClone(body.p_rows));
            return {ok:true,transactions:body.p_rows.length,rows:structuredClone(body.p_rows)};
          }
          if(name==='dbmt_erp_get_manual_split_stock') return {ok:true,
            rows:window.reviewStock?body.p_sources.map(s=>({...s,...window.reviewStock})):[]};
          if(name==='dbmt_erp_get_bulk_outbound_raw_stock'){
            // The undated RPC sees the two later withdrawals, leaving only 5 kg per source.
            return {ok:true,rows:body.p_sources.map(s=>({...s,isPdaRaw:s.stockRowId.startsWith('raw-'),bookWeight:5,bookBoxes:1}))};
          }
          throw new Error('Unexpected RPC '+name);
        };
        DBMTInventorySync.start({inventoryRevision:'1',transactions:seed,prod:[]});
      },transactions);
      await page.waitForFunction(()=>DBMTInventorySync.state()==='ready');
      await page.locator('#t-type').selectOption('출고');
      await single.date.fill(today);
      await show(bulk);
      await bulk.date.fill(today);
      await show(form);
    }

    async function picker(form,selectLot){
      await form.search.click();
      assert.ok((await page.locator('#txn-stock-picker-title').textContent()).includes(await form.date.inputValue()));
      assert.equal(await page.locator('#tsp-result-head th').nth(7).textContent(),'출고일 재고');
      await page.locator('#tsp-search-all').fill('');
      const rows = await page.evaluate(()=>txnStockPickerRows.map(s=>[s.lot,s.stock,s.stockBoxes]));
      if(selectLot){
        const index = rows.findIndex(([lot])=>lot===selectLot);
        assert(index>=0,'Missing '+selectLot+' from '+JSON.stringify(rows));
        await page.locator('#tsp-result-body tr[data-tsp-index]').nth(index).click();
        await page.locator('#tsp-confirm').click();
        await page.evaluate(()=>new Promise(requestAnimationFrame));
      }else await page.evaluate(()=>closeTxnStockPicker(false));
      return rows.sort(([a],[b])=>a.localeCompare(b));
    }
    const inputs = async form=>[Number(await form.weight.inputValue()),Number(await form.boxes.inputValue())];
    const balances = () => page.evaluate(date=>Object.fromEntries(
      Object.values(getStockMap(date)).map(s=>[s.stockRowId,[s.stock,s.stockBoxes]])
    ),asOf);
    async function saveWeight(form,weight){
      await form.trader.fill('가상 거래처');
      await form.weight.fill(String(weight));
      await form.boxes.fill('');
      await form.price.fill('7000');
      await form.save();
      return page.evaluate(()=>calls);
    }
    await checkManualPdaBoxes({page,load,picker,single,bulk});
    const history = [['manual',40,4],['PDA-LOT',50,5],['product',90,9]];
    const current = [['PDA-LOT',10,2],['product',60,6],['recent',20,2]];
    for(const form of [single,bulk]){
      // Saving must also recheck the date, even without the UI change event.
      await load(form);
      await picker(form,'recent');
      await form.date.evaluate((el,date)=>{el.value=date;},asOf);
      assert.deepEqual(await saveWeight(form,10),[]);

      await load(form);
      const other = form===single ? bulk : single;
      await form.date.fill(asOf);
      assert.deepEqual(await picker(form,'PDA-LOT'),history);
      assert.deepEqual(await inputs(form),[50,5]);
      await show(other);
      assert.deepEqual(await picker(other),current);
      await show(form);
      await form.trader.fill('가상 거래처');
      await form.date.fill('2026-12-06');
      assert.equal(await form.key.inputValue(),'');
      assert.equal(await form.weight.inputValue(),'');
      assert.equal(await form.boxes.inputValue(),'');
      assert.equal(await form.trader.inputValue(),'가상 거래처');
      assert.deepEqual(await picker(form),[]);
      assert.deepEqual(await saveWeight(form,10),[]);
      await form.weight.fill('');
      await form.date.fill(asOf);
      await picker(form,'product');
      assert.deepEqual(await inputs(form),[90,9]);
      const saved = await saveWeight(form,10);
      assert.equal(saved.length,1);
      assert.equal(saved[0][0].date,asOf);
      assert.equal(saved[0][0].weight,10);
      assert.deepEqual((await balances()).product,[80,9]);

      await load(form);
      await form.date.fill(asOf);
      await picker(form,'product');
      const [over]=await saveWeight(form,92);
      assert.equal(over[0].weight,92);
      assert.equal(over[0].amount,644000);
      assert.deepEqual((await balances()).product,[-2,9]);

      // The historical PDA allocation must use the same dated stock as the picker.
      await load(form);
      await form.date.fill(asOf);
      await picker(form,'PDA-LOT');
      const [rawRows] = await saveWeight(form,40);
      assert.deepEqual(rawRows.map(s=>[s.date,s.stockRowId,s.weight]),[[asOf,'raw-1',30],[asOf,'raw-2',10]]);
      const remaining = await balances();
      assert.deepEqual(remaining['raw-1'],[0,3]);
      assert.deepEqual(remaining['raw-2'],[10,2]);
    }
    await load();
    await page.evaluate(()=>loadTxnToForm('edit-out'));
    assert.equal(await single.date.inputValue(),asOf);
    const editedBalance = async ()=> (await picker(single)).find(([lot])=>lot==='product');
    assert.deepEqual(await editedBalance(),['product',100,10]);
    await single.date.fill(previous);
    assert.deepEqual(await editedBalance(),['product',100,10]);
    await single.date.fill('2026-12-06');
    assert.equal(await editedBalance(),undefined);
    await load();
    await page.evaluate(()=>loadTxnToForm('edit-out'));
    await saveWeight(single,5);
    assert.deepEqual((await balances()).product,[95,10]);

    // A grouped PDA receipt can leave a legacy selection key alongside the exact row ID.
    const receipts = seed.filter(s=>s._pdaAction==='receive');
    const source = 'row|raw-1|가공장', sibling = 'row|raw-2|가공장';
    const move = {type:'재고이동',fromLocation:'가공장',toLocation:'물류창고',price:3900,trader:''};
    const edited = {...shipment(first,'edit-raw',asOf,25,2),stockUnitPrice:3900};
    const usage = {...edited,type:'사용',price:3900,trader:''};
    for(const transaction of [edited,{...edited,...move},usage]){
      const transfer = transaction.type==='재고이동';
      for(const key of ['wo-receipt:stale','',sibling,source]){
        const original = {...transaction,sourceStockKey:key};
        if(original.type==='출고' && key==='wo-receipt:stale')original._erpRawOutbound=true;
        if(transfer && key===sibling)Object.assign(original,{transferBatchId:'batch',transferSourceLedgerKey:sibling});
        if(key==='')Object.assign(original,{weight:30,boxCount:3});
        await load(single,[...receipts,original]);
        await page.evaluate(()=>loadTxnToForm('edit-raw'));
        assert.equal(await single.key.inputValue(),source,original.type+' / '+key);
        if(original.type==='사용' && key===''){
          // Full depletion restores the original receipt once, including its box limit.
          for(const [kg,boxes] of [[31,3],[30,4]]){
            await single.weight.fill(String(kg));
            await single.boxes.fill(String(boxes));
            await single.save();
            assert.deepEqual(await page.evaluate(()=>calls),[]);
          }
        }
        const weight = key===sibling ? 5 : key==='' && original.type!=='사용' ? 32 : 26;
        await single.weight.fill(String(weight));
        await single.boxes.fill('1');
        await single.save();
        const {calls,ledger} = await page.evaluate(()=>({calls,ledger:getStockMap()}));
        assert.deepEqual(calls.map(rows=>rows.map(r=>[r.id,r.stockRowId,r.sourceStockKey,r.stockUnitPrice,r.price,r.weight])),
          [[['edit-raw','raw-1',source,4000,original.type==='출고'?7000:4000,weight]]]);
        assert.deepEqual([ledger[source].stock,ledger[source].stockBoxes],[30-weight,2]);
        assert.deepEqual([ledger[sibling].stock,ledger[sibling].stockBoxes],[20,2]);
        if(transfer){
          if(original.transferBatchId)assert.equal(calls[0][0].transferSourceLedgerKey,source);
          const dest = ledger['row|raw-1|물류창고|arrival|'+asOf];
          assert.deepEqual([dest.stock,dest.stockBoxes],[weight,1]);
        }
      }
      // If the original was removed, the other member of the bundle is not a substitute.
      const original = {...transaction,sourceStockKey:sibling};
      await load(single,[receipts[1],original]);
      await page.evaluate(()=>loadTxnToForm('edit-raw'));
      await single.weight.fill('5');
      await single.save();
      assert.deepEqual(await page.evaluate(()=>calls),[]);

      // A deliberate change after opening the form must still win.
      await load(single,[...receipts,original]);
      await page.evaluate(key=>{loadTxnToForm('edit-raw');selectTxnStock(key);},sibling);
      await single.weight.fill('5');
      await single.boxes.fill('1');
      await single.save();
      assert.equal(await page.evaluate(()=>calls[0][0].stockRowId),'raw-2');

      // Older records sometimes encode the branch arrival only in the selection key.
      const arrival = day=>'row|raw-1|물류창고|arrival|'+day;
      const transfers = [asOf,later].map(day=>({...shipment(first,'move-'+day,day,10,1),...move}));
      const fromWarehouse = {...transaction,...(transfer?{fromLocation:'물류창고',toLocation:'가공장'}:{}),
        stockLocation:'물류창고',date:today,weight:5,boxCount:1,sourceStockKey:arrival(later)};
      await load(single,[...receipts,...transfers,fromWarehouse]);
      await page.evaluate(()=>loadTxnToForm('edit-raw'));
      assert.equal(await single.key.inputValue(),arrival(later));
      await single.weight.fill('7');
      await single.save();
      const ledger = await page.evaluate(()=>getStockMap());
      assert.deepEqual([ledger[arrival(asOf)].stock,ledger[arrival(later)].stock],[10,3]);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS: as-of shipments, PDA bundles, exact shipment, transfer and usage edits, usage limits, negative stock, reselection and branch arrivals');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
