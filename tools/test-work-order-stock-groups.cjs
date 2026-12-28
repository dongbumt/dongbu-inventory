// Real picker/editor handlers and stock ledger; all work-order saves are fictional.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http'),os=require('node:os');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const receipts=require('./pda-raw-receipt-fixture.cjs').map(row=>({...row,price:5300,amount:Math.round(row.weight*5300)}));
const artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-wo-stock-groups-'));
const source=name=>{const match=html.match(new RegExp('(?:async )?function '+name+'\\([^]*?\\n\\}'));assert(match,name);return match[0];};
const block=(start,end)=>html.slice(html.indexOf(start),html.indexOf(end,html.indexOf(start)));
const pure={window:{}};
for(const file of ['stock-ledger.js','work-order-stock-groups.js'])vm.runInNewContext(fs.readFileSync(path.join(root,file),'utf8'),pure);
const group=pure.window.DBMTWorkOrderStockGroups.group,allocate=pure.window.DBMTWorkOrderStockGroups.allocate;
const stored={stockRowId:'original',stockLocation:'가공장',sourceStockKey:'row|original|가공장|arrival|2026-12-10'};
const {inputStockKey}=pure.DBMTStockLedger;
assert.equal(inputStockKey(stored),stored.sourceStockKey);
assert.equal(inputStockKey({...stored,stockArrivalDate:''}),'row|original|가공장');
assert.equal(inputStockKey({...stored,stockRowId:'other'}),'row|other|가공장');
assert.equal(inputStockKey({...stored,stockLocation:'물류창고'}),'row|original|물류창고');
const stockRows=rows=>Object.entries(pure.DBMTStockLedger.calculate(rows)).map(([key,row])=>({...row,key}));
function checkRawShipmentLedger(){
  const allocateRaw=pure.window.DBMTWorkOrderStockGroups.allocateRawOutbound;
  const receive=(id,weight,boxCount)=>({id,type:'입고',date:'2026-12-01',product:'가상 원료육',lot:'QA-RAW-EDGE',stockRowId:id,
    stockLocation:'가공장',price:5300,weight,boxCount,_pdaAction:'receive',_pdaRawRequestId:'qa-request'});
  const sell=(stock,weight,boxCount)=>({id:'sale-'+stock.stockRowId,type:'출고',date:'2026-12-02',product:stock.product,lot:stock.lot,
    stockLocation:stock.stockLocation,stockRowId:stock.stockRowId,stockUnitPrice:stock.price,price:7100,weight,boxCount,
    _erpRawOutbound:true,_serverAudit:{savedAt:'2026-12-02T05:00:00Z'}});
  const snapshot=(rows,id)=>{
    const s=stockRows(rows).find(r=>r.stockRowId===id);
    return [Math.round(s.stock*100),s.stockBoxes,Math.round(s.total_out*100)];
  };
  const boxOnly=receive('qa-cartons',0,1),kgOnly=receive('qa-weight',0.03,0);
  const inputs=[boxOnly,kgOnly];
  const bundle=group(stockRows(inputs),inputs)[0];
  const pieces=Array.from(allocateRaw(bundle,0.04,2),r=>sell(r.stock,r.inputWeight,r.boxCount));
  assert.deepEqual(pieces.map(r=>[r.stockRowId,r.weight,r.boxCount]).sort(),
    [['qa-cartons',0,2],['qa-weight',0.04,0]],'record zero-kg box components on their actual source');
  const records=inputs.concat(pieces);
  assert.deepEqual(snapshot(records,boxOnly.id),[0,-1,0]);
  assert.deepEqual(snapshot(records,kgOnly.id),[-1,0,4],'one cent over stock is an explicit negative');

  const receipt=receive('qa-fix',2,1),sale=sell(receipt,2.01,2);
  assert.deepEqual(snapshot([receipt,sale],receipt.id),[-1,-1,201]);
  const correct={...sale,id:'qa-kg-adjust',type:'재고조정',weight:0.01,price:5300,boxCount:null,
    _serverAudit:{savedAt:'2026-12-02T06:00:00Z'}};
  const count={...sale,id:'qa-carton-count',type:'박스기준',weight:0,price:5300,boxCount:null,boxCountAfter:0,
    _serverAudit:{savedAt:'2026-12-02T07:00:00Z'}};
  delete correct._erpRawOutbound;
  delete count._erpRawOutbound;
  assert.deepEqual(snapshot([correct,sale,receipt],receipt.id),[0,-1,201],'a kg correction preserves the signed box count');
  assert.deepEqual(snapshot([count,correct,sale,receipt],receipt.id),[0,0,201],
    'posting timestamps restore the correct balances after a same-day kg adjustment and physical box count');
  const amended={...sale,_erpRawOutboundPostedAt:sale._serverAudit.savedAt,_serverAudit:{savedAt:'2026-12-02T09:00:00Z'}};
  const { _serverAudit:adjustAudit, ...adjustData }=correct;
  assert.deepEqual(snapshot([count,{...adjustData,audit:adjustAudit},amended,receipt],receipt.id),[0,0,201],
    'editing a sale after a physical count preserves the original posting order; stocktake RPC uses audit.savedAt');

  const unknown=receive('qa-boxes-unknown',1,null),source=stockRows([unknown])[0];
  const unknownPiece=allocateRaw(source,1,null)[0];
  assert.equal(unknownPiece.boxCount,null);
  assert.deepEqual(snapshot([unknown,sell(source,1,null)],source.stockRowId),[0,null,100]);
  const uncounted=sell(receipt,1,null);
  assert.deepEqual(snapshot([receipt,uncounted],receipt.id),[100,1,100],'blank shipment count leaves known box stock intact');
  assert.deepEqual(snapshot([receipt,sell(receipt,1,0)],receipt.id),[100,1,100],'zero cartons leaves known box stock intact');
  console.log('PASS: raw shipment cent/box overdraft, zero-kg cartons, unrecorded vs zero boxes, same-day kg and carton count reconciliation');
}
checkRawShipmentLedger();
const stocks=stockRows(receipts),before=JSON.stringify({receipts,stocks}),summary=group(stocks,receipts);
assert.equal(summary.length,1);assert.equal(summary[0].stock,2313.93);assert.equal(summary[0].stockBoxes,101);
assert.equal(summary[0]._workOrderStockRows.length,10);assert.equal(summary[0].stockRowId,'');assert.equal(summary[0].proddate,'');
assert.equal(summary[0].inboundDate,'2026-10-20');
for(const field of ['date','trader','traderId','labelProductId','product','lot','price','stockLocation','origin','packunit','brand','factoryNo','grade','storage','note','stockNote']){
  const rows=receipts.slice(0,2).map(row=>({...row}));rows[1][field]=field==='price'?5301:'different';
  assert.equal(group(stockRows(rows),rows).length,2,'Separate different '+field);
}
const manual=receipts.slice(0,2).map(({_pdaRawRequestId,...row})=>row);
assert.equal(group(stockRows(manual),manual).length,2,'Ordinary inventory must not be merged');
assert.equal(group(stockRows(receipts.map(row=>({...row,type:'생산입고'}))),receipts).length,10,'Production rows remain independent');
const full=allocate(summary[0],2313.93,101);
assert.equal(full.length,10);assert.equal(full.reduce((sum,row)=>sum+Math.round(row.inputWeight*100),0),231393);
assert.equal(full.reduce((sum,row)=>sum+row.boxCount,0),101);
full.forEach(row=>{assert.equal(row.inputWeight,row.stock.stock);assert.equal(row.boxCount,row.stock.stockBoxes);});
const partial=allocate(summary[0],500,21);
assert.deepEqual(Array.from(partial,row=>row.boxCount),[4,16,1]);
assert.equal(partial.reduce((sum,row)=>sum+Math.round(row.inputWeight*100),0),50000);
partial.forEach(row=>assert(row.inputWeight>0&&row.inputWeight<=row.stock.stock));
const allBoxesPartialKg=allocate(summary[0],500,101);
assert.equal(allBoxesPartialKg.length,10);assert.equal(allBoxesPartialKg.reduce((sum,row)=>sum+row.boxCount,0),101);
assert.equal(allBoxesPartialKg.reduce((sum,row)=>sum+Math.round(row.inputWeight*100),0),50000);
assert(allocate(summary[0],500,null).every(row=>row.boxCount===null));
assert(allocate(summary[0],500,0).every(row=>row.boxCount===0));
const moreKgThanBoxSources=allocate(summary[0],500,1);
assert.equal(moreKgThanBoxSources.reduce((sum,row)=>sum+Math.round(row.inputWeight*100),0),50000);
assert.equal(moreKgThanBoxSources.reduce((sum,row)=>sum+row.boxCount,0),1);
for(const [weight,boxes] of [[0,null],[-1,null],[2313.94,101],[.001,null],[500,102],[.01,101],[500,-1]])assert.throws(()=>allocate(summary[0],weight,boxes));
assert.equal(JSON.stringify({receipts,stocks}),before,'Display grouping/allocation must not mutate stock or barcode receipts');
const unknown=group(stocks.map((row,i)=>({...row,stockBoxes:i?row.stockBoxes:null})),receipts)[0];
assert.equal(unknown.stockBoxes,null);assert.throws(()=>allocate(unknown,2313.93,101));
assert(allocate(unknown,2313.93,null).every(row=>row.boxCount===null));
// Regression: 127.84KG remains in source rows whose boxes were already used.
const currentBalances=[[338.33,14],[356.61,16],[41,0],[45.41,0],[256.55,12],[22.72,1],[16.16,0],[35.71,7],[11.44,0],[13.83,0]];
const remainingTransactions=[...receipts,...receipts.flatMap((receipt,i)=>{
  const [weight,boxCount]=currentBalances[i],used=Math.round((receipt.weight-weight)*100)/100;
  return used?[{...receipt,id:'qa-prior-use-'+i,type:'사용',weight:used,boxCount:receipt.boxCount-boxCount,stockUnitPrice:5300}]:[];
})];
const remainingStocks=stockRows(remainingTransactions),remainingBundle=group(remainingStocks,remainingTransactions)[0];
assert.equal(remainingBundle.stock,1137.76);assert.equal(remainingBundle.stockBoxes,50);
const remainingBefore=JSON.stringify({remainingTransactions,remainingStocks});
const remainingFull=allocate(remainingBundle,1137.76,50);
assert.equal(remainingFull.length,10);
remainingFull.forEach(row=>{assert.equal(Math.round(row.inputWeight*100),Math.round(row.stock.stock*100));assert.equal(row.boxCount,row.stock.stockBoxes)});
assert.equal(remainingFull.filter(row=>row.boxCount===0).reduce((sum,row)=>sum+Math.round(row.inputWeight*100),0),12784);
const completed=stockRows([...remainingTransactions,...remainingFull.map((allocation,i)=>({...allocation.stock,id:'qa-completed-use-'+i,
  date:'2026-10-20',type:'사용',weight:allocation.inputWeight,boxCount:allocation.boxCount,stockUnitPrice:5300}))]);
assert(completed.every(row=>Math.abs(row.stock)<.005&&row.stockBoxes===0),'Production consumes each source exactly, including its zero-box remainder');
for(const [weight,boxCount] of [[1000,50],[1100,1],[500,21],[127.84,0],[127.84,null]]){
  const result=allocate(remainingBundle,weight,boxCount);
  assert.equal(result.reduce((sum,row)=>sum+Math.round(row.inputWeight*100),0),Math.round(weight*100));
  if(boxCount===null)assert(result.every(row=>row.boxCount===null));
  else assert.equal(result.reduce((sum,row)=>sum+row.boxCount,0),boxCount);
  result.forEach(row=>{assert(row.inputWeight>0&&Math.round(row.inputWeight*100)<=Math.round(row.stock.stock*100));if(row.boxCount!==null)assert(row.boxCount<=row.stock.stockBoxes)});
}
assert.throws(()=>allocate(remainingBundle,1137.77,50));assert.throws(()=>allocate(remainingBundle,1137.76,51));
assert.equal(JSON.stringify({remainingTransactions,remainingStocks}),remainingBefore);
// Uneven source weights, including a 0.01KG source, must stay in bounds after rounding.
const uneven={_workOrderStockRows:[{key:'a',proddate:'2026-01-01',stock:.01,stockBoxes:0},{key:'b',proddate:'2026-01-02',stock:10,stockBoxes:3}]};
const rounded=allocate(uneven,.02,3);assert.deepEqual(Array.from(rounded,row=>[row.inputWeight,row.boxCount]),[[.01,0],[.01,3]]);
let randomState=20261119;
const randomInt=max=>{randomState=(Math.imul(randomState,1664525)+1013904223)>>>0;return randomState%max};
for(let trial=0;trial<150;trial++){
  const sources=Array.from({length:1+randomInt(12)},(_,i)=>({key:'qa-source-'+i,proddate:'2026-01-'+String(i+1).padStart(2,'0'),stock:(1+randomInt(30000))/100,stockBoxes:randomInt(20)}));
  const capacity=sources.reduce((sum,row)=>sum+Math.round(row.stock*100),0),count=sources.reduce((sum,row)=>sum+row.stockBoxes,0);
  const target=Math.max(sources.length,1+randomInt(capacity)),wanted=randomInt(count+1);
  const result=allocate({_workOrderStockRows:sources},target/100,wanted);
  assert.equal(result.reduce((sum,row)=>sum+Math.round(row.inputWeight*100),0),target);
  assert.equal(result.reduce((sum,row)=>sum+row.boxCount,0),wanted);
  assert.equal(new Set(result.map(row=>row.stock.key)).size,result.length);
  result.forEach(row=>{assert(row.inputWeight>0&&Math.round(row.inputWeight*100)<=Math.round(row.stock.stock*100));assert(row.boxCount>=0&&row.boxCount<=row.stock.stockBoxes)});
}
console.log('PASS: 1137.76KG/50-box mixed remainders, full/partial/zero/unknown counts, per-source capacities, exact ledger posting and cent rounding');
console.log('PASS: same receipt conditions -> one 101-box choice, exact sums, date/barcode/source preservation, identity boundaries, FIFO partial/full and explicit zero/unknown boxes');
const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<main></main>');});
async function confirmStock(page){
  await page.locator('#tsp-search-all').press('Enter');
  // The picker schedules focus on the box field in the next frame.
  await page.evaluate(()=>new Promise(requestAnimationFrame));
}
async function checkSavedMemberEdit(page){
  const saved=await page.evaluate(()=>{
    resetFixture();
    const raw={type:'입고',date:'2026-12-21',product:'차돌양지',lot:'QA-LOT',stockLocation:'가공장',
      brand:'TEYS',origin:'호주산',price:13500,_pdaAction:'receive',_pdaRawRequestId:'qa-receive'};
    const receipts=[[41.95,2],[19.59,1],[37.73,2]].map(([weight,boxCount],i)=>({...raw,id:'in-'+i,
      stockRowId:'raw-'+i,proddate:'2026-08-'+(25+i),weight,boxCount}));
    const finished={id:'made',type:'생산입고',date:'2026-12-20',proddate:'2026-12-20',stockRowId:'made',
      product:'차돌양지(작업)',stockLocation:'가공장',lot:raw.lot,price:13938,weight:1.32,boxCount:1};
    transactions=userTransactions=[{...receipts[0],price:0},finished];
    stockMap=DBMTStockLedger.calculate(transactions);
    const inputs=['raw-0','made'].map((id,i)=>{
      const stock=bulkOutboundStockOptions().find(s=>s.stockRowId===id);
      return {sourceStockKey:stock.key,sourceStock:workOrderStockSnapshot(stock),inputWeight:i?1.32:35,boxCount:i?1:2};
    });
    workOrders=[{id:'qa-existing',date:'2026-12-22',product:finished.product,lot:raw.lot,sourceInputs:inputs,inputWeight:36.32,inputBoxCount:3}];
    editWorkOrder('qa-existing');
    // A price correction and two more receipts have put the original row inside a bundle.
    transactions=userTransactions=[receipts[1],finished,receipts[2],receipts[0]];
    stockMap=DBMTStockLedger.calculate(transactions);
    window.DBMTInventorySync={state:()=> 'ready',beforeSave:async()=>true};
    const bundle=workOrderStockOptions().find(s=>s._workOrderStockRows);
    return {key:inputs[0].sourceStockKey,stock:bundle.stock,boxes:bundle.stockBoxes};
  });
  assert.equal(saved.stock,99.27);assert.equal(saved.boxes,5);
  await page.locator('#wo-title').fill('변경된 작업명');
  const order=await page.evaluate(async()=>{await saveWorkOrder();return workOrders[0];});
  assert.equal(order.title,'변경된 작업명',await page.evaluate(()=>alerts.at(-1)));
  assert.deepEqual(order.sourceInputs.map(i=>[i.sourceStock.stockRowId,i.inputWeight,i.boxCount]),[['raw-0',35,2],['made',1.32,1]]);
  assert.equal(order.sourceInputs[0].sourceStockKey,saved.key);
  assert.equal(order.sourceInputs[0].sourceStock.price,13500);
  assert.equal(order.sourceInputs[0].sourceStock.stock,41.95);
  assert.equal(order.inputWeight,36.32);assert.equal(order.inputBoxCount,3);
  await checkSavedReceiptKeysAndLimits(page);
  await page.evaluate(()=>editWorkOrder('qa-existing'));
  const row=page.locator('#wo-source-rows .wo-source-row').first();
  await row.locator('.wo-input-weight').fill('41.96');
  assert.equal(await page.evaluate(()=>collectWorkOrderForm()),null);
  assert.match(await page.evaluate(()=>alerts.pop()),/현재 재고 41\.95 KG/);
  await row.locator('.wo-input-weight').fill('34');
  await row.locator('.wo-input-box-count').fill('3');
  assert.equal(await page.evaluate(()=>collectWorkOrderForm()),null);
  assert.match(await page.evaluate(()=>alerts.pop()),/현재 재고 2박스/);
  await row.locator('.wo-input-box-count').fill('2');
  const edited=await page.evaluate(()=>collectWorkOrderForm());
  assert.equal(edited.sourceInputs[0].sourceStockKey,saved.key);
  assert.equal(edited.sourceInputs[0].inputWeight,34);
  await page.evaluate(()=>{
    const changed=Object.values(stockMap).find(s=>s.stockRowId==='raw-0');
    changed.stockArrivalDate='2026-12-22';
    stockMap={...stockMap};
  });
  assert.equal(await page.evaluate(()=>collectWorkOrderForm()),null,'A new arrival at the same site has a different stock key');
  await page.evaluate(()=>{
    alerts.pop();
    transactions=userTransactions=transactions.filter(t=>t.stockRowId!=='raw-0');
    stockMap=DBMTStockLedger.calculate(transactions);
  });
  assert.equal(await page.evaluate(()=>collectWorkOrderForm()),null,'Other receipts with the same LOT must not replace a missing source');
  await page.evaluate(()=>{alerts.pop();delete window.DBMTInventorySync;});
  console.log('PASS: saved individual stock inside a later PDA group, updated price, original weight/box limits and missing source');
}
async function checkSavedReceiptKeysAndLimits(page){
  const result=await page.evaluate(()=>{
    const ledger=stockMap,orders=workOrders;
    const [first,second]=['raw-0','raw-1'].map(id=>{
      const stock=bulkOutboundStockOptions().find(s=>s.stockRowId===id);
      return {sourceStockKey:stock.key,sourceStock:workOrderStockSnapshot(stock),inputWeight:5,boxCount:1};
    });
    const open=inputs=>{
      workOrders=[{...orders[0],sourceInputs:inputs,inputWeight:5*inputs.length,inputBoxCount:inputs.length}];
      editWorkOrder(orders[0].id);
    };
    const collect=()=>collectWorkOrderForm()?.sourceInputs.map(s=>[s.sourceStock.stockRowId,s.inputWeight,s.boxCount])||null;
    const keys=['','wo-receipt:stale',second.sourceStockKey].map(key=>{
      open([{...first,sourceStockKey:key,sourceStock:{...first.sourceStock,key}}]);
      const input=collectWorkOrderForm()?.sourceInputs[0];
      return [input?.sourceStock.stockRowId,input?.sourceStockKey];
    });
    open([first,second]);
    const [row]=workOrderSourceRows(),weight=row.querySelector('.wo-input-weight'),boxes=row.querySelector('.wo-input-box-count');
    const update=(a,b)=>{stockMap={...ledger,[first.sourceStockKey]:{...ledger[first.sourceStockKey],stock:a,stockBoxes:b}};};
    const original=collect();
    update(1,2);
    const insufficientKg=collect();
    update(10,0);
    stockMap[second.sourceStockKey]={...ledger[second.sourceStockKey],stockBoxes:2};
    const insufficientBoxes=collect();
    update(1,1);
    weight.value='20.60';
    const overKg=collect();
    weight.value='20.59';boxes.value='3';
    const overBoxes=collect();
    boxes.value='2';
    const changed=collect();
    delete stockMap[first.sourceStockKey];stockMap={...stockMap};
    weight.value='10';
    const missing=collect();
    stockMap=ledger;workOrders=orders;alerts.length=0;
    return {keys,original,insufficientKg,insufficientBoxes,overKg,overBoxes,changed,missing};
  });
  assert.deepEqual(result,{
    keys:Array(3).fill(['raw-0','row|raw-0|가공장']),original:[['raw-0',5,1],['raw-1',5,1]],
    insufficientKg:null,insufficientBoxes:null,overKg:null,overBoxes:null,
    changed:[['raw-0',1,1],['raw-1',19.59,1]],missing:null
  });
  console.log('PASS: exact source IDs over stale keys, saved PDA bundle member limits, reallocation only within original receipts');
}
async function checkFullWeightInput(page){
  await page.evaluate(()=>{
    resetFixture();
    const raw={id:'qa-in',stockRowId:'qa-raw',type:'입고',date:'2026-12-11',product:'목전지',lot:'QA-RAW',
      stockLocation:'가공장',weight:930.64,boxCount:50,price:4406};
    transactions=userTransactions=[raw,{...raw,id:'qa-use',date:'2026-12-15',type:'사용',weight:719.87},
      {...raw,id:'qa-made',stockRowId:'qa-product',type:'생산입고',product:'목전지(작업)',lot:'QA-MADE',weight:2.96,boxCount:1}];
    stockMap=DBMTStockLedger.calculate(transactions);
    window.DBMTInventorySync={state:()=> 'ready',beforeSave:async()=>true};
    const stock=bulkOutboundStockOptions().find(s=>s.stockRowId==='qa-product');
    workOrders=[{id:'qa-full',date:'2026-12-17',product:stock.product,lot:stock.lot,inputWeight:2.96,inputBoxCount:1,
      sourceInputs:[{sourceStockKey:stock.key,sourceStock:workOrderStockSnapshot(stock),inputWeight:2.96,boxCount:1}]}];
    editWorkOrder('qa-full');
    addWorkOrderSourceRow();
    selectWorkOrderStock(bulkOutboundStockOptions().find(s=>s.stockRowId==='qa-raw').key,workOrderSourceRows()[1].querySelector('.wo-stock-search'));
  });
  const weight=page.locator('#wo-source-rows .wo-input-weight').nth(1);
  assert.equal(await weight.inputValue(),'210.77');
  await weight.fill('210.78');
  assert.equal(await page.evaluate(()=>collectWorkOrderForm()),null);
  assert.match(await page.evaluate(()=>alerts.pop()),/현재 재고 210\.77 KG보다 투입량이 큽니다/);
  await weight.fill('210.77');
  const order=await page.evaluate(async()=>{await saveWorkOrder();delete window.DBMTInventorySync;return workOrders[0];});
  assert.deepEqual(order.sourceInputs.map(i=>[i.inputWeight,i.boxCount]),[[2.96,1],[210.77,0]]);
  assert.equal(order.inputWeight,213.73);
  console.log('PASS: work-order edit accepts the full 930.64 - 719.87 kg remainder at zero boxes and rejects 0.01 kg extra');
}
async function checkCarryOrderEdits(page){
  const inherited=await page.evaluate(()=>{
    resetFixture();
    transactions=seed.slice(0,3).map((receipt,i)=>({...receipt,product:i===1?'부채살(작업)':'부채살',lot:'801121204574',brand:'CASINO'}));
    userTransactions=transactions;
    stockMap=DBMTStockLedger.calculate(transactions);
    const inputs=transactions.slice(0,2).map((receipt,i)=>{
      const stock=bulkOutboundStockOptions().find(row=>row.stockRowId===receipt.stockRowId);
      return {sourceStockKey:stock.key,sourceStock:{...workOrderStockSnapshot(stock),brand:'CASINO',customOriginalField:i},
        inputWeight:i===0?112.33:0.86,boxCount:null};
    });
    workOrders=[{id:'qa-carried',date:'2026-12-07',product:'부채살(작업)',lot:'801121204574',sourceInputs:inputs,
      sourceStock:inputs[0].sourceStock,sourceStockKey:inputs[0].sourceStockKey,inputWeight:113.19,inputBoxCount:null,
      _carryoverFrom:{id:'qa-parent',date:'2026-12-06',requestId:'qa-request'}}];
    const write=DBMTWorkOrders.write;
    DBMTWorkOrders.write=async(row,version)=>{
      const previous=workOrders.find(order=>order.id===row.id);
      // Mirror the deployed RPC's upgrade on first edit of a previously carried order.
      const saved=structuredClone(row);
      saved._carryoverFrom.lockedSourceCount=previous._carryoverFrom.lockedSourceCount??previous.sourceInputs.length;
      return write(saved,version);
    };
    editWorkOrder('qa-carried');
    return structuredClone(inputs);
  });
  const rows=page.locator('#wo-source-rows .wo-source-row');
  const add=page.locator('#wo-add-source');
  const reopen=async()=>{await page.locator('#wo-save-btn').click();await page.waitForFunction(()=>!workOrderSaving && !document.querySelector('#wo-edit-id').value);await page.evaluate(()=>editWorkOrder('qa-carried'));};
  const assertLock=async(index,locked)=>{
    for(const selector of ['.wo-stock-search','.wo-source-stock button','.wo-input-weight','.wo-input-box-count','.wo-remove']){
      assert.equal(await rows.nth(index).locator(selector).isDisabled(),locked,selector+' on row '+index);
    }
  };
  assert.equal(await rows.count(),2);
  await assertLock(0,true);await assertLock(1,true);
  assert(await add.isEnabled());
  await add.click();await assertLock(2,false);
  await rows.nth(2).locator('.wo-source-stock button').click();
  const candidates=await page.evaluate(()=>txnStockPickerRows.flatMap(row=>(row._workOrderStockRows||[row]).map(s=>s.stockRowId)));
  assert.deepEqual(candidates,['qa-raw-source-2'],'the picker excludes exactly the carried originals');
  await confirmStock(page);
  await rows.nth(2).locator('.wo-input-weight').fill('7.5');
  await rows.nth(2).locator('.wo-input-box-count').fill('1');
  await reopen();
  let saved=await page.evaluate(()=>workOrders[0]);
  assert.deepEqual(saved.sourceInputs.slice(0,2),inherited,'all original carry snapshot fields survive save');
  assert.equal(saved.inputWeight,120.69);assert.equal(saved.inputBoxCount,null);
  assert.equal(saved.sourceInputs[2].sourceStock.stockRowId,'qa-raw-source-2');
  assert.equal(saved.sourceInputs[2].boxCount,1);
  assert.equal(await page.evaluate(()=>DBMTWorkOrderStockGroups.workOrderInputs(workOrders[0].sourceInputs,transactions).length),2,'fixture includes a PDA bundle crossing the carry boundary');
  assert.equal(await rows.count(),3,'same PDA receipt group must stay separate across the carry boundary');
  await assertLock(0,true);await assertLock(1,true);await assertLock(2,false);
  await rows.nth(2).locator('.wo-input-weight').fill('5.75');
  await rows.nth(2).locator('.wo-input-box-count').fill('0');
  await reopen();
  saved=await page.evaluate(()=>workOrders[0]);
  assert.deepEqual(saved.sourceInputs.slice(0,2),inherited);
  assert.equal(saved.inputWeight,118.94);assert.equal(saved.sourceInputs[2].boxCount,0);
  await rows.nth(2).locator('.wo-remove').click();
  await reopen();
  saved=await page.evaluate(()=>workOrders[0]);
  assert.deepEqual(saved.sourceInputs,inherited);
  assert.equal(saved.inputWeight,113.19);assert.equal(saved._carryoverFrom.lockedSourceCount,2);
  await assertLock(0,true);await assertLock(1,true);
  console.log('PASS: legacy carry migration, exact unchanged 112.33 + 0.86 kg prefix, same-lot and PDA group exclusion, adding/editing/deleting only new material through the work-order form');
}
async function checkManualWorkOrderBoxes(page){
  // Load the real picker only here. Earlier tests also exercise the legacy form without it.
  await page.setViewportSize({width:1440,height:1000});
  await page.addStyleTag({content:fs.readFileSync(path.join(root,'styles/work-order-output-lots.css'),'utf8')});
  await page.evaluate(()=>{
    window.getSupabasePassword=()=> 'qa-token';
    window.SUPABASE_ENABLED_KEY='qa-inventory';
    window.DBMTAuth={isPersonal:()=>true,can:()=>true};
    window.DBMTInventorySync={state:()=> 'ready',check:async()=>true,beforeSave:async()=>true};
    window.boxWrites=[];
    window.boxRows=[];
    window.sbRpc=async(name,{p_token,p_sources})=>{
      if(name!=='dbmt_erp_work_material_boxes'||p_token!=='qa-token'||!Array.isArray(p_sources))throw new Error('Unexpected work order lookup');
      return {ok:true,rows:structuredClone(boxRows.filter(b=>p_sources.some(s=>s.stockRowId===b.stockRowId)))};
    };
    DBMTWorkOrders.write=async(row,version,remove,selection)=>{
      boxWrites.push(structuredClone({row,version,remove,selection}));
      workOrders=[structuredClone(row)];
    };
  });
  for(const file of ['work-order-box-dialog.js','work-order-boxes.js']){
    await page.addScriptTag({content:fs.readFileSync(path.join(root,file),'utf8')});
  }
  const dialog=page.locator('dialog.wo-box-dialog');
  const options=dialog.locator('.wo-box-option input');
  const submit=dialog.locator('.wo-box-submit');
  const save=page.locator('#wo-save-btn');
  const closeWait=async()=>{
    await dialog.waitFor({state:'detached'});
    await page.waitForFunction(()=>!workOrderSaving);
  };
  await page.evaluate(()=>{
    resetFixture();
    alerts.length=0;
    const raw={type:'입고',date:'2026-10-20',product:'QA 원료육',lot:'QA-LOT',stockLocation:'가공장',weight:4,boxCount:1,
      origin:'국내산',price:5000,_pdaAction:'receive',_pdaRawRequestId:'qa-scanned'};
    transactions=userTransactions=['first','second'].map((id,i)=>({...raw,id,stockRowId:id,proddate:'2026-10-1'+i}));
    stockMap=DBMTStockLedger.calculate(transactions);
    boxRows=transactions.map(t=>({stockRowId:t.stockRowId,stockArrivalDate:'',quantity:4,heldWeight:4,
      packages:[{kind:'raw',barcode:'QA-'+t.id,weight:4,revision:2}]}));
    selectWorkOrderStock(workOrderStockOptions()[0].key,workOrderSourceRows()[0].querySelector('.wo-stock-search'));
  });
  await page.locator('#wo-product').fill('QA 생산품');
  const row=page.locator('#wo-source-rows .wo-source-row').first();
  await row.locator('.wo-box-pick').click();
  await dialog.waitFor();
  assert.equal(await options.count(),2);
  // Identical weights deliberately make FIFO pick the wrong member if selection is lost.
  await dialog.locator('.wo-box-option').filter({hasText:'QA-first'}).locator('input').uncheck();
  await dialog.locator('.wo-box-option').filter({hasText:'QA-second'}).locator('input').check();
  await submit.click();
  await closeWait();
  assert.equal(Number(await row.locator('.wo-input-weight').inputValue()),4);
  assert.equal(await row.locator('.wo-input-box-count').inputValue(),'1');
  assert.equal(await page.evaluate(()=>boxWrites.length),0,'Choosing a box does not write or reserve it');
  await save.click();
  await page.waitForFunction(()=>!workOrderSaving);
  const direct=await page.evaluate(()=>boxWrites[0]);
  assert.ok(direct,await page.evaluate(()=>alerts.at(-1)));
  assert.deepEqual(direct.row.sourceInputs.map(s=>[s.sourceStock.stockRowId,s.inputWeight,s.boxCount]),[['second',4,1]]);
  assert.equal(direct.remove,false);
  assert.ok(direct.selection.requestId);
  assert.deepEqual(direct.selection.boxes,[{barcode:'QA-second',stockRowId:'second',stockArrivalDate:'',revision:2}]);

  // Reopen an already saved manual order. Only the 10.88 kg line needs product label reservations.
  await page.evaluate(()=>{
    resetFixture();
    const base={product:'삼겹살(작업)',lot:'QA-REUSE',date:'2026-12-22',type:'생산입고',price:6400,origin:'스페인',stockLocation:'가공장'};
    transactions=userTransactions=[
      {...base,id:'raw',stockRowId:'raw',product:'삼겹살',type:'입고',weight:92.93,boxCount:6},
      {...base,id:'split',stockRowId:'split',weight:10.88,boxCount:2,stockNote:'에이치더블'},
      {...base,id:'loose',stockRowId:'loose',weight:9,boxCount:3,stockNote:'에이치더블(3k/B)'}];
    stockMap=DBMTStockLedger.calculate(transactions);
    const inputs=transactions.map((t,i)=>{
      const s=bulkOutboundStockOptions().find(stock=>stock.stockRowId===t.stockRowId);
      return {sourceStock:workOrderStockSnapshot(s),sourceStockKey:s.key,inputWeight:[35.54,10.88,3][i],boxCount:[3,2,1][i]};
    });
    workOrders=[{id:'qa-reuse',date:'2026-12-27',product:base.product,title:'QA 재투입',lot:base.lot,
      sourceInputs:inputs,sourceStock:inputs[0].sourceStock,sourceStockKey:inputs[0].sourceStockKey,inputWeight:49.42,inputBoxCount:6}];
    boxRows=[{stockRowId:'split',stockArrivalDate:'',quantity:10.88,heldWeight:10.88,packages:[
      {kind:'split',barcode:'QA-A',revision:5,weight:10},{kind:'split',barcode:'QA-B',revision:6,weight:0.88}]}];
    editWorkOrder('qa-reuse');
  });
  await page.locator('#wo-editor').screenshot({path:path.join(artifacts,'work-box-editor.png')});
  await page.evaluate(()=>{
    window.availableRow=boxRows[0];
    boxRows=[{...availableRow,quantity:0,reserved:10.88,heldWeight:0,packages:[]}];
  });
  await save.click();
  await page.waitForFunction(()=>!workOrderSaving);
  assert.match(await page.evaluate(()=>alerts.pop()),/예약/);
  assert.equal(await page.evaluate(()=>boxWrites.length),1,'Cannot reuse boxes reserved by another worker');
  await page.evaluate(()=>{boxRows=[availableRow];});
  await save.click();
  await dialog.waitFor();
  await dialog.screenshot({path:path.join(artifacts,'work-box-review.png')});
  assert.equal(await dialog.locator('.wo-box-group').count(),1);
  assert.equal(await dialog.locator('input:checked').count(),2,'Preselect both boxes only for exact full consumption');
  await options.first().uncheck();
  assert.equal(await submit.isDisabled(),true);
  await dialog.locator('.wo-box-cancel').click();
  await closeWait();
  assert.equal(await page.evaluate(()=>boxWrites.length),1,'Cancellation must not save the draft');
  assert.equal(await page.locator('#wo-edit-id').inputValue(),'qa-reuse');
  await save.click();
  await dialog.waitFor();
  await options.first().check();
  await options.last().check();
  await submit.click();
  await closeWait();
  const writes=await page.evaluate(()=>boxWrites);
  assert.equal(writes.length,2,await page.evaluate(()=>alerts.at(-1)));
  const edited=writes[1];
  assert.equal(edited.version,'qa-version');
  assert.equal(edited.remove,false);
  assert.equal(edited.row.id,'qa-reuse');
  assert.equal(edited.row.inputWeight,49.42);
  assert.equal(edited.row.inputBoxCount,6);
  assert.deepEqual(edited.row.sourceInputs.map(s=>[s.sourceStock.stockRowId,s.inputWeight,s.boxCount]),
    [['raw',35.54,3],['split',10.88,2],['loose',3,1]]);
  assert.ok(edited.selection.requestId);
  assert.notEqual(edited.selection.requestId,direct.selection.requestId);
  assert.deepEqual(edited.selection.boxes.map(b=>[b.stockRowId,b.stockArrivalDate,b.barcode,b.revision]).sort(),
    [['split','','QA-A',5],['split','','QA-B',6]]);
  console.log('PASS: explicit PDA box selection within a receipt group and 10.88kg split-label review, cancellation, exact weights and versioned save');
}
async function checkAppendToPickedOrder(page){
  // Exercise the actual locked editor. The write and box lookup stubs above remain local.
  await page.addScriptTag({content:fs.readFileSync(path.join(root,'work-order-picks.js'),'utf8')});
  const locked=await page.evaluate(()=>{
    resetFixture();
    alerts.length=boxWrites.length=0;
    const raw={type:'입고',date:'2026-12-28',product:'QA 돈등심',lot:'QA-PICKED',stockLocation:'가공장',
      origin:'미국산',price:5300,_pdaAction:'receive',_pdaRawRequestId:'qa-picked-receipt'};
    const old=[[514.16,23],[557,24]].map(([weight,boxCount],i)=>({...raw,id:'picked-'+i,
      stockRowId:'picked-'+i,proddate:'2026-12-1'+i,weight,boxCount}));
    transactions=userTransactions=[...old,
      {id:'manual',stockRowId:'manual',date:raw.date,type:'입고',product:'추가수기육',lot:'QA-MANUAL',
        stockLocation:'가공장',origin:raw.origin,price:5300,weight:7.5,boxCount:1},
      {...raw,id:'extra',stockRowId:'extra',product:'추가스캔육',lot:'QA-SCAN',weight:6.5,boxCount:1}];
    stockMap=DBMTStockLedger.calculate(transactions);
    const inputs=old.map(t=>{
      const stock=bulkOutboundStockOptions().find(s=>s.stockRowId===t.stockRowId);
      return {sourceStockKey:stock.key,sourceStock:{...workOrderStockSnapshot(stock),stockBoxes:null},
        inputWeight:t.weight,boxCount:t.boxCount,_pdaPick:true};
    });
    workOrders=[{id:'qa-picked',date:'2026-12-29',product:'QA 돈등심(작업)',title:'기존 투입 유지',lot:raw.lot,
      outputLotSelectionVersion:1,outputLots:[raw.lot],defaultOutputLot:raw.lot,
      sourceInputs:inputs,sourceStock:inputs[0].sourceStock,sourceStockKey:inputs[0].sourceStockKey,inputWeight:1071.16,inputBoxCount:47}];
    boxRows=[...old.map(t=>({stockRowId:t.stockRowId,quantity:0,reserved:t.weight,heldWeight:0,packages:[]})),
      {stockRowId:'extra',quantity:6.5,heldWeight:6.5,packages:[{kind:'raw',barcode:'QA-EXTRA',weight:6.5,revision:4}]}];
    editWorkOrder('qa-picked');
    return inputs;
  });
  const rows=page.locator('#wo-source-rows .wo-source-row'),add=page.locator('#wo-add-source');
  const assertLocked=async count=>{
    assert.equal(await rows.count(),count);
    assert(await add.isEnabled());
    assert(await page.locator('#wo-pda-waiting').isDisabled());
    assert(await page.locator('#wo-date').evaluate(el=>el.readOnly));
    for(let i=0;i<count;i++){
      for(const selector of ['.wo-stock-search','.wo-source-stock button','.wo-input-weight','.wo-input-box-count','.wo-remove'])
        assert(await rows.nth(i).locator(selector).isDisabled(),selector+' must be locked for saved row '+i);
      assert.equal(await rows.nth(i).locator('.wo-box-pick:enabled').count(),0);
    }
  };
  const append=async product=>{
    await add.click();
    const search=rows.last().locator('.wo-stock-search');
    assert(await search.evaluate(el=>el===document.activeElement));
    await search.fill(product);await search.press('Enter');
    assert.equal(await page.locator('#tsp-result-body tr[data-tsp-index]').count(),1);
    await confirmStock(page);
    assert(await rows.last().locator('.wo-input-box-count').evaluate(el=>el===document.activeElement));
  };
  const save=async index=>{
    await page.locator('#wo-save-btn').click();await page.waitForFunction(()=>!workOrderSaving);
    const write=await page.evaluate(i=>boxWrites[i],index);
    assert.ok(write,await page.evaluate(()=>alerts.at(-1)));
    assert.equal(write.version,'qa-version');
    assert.equal(write.row.id,'qa-picked');
    assert.deepEqual(write.row.sourceInputs.slice(0,locked.length),locked);
    assert.deepEqual(write.row.outputLots,['QA-PICKED']);
    return write;
  };
  await assertLocked(1);
  assert.equal(await rows.first().locator('.wo-input-box-count').inputValue(),'47');
  assert.equal(await rows.first().locator('.wo-input-weight').inputValue(),'1071.16');
  await append('추가수기육');
  await rows.last().locator('.wo-input-weight').fill('7.25');
  const manual=await save(0);
  assert.equal(manual.selection,undefined);
  assert.equal(manual.row.inputWeight,1078.41);assert.equal(manual.row.inputBoxCount,48);
  assert.equal(manual.row.sourceInputs[2].sourceStock.stockRowId,'manual');
  await page.evaluate(()=>editWorkOrder('qa-picked'));
  await assertLocked(2);
  await append('추가스캔육');
  await rows.last().locator('.wo-box-pick').click();
  const dialog=page.locator('dialog.wo-box-dialog');
  assert.equal(await dialog.locator('.wo-box-option').count(),1);
  await dialog.locator('.wo-box-option input').check();
  await dialog.locator('.wo-box-submit').click();await dialog.waitFor({state:'detached'});
  const scanned=await save(1);
  assert.deepEqual(scanned.row.sourceInputs.slice(0,3),manual.row.sourceInputs);
  assert.equal(scanned.row.inputWeight,1084.91);assert.equal(scanned.row.inputBoxCount,49);
  assert.deepEqual(scanned.selection.boxes,[{stockRowId:'extra',stockArrivalDate:'',barcode:'QA-EXTRA',revision:4}]);
  assert(await page.locator('#wo-pda-waiting').isEnabled(),'Reset must release the editor lock');

  // Reuse the original stock ID, with one further unreserved carton on the same receipt.
  await page.evaluate(()=>{
    workOrders[0].sourceInputs.at(-1)._pdaPick=true;
    transactions=userTransactions=transactions.map(t=>t.id==='picked-0'?{...t,weight:522.66,boxCount:24}:t);
    stockMap=DBMTStockLedger.calculate(transactions);
    boxRows[0]={...boxRows[0],quantity:8.5,heldWeight:8.5,packages:[{kind:'raw',barcode:'QA-NEW',weight:8.5,revision:9}]};
    editWorkOrder('qa-picked');
  });
  await assertLocked(3);
  await append('QA 돈등심');
  await rows.last().locator('.wo-box-pick').click();
  assert.equal(await dialog.locator('.wo-box-option').count(),1);
  await dialog.locator('.wo-box-option').filter({hasText:'QA-NEW'}).locator('input').check();
  await dialog.locator('.wo-box-submit').click();await dialog.waitFor({state:'detached'});
  const same=await save(2);
  assert.equal(same.row.inputWeight,1093.41);assert.equal(same.row.inputBoxCount,50);
  assert.equal(same.row.sourceInputs.at(-1).sourceStock.stockRowId,'picked-0');
  assert.equal(same.row.sourceInputs.at(-1).inputWeight,8.5);
  assert.deepEqual(same.selection.boxes,[{stockRowId:'picked-0',stockArrivalDate:'',barcode:'QA-NEW',revision:9}]);
  console.log('PASS: locked 47-box PDA group survives manual and registered-box appends, including a new carton on the same receipt.');
}
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true,executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.evaluate(markup=>{const template=document.createElement('template');template.innerHTML=markup;
      for(const id of ['p-workorders','txn-stock-picker-modal'])document.body.append(template.content.querySelector('#'+id));
      document.getElementById('p-workorders').classList.add('active');
    },html);
    await page.addStyleTag({content:fs.readFileSync(path.join(root,'styles/main.css'),'utf8')});
    for(const file of ['stock-locations.js','stock-ledger.js','work-order-stock-groups.js','label-product-selection.js'])await page.addScriptTag({content:fs.readFileSync(path.join(root,file),'utf8')});
    await page.addScriptTag({content:`
      const seed=${JSON.stringify(receipts)};
      let transactions=structuredClone(seed),userTransactions=transactions,workOrders=[],stockMap=DBMTStockLedger.calculate(transactions),busy=false;
      const STOCK_LOCATION_DEFAULT='가공장',STOCK_LOCATION_SECONDARY='물류창고',labelProducts=[],LBL_DEFAULTS={},EXCEL_TRANSACTIONS=[];
      const normalizeStockLocation=v=>v||STOCK_LOCATION_DEFAULT,stockLocationKey=v=>String(v||STOCK_LOCATION_DEFAULT),normalizeOriginName=v=>v||'';
      const parseAppNumber=v=>Number(v)||0,stockDateKey=v=>v||'',bulkOutboundKeyFromValues=(p,l,o,pack,date,price,loc,id,arrival)=>DBMTStockLedger.arrivalKey(['row',encodeURIComponent(id),loc].join('|'),arrival);
      const getStockMap=()=>stockMap;
      let bulkOutboundStockOptionsCacheMap=null,bulkOutboundStockOptionsCacheRows=null;
      const htmlEscape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
      const jsArg=v=>htmlEscape(JSON.stringify(v)),priceKey=v=>String(v??'').replace(/\\s/g,'').toLowerCase();
      const bulkOutboundSearchKey=priceKey,bulkOutboundIdentityKey=priceKey,samePriceText=(a,b)=>priceKey(a)===priceKey(b),sameOriginText=samePriceText;
      const bulkOutboundSearchText=row=>Object.values(row).join(' '),getTxnStockSearchOptions=()=>bulkOutboundStockOptions();
      const localDateString=()=> '2026-10-20',nationalPartNameForCode=()=>'',normalizeLabelProductTaxType=()=> '면세';
      const inferLabelMeatType=()=> '돼지고기',labelCrossFacilityNoticeFromText=()=>'';
      const fmtLblDate=v=>v,buildLabelBody=()=>'',labelSizeConfigByKey=()=>({widthCm:7,previewW:264,previewH:378,scale:1,label:'7x10'});
      const workOrderId=()=> 'qa-group-order',toast=()=>{},showPage=()=>{};
      window.alerts=[];window.alert=message=>alerts.push(message);
      ${['parseOptionalBoxCount','boxCountDisplay','totalRecordedBoxes','bulkOutboundStockOptions'].map(source).join('\n')}
      ${block('window.workOrderEditVersion=null;','function inferLabelMeatType(')}
      window.DBMTWorkOrders={versionFor:()=> 'qa-version',refresh:()=>Promise.resolve(),write:async row=>{workOrders=[structuredClone(row)];renderWorkOrders();}};
      ${block('let txnStockPickerRows =','function selectTxnStock(')}
      ${block('function workOrderSourceInputs(order){','// 📦 품목관리 (labelProducts)')}
      function refreshWorkOrderPreview(){}
      function resetFixture(){transactions=structuredClone(seed);stockMap=DBMTStockLedger.calculate(transactions);workOrders=[];resetWorkOrderForm();}
      initWorkOrderForm();
    `});
    for(const file of ['label-lots.js','work-order-output-lots.js'])await page.addScriptTag({content:fs.readFileSync(path.join(root,file),'utf8')});
    const row=i=>page.locator('#wo-source-rows .wo-source-row').nth(i);
    const open=async(i=0)=>{await row(i).locator('.wo-stock-search').fill('QA 돈등심');await row(i).locator('.wo-stock-search').press('Enter');};
    await open();assert.equal(await page.locator('#tsp-result-body tr[data-tsp-index]').count(),1);
    assert.match(await page.locator('#tsp-result-body').innerText(),/2313\.93 KG.*101 박스/s);
    for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.locator('#txn-stock-picker-modal .edit-modal').screenshot({path:path.join(artifacts,'picker-'+width+'.png')});}
    await confirmStock(page);
    assert.equal(await row(0).locator('.wo-input-weight').inputValue(),'2313.93');assert.equal(await row(0).locator('.wo-input-box-count').inputValue(),'101');
    await page.locator('#wo-product').fill('QA 생산품');
    await page.locator('#wo-editor').screenshot({path:path.join(artifacts,'editor-group.png')});
    const fullOrder=await page.evaluate(()=>collectWorkOrderForm());assert(fullOrder);
    assert.equal(fullOrder.sourceInputs.length,10);assert.equal(fullOrder.inputWeight,2313.93);assert.equal(fullOrder.inputBoxCount,101);
    fullOrder.sourceInputs.forEach(input=>{assert(!input.sourceStockKey.startsWith('wo-receipt:'));assert(input.sourceStock.stockRowId);assert(!('_workOrderStockRows' in input.sourceStock));});
    assert.equal(new Set(fullOrder.sourceInputs.map(input=>input.sourceStock.stockRowId)).size,10);
    await page.locator('#wo-save-btn').click();await page.waitForFunction(()=>workOrders.length===1&&!workOrderSaving);
    await page.evaluate(()=>editWorkOrder(workOrders[0].id));
    assert.equal(await page.locator('#wo-source-rows .wo-source-row').count(),1,'Saved group restores as one input row');
    assert.deepEqual(await page.evaluate(()=>collectWorkOrderForm().sourceInputs),fullOrder.sourceInputs,'Reopening must not change print-locked source snapshots or order');
    await row(0).locator('.wo-input-weight').fill('500');
    const keptBoxes=await page.evaluate(()=>collectWorkOrderForm());assert(keptBoxes);assert.equal(keptBoxes.inputBoxCount,101);assert.equal(keptBoxes.inputWeight,500);
    await row(0).locator('.wo-input-box-count').fill('21');
    const part=await page.evaluate(()=>collectWorkOrderForm());assert(part);assert.equal(part.inputWeight,500);assert.equal(part.inputBoxCount,21);assert.equal(part.sourceInputs.length,3);
    assert.equal(part.sourceInputs.reduce((sum,input)=>sum+Math.round(input.inputWeight*100),0),50000);
    await page.evaluate(()=>addWorkOrderSourceRow());
    await open(1);assert.equal(await page.locator('#tsp-result-body tr[data-tsp-index]').count(),0,'Every selected group member must be excluded');
    await page.evaluate(()=>closeTxnStockPicker(false));await row(0).locator('.wo-remove').click();await open(0);
    assert.equal(await page.locator('#tsp-result-body tr[data-tsp-index]').count(),1,'Removing a group releases all members');
    await page.evaluate(()=>closeTxnStockPicker(false));
    // An old order selected only one source; the remaining sources form a separate selectable group.
    await page.evaluate(()=>{resetFixture();const stock=bulkOutboundStockOptions()[0];const existing={id:'qa-legacy-partial',date:'2026-10-20',product:'QA 생산품',lot:stock.lot,inputWeight:10,
      sourceStock:workOrderStockSnapshot(stock),sourceInputs:[{sourceStockKey:stock.key,sourceStock:workOrderStockSnapshot(stock),inputWeight:10,boxCount:1}]};workOrders=[existing];editWorkOrder(existing.id);addWorkOrderSourceRow();});
    await open(1);assert.equal(await page.locator('#tsp-result-body tr[data-tsp-index]').count(),1);
    assert.equal(await page.evaluate(()=>txnStockPickerRows[0]._workOrderStockRows.length),9);
    await confirmStock(page);
    const disjoint=await page.evaluate(()=>collectWorkOrderForm());assert(disjoint);assert.equal(disjoint.sourceInputs.length,10);assert.equal(new Set(disjoint.sourceInputs.map(input=>input.sourceStock.stockRowId)).size,10);
    await page.evaluate(()=>{resetFixture();const inputs=bulkOutboundStockOptions().slice(0,2).map(stock=>{
      const snapshot=workOrderStockSnapshot(stock);delete snapshot.key;
      return {sourceStockKey:stock.key,sourceStock:snapshot,inputWeight:10,boxCount:1};});
      workOrders=[{id:'qa-old-keys',date:'2026-10-20',product:'QA 생산품',lot:seed[0].lot,inputWeight:20,sourceInputs:inputs}];
      editWorkOrder('qa-old-keys');addWorkOrderSourceRow();});
    assert.equal(await row(0).locator('.wo-input-weight').inputValue(),'20');
    await open(1);assert.equal(await page.evaluate(()=>txnStockPickerRows[0]._workOrderStockRows.length),8,'Legacy sourceStockKey-only snapshots still exclude their exact originals');
    await page.evaluate(()=>closeTxnStockPicker(false));
    await page.evaluate(()=>{resetFixture();});await open();
    await page.evaluate(()=>{const key=Object.keys(stockMap)[0];stockMap={...stockMap,[key]:{...stockMap[key],stock:stockMap[key].stock-1}};});
    await page.locator('#tsp-search-all').press('Enter');assert.equal(await row(0).locator('.wo-stock-key').inputValue(),'','Changed group data requires a fresh confirmation');
    await page.evaluate(()=>closeTxnStockPicker(false));
    await page.evaluate(()=>{resetFixture();transactions[0].note='다른 업체 스펙';stockMap=DBMTStockLedger.calculate(transactions);});await open();
    assert.equal(await page.locator('#tsp-result-body tr[data-tsp-index]').count(),2,'Different notes/specifications remain separate');
    await page.evaluate(()=>closeTxnStockPicker(false));
    await page.evaluate(records=>{resetFixture();transactions=records;userTransactions=records;stockMap=DBMTStockLedger.calculate(userTransactions);},remainingTransactions);
    await open();await confirmStock(page);
    assert.equal(await row(0).locator('.wo-input-weight').inputValue(),'1137.76');assert.equal(await row(0).locator('.wo-input-box-count').inputValue(),'50');
    await page.locator('#wo-product').fill('QA 잔량 생산품');
    const remainingOrder=await page.evaluate(()=>collectWorkOrderForm());assert(remainingOrder,await page.evaluate(()=>alerts.at(-1)));assert.equal(remainingOrder.sourceInputs.length,10);
    assert.equal(remainingOrder.inputWeight,1137.76);assert.equal(remainingOrder.inputBoxCount,50);
    assert.equal(remainingOrder.sourceInputs.filter(input=>input.boxCount===0).reduce((sum,input)=>sum+Math.round(input.inputWeight*100),0),12784);
    await page.locator('#wo-save-btn').click();await page.waitForFunction(()=>workOrders.length===1&&!workOrderSaving);
    await page.evaluate(()=>editWorkOrder(workOrders[0].id));
    assert.deepEqual(await page.evaluate(()=>collectWorkOrderForm().sourceInputs),remainingOrder.sourceInputs,'Reopened mixed-box work order keeps every original source');
    await row(0).locator('.wo-input-weight').fill('1000');
    const editedRemainder=await page.evaluate(()=>collectWorkOrderForm());assert(editedRemainder);assert.equal(editedRemainder.inputWeight,1000);assert.equal(editedRemainder.inputBoxCount,50);
    await page.locator('#wo-editor').screenshot({path:path.join(artifacts,'zero-box-remainders.png')});
    await checkSavedMemberEdit(page);
    await checkFullWeightInput(page);
    await page.addScriptTag({content:fs.readFileSync(path.join(root,'work-order-carryover.js'),'utf8')});
    await checkCarryOrderEdits(page);
    await checkManualWorkOrderBoxes(page);
    await checkAppendToPickedOrder(page);
    assert.deepEqual(await page.evaluate(()=>seed),receipts);assert.deepEqual(errors,[]);
    console.log('PASS: real work-order popup -> one choice, keyboard selection, one editor row, original-source-only saves, immutable edit round trip, exact partial quantities/boxes, duplicate exclusion/release, legacy partial selection, stale confirmation and 1440/390px layouts');
    console.log('Artifacts: '+artifacts);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;server.close();});
