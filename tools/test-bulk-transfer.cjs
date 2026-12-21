/* Exercise the ERP form and persistence code. Network access is confined to fixtures. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const origin = 'https://transfer.test';
const korea = '물류창고';
const dongbu = '물류창고(동부축산)';
const receipt = (stockRowId, stockLocation, weight, boxCount, price) => ({
  id:stockRowId, stockRowId, stockLocation, type:'입고', date:'2026-11-19', lot:'TEST-LOT',
  product:'테스트 목전지', origin:'미국산', brand:'QA', packunit:'10KG', proddate:'2026-11-01',
  weight, boxCount, price, amount:weight*price, labelProductId:'fixture-product'
});
const receipts = [
  receipt('kr-first',korea,25,5,4000), receipt('kr-second',korea,42,7,5000),
  receipt('dongbu-separate',dongbu,14,2,4300), receipt('factory-separate','가공장',10,1,4600),
  {...receipt('earlier-receipt','가공장',110,11,4000),lot:'DATE-LOT',type:'생산입고',date:'2026-12-08',proddate:'2026-12-08'},
  {...receipt('same-production-day','가공장',230,23,4000),lot:'DATE-LOT',type:'생산입고',date:'2026-12-09',proddate:'2026-12-09'},
  {...receipt('following-receipt','가공장',190,19,4000),lot:'DATE-LOT',type:'생산입고',date:'2026-12-10',proddate:'2026-12-09'},
  {...receipt('small-receipt','가공장',0.01,1,4000),lot:'SMALL-LOT'},
  {...receipt('roundtrip','가공장',500,50,4000),date:'2026-12-06',lot:'ROUND-LOT'},
  {...receipt('legacy-inbound',korea,19,3,3800),stockRowId:'',lot:'TEST-LEGACY'},
  {...receipt('legacy-lowercase',korea,23,4,3800),stockRowId:'',lot:'TEST-LEGACY',packunit:'10kg'}
];

async function serveFixture(route){
  const url = new URL(route.request().url());
  if(url.origin !== origin) return route.abort();
  const name = url.pathname.slice(1) || 'index.html';
  if(name === 'm02-auth.js') return route.fulfill({contentType:'text/javascript',body:`
    window.canCreateTransfer = true;
    window.DBMTAuth = {
      isPersonal:()=>true, canOpenPage:()=>true, getSessionToken:()=>'test-session',
      can:(menu,action)=>action==='view'||window.canCreateTransfer,
      canAction:(menu,action)=>action==='view'||window.canCreateTransfer,
      auditIdentity:()=>({userId:'fixture-user',displayName:'QA'})
    };`});
  const filename = path.resolve(root, name);
  if(!filename.startsWith(root + path.sep) || !fs.existsSync(filename)) return route.fulfill({status:404,body:''});
  return route.fulfill({path:filename});
}

async function main(){
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page = await browser.newPage({viewport:{width:1440,height:960}});
    const errors = [];
    const dialogs = [];
    let cancelNextDialog = false;
    page.setDefaultTimeout(5000);
    page.on('pageerror',error=>errors.push(error.message));
    page.on('dialog',dialog=>{
      dialogs.push(dialog.message());
      if(!cancelNextDialog) return dialog.accept();
      cancelNextDialog=false;
      return dialog.dismiss();
    });
    await page.route('**/*',serveFixture);
    async function loadFixture(previous={}){
      await page.goto(origin);
      await page.evaluate(({seed,previous})=>{
        document.body.classList.remove('erp-auth-locked');
        document.getElementById('m02-login-modal').classList.add('hidden');
        document.querySelectorAll('.tab-panel').forEach(panel=>panel.classList.toggle('active',panel.id==='p-transactions'));
        userTransactions = structuredClone(seed);
        transactions = [...userTransactions];
        invalidateStockMap();
        localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
        window.fixture = {requests:previous.requests || [], committed:new Map(previous.committed || []), outcome:'success', snapshots:0};
        // Background catalog refresh is unrelated to moving the selected stock.
        window.DBMTProductCatalog = undefined;
        window.sbRpc = async (name,body)=>{
          if(name==='dbmt_erp_check_inventory_changes'){
            return {ok:true,revision:'1',unchanged:false,transactions:structuredClone(userTransactions),prod:[]};
          }
          if(name==='dbmt_erp_save_transactions_checked'){
            fixture.edits=structuredClone(body.p_rows);
            return {ok:true};
          }
          if(name==='dbmt_erp_get_transfer_lot_snapshot'){
            fixture.snapshots++;
            const liveRows=seed.filter(row=>row.id!==fixture.missing)
              .map(row=>row.id==='legacy-inbound'?{...row,weight:7,amount:7*row.price}:row);
            if(fixture.laterShipment)liveRows.push(fixture.laterShipment);
            const transactions=liveRows.concat(...fixture.committed.values()).filter(r=>body.p_lots.includes(r.lot));
            return {ok:true,transactions,legacyRevision:'lots:'+'a'.repeat(32)};
          }
          if(name !== 'dbmt_erp_save_stock_transfer_batch') throw new Error('Unexpected RPC: '+name);
          fixture.requests.push(structuredClone(body));
          if(fixture.outcome==='rejected') throw Object.assign(new Error('QA 출발지 재고 부족'),{status:400,code:'P0001'});
          const alreadySaved=fixture.committed.has(body.p_request_id);
          if(!alreadySaved) fixture.committed.set(body.p_request_id,body.p_rows.map(row=>({...row,transferBatchId:body.p_request_id})));
          if(fixture.outcome==='lost-response') throw new TypeError('Failed to fetch');
          const rows=fixture.committed.get(body.p_request_id);
          return {ok:true,transactions:rows.length,rows:structuredClone(rows),alreadySaved};
        };
        DBMTInventorySync.start({inventoryRevision:'1',transactions:userTransactions,prod:[]});
      },{seed:receipts,previous});
      await page.waitForFunction(()=>DBMTInventorySync.state()==='ready');
    }
    await loadFixture();

    const card=page.locator('#bulk-transfer-card');
    const transferMode=page.locator('[data-txn-mode="transfer"]');
    const row=i=>card.locator('#bulk-transfer-tbody tr').nth(i);
    const from=card.locator('#bulk-transfer-from'), to=card.locator('#bulk-transfer-to');
    const button=card.locator('#bulk-transfer-save-btn');
    const choices=page.locator('#tsp-result-body tr[data-tsp-index]');
    const calls=()=>page.evaluate(()=>fixture.requests);
    async function open(i,search='TEST-LOT'){
      await row(i).locator('.bulk-transfer-search').click();
      await page.locator('#tsp-search-all').fill(search);
      return page.evaluate(()=>txnStockPickerRows.map(s=>s.stockRowId));
    }
    async function choose(id,packunit='',arrivalDate){
      const i=await page.evaluate(({id,packunit,arrivalDate})=>txnStockPickerRows.findIndex(s=>s.stockRowId===id &&
        (!packunit || packunit===s.packunit) && (arrivalDate===undefined || (s.stockArrivalDate || '')===arrivalDate)),{id,packunit,arrivalDate});
      assert(i>=0,'missing picker choice '+id);
      await choices.nth(i).click();
      await page.locator('#tsp-confirm').click();
      await page.evaluate(()=>new Promise(requestAnimationFrame));
    }
    const kg=i=>row(i).locator('.bulk-transfer-weight');
    const boxes=i=>row(i).locator('.bulk-transfer-boxes');
    await transferMode.click();
    await page.evaluate(()=>{canCreateTransfer=false;DBMTBulkTransfer.sessionChanged()});
    assert(await transferMode.isHidden());
    assert(await card.isHidden());
    assert(await page.locator('#t-date').isVisible());
    await page.evaluate(()=>{canCreateTransfer=true;DBMTBulkTransfer.sessionChanged()});
    await transferMode.click();
    const moveDate=card.locator('#bulk-transfer-date');
    await moveDate.fill('2026-12-10');
    assert.deepEqual((await open(3,'DATE-LOT')).sort(),['earlier-receipt','following-receipt','same-production-day']);
    assert.match(await page.locator('#tsp-result-head').innerText(),/입고일 \/ 생산일/);
    await choose('following-receipt');
    assert(await boxes(3).evaluate(input=>input===document.activeElement),'Mouse selection focuses boxes on the selected row');
    assert.equal(await boxes(3).inputValue(),'19');
    await page.keyboard.type('17');
    assert.equal(await boxes(3).inputValue(),'17','Typing replaces the prefilled box count');
    assert.equal(await kg(3).inputValue(),'190.00');
    await page.keyboard.press('Tab');
    assert(await kg(3).evaluate(input=>input===document.activeElement),'Tab advances to weight');
    assert.match(await row(3).locator('.bulk-transfer-stock-meta').innerText(),/입고일 2026-12-10.*생산일 2026-12-09/);
    await kg(3).fill('170');
    await row(3).locator('.bulk-transfer-note').fill('보존할 초안');
    await moveDate.fill('2026-12-09');
    assert.match(await row(3).locator('.bulk-transfer-balance').innerText(),/^0\.00 KG.*현재 190\.00 KG/s);
    assert.match(await card.locator('#bulk-transfer-status').innerText(),/4번째 행.*입고일 2026-12-10.*2026-12-09 이동일 재고는 0\.00 KG/);
    await boxes(3).fill('');
    await button.click();
    assert.equal((await calls()).length,0,'A receipt after the move date is not an available source even with no boxes');
    assert.equal(await kg(3).inputValue(),'170');assert.equal(await boxes(3).inputValue(),'');
    assert.equal(await row(3).locator('.bulk-transfer-note').inputValue(),'보존할 초안');
    assert.deepEqual((await open(3,'DATE-LOT')).sort(),['earlier-receipt','same-production-day']);
    await page.evaluate(()=>closeTxnStockPicker(false));
    assert.equal(await row(3).locator('.bulk-transfer-stock').getAttribute('data-stock-key'),'row|following-receipt|가공장');
    await moveDate.fill('2026-12-10');
    assert.equal(await card.locator('#bulk-transfer-status').textContent(),'');
    assert.equal(await kg(3).inputValue(),'170');
    await card.locator('#bulk-transfer-clear').click();
    await moveDate.fill('2026-12-09');
    await open(0,'DATE-LOT');await choose('same-production-day');
    assert.equal(Number(await kg(0).inputValue()),230);
    await kg(0).fill('170');await boxes(0).fill('17');
    cancelNextDialog=true;
    await button.click();
    assert.equal(cancelNextDialog,false,'170 kg from the separately selected 12/9 source reaches save confirmation');
    await card.locator('#bulk-transfer-clear').click();
    assert.deepEqual(await open(0,'SMALL-LOT'),['small-receipt']);
    await page.locator('#tsp-search-all').press('Enter');
    await page.evaluate(()=>new Promise(requestAnimationFrame));
    assert(await boxes(0).evaluate(input=>input===document.activeElement),'Enter focuses boxes on the selected row');
    assert.equal(await kg(0).inputValue(),'0.01');
    await card.locator('#bulk-transfer-clear').click();
    const today=await page.evaluate(()=>{
      EXCEL_STOCK.push({product:'개시 잔고',lot:'OPEN-LOT',stockLocation:'가공장',stock:2,boxCount:1});
      invalidateStockMap();return localDateString();
    });
    await moveDate.fill('2000-01-01');
    assert.match(await card.locator('#bulk-transfer-status').innerText(),/기초재고의 기준일/);
    await moveDate.fill(today);
    assert.deepEqual(await open(0,'OPEN-LOT'),['']);
    await page.evaluate(()=>{closeTxnStockPicker(false);EXCEL_STOCK.length=0;invalidateStockMap();});
    await from.selectOption({label:'물류창고(한국푸드)'});
    await to.selectOption({label:dongbu});
    await card.locator('#bulk-transfer-date').fill('2026-12-01');
    assert.deepEqual((await open(0)).sort(),['kr-first','kr-second']);
    await choose('kr-first');
    assert.equal(Number(await kg(0).inputValue()),25);
    assert.equal(Number(await boxes(0).inputValue()),5);
    // A different original receipt of the very same product and LOT is still selectable.
    if(await card.locator('#bulk-transfer-tbody tr').count()<2) await card.locator('#bulk-transfer-add').click();
    assert.deepEqual(await open(1),['kr-second']);
    await choose('kr-second');
    await kg(0).fill('13.50');await boxes(0).fill('2');
    await row(0).locator('.bulk-transfer-note').fill('센터 이동');
    await kg(1).fill('50');
    cancelNextDialog=true;
    await button.click();
    assert.equal(cancelNextDialog,false,'Weight overdraw reaches the normal save confirmation');
    assert.match(dialogs.at(-1),/1건.*마이너스/);
    assert.equal((await calls()).length,0,'Cancel keeps all rows unsaved');
    assert.equal(await kg(0).inputValue(),'13.50');
    await boxes(1).fill('8');
    await button.click();
    assert.equal((await calls()).length,0,'box overdraw must block the whole batch');
    assert.match(await card.locator('#bulk-transfer-status').textContent(),/2번째 행.*박스/);
    await kg(1).fill('8.75');await boxes(1).fill('1');
    assert.match(await card.locator('#bulk-transfer-total').textContent(),/2건.*22\.25 KG.*3박스/);
    cancelNextDialog=true;
    await from.selectOption({label:dongbu});
    assert.equal(await from.inputValue(),korea,'canceling a route change keeps the original stock selection');
    assert.equal(await kg(0).inputValue(),'13.50');
    await page.evaluate(()=>window.canCreateTransfer=false);
    await page.evaluate(()=>saveBulkTransfer());
    assert.equal((await calls()).length,0,'missing create permission');
    await page.evaluate(()=>{window.canCreateTransfer=true;fixture.outcome='rejected';});
    await button.click();
    assert.equal((await calls()).length,1);
    assert.match(await card.locator('#bulk-transfer-status').textContent(),/재고 부족/);
    assert.equal(await kg(0).inputValue(),'13.50');
    assert.equal(await row(0).locator('.bulk-transfer-note').inputValue(),'센터 이동');
    assert.equal(await page.evaluate(()=>userTransactions.filter(t=>t.type==='재고이동').length),0);

    await page.evaluate(()=>fixture.outcome='lost-response');
    await button.click();
    assert.equal(await kg(1).inputValue(),'8.75','lost reply keeps entered quantities');
    assert(await kg(1).isDisabled(),'unconfirmed submission is read-only pending confirmation');
    assert.match(await button.textContent(),/저장 확인/);
    assert.equal(await page.evaluate(()=>userTransactions.filter(t=>t.type==='재고이동').length),0);
    const state=await page.evaluate(()=>({requests:fixture.requests,committed:[...fixture.committed]}));
    await loadFixture(state);
    await transferMode.click();
    assert.match(await button.textContent(),/저장 확인/,'a page reload recovers the pending request');
    await button.click();
    await page.waitForFunction(()=>userTransactions.filter(t=>t.type==='재고이동').length===2);
    const [lost,retry]=(await calls()).slice(-2);
    assert.deepEqual(retry,lost,'repeat submission uses the same request and movement IDs');
    assert.equal(await page.evaluate(()=>fixture.committed.size),1);
    const moves=await page.evaluate(()=>userTransactions.filter(t=>t.type==='재고이동'));
    assert(moves.every(t=>t.transferBatchId===retry.p_request_id),'adopt canonical server rows');
    assert.deepEqual(moves.map(t=>[t.stockRowId,t.weight,t.boxCount,t.stockUnitPrice,t.fromLocation,t.toLocation]).sort(),[
      ['kr-first',13.5,2,4000,korea,dongbu],['kr-second',8.75,1,5000,korea,dongbu]
    ]);
    assert.equal(moves.find(t=>t.stockRowId==='kr-first').note,'센터 이동');
    assert.equal(await kg(0).inputValue(),'','clear saved rows after confirmation');
    assert.match(await card.locator('#bulk-transfer-status').textContent(),/2건을 저장/);
    const balances=await page.evaluate(()=>Object.values(getStockMap()).map(s=>[s.stockRowId,s.stockLocation,s.stock,s.stockBoxes]));
    for(const expected of [['kr-first',korea,11.5,3],['kr-first',dongbu,13.5,2],['kr-second',korea,33.25,6],['kr-second',dongbu,8.75,1],['factory-separate','가공장',10,1]]){
      assert.deepEqual(balances.find(s=>s[0]===expected[0]&&s[1]===expected[1]),expected);
    }
    assert.deepEqual(await open(0,'TEST-LEGACY'),['','']);
    assert.deepEqual(await page.evaluate(()=>txnStockPickerRows.map(s=>s.packunit).sort()),['10KG','10kg']);
    await choose('','10KG');
    const savedRequests=(await calls()).length;
    await kg(0).fill('10');await boxes(0).fill('1');
    await page.evaluate(()=>fixture.missing='legacy-inbound');
    await button.click();
    assert.equal(await page.evaluate(()=>fixture.snapshots),1,'legacy receipt must be rechecked against server stock');
    assert.equal((await calls()).length,savedRequests,'A deleted legacy receipt cannot authorize a move');
    assert.equal(await kg(0).inputValue(),'10');
    await page.evaluate(()=>delete fixture.missing);
    await button.click();
    await page.waitForFunction(()=>userTransactions.filter(t=>t.type==='재고이동').length===3);
    const legacyBody=(await calls()).at(-1);
    assert.equal(legacyBody.p_rows[0].stockRowId,'');
    assert.equal(legacyBody.p_rows[0].weight,10);
    assert.equal(legacyBody.p_rows[0].amount,38000);
    assert.equal(legacyBody.p_legacy_revision,'lots:'+'a'.repeat(32));
    const legacyBalances=()=>page.evaluate(()=>Object.values(getStockMap())
      .filter(s=>s.lot==='TEST-LEGACY').map(s=>[s.stockLocation,s.packunit,s.stock,s.stockBoxes]).sort());
    assert.deepEqual(await legacyBalances(),[[korea,'10KG',-3,2],[korea,'10kg',23,4],[dongbu,'10KG',10,1]].sort(),
      'Debit the latest 7 kg source by all 10 kg without using the other receipt');
    const [original]=legacyBody.p_rows;
    await page.evaluate(id=>loadTxnToForm(id),original.id);
    assert.equal(await page.locator('#t-stock-key').inputValue(),original.transferSourceLedgerKey);
    const editOptions=await page.evaluate(()=>getTxnStockSearchOptions().filter(s=>s.lot==='TEST-LEGACY')
      .map(s=>[s.packunit,s.stock,s.stockBoxes,s.key]).sort());
    assert.deepEqual(editOptions.map(values=>values.slice(0,3)),[['10KG',7,3],['10kg',23,4]]);
    await page.locator('#t-stock-search-wrap button').click();
    await page.locator('#tsp-search-all').fill('TEST-LEGACY');
    await choose('','10kg');
    await page.locator('#t-weight').fill('3');
    await page.locator('#t-box-count').fill('1');
    await page.locator('#t-add-btn').click();
    await page.waitForFunction(()=>fixture.edits?.length===1);
    const [edited]=await page.evaluate(()=>fixture.edits);
    assert.equal(edited.id,original.id);
    assert.equal(edited.transferSourceLedgerKey,editOptions[1][3]);
    assert.equal(edited.sourceStockKey,original.sourceStockKey,'normalized key remains compatible');
    assert.equal(edited.transferBatchId,legacyBody.p_request_id);
    assert.equal(edited.packunit,'10kg');
    assert.equal(edited.weight,3);
    assert.deepEqual(await legacyBalances(),[[korea,'10KG',7,3],[korea,'10kg',20,3],[dongbu,'10kg',3,1]].sort());
    // Separate receipts with the same original source may both be returned.
    await loadFixture();await transferMode.click();
    await from.selectOption('가공장');await to.selectOption(korea);
    await moveDate.fill('2026-12-08');await open(0,'ROUND-LOT');await choose('roundtrip');
    await kg(0).fill('200');await boxes(0).fill('20');await button.click();
    await page.waitForFunction(()=>fixture.committed.size===1);
    await from.selectOption(korea);await to.selectOption('가공장');await moveDate.fill('2026-12-10');
    await open(0,'ROUND-LOT');await choose('roundtrip','','2026-12-08');
    assert.match(await row(0).locator('.bulk-transfer-stock-meta').innerText(),/입고일 2026-12-08/);
    await button.click();await page.waitForFunction(()=>fixture.committed.size===2);
    await from.selectOption('가공장');await to.selectOption(korea);await moveDate.fill('2026-12-11');
    assert.equal((await open(0,'ROUND-LOT')).length,2);await choose('roundtrip','','2026-12-10');
    assert.equal(Number(await kg(0).inputValue()),200);await kg(0).fill('40');await boxes(0).fill('4');
    await open(1,'ROUND-LOT');await choose('roundtrip','','');
    assert.equal(Number(await kg(1).inputValue()),300);await kg(1).fill('60');await boxes(1).fill('6');
    await button.click();await page.waitForFunction(()=>fixture.committed.size===3);
    const arrivalRows=(await calls()).at(-1).p_rows;
    assert.deepEqual(arrivalRows.map(t=>[t.stockRowId,t.stockArrivalDate,t.weight]),[['roundtrip','2026-12-10',40],['roundtrip','',60]]);
    const remaining=await page.evaluate(()=>Object.values(getStockMap()).filter(s=>s.stockRowId==='roundtrip' && s.stockLocation==='가공장' && s.stock>0)
      .map(s=>[s.stockArrivalDate||'',s.stock,s.stockBoxes]).sort());
    assert.deepEqual(remaining,[['',240,24],['2026-12-10',160,16]]);
    await open(0,'ROUND-LOT');await choose('roundtrip','','2026-12-10');
    await kg(0).fill('160.01');await button.click();
    await page.waitForFunction(()=>fixture.committed.size===4);
    const afterOverdraw=await page.evaluate(()=>Object.values(getStockMap()).filter(s=>s.stockRowId==='roundtrip')
      .map(s=>[s.stockLocation,s.stockArrivalDate||'',Number(s.stock.toFixed(2)),s.stockBoxes]));
    assert.deepEqual(afterOverdraw.find(s=>s[0]==='가공장'&&s[1]===''),['가공장','',240,24]);
    assert.deepEqual(afterOverdraw.find(s=>s[0]==='가공장'&&s[1]==='2026-12-10'),['가공장','2026-12-10',-0.01,0]);
    assert.deepEqual(afterOverdraw.find(s=>s[0]===korea&&s[1]==='2026-12-11'),[korea,'2026-12-11',260.01,26]);
    // The latest known boxes still constrain a backdated move. Kilograms do not.
    await loadFixture();await transferMode.click();
    await from.selectOption(korea);await to.selectOption('가공장');await moveDate.fill('2026-12-01');
    await open(0);await choose('kr-first');await kg(0).fill('26.75');
    await page.evaluate(()=>{
      const source=userTransactions.find(t=>t.id==='kr-first');
      fixture.laterShipment={...source,id:'later',date:'2026-12-02',type:'출고',weight:5,boxCount:1,stockUnitPrice:source.price};
    });
    await button.click();
    assert.equal((await calls()).length,0);
    assert.match(await card.locator('#bulk-transfer-status').textContent(),/2026-12-02.*박스/);
    await boxes(0).fill('4');await button.click();
    await page.waitForFunction(()=>fixture.committed.size===1);
    assert.equal((await calls())[0].p_rows[0].amount,107000);
    const balancesOn=date=>page.evaluate(d=>Object.values(getStockMap(d)).filter(s=>s.stockRowId==='kr-first')
      .map(s=>[s.stockLocation,s.stock,s.stockBoxes]).sort(),date);
    assert.deepEqual(await balancesOn('2026-12-01'),[[korea,-1.75,1],['가공장',26.75,4]].sort());
    assert.deepEqual(await balancesOn('2026-12-02'),[[korea,-6.75,0],['가공장',26.75,4]].sort());
    // A refresh can leave the selected, still-identifiable receipt at zero.
    await loadFixture();await transferMode.click();
    await from.selectOption(korea);await to.selectOption('가공장');await moveDate.fill('2026-12-01');
    await open(0);await choose('kr-first');await kg(0).fill('0.01');await boxes(0).fill('0');
    await page.evaluate(()=>{
      const source=userTransactions.find(t=>t.id==='kr-first');
      fixture.laterShipment={...source,id:'depleted',date:'2026-11-30',type:'출고',stockUnitPrice:source.price};
      userTransactions.push(fixture.laterShipment);
      transactions=[...userTransactions];
      invalidateStockMap();
      DBMTBulkTransfer.refreshBalances();
    });
    assert.match(await row(0).locator('.bulk-transfer-balance').innerText(),/^0\.00 KG/);
    await button.click();
    await page.waitForFunction(()=>fixture.committed.size===1);
    assert.deepEqual(await balancesOn('2026-12-01'),[[korea,-0.01,0],['가공장',0.01,0]].sort());
    assert.deepEqual(errors,[]);
    console.log('PASS: warehouse and exact receipt overdraw, arrival dates, legacy sources, box floors, permissions, reload/retry, balances and edits.');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
