/* Fictional transactions only. Actual ledger, picker DOM and selection handlers. */
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const ledger=fs.readFileSync(path.join(root,'stock-ledger.js'),'utf8');
const stockGroups=fs.readFileSync(path.join(root,'work-order-stock-groups.js'),'utf8');
const source=name=>{const match=html.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`));assert(match,name);return match[0]};
const base={product:'가상 냉장돈안심',lot:'L12610121938001',origin:'국내산',packunit:'벌크',proddate:'2026-09-01',stockLocation:'가공장'};
const tx=[
  {...base,id:'raw1',stockRowId:'raw1',type:'입고',date:'2026-10-10',price:7300,weight:27.86,boxCount:3},
  {...base,id:'raw2',stockRowId:'raw2',type:'입고',date:'2026-10-11',price:7500,weight:38.82,boxCount:4},
  {...base,id:'raw3',stockRowId:'raw3',type:'입고',date:'2026-10-12',price:7500,weight:20.19,boxCount:2},
  {...base,id:'prod',stockRowId:'prod',type:'생산입고',date:'2026-10-15',proddate:'2026-10-14',product:'가상 생산품',weight:30,price:8000,boxCount:3},
  {...base,id:'move',stockRowId:'raw1',type:'재고이동',date:'2026-10-16',fromLocation:'가공장',toLocation:'물류창고',stockUnitPrice:7300,weight:7.86,boxCount:1},
  {...base,id:'old1',type:'입고',date:'2026/10/03',product:'가상 과거 원료',weight:10,price:900},
  {...base,id:'old2',type:'입고',date:'2026-10-06',product:'가상 과거 원료',weight:5,price:900},
  {...base,id:'oldmove',type:'재고이동',date:'2026-10-16',product:'가상 과거 원료',fromLocation:'가공장',toLocation:'외부창고',weight:5,price:900},
  {...base,id:'unknown',type:'재고조정',date:'2026-10-16',product:'가상 날짜 미기록',proddate:'',weight:3,price:100}
];
const pdaBase={...base,product:'QA PDA 돈등심',lot:'QA-PDA-LOT',origin:'미국산',labelProductId:'qa-pda-product',
  brand:'SWIFT',type:'입고',date:'2026-11-24',price:5300,trader:'QA 공급처',traderId:'qa-supplier',_pdaAction:'receive'};
const pdaReceipt=(id,weight,boxCount,overrides={})=>({...pdaBase,id,stockRowId:id,_pdaRawRequestId:`request-${id}`,weight,boxCount,...overrides});
const pdaReceipts=[
  pdaReceipt('pda-a',25.54,1),pdaReceipt('pda-b',4.88,0,{proddate:'2026-09-03'}),pdaReceipt('pda-c',11.69,0),
  pdaReceipt('pda-d',26.68,0),pdaReceipt('pda-e',6.91,2),
  pdaReceipt('pda-other-date',1,1,{date:'2026-11-25'}),pdaReceipt('pda-other-cost',2,1,{price:5361}),
  pdaReceipt('pda-other-branch',3,1,{stockLocation:'물류창고'}),
  pdaReceipt('regular',4,1,{_pdaRawRequestId:undefined,_pdaAction:undefined})
];
const helpers=['parseAppNumber','normProdDate','priceKey','priceProductKey','samePriceText','samePriceProductText','normalizeOriginName','originKey','sameOriginText','normalizeStockLocation','stockLocationKey','getTxnStockLocation','stockPriceKey','stockDateKey','stockMapKey','sameStockIdentity','getStockMap','htmlEscape','jsArg','parseOptionalBoxCount','boxCountDisplay',
  'stockLedgerDateKey','outboundStockSnapshot','bulkOutboundIdentityKey','bulkOutboundKeyFromValues','bulkOutboundStockOptions','retainSelectedTxnStock','bulkOutboundShipmentStockOptions',
  'bulkOutboundSourceKey','bulkOutboundRawAvailability','bulkOutboundAvailableGroup','bulkOutboundSearchKey','bulkOutboundSearchText','bulkOutboundStockLabel','getEditingTransaction','stockOptionFromTransaction','sameBulkOutboundStockOption','outboundStockOptionsForEdit','availableStockForEdit','availableBoxesForEdit','getTxnStockSearchOptions','selectTxnStock','workOrderStockOptions','workOrderBlendRecipe'];
const pickerStart=html.indexOf('let txnStockPickerRows ='),pickerEnd=html.indexOf('function selectTxnStock(',pickerStart);
const setup=`
${fs.readFileSync(path.join(root,'stock-locations.js'),'utf8')}
var userTransactions=${JSON.stringify(tx)},transactions=[...userTransactions],EXCEL_STOCK=[],labelProducts=[],STOCK_LOCATION_DEFAULT='가공장',STOCK_LOCATION_SECONDARY='물류창고',_stockMapCache=null,_editTxnId=null;
var outboundSnapshotCache=null,bulkOutboundStockOptionsCacheMap=null,bulkOutboundStockOptionsCacheRows=null,bulkOutboundShipmentOptionsSource=null,bulkOutboundShipmentOptionsCache=null,notices=[];
function getTMoveFromLocation(){return ''}
function autoFillTxnPrice(){}
function onTxnTraderSearch(){}
function ensureOutProductOption(){}
function toast(message){notices.push(message)}
${ledger}
${stockGroups}
${helpers.map(source).join('\n')}
${html.slice(pickerStart,pickerEnd)}
`;
const context=vm.createContext({});context.window=context;vm.runInContext(setup,context);
const rows=Object.values(context.getStockMap());
const find=(id,place='가공장')=>rows.find(r=>r.stockRowId===id&&r.stockLocation===place);
assert.equal(find('raw1').inboundDate,'2026-10-10');assert.equal(find('raw2').inboundDate,'2026-10-11');assert.equal(find('raw3').inboundDate,'2026-10-12');
assert.equal(find('raw1','물류창고').inboundDate,'2026-10-16','The warehouse received the stock on the transfer date');
assert.equal(find('raw1','물류창고').originalInboundDate,'2026-10-10');
assert.equal(find('raw1').proddate,'2026-09-01','Receipt dates do not overwrite manufacturing dates');
assert.equal(context.stockPickerDisplayDate(find('prod')),'2026-10-14');
const producedMove={...tx.find(t=>t.id==='prod'),type:'재고이동',id:'move-produced',date:'2026-10-17',
  fromLocation:'가공장',toLocation:'물류창고(한국푸드)',weight:10,boxCount:1};
const producedArrival=Object.values(context.DBMTStockLedger.calculate([...tx,producedMove]))
  .find(s=>s.stockRowId==='prod' && s.stockLocation===context.normalizeStockLocation(producedMove.toLocation));
assert.equal(context.stockPickerDisplayDate(producedArrival),'2026-10-17');
assert.equal(producedArrival.proddate,'2026-10-14');
assert.ok(rows.filter(r=>r.product==='가상 과거 원료').every(r=>r.inboundDate===(r.stockLocation==='가공장'?'2026-10-03':'2026-10-16')),'Legacy originals retain their earliest receipt, transfers retain their arrival date');
const unpadded=Object.values(context.DBMTStockLedger.calculate([{...base,type:'입고',date:'2026-09-06',price:900,weight:5},{...base,type:'입고',date:'2026/9/3',price:900,weight:10}]));
assert.equal(unpadded[0].inboundDate,'2026-09-03','Historical unpadded dates are normalized before choosing the earliest receipt');
const before=JSON.stringify(context.userTransactions),keys=Object.keys(context.getStockMap()).sort();
context.userTransactions[0].date='2026-10-09';context._stockMapCache=null;
const changed=Object.values(context.getStockMap());assert.deepEqual(Object.keys(context.getStockMap()).sort(),keys,'Receipt dates cannot split or rekey stock');
for(const row of changed){const original=rows.find(r=>r.stockRowId===row.stockRowId&&r.stockLocation===row.stockLocation&&r.product===row.product);assert.equal(row.stock,original.stock);assert.equal(row.price,original.price);assert.equal(row.stockBoxes,original.stockBoxes)}
context.userTransactions[0].date='2026-10-10';context._stockMapCache=null;
assert.equal(JSON.stringify(context.userTransactions),before,'Read-only display metadata never writes source transactions');

async function checkReturnArrival(page){
  const first={...base,product:'QA 왕복 원료',stockRowId:'round-trip',id:'round-trip',date:'2026-12-06',type:'입고',
    _pdaAction:'receive',_pdaRawRequestId:'qa-receive',price:7300,weight:500,boxCount:50};
  const outward={...base,product:first.product,stockRowId:first.id,id:'to-warehouse',date:'2026-12-08',type:'재고이동',
    fromLocation:'가공장',toLocation:'물류창고(한국푸드)',weight:200,boxCount:20,stockUnitPrice:7300};
  const back={...outward,id:'to-plant',date:'2026-12-10',fromLocation:outward.toLocation,toLocation:outward.fromLocation,
    stockArrivalDate:outward.date};
  await page.evaluate(rows=>{
    closeTxnStockPicker(false);userTransactions=rows;transactions=[...rows];_stockMapCache=null;_editTxnId=null;
    for(const field of ['t-stock-key','t-weight','t-box-count'])document.getElementById(field).value='';
    document.getElementById('t-type').value='출고';
    openTxnStockPicker('QA 왕복 원료');document.getElementById('tsp-search-location').value='가공장';renderTxnStockPicker(true);
  },[first,outward,back]);
  const visible=page.locator('#tsp-result-body tr[data-tsp-index]');
  assert.deepEqual(await visible.evaluateAll(rows=>rows.map(r=>[r.cells[4].textContent,r.cells[7].textContent.trim()])),
    [['2026-12-06','300.00 KG'],['2026-12-10','200.00 KG']]);
  await page.locator('#tsp-search-all').fill('2026-12-10');await page.locator('#tsp-confirm').click();
  assert.equal(await page.locator('#t-weight').inputValue(),'200.00');assert.equal(await page.locator('#t-box-count').inputValue(),'20');
  await page.addScriptTag({content:fs.readFileSync(path.join(root,'raw-outbound-form.js'),'utf8')});
  await page.addScriptTag({content:[
    source('workOrderStockBoxes'),source('workOrderStockSnapshot'),source('buildBulkOutboundTransactions'),
    "function makeAppId(){return 'qa-ship-return'} function nationalPartNameForCode(){return ''} function normalizeLabelProductTaxType(){return '면세'}"
  ].join('\n')});
  const result=await page.evaluate(()=>{
    const stocks=DBMTRawOutboundForm.shipmentOptions(bulkOutboundStockOptions(),userTransactions,getStockMap());
    const returned=stocks.find(s=>s.key===document.getElementById('t-stock-key').value);
    const snapshot=workOrderStockSnapshot(returned);
    const balance=new Map([[bulkOutboundSourceKey(returned),{isPdaRaw:true,bookWeight:500,bookBoxes:50}]]);
    const [sale]=buildBulkOutboundTransactions([{stockInfo:returned,price:9500,weight:50,boxCount:5,trader:'QA'}],'2026-12-11',balance);
    const inventory=Object.values(DBMTStockLedger.calculate([...userTransactions,sale])).filter(s=>s.stock>0 && s.stockLocation==='가공장');
    return {date:snapshot.stockArrivalDate,id:snapshot.stockRowId,saleDate:sale.stockArrivalDate,
      balances:inventory.map(s=>[s.inboundDate,s.stock,s.stockBoxes]).sort()};
  });
  assert.deepEqual(result,{date:back.date,id:first.id,saleDate:back.date,balances:[['2026-12-06',300,30],['2026-12-10',150,15]]});
}

async function checkBulkOutboundChoices(page){
  await page.evaluate(rows=>{
    closeTxnStockPicker(false);_editTxnId=null;userTransactions=rows;transactions=[...rows];_stockMapCache=null;
    document.getElementById('p-transactions').classList.add('active');
    document.getElementById('bulk-outbound-body').style.display='block';
    document.getElementById('bulk-outbound-tbody').innerHTML='';
  },tx);
  await page.addScriptTag({content:`
    function refreshBulkOutboundPrice(){}
    function updateBulkOutboundAmount(){}
    function onBulkTraderSearch(){}
    function hideBulkTraderResults(){}
    ${['clearBulkOutboundStockSelection','onBulkOutboundStockPickerInput','handleBulkOutboundStockInputKeydown',
      'openBulkOutboundStockPicker','selectBulkOutboundStock','addBulkOutboundRow','addBulkOutboundRows',
      'removeBulkOutboundRow','clearBulkOutbound'].map(source).join('\n')}
    addBulkOutboundRows(4);
  `});
  const row=i=>page.locator('#bulk-outbound-tbody > tr').nth(i);
  const shown=()=>page.evaluate(()=>txnStockPickerRows.map(s=>[s.stockRowId||'',s.stockLocation,s.product]));
  const has=(rows,id,place='가공장')=>rows.some(r=>r[0]===id&&r[1]===place);
  async function open(i){
    await row(i).locator('.bulk-out-stock-search button').click();
    await page.locator('#tsp-search-all').fill('');
  }
  async function pickDate(i,date){
    await open(i);await page.locator('#tsp-search-location').selectOption('가공장');
    await page.locator('#tsp-search-all').fill(date);await page.locator('#tsp-confirm').click();
  }
  await pickDate(0,'2026-10-10');
  assert.equal(await row(0).locator('.bulk-out-weight').inputValue(),'20.00');
  assert.equal(await row(0).locator('.bulk-out-box-count').inputValue(),'2');
  await open(1);
  assert.ok(!has(await shown(),'raw1'),'Bulk choices exclude stock selected in another row');
  assert.ok(has(await shown(),'raw2')&&has(await shown(),'raw3'),'Distinct receipts with the same product/LOT remain selectable');
  assert.ok(has(await shown(),'raw1','물류창고'),'Other stock locations remain independently selectable');
  await page.evaluate(()=>closeTxnStockPicker(false));
  await open(0);assert.ok(has(await shown(),'raw1'),'The current bulk row retains its selection');
  await page.evaluate(()=>closeTxnStockPicker(false));
  await pickDate(1,'2026-10-11');await pickDate(2,'2026-10-12');
  await open(3);await page.locator('#tsp-search-location').selectOption('가공장');
  await page.locator('#tsp-search-all').fill('가상 냉장돈안심');
  assert.equal(await page.locator('#tsp-result-body tr[data-tsp-index]').count(),0);
  assert.equal(await page.locator('#tsp-confirm').isDisabled(),true);
  await page.evaluate(()=>closeTxnStockPicker(false));
  await row(0).locator('button.btn-danger').click();await open(2);
  assert.ok(has(await shown(),'raw1'),'Removing a bulk row releases its stock');
  await page.evaluate(()=>closeTxnStockPicker(false));
  await pickDate(0,'2026-10-10');await open(2);
  assert.ok(has(await shown(),'raw2')&&!has(await shown(),'raw1'),'Replacing a bulk stock releases the previous selection');
  await page.evaluate(()=>closeTxnStockPicker(false));
  await row(1).locator('.bulk-out-stock-input').fill('다른 재고 검색');await open(2);
  assert.ok(has(await shown(),'raw3'),'Clearing bulk search releases that stock');
  await page.evaluate(()=>closeTxnStockPicker(false));
  // Existing legacy selection keys also remain unique, without permanent source IDs.
  await open(1);await page.locator('#tsp-search-location').selectOption('가공장');
  await page.locator('#tsp-search-all').fill('가상 과거 원료');await page.locator('#tsp-confirm').click();
  await open(2);
  assert.ok(!(await shown()).some(r=>r[2]==='가상 과거 원료'&&r[1]==='가공장'));
  assert.ok((await shown()).some(r=>r[2]==='가상 과거 원료'&&r[1]==='외부창고'));
  await page.evaluate(()=>closeTxnStockPicker(false));
  await page.evaluate(()=>clearBulkOutbound());await open(1);
  assert.ok(has(await shown(),'raw1')&&has(await shown(),'raw2')&&has(await shown(),'raw3'),'Clearing the bulk form releases all stock');
  // Reject a stale displayed choice if another row acquired it while the popup was open.
  await page.locator('#tsp-search-location').selectOption('가공장');await page.locator('#tsp-search-all').fill('2026-10-11');
  await page.evaluate(()=>selectBulkOutboundStock(document.querySelector('#bulk-outbound-tbody .bulk-out-stock-input'),txnStockPickerRows[txnStockPickerIndex].key));
  await page.locator('#tsp-confirm').click();
  assert.equal(await row(1).locator('.bulk-out-key').inputValue(),'');
  assert.equal(await page.locator('#tsp-confirm').isDisabled(),true);
  await page.evaluate(()=>closeTxnStockPicker(false));
  // The single-entry picker remains independent of unsaved bulk selections.
  await page.evaluate(()=>openTxnStockPicker('2026-10-11'));
  assert.ok(has(await shown(),'raw2'));
  await page.evaluate(()=>closeTxnStockPicker(false));
  console.log('PASS: actual bulk outbound popup hides chosen stock, current-row editing, exact receipt/location and legacy keys, kg/boxes autofill, delete/replace/clear/all-clear release, stale confirmation and independent single entry');
}

async function checkKeyboardStockVisibility(page){
  const receipts=Array.from({length:24},(_,i)=>{
    const n=String(i+1).padStart(2,'0');
    return {...tx[0],id:'scroll-'+n,stockRowId:'scroll-'+n,lot:'KEY-'+n,date:'2026-10-'+n};
  });
  await page.evaluate(rows=>{
    userTransactions=rows;transactions=[...rows];_stockMapCache=null;clearBulkOutbound();
  },receipts);
  const input=page.locator('#bulk-outbound-tbody .bulk-out-stock-input').first();
  const search=page.locator('#tsp-search-all');
  async function openFromKeyboard(){
    await input.press('F4');
    await page.waitForFunction(()=>document.activeElement===document.getElementById('tsp-search-all') &&
      !document.getElementById('txn-stock-picker-modal').classList.contains('hidden'));
  }
  async function assertVisible(lot){
    const selected=page.locator('#tsp-result-body tr[aria-selected="true"]');
    assert.equal(await selected.locator('.txn-stock-picker-lot').textContent(),lot);
    const bounds=await selected.evaluate(row=>{
      const table=row.closest('table'),wrap=table.parentElement;
      const header=table.tHead.querySelector('th').getBoundingClientRect();
      const rect=row.getBoundingClientRect();
      return {top:rect.top,bottom:rect.bottom,headerBottom:header.bottom,
        viewportBottom:wrap.getBoundingClientRect().top+wrap.clientTop+wrap.clientHeight};
    });
    assert(bounds.top>=bounds.headerBottom-1 && bounds.bottom<=bounds.viewportBottom+1,
      'Entire selected row '+lot+' should be visible below the sticky header: '+JSON.stringify(bounds));
  }
  await openFromKeyboard();
  await search.fill('KEY-');
  for(let i=1;i<receipts.length;i++)await search.press('ArrowDown');
  await assertVisible('KEY-24');
  await search.press('Enter');
  // Confirm returns focus to the trader field on the next animation frame.
  await page.waitForFunction(()=>document.activeElement===document.querySelector('#bulk-outbound-tbody .bulk-out-trader') &&
    document.getElementById('txn-stock-picker-modal').classList.contains('hidden'));
  await openFromKeyboard();
  await assertVisible('KEY-24');
  for(let i=1;i<receipts.length;i++)await search.press('ArrowUp');
  await assertVisible('KEY-01');
  for(let i=0;i<15;i++)await search.press('ArrowDown');
  // Leave enough results to scroll after the filter resets selection to its first match.
  await search.fill('KEY-1');
  await assertVisible('KEY-10');
  await search.press('Enter');
  assert.equal(await page.locator('#bulk-outbound-tbody .bulk-out-lot').first().inputValue(),'KEY-10');
}

// The network boundary is held open so neither a stale selection nor a false zero can slip through.
async function checkInventorySync(page){
  const receipts=tx.slice(0,3);
  await page.evaluate(rows=>{
    window.DBMTInventorySync?.stop();
    let state='ready',release;
    window.DBMTInventorySync={
      state:()=>state,check:()=>{
        state='checking';inventorySyncRefreshPicker(false);
        return new Promise(done=>{release=done;});
      },
      finish:(next,entries)=>{
        state=next;
        if(entries){
          userTransactions=entries;transactions=[...entries];invalidateStockMap();
        }
        inventorySyncRefreshPicker(!!entries);
        release?.(state==='ready');release=null;
      }
    };
    DBMTInventorySync.finish('ready',rows);
    openTxnStockPicker('가상 냉장돈안심');
  },receipts);
  const finish=(status,rows)=>page.evaluate(([s,r])=>DBMTInventorySync.finish(s,r),[status,rows]);
  const search=page.locator('#tsp-search-all'),button=page.locator('#tsp-confirm');
  assert(await button.isDisabled());
  await search.press('Enter');
  assert(await search.isVisible(),'Enter cannot confirm old data while the server is checking stock');
  await search.fill('신규 입고');
  await finish('error');
  assert.doesNotMatch(await page.locator('#tsp-result-body').innerText(),/재고가 없습니다/);
  await page.locator('#tsp-retry button').click();
  assert.equal(await page.evaluate(()=>DBMTInventorySync.state()),'checking');
  const extra={...receipts[0],product:'신규 입고',stockRowId:'new-arrival',id:'new-arrival'};
  await finish('ready',[...receipts,extra]);
  assert.match(await page.locator('#tsp-result-body').innerText(),/신규 입고/);
  assert(await button.isEnabled());
  await search.fill('가상 냉장돈안심');
  await page.locator('#tsp-search-location').selectOption('가공장');
  await search.press('ArrowDown');
  const selected=page.locator('#tsp-result-body tr.selected');
  assert.match(await selected.innerText(),/2026-10-11/);
  await finish('ready',[receipts[1],receipts[2]]);
  assert.match(await selected.innerText(),/2026-10-11/,'Preserve the same receipt after row order changes');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'tsp-search-all');
  await finish('ready',[receipts[2]]);
  assert(await button.isDisabled(),'Never switch silently to an adjacent row after a receipt disappeared');
  await search.press('Enter');
  assert(await search.isVisible());
  await search.press('ArrowDown');
  assert(await button.isEnabled());
  await finish('ready',[]);
  assert.equal(await page.locator('#tsp-search-location').inputValue(),'가공장');
  await page.evaluate(()=>{
    closeTxnStockPicker(false);
    document.querySelectorAll('.tab-panel').forEach(p=>p.classList.toggle('active',p.id==='p-stock'));
    prepareStockPage();
  });
  const query=page.locator('#stock-search'),results=page.locator('#stock-body');
  const verify=async()=>{
    await query.press('Enter');
    await page.waitForFunction(()=>DBMTInventorySync.state()==='checking');
  };
  await query.fill('신규 입고');
  await verify();
  await finish('error');
  await page.locator('#stock-recheck').waitFor();
  assert.doesNotMatch(await results.innerText(),/항목 없음/);
  await finish('ready',[extra]);
  assert.match(await results.innerText(),/신규 입고/);
  await verify();
  await query.fill('변경한 조건');
  await finish('ready',[]);
  assert.match(await results.innerText(),/재조회 필요/,'A slow response cannot overwrite new filters');
  await verify();
  await finish('ready');
  assert.match(await results.innerText(),/항목 없음/);
  await finish('error');
  assert.doesNotMatch(await results.innerText(),/항목 없음/,'Unverified zero is no longer shown after connection loss');
  for(const context of ['production-input','workorder-input']){
    await page.evaluate(key=>{
      closeTxnStockPicker(false);
      DBMTAuth.can=menu=>['production','workorders'].includes(menu);
      const target=document.createElement('input');
      target.dataset.pickerContext=key;
      openTxnStockPicker('',target);
    },context);
    await finish('ready',receipts);
    assert.match(await page.locator('#tsp-result-body').innerText(),/조회 권한/);
    assert(await button.isDisabled());
    await page.evaluate(()=>{DBMTAuth.can=menu=>menu!=='stock';});
    await finish('ready',receipts);
    assert(await button.isEnabled(),'Transactions permission alone suffices to verify ledger balances');
  }
  console.log('PASS: live picker retries, fresh entries, focus and selection retention, safe empty state and stock search recovery');
}

// Use the full ERP for saving. The fixture is the server boundary and survives a page reload.
async function checkPdaBulkOutbound(browser){
  const origin='https://raw-outbound.test';
  const page=await browser.newPage({viewport:{width:1440,height:960}});
  page.setDefaultTimeout(6000);
  const failures=[],dialogs=[],calls=[];
  const managed=pdaReceipts.slice(0,5);
  const reservations=[25.54,0,0,0,47.03];
  assert.equal(reservations.reduce((sum,n)=>sum+Math.round(n*100),0),7257);
  const moves=new Map(),batches=new Map();
  let outcome='success';
  page.on('pageerror',err=>failures.push(err.message));
  page.on('dialog',async dialog=>{dialogs.push(dialog.message());await dialog.accept();});
  const serverRows=()=>pdaReceipts.concat([...moves.values()]);
  await page.exposeFunction('fixtureServer',(name,body)=>{
    calls.push({name,body});
    if(name==='dbmt_erp_check_inventory_changes'){
      const revision=String(1+moves.size);
      return body.p_revision===revision ? {ok:true,revision,unchanged:true}
        : {ok:true,revision,unchanged:false,transactions:serverRows(),prod:[]};
    }
    if(name==='dbmt_erp_get_manual_split_stock')return {ok:true,rows:[]};
    if(name==='dbmt_erp_get_bulk_outbound_raw_stock'){
      const all=Object.values(context.DBMTStockLedger.calculate(serverRows()));
      return {ok:true,rows:body.p_sources.flatMap(({stockRowId,stockLocation})=>{
        const i=pdaReceipts.findIndex(r=>r.stockRowId===stockRowId&&r.stockLocation===stockLocation&&r._pdaRawRequestId);
        if(i<0)return [];
        const balance=all.find(s=>s.stockRowId===stockRowId&&s.stockLocation===stockLocation);
        return [{stockRowId,stockLocation,isPdaRaw:true,bookWeight:balance.stock,bookBoxes:balance.stockBoxes,
          availableWeight:balance.stock,reservedBoxes:0,linkedBoxes:pdaReceipts[i].boxCount,linkedWeight:reservations[i]||0}];
      })};
    }
    if(name==='dbmt_erp_create_outbound_batch_checked'){
      assert.ok(body.p_revision);
      if(outcome==='rejected')return {ok:false,code:'permission_denied',message:'저장 권한 없음'};
      const alreadySaved=batches.has(body.p_request_id);
      if(!alreadySaved){
        const saved=body.p_rows.map(row=>({...row,_erpRawOutbound:true,_erpRawOutboundRevision:1}));
        batches.set(body.p_request_id,saved);
        saved.forEach(row=>moves.set(row.id,row));
      }
      if(outcome==='lost')return {fixtureNetworkError:true};
      const saved=batches.get(body.p_request_id);
      return {ok:true,alreadySaved,transactions:saved.length,transactionIds:saved.map(t=>t.id),rows:saved};
    }
    if(name==='dbmt_erp_save_transactions_checked'){
      assert.ok(body.p_revision);
      const saved=body.p_rows.map(row=>({...row,_erpRawOutbound:true,_erpRawOutboundRevision:2}));
      saved.forEach(row=>moves.set(row.id,row));
      return {ok:true,updatedErpRawShipments:saved};
    }
    throw Error('Unexpected fixture request '+name);
  });
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    const name=url.pathname.slice(1)||'index.html';
    if(name==='m02-auth.js')return route.fulfill({contentType:'text/javascript',body:`
      window.DBMTAuth={isPersonal:()=>true,canOpenPage:()=>true,can:()=>true,canAction:()=>true,
        auditIdentity:()=>({userId:'qa-raw'}),getSessionToken:()=>'qa-token'};
    `});
    const file=path.resolve(root,name);
    return file.startsWith(root+path.sep)&&fs.existsSync(file)?route.fulfill({path:file}):route.fulfill({status:404,body:''});
  });
  async function load(fresh=true){
    if(fresh){moves.clear();batches.clear();calls.length=0;outcome='success';}
    await page.goto(origin);
    await page.evaluate(({rows,fresh})=>{
      if(fresh)sessionStorage.clear();
      document.body.classList.remove('erp-auth-locked');
      document.getElementById('m02-login-modal').classList.add('hidden');
      document.querySelectorAll('.tab-panel').forEach(p=>p.classList.toggle('active',p.id==='p-transactions'));
      userTransactions=rows;transactions=[...rows];invalidateStockMap();
      localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
      window.DBMTProductCatalog=undefined;
      window.sbRpc=async(name,body)=>{
        const result=await fixtureServer(name,body);
        if(result.fixtureNetworkError)throw new TypeError('Failed to fetch');
        return result;
      };
      DBMTInventorySync.start({inventoryRevision:'1',transactions:rows,prod:[]});
    },{rows:serverRows(),fresh});
    await page.waitForFunction(()=>DBMTInventorySync.state()==='ready');
    await page.locator('#t-type').selectOption('출고');
    await page.locator('#t-date').fill('2026-11-26');
    await page.locator('[data-txn-mode="outbound"]').click();
    await page.locator('#bulk-out-date').fill('2026-11-26');
    if(fresh)await page.locator('[data-txn-mode="single"]').click();
  }
  const row=page.locator('#bulk-outbound-tbody > tr').first();
  const picks=page.locator('#tsp-result-body tr[data-tsp-index]');
  const view=(bulk)=>bulk?{
    open:row.locator('.bulk-out-stock-search button'),qty:row.locator('.bulk-out-weight'),boxes:row.locator('.bulk-out-box-count'),
    trader:row.locator('.bulk-out-trader'),price:row.locator('.bulk-out-price-input'),save:page.locator('#bulk-out-save-btn')
  }:{
    open:page.locator('#t-stock-search-wrap button'),qty:page.locator('#t-weight'),boxes:page.locator('#t-box-count'),
    trader:page.locator('#t-trader'),price:page.locator('#t-price'),save:page.locator('#t-add-btn')
  };
  async function select(bulk){
    if(bulk)await page.locator('[data-txn-mode="outbound"]').click();
    const form=view(bulk);
    await form.open.click();await page.locator('#tsp-search-all').fill('QA-PDA-LOT');
    const lines=await picks.evaluateAll(rows=>rows.map(r=>Array.from(r.cells).slice(4,9).map(td=>td.innerText)));
    assert.deepEqual(lines.sort(),[
      ['2026-11-24','5,300원','가공장','75.70 KG','3 박스'],['2026-11-24','5,300원','가공장','4.00 KG','1 박스'],
      ['2026-11-25','5,300원','가공장','1.00 KG','1 박스'],['2026-11-24','5,361원','가공장','2.00 KG','1 박스'],
      ['2026-11-24','5,300원','물류창고(한국푸드)','3.00 KG','1 박스']].sort());
    await picks.filter({hasText:'75.70 KG'}).click();await page.locator('#tsp-confirm').click();
    await form.qty.evaluate(el=>new Promise((resolve,reject)=>{
      let attempts=0;
      const ready=()=>Number(el.value)===75.70?resolve():++attempts>75?reject(Error('bundle weight '+el.value)):setTimeout(ready,20);
      ready();
    }));
    assert.equal(await form.boxes.inputValue(),'3');
    await form.trader.fill('QA 거래처');await form.price.fill('7553');
    return form;
  }
  const creates=()=>calls.filter(c=>c.name==='dbmt_erp_create_outbound_batch_checked');
  const sum=(rows,k)=>rows.reduce((a,r)=>a+Math.round(r[k]*100),0)/100;
  const balances=()=>page.evaluate(()=>Object.values(getStockMap()).filter(s=>s.lot==='QA-PDA-LOT').map(s=>[s.stockRowId,s.stock,s.stockBoxes]));
  for(const bulk of [false,true]){
    await load();
    const form=await select(bulk);
    if(bulk){
      await page.locator('#bulk-outbound-tbody > tr').nth(1).locator('.bulk-out-stock-search button').click();
      await page.locator('#tsp-search-all').fill('QA-PDA-LOT');
      assert.equal(await picks.filter({hasText:'75.70 KG'}).count(),0,'a second draft row cannot take the same raw bundle');
      assert.equal(await picks.count(),4);
      await page.evaluate(()=>closeTxnStockPicker(false));
    }
    await form.save.click();
    try{await page.waitForFunction(()=>userTransactions.filter(t=>t._erpRawOutbound).length===5);}
    catch(err){throw Error('PDA create failed ('+(bulk?'bulk':'single')+'): '+[...dialogs,...failures,...calls.map(c=>c.name),await page.locator('#toast').allTextContents()].join(' / '),{cause:err});}
    const saved=[...moves.values()];
    assert.equal(creates().length,1);
    assert.deepEqual(saved.map(r=>[r.stockRowId,r.weight,r.boxCount]).sort(),managed.map(r=>[r.stockRowId,r.weight,r.boxCount]).sort());
    assert.equal(sum(saved,'amount'),Math.round(75.70*7553));
    const remaining=new Map((await balances()).map(([id,w,b])=>[id,[w,b]]));
    for(const r of managed)assert.deepEqual(remaining.get(r.id),[0,0]);
    assert.deepEqual(remaining.get('pda-other-date'),[1,1]);
    assert.deepEqual(remaining.get('regular'),[4,1]);
  }
  // The selected manual receipt may go negative without touching PDA rows sharing its LOT.
  await load();
  const ordinary=view(false);
  await ordinary.open.click();await page.locator('#tsp-search-all').fill('QA-PDA-LOT');
  await picks.filter({hasText:'4.00 KG'}).click();await page.locator('#tsp-confirm').click();
  await ordinary.trader.fill('QA 거래처');await ordinary.price.fill('7553');await ordinary.qty.fill('5');
  await ordinary.save.click();
  await page.waitForFunction(()=>userTransactions.some(t=>t.type==='출고'&&t.stockRowId==='regular'));
  assert.equal(moves.size,1);
  assert.equal((await balances()).find(([id])=>id==='regular')[1],-1);
  assert.equal(creates().length,0);
  await load();
  const single=await select(false);
  await single.qty.fill('78.23');await single.boxes.fill('0');
  await single.save.click();
  await page.waitForFunction(()=>userTransactions.some(t=>t._erpRawOutbound));
  assert.equal(sum([...moves.values()],'weight'),78.23);
  assert.equal(sum([...moves.values()],'boxCount'),0,'manual zero boxes remain independent of extra kg');
  await load();
  const form=await select(true);
  await form.qty.fill('78.23');
  outcome='rejected';await form.save.click();
  await page.waitForFunction(()=>document.getElementById('bulk-out-save-btn').disabled===false);
  assert.equal(moves.size,0);
  assert.equal(await form.qty.inputValue(),'78.23','rejection keeps editable weight');
  outcome='lost';await form.save.click();
  await page.waitForFunction(()=>window.DBMTRawOutboundSave?.pending('bulk') && !document.getElementById('bulk-out-save-btn').disabled);
  assert.equal(sum([...moves.values()],'weight'),78.23,'an actual sale may exceed the ledger');
  assert.equal(sum([...moves.values()],'boxCount'),3);
  const originalAttempt=creates().at(-1).body;
  outcome='success';await load(false);
  await view(true).save.click();
  await page.waitForFunction(()=>!DBMTRawOutboundSave.pending('bulk') && !document.getElementById('bulk-out-save-btn').disabled);
  assert.deepEqual(creates().at(-1).body,originalAttempt);
  assert.equal(batches.size,1);
  const negative=(await balances()).find(([id,w])=>managed.some(r=>r.id===id)&&w<0);
  assert.equal(Math.round(negative?.[1]*100),-253);
  const edited=[...moves.values()].find(r=>r.stockRowId===negative[0]);
  await page.evaluate(id=>loadTxnToForm(id),edited.id);
  await view(false).qty.fill((edited.weight+.25).toFixed(2));
  await view(false).save.click();
  await page.waitForFunction(()=>userTransactions.some(t=>t._erpRawOutboundRevision===2));
  assert.equal(moves.get(edited.id).weight,Number((edited.weight+.25).toFixed(2)));
  assert.equal(Math.round((await balances()).find(([id])=>id===negative[0])[1]*100),-278);
  await load();
  await checkInventorySync(page);
  assert.deepEqual(failures,[]);
  await page.close();
  console.log('PASS: PDA receipt bundles in single and bulk shipment, kg/boxes, amount, exact source dates, oversell, retry and edit.');
}

async function checkProductionInputChoices(page){
  await page.evaluate(({markup,rows})=>{
    closeTxnStockPicker(false);_editTxnId=null;userTransactions=rows;_stockMapCache=null;
    const template=document.createElement('template');template.innerHTML=markup;
    document.body.append(template.content.querySelector('#p-production'));
    document.getElementById('p-production').classList.add('active');
  },{markup:html,rows:tx});
  await page.addScriptTag({content:`
    var prodInputRowCount=0;
    function updateProdOutputOriginsFromInputs(){}
    function getPriceFromLot(product,lot,origin,source,fallback){return fallback || 0;}
    ${['getProdInputStockLabel','setProdInputStockIdentityReadOnly','clearProdInputStockSelection',
      'openProdInputStockPicker','handleProdInputStockPickerKeydown','addProdInputRow','selectProdInputStock'].map(source).join('\n')}
    addProdInputRow();addProdInputRow();addProdInputRow();
  `});
  const shown=()=>page.evaluate(()=>txnStockPickerRows.map(s=>[s.stockRowId||'',s.stockLocation,s.product]));
  const has=(rows,id,place='가공장')=>rows.some(r=>r[0]===id&&r[1]===place);
  async function open(id){await page.locator(`#prod-in-${id} .production-picker-field button`).click();}
  async function pickDate(id,date){await open(id);await page.locator('#tsp-search-all').fill(date);await page.locator('#tsp-confirm').click();}

  await pickDate(1,'2026-10-10');
  assert.equal(await page.locator('#prod-in-stock-row-id-1').inputValue(),'raw1');
  assert.equal(await page.locator('#prod-in-qty-1').inputValue(),'20.00');
  assert.equal(await page.locator('#prod-in-box-count-1').inputValue(),'2');
  await open(2);
  assert.ok(!has(await shown(),'raw1'),'Selected stock is hidden from another row');
  assert.ok(has(await shown(),'raw2')&&has(await shown(),'raw3'),'Distinct receipts with the same product/LOT remain selectable');
  await page.locator('#tsp-search-location').selectOption('물류창고');
  assert.ok(has(await shown(),'raw1','물류창고'),'The same source at another location remains a separate choice');
  await page.evaluate(()=>closeTxnStockPicker(false));
  await open(1);assert.ok(has(await shown(),'raw1'),'Reopening the current row retains its own selection');
  await page.evaluate(()=>closeTxnStockPicker(false));
  await pickDate(2,'2026-10-11');await open(3);
  assert.ok(!has(await shown(),'raw1')&&!has(await shown(),'raw2')&&has(await shown(),'raw3'));
  await page.locator('#tsp-search-all').fill('2026-10-12');await page.locator('#tsp-confirm').click();
  await page.evaluate(()=>addProdInputRow());await open(4);
  await page.locator('#tsp-search-all').fill('가상 냉장돈안심');
  assert.equal(await page.locator('#tsp-result-body tr[data-tsp-index]').count(),0);
  assert.equal(await page.locator('#tsp-confirm').isDisabled(),true);
  await page.evaluate(()=>closeTxnStockPicker(false));
  await page.locator('#prod-in-1 > button.btn-danger').click();
  await open(4);assert.ok(has(await shown(),'raw1'),'Deleting the selected row releases that stock');
  await page.evaluate(()=>closeTxnStockPicker(false));
  await pickDate(2,'2026-10-10');await open(4);
  assert.ok(has(await shown(),'raw2')&&!has(await shown(),'raw1'),'Replacing a selection releases the previous stock');
  await page.evaluate(()=>closeTxnStockPicker(false));
  await page.locator('#prod-in-sel-3').fill('다른 품목 검색');await open(4);
  assert.ok(has(await shown(),'raw3'),'Clearing a selection releases that stock');
  await page.evaluate(()=>{
    closeTxnStockPicker(false);
    document.getElementById('prod-in-sel-2').dataset.stockKey='';
    userTransactions.find(t=>t.id==='raw1').price=7200;_stockMapCache=null;
  });
  await open(4);assert.ok(!has(await shown(),'raw1'),'Restored rows without a stored picker key still match by stock ID');
  await page.evaluate(()=>closeTxnStockPicker(false));
  // Existing legacy inputs may have neither a permanent source ID nor a picker key.
  await page.evaluate(()=>{document.getElementById('prod-input-rows').innerHTML='';prodInputRowCount=0;addProdInputRow();addProdInputRow();});
  await open(1);await page.locator('#tsp-search-all').fill('가상 과거 원료');await page.locator('#tsp-confirm').click();
  await page.evaluate(()=>document.getElementById('prod-in-sel-1').dataset.stockKey='');
  await open(2);
  assert.ok(!(await shown()).some(r=>r[2]==='가상 과거 원료'),'Legacy stock is matched by its full inventory identity');
  await page.locator('#tsp-search-location').selectOption('외부창고');
  assert.ok((await shown()).some(r=>r[2]==='가상 과거 원료'),'Legacy stock at another location remains selectable');
  await page.evaluate(()=>closeTxnStockPicker(false));
  // The shared picker retains the original behavior in other menus.
  for(const context of ['transaction','bulk','workorder-input']){
    await page.evaluate(context=>{
      const target=context==='transaction'?null:document.createElement('input');
      if(target){target.dataset.pickerContext=context==='bulk'?'':context;document.body.append(target);}
      openTxnStockPicker('가상 과거 원료',target);
    },context);
    assert.ok((await shown()).some(r=>r[2]==='가상 과거 원료'),context+' choices are independent of the production draft');
    await page.evaluate(()=>closeTxnStockPicker(false));
  }
  // Revalidate at confirmation if the draft changes while the popup is open.
  await page.evaluate(()=>{document.getElementById('prod-input-rows').innerHTML='';prodInputRowCount=0;addProdInputRow();addProdInputRow();});
  await open(2);await page.locator('#tsp-search-all').fill('2026-10-11');
  await page.evaluate(()=>{
    const stock=txnStockPickerRows[txnStockPickerIndex];
    selectProdInputStock(1,stock.product,stock.lot,stock.origin,stock.packunit,stock.stock,'입고',stock.price,
      stock.proddate,stock.price,stock.stockLocation,stock.key,stock.stockRowId,stock.stockNote,stock.stockBoxes);
  });
  await page.locator('#tsp-confirm').click();
  assert.equal(await page.locator('#prod-in-stock-row-id-2').inputValue(),'');
  assert.equal(await page.locator('#tsp-confirm').isDisabled(),true);
  await page.evaluate(()=>closeTxnStockPicker(false));
  console.log('PASS: production popup excludes selected stock; exact source/location/legacy identity; kg/boxes autofill; current-row selection; delete/replace/clear release; restored drafts; stale confirmation; other menus unaffected');
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  const artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-stock-picker-dates-'));
  try{
    const page=await browser.newPage({viewport:{width:1280,height:800}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>route.request().url()==='https://dbmt-qa.invalid/'
      ? route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ko"><meta charset="utf-8"><body></body></html>'}) : route.abort());
    await page.goto('https://dbmt-qa.invalid/');
    await page.evaluate(markup=>{const t=document.createElement('template');t.innerHTML=markup;document.body.append(t.content.querySelector('#txn-stock-picker-modal'));document.body.append(t.content.querySelector('#p-transactions'));},html);
    await page.addStyleTag({content:fs.readFileSync(path.join(root,'styles/main.css'),'utf8')});await page.addScriptTag({content:setup});
    await page.evaluate(()=>{
      document.getElementById('t-date').value=document.getElementById('bulk-out-date').value='2026-12-11';
      document.getElementById('t-type').value='출고';openTxnStockPicker('가상 냉장돈안심');
      document.getElementById('tsp-search-location').value='가공장';renderTxnStockPicker(true);
    });
    assert.equal(await page.locator('#tsp-result-head th').nth(4).innerText(),'입고(생산)일');
    assert.deepEqual(await page.locator('#tsp-result-body tr').evaluateAll(nodes=>nodes.map(row=>row.cells[4].textContent)),['2026-10-10','2026-10-11','2026-10-12']);
    await page.screenshot({path:path.join(artifacts,'receipt-dates.png'),fullPage:true});
    await page.locator('#tsp-search-all').fill('2026-10-11');assert.equal(await page.locator('#tsp-result-body tr[data-tsp-index]').count(),1);
    await page.locator('#tsp-confirm').click();
    assert.equal(await page.locator('#t-proddate').inputValue(),'2026-09-01','Selecting a receipt date must not change the stock manufacturing identity');
    assert.equal(await page.locator('#t-weight').inputValue(),'38.82');assert.equal(await page.locator('#t-box-count').inputValue(),'4');
    await page.evaluate(()=>openTxnStockPicker('가상 생산품'));
    assert.equal(await page.locator('#tsp-result-body tr td').nth(4).innerText(),'2026-10-14');
    await page.evaluate(()=>openTxnStockPicker('가상 날짜 미기록'));assert.equal(await page.locator('#tsp-result-body tr td').nth(4).innerText(),'-');
    // A fully consumed inbound source stays dated when its outbound transaction is edited.
    await page.evaluate(()=>{closeTxnStockPicker(false);userTransactions.push({...userTransactions[1],id:'sale',date:'2026-10-17',type:'출고',price:10000,stockUnitPrice:7500,stockProddate:'2026-09-01'});_stockMapCache=null;_editTxnId='sale';openTxnStockPicker('2026-10-11')});
    assert.equal(await page.locator('#tsp-result-body tr[data-tsp-index]').count(),1);assert.equal(await page.locator('#tsp-result-body tr td').nth(4).innerText(),'2026-10-11');
    assert.match(await page.locator('#tsp-result-body').innerText(),/38.82 KG/);
    // The same shared picker is used by production/work-order input rows.
    await page.evaluate(()=>{closeTxnStockPicker(false);_editTxnId=null;const target=document.createElement('input');target.dataset.pickerContext='production-input';document.body.append(target);openTxnStockPicker('가상 냉장돈안심',target)});
    assert.equal(await page.locator('#tsp-result-head th').nth(7).innerText(),'입고(생산)일');assert.ok((await page.locator('#tsp-result-body').innerText()).includes('2026-10-10'));
    await checkProductionInputChoices(page);
    await checkBulkOutboundChoices(page);
    await checkKeyboardStockVisibility(page);
    await checkPdaBulkOutbound(browser);
    await checkReturnArrival(page);
    assert.deepEqual(errors,[]);
    console.log('PASS: separate raw receipt dates, preserved production dates/identities, transfers, legacy aggregates, unknown dates, date search, raw selection weight/boxes and fully consumed edit restoration');
    console.log('Artifacts: '+artifacts);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
