/* Fictional in-memory data only. Browser checks use an isolated DOM and mock saves. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const repo = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');

function source(name) {
  const match = html.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`));
  assert.ok(match, `Missing function ${name}`);
  return match[0];
}
function section(start, end) {
  const at = html.indexOf(start), stop = html.indexOf(end, at);
  assert.ok(at >= 0 && stop > at, `Missing section ${start} / ${end}`);
  return html.slice(at, stop);
}
const stockFunctions = [
  'localDateString', 'normProdDate', 'priceKey', 'priceProductKey', 'samePriceText', 'samePriceProductText',
  'normalizeOriginName', 'originKey', 'sameOriginText', 'normalizeStockLocation', 'stockLocationKey', 'getTxnStockLocation',
  'parseAppNumber', 'stockPriceKey', 'stockDateKey', 'stockMapKey', 'sameStockIdentity', 'getTxnUnitPrice',
  'getStockTxnProddate', 'stockLedgerDateKey', 'parseOptionalBoxCount', 'boxCountDisplay', 'getStockMap', 'invalidateStockMap', 'htmlEscape', 'jsArg'
];
const stockSource = ['stock-locations.js','stock-ledger.js'].map(file=>fs.readFileSync(path.join(repo,file),'utf8')).join('\n') + '\n' + stockFunctions.map(source).join('\n');
const common = {
  product: '가상 돈등심 생산품', productId: 'qa-product', labelProductId: 'qa-product',
  origin: '국내산', lot: 'QA-LOT-0001', packunit: '5 KG', price: 6000,
  stockLocation: '가공장', proddate: '2026-09-13', stockProddate: '2026-09-13'
};
const incoming = (id, weight, note) => ({...common, date: '2026-09-13', type: '생산입고',
  _isProdOut: true, _prodId: 'qa-production', weight, stockRowId: id, stockNote: note});
const trackedInbound = (id, weight, price) => ({...common, date: '2026-09-13', type: '입고',
  weight, price, amount: weight * price, stockRowId: id, stockTrackingVersion: '1'});
const consume = (id, weight, type = '출고', extra = {}) => ({...common, date: '2026-09-14', type,
  weight, price: type === '출고' ? 9000 : common.price, stockUnitPrice: common.price, stockRowId: id, ...extra});

function harness(rows = []) {
  const context = {console, performance, setTimeout, clearTimeout};
  vm.createContext(context);
  vm.runInContext(`
    var STOCK_LOCATION_DEFAULT='가공장', EXCEL_STOCK=[], labelProducts=[], userProdEntries=[];
    var _stockMapCache=null, userTransactions=${JSON.stringify(rows)};
    var DBMT_PERF={record:()=>{}};
    function normalizeLabelProductTaxType(value){return value;}
    function setStockExportEnabled(){}
    ${stockSource}
  `, context);
  return context;
}
function buckets(ctx, asOf = '') { return Object.values(ctx.getStockMap(asOf)); }
function row(ctx, id, location = '가공장', asOf = '') {
  const found = buckets(ctx, asOf).filter(item => (item.stockRowId || '') === id && item.stockLocation === location);
  assert.equal(found.length, 1, `Expected one bucket for row ${id || '(legacy)'} at ${location}`);
  return found[0];
}

function testSameDayStockOrder() {
  const date = '2026-09-14';
  const source = 'same-day-production';
  const receipt = {...incoming(source, 507.78, '가상 제품'), id:'tx_prod_label_qa_out_0', date, boxCount:51};
  const shipment = {...consume(source, 85), id:'tx_manual_qa', boxCount:8};
  const splits = [1,2,3].map(number=>({...consume(source, 0, '재고조정'),
    id:`tx_label_split_qa_${number}`, _labelWeightSplitId:`qa-${number}`, boxCount:1}));
  const neighbor = {...incoming('independent-production', 25, '다른 재고행'), boxCount:5};
  const legacy = {...trackedInbound('', 40, 6000), boxCount:8};
  const legacyShipment = {...consume('', 10), boxCount:2};
  const ctx = harness();
  function setRows(entries){
    ctx.userTransactions = entries;
    ctx.invalidateStockMap();
  }
  function assertStock(id, weight, boxes, asOf = ''){
    const stock = row(ctx, id, '가공장', asOf);
    assert.deepEqual([Number(stock.stock.toFixed(2)),stock.stockBoxes],[weight,boxes]);
  }
  function testOrder(prefix, remaining){
    if(remaining.length){
      remaining.forEach((entry,index)=>testOrder([...prefix,entry],remaining.filter((_,i)=>i!==index)));
      return;
    }
    const [first,second,...rest] = prefix;
    setRows([first,legacyShipment,second,neighbor,...rest,legacy]);
    assertStock(source,422.78,46);
    assertStock('independent-production',25,5);
    assertStock('',30,6);
  }
  // Different same-day payload orders, including the server's date/ID order.
  testOrder([], [...splits,shipment,receipt]);
  assertStock(source,422.78,46,date);
  assert.equal(buckets(ctx,'2026-09-13').some(stock=>stock.stockRowId===source),false);

  for(const count of [null, undefined, '']){
    setRows([...splits,{...shipment,boxCount:count},receipt]);
    assertStock(source,422.78,54);
  }
  setRows([...splits,shipment,{...receipt,boxCount:null}]);
  assertStock(source,422.78,null);

  // Put the receipt first without shuffling a same-day physical count across movements.
  const baselineSource = 'same-day-baseline';
  setRows([
    consume(baselineSource,20),
    {...consume(baselineSource,0,'박스기준'),boxCountAfter:8},
    {...consume(baselineSource,10),boxCount:1},
    {...incoming(baselineSource,100,''),date,boxCount:10}
  ]);
  assertStock(baselineSource,70,7);

  // Same-day legacy transfers must still follow their receipt after a note edit,
  // and a second transfer must debit the destination reached by the first.
  const oldReceipt={...trackedInbound('',20,6000),date,boxCount:4,_serverAudit:{savedAt:date+'T12:00:00Z'}};
  const oldKey=place=>ctx.stockMapKey(common.product,common.lot,6000,common.origin,common.packunit,common.proddate,place);
  const move=(from,to,hour)=>({...consume('',10,'재고이동'),date,boxCount:2,stockLocation:from,fromLocation:from,toLocation:to,
    transferBatchId:'qa-batch-'+hour,transferBatchSavedAt:date+'T'+hour+':00:00Z',transferSourceLedgerKey:oldKey(from)});
  setRows([move('물류창고','물류창고(동부축산)','10'),move('가공장','물류창고','09'),oldReceipt]);
  assertStock('',10,2);
  assert.equal(row(ctx,'','물류창고').stockBoxes,0);
  assert.equal(row(ctx,'','물류창고(동부축산)').stockBoxes,2);
  const neighborReceipt={...oldReceipt,product:common.product+'(작업)',weight:40,boxCount:8};
  setRows([neighborReceipt,oldReceipt,move('가공장','물류창고','09')]);
  const sourceBucket=buckets(ctx).find(stock=>stock.product===common.product && stock.stockLocation==='가공장');
  const otherBucket=buckets(ctx).find(stock=>stock.product===neighborReceipt.product);
  assert.deepEqual([sourceBucket.stock,sourceBucket.stockBoxes,otherBucket.stock,otherBucket.stockBoxes],[10,2,40,8]);
  console.log('PASS: same-day production receipt and box split before deductions, all payload permutations, true missing counts, source isolation, cutoff and physical baseline');
}

function testLogic() {
  const provisional = harness([
    {...consume('pending-original',10),_pdaProvisional:true,stockUnitPrice:null},
    {...trackedInbound('pending-return',5,0),_pdaProvisional:true}
  ]);
  assert.equal(buckets(provisional).length,0,'Uncompleted labels are physical pending movements, not negative or free stock');
  provisional.userTransactions=[incoming('actual-production',20,''),consume('actual-production',10),trackedInbound('pending-return',5,5000)];
  provisional.invalidateStockMap();
  assert.equal(row(provisional,'actual-production').stock,10);
  assert.equal(row(provisional,'pending-return').stock,5);
  const boxLedger = harness([
    {...trackedInbound('boxes-A', 100, 5000), boxCount:10},
    {...trackedInbound('legacy-B', 30, 5000)},
    {...consume('boxes-A', 20), boxCount:2},
    {...consume('boxes-A', 10, '재고이동', {fromLocation:'가공장',toLocation:'물류창고'}), boxCount:1}
  ]);
  assert.equal(boxLedger.parseOptionalBoxCount(''), null, 'Blank means unrecorded, not zero');
  assert.equal(boxLedger.parseOptionalBoxCount('0'), 0, 'Explicit zero remains a recorded value');
  assert.ok(Number.isNaN(boxLedger.parseOptionalBoxCount('1.5')));
  assert.ok(Number.isNaN(boxLedger.parseOptionalBoxCount('-1')));
  assert.equal(row(boxLedger, 'boxes-A').stockBoxes, 7);
  assert.equal(row(boxLedger, 'boxes-A', '물류창고').stockBoxes, 1);

  // The server orders same-day rows by ID, which can put an outbound scan before its transfer.
  const warehouseReceipt={...trackedInbound('warehouse-source',20,6000),date:'2026-09-14',stockLocation:'물류창고',boxCount:4};
  const stagedTransfer=consume('warehouse-source',10,'재고이동',{
    stockLocation:'물류창고',fromLocation:'물류창고',toLocation:'가공장',boxCount:2,_pdaAction:'transfer',
    _serverAudit:{savedAt:'2026-09-14T01:00:00Z'}
  });
  const factoryShipment=consume('warehouse-source',5,'출고',{
    boxCount:1,_serverAudit:{savedAt:'2026-09-14T02:00:00Z'}
  });
  const pdaTransfer=harness([warehouseReceipt,factoryShipment,stagedTransfer]);
  assert.deepEqual([row(pdaTransfer,'warehouse-source','물류창고').stock,row(pdaTransfer,'warehouse-source','물류창고').stockBoxes],[10,2]);
  assert.deepEqual([row(pdaTransfer,'warehouse-source').stock,row(pdaTransfer,'warehouse-source').stockBoxes],[5,1]);
  const pdaReturn={...stagedTransfer,stockLocation:'가공장',fromLocation:'가공장',toLocation:'물류창고',
    weight:5,boxCount:1,_serverAudit:{savedAt:'2026-09-14T03:00:00Z'}};
  pdaTransfer.userTransactions=[pdaReturn,warehouseReceipt,factoryShipment,stagedTransfer];
  pdaTransfer.invalidateStockMap();
  const warehouseReturnRows=buckets(pdaTransfer).filter(s=>s.stockRowId==='warehouse-source' && s.stockLocation==='물류창고');
  assert.deepEqual(Array.from(warehouseReturnRows,s=>[s.stockArrivalDate,s.stock,s.stockBoxes]).sort(),[['',10,2],['2026-09-14',5,1]]);
  assert.deepEqual([row(pdaTransfer,'warehouse-source').stock,row(pdaTransfer,'warehouse-source').stockBoxes],[0,0]);

  const finishedReceipt={...incoming('finished-transfer',20,''),date:'2026-09-14',boxCount:4,
    _serverAudit:{savedAt:'2026-09-14T03:00:00Z'}};
  const finishedTransfer={...stagedTransfer,stockRowId:'finished-transfer',stockLocation:'가공장',
    fromLocation:'가공장',toLocation:'물류창고'};
  const finishedShipment={...factoryShipment,stockRowId:'finished-transfer',stockLocation:'물류창고'};
  const finished=harness([finishedShipment,finishedTransfer,finishedReceipt]);
  assert.deepEqual([row(finished,'finished-transfer').stock,row(finished,'finished-transfer').stockBoxes],[10,2]);
  assert.deepEqual([row(finished,'finished-transfer','물류창고').stock,row(finished,'finished-transfer','물류창고').stockBoxes],[5,1]);

  const unknownWarehouseBoxes=harness([
    {...warehouseReceipt,weight:0.01,boxCount:null},
    {...stagedTransfer,weight:0.01,boxCount:1}
  ]);
  assert.equal(row(unknownWarehouseBoxes,'warehouse-source','물류창고').stock,0);
  assert.equal(row(unknownWarehouseBoxes,'warehouse-source','물류창고').stockBoxes,null);
  assert.equal(row(unknownWarehouseBoxes,'warehouse-source').stock,0.01);
  assert.equal(row(unknownWarehouseBoxes,'warehouse-source').stockBoxes,1,'The scanner confirms the transferred box even when the receipt count is missing');
  console.log('PASS: PDA transfers in both directions preserve source KG, scanned boxes and same-day shipments');

  const startedLegacy = harness([
    trackedInbound('old-stock', 100, 5000),
    consume('old-stock', 20),
    {...common,date:'2026-09-15',type:'박스기준',stockRowId:'old-stock',weight:0,boxCountAfter:8},
    {...consume('old-stock', 10),date:'2026-09-16',boxCount:2}
  ]);
  assert.equal(row(startedLegacy, 'old-stock').stock, 70, 'A box baseline never changes weight stock');
  assert.equal(row(startedLegacy, 'old-stock').stockBoxes, 6, 'Future box movements start from the counted balance');
  assert.equal(row(startedLegacy, 'old-stock', '가공장', '2026-09-14').stockBoxes, null, 'History before the baseline stays unknown');
  assert.equal(row(boxLedger, 'legacy-B').stockBoxes, null, 'Historical missing boxes stay unknown');
  assert.equal(row(boxLedger, 'boxes-A', '가공장', '2026-09-13').stockBoxes, 10);
  boxLedger.userTransactions.push(consume('boxes-A', 5)); boxLedger.invalidateStockMap();
  assert.equal(row(boxLedger, 'boxes-A').stockBoxes, 7, 'A weight-only shipment keeps the previous box count');
  boxLedger.userTransactions.push(consume('boxes-A', 5, '사용')); boxLedger.invalidateStockMap();
  assert.equal(row(boxLedger, 'boxes-A').stockBoxes, null, 'Unrecorded production consumption still makes that location unknown');
  assert.equal(row(boxLedger, 'boxes-A', '물류창고').stockBoxes, 1);

  for (const notes of [['삼성웰스토리 / 3mm', '일반 / 5mm'], ['같은 비고', '같은 비고'], ['', '']]) {
    const ctx = harness([incoming('row-A', 30, notes[0]), incoming('row-B', 70, notes[1])]);
    assert.equal(buckets(ctx).length, 2, 'Each production line remains independent regardless of note');
    assert.equal(row(ctx, 'row-A').stock, 30);
    assert.equal(row(ctx, 'row-B').stock, 70);
    ctx.userTransactions.push(consume('row-A', 20)); ctx.invalidateStockMap();
    assert.equal(row(ctx, 'row-A').stock, 10);
    assert.equal(row(ctx, 'row-A').total_out, 20);
    assert.equal(row(ctx, 'row-B').stock, 70);
    assert.equal(row(ctx, 'row-A').stockNote, notes[0]);
    assert.equal(row(ctx, 'row-B').stockNote, notes[1]);
    assert.equal(row(ctx, 'row-A', '가공장', '2026-09-13').stock, 30, 'Historical cutoffs retain row identity');
  }

  const operations = harness([incoming('row-A', 30, '3mm'), incoming('row-B', 70, '5mm'),
    consume('row-A', 20), consume('row-B', 7, '사용'),
    consume('row-B', 13, '재고이동', {fromLocation: '가공장', toLocation: '물류창고', stockNote: '5mm'}),
    consume('row-A', -2, '재고조정', {stockNote: '3mm'})]);
  assert.equal(row(operations, 'row-A').stock, 8);
  assert.equal(row(operations, 'row-B').stock, 50);
  assert.equal(row(operations, 'row-B').total_use, 7);
  assert.equal(row(operations, 'row-B', '물류창고').stock, 13);
  assert.equal(row(operations, 'row-B', '물류창고').stockNote, '5mm');
  operations.userTransactions.push(consume('row-B', 3, '출고', {stockLocation: '물류창고'}));
  operations.invalidateStockMap();
  assert.equal(row(operations, 'row-B', '물류창고').stock, 10);
  assert.equal(row(operations, 'row-B').stock, 50, 'Destination sales must not consume the source branch');

  const deficit = harness([incoming('row-A', 30, ''), incoming('row-B', 70, ''), consume('row-A', 35)]);
  assert.equal(row(deficit, 'row-A').stock, -5, 'An overdraw remains attached to the selected production line');
  assert.equal(row(deficit, 'row-B').stock, 70, 'An overdraw never falls through to another line');

  const legacy = harness([incoming('', 40, ''), incoming('row-A', 30, '신규'), incoming('row-B', 70, '신규'), consume('', 15)]);
  assert.equal(row(legacy, '').stock, 25);
  assert.equal(row(legacy, 'row-A').stock, 30);
  assert.equal(row(legacy, 'row-B').stock, 70);
  legacy.userTransactions.push(consume('', 50)); legacy.invalidateStockMap();
  assert.equal(row(legacy, '').stock, -25, 'Historical untagged consumption stays in the legacy bucket');
  assert.equal(row(legacy, 'row-A').stock, 30);
  assert.equal(row(legacy, 'row-B').stock, 70);

  // From the rollout onward, ordinary inbound rows receive the same permanent
  // source ID as production rows. A selected source cannot spill into another
  // batch that happens to have the same product and LOT at a different cost.
  const inbound = harness([
    trackedInbound('stock-A', 0.34, 13839),
    trackedInbound('stock-B', 7.8, 14238),
    consume('stock-B', 7.8, '사용', {price: 14238, stockUnitPrice: 14238}),
    consume('stock-A', 0.34, '사용', {price: 13839, stockUnitPrice: 13839})
  ]);
  assert.equal(row(inbound, 'stock-A').stock, 0, 'The earlier residual remains tied to its inbound source');
  assert.equal(row(inbound, 'stock-B').stock, 0, 'The later batch is consumed only by its own source ID');

  const corrected = harness([trackedInbound('purchase-A', 100, 5100), trackedInbound('purchase-B', 20, 5200),
    consume('purchase-A', 10, '출고', {price:9000,stockUnitPrice:5100}),
    consume('purchase-A', 15, '사용', {price:5100,stockUnitPrice:5100}),
    consume('purchase-A', 30, '재고이동', {price:5100,stockUnitPrice:5100,fromLocation:'가공장',toLocation:'물류창고'})]);
  const correctedKeys = Object.keys(corrected.getStockMap()).sort();
  const linkedSnapshots = JSON.stringify(corrected.userTransactions.slice(2));
  corrected.userTransactions[0].price = 4900;
  corrected.userTransactions[0].amount = 490000;
  corrected.invalidateStockMap();
  assert.deepEqual(Object.keys(corrected.getStockMap()).sort(), correctedKeys);
  assert.equal(row(corrected, 'purchase-A').stock, 45);
  assert.equal(row(corrected, 'purchase-A', '물류창고').stock, 30);
  assert.equal(row(corrected, 'purchase-A').price, 4900);
  assert.equal(row(corrected, 'purchase-A', '물류창고').price, 4900);
  assert.equal(row(corrected, 'purchase-B').price, 5200);
  assert.equal(JSON.stringify(corrected.userTransactions.slice(2)), linkedSnapshots, 'Purchase correction preserves historical sale/use/move snapshots');

  const edit = harness([incoming('row-A', 30, '옛 비고'), incoming('row-B', 70, '유지'), consume('row-A', 20, '출고', {stockNote: '옛 비고'})]);
  const beforeKeys = Object.keys(edit.getStockMap()).sort();
  edit.userTransactions[0].stockNote = '삼성웰스토리 / 거래처 수정 / 3mm';
  edit.userTransactions = [edit.userTransactions[1], edit.userTransactions[0], edit.userTransactions[2]];
  edit.invalidateStockMap();
  assert.deepEqual(Object.keys(edit.getStockMap()).sort(), beforeKeys, 'Changing notes and row order must preserve stock keys');
  assert.equal(row(edit, 'row-A').stock, 10);
  assert.equal(row(edit, 'row-A').stockNote, '삼성웰스토리 / 거래처 수정 / 3mm', 'The production note is authoritative over stale outbound snapshots');
  console.log('PASS: independent production and inbound rows, blank/duplicate notes, exact outbound/use/transfer/adjustment allocation, overdraw isolation, legacy isolation, date cutoffs and note edits');
}

function testPublicStockPresentation() {
  const pickerColumns = section('function refreshTxnStockPickerColumns(', 'function refreshTxnStockPickerFilterOptions()');
  const pickerRows = section('function renderTxnStockPicker(', 'function syncTxnStockPickerSelection(');
  const pickerSummary = section('function syncTxnStockPickerSelection(', 'function setTxnStockPickerIndex(');
  const stockRender = section('function renderStock(){', 'function stockPersonalCan(');
  const stockReport = fs.readFileSync(path.join(repo, 'stock-report.js'), 'utf8');
  const mobileAdmin = fs.readFileSync(path.join(repo, 'mobile-admin.html'), 'utf8');

  assert.match(pickerColumns, /: ['`]<th>품목명<\/th><th>브랜드<\/th><th>이력번호<\/th>/,
    'The normal transaction stock picker shows brand instead of package unit');
  assert.match(pickerRows, /<td>\$\{htmlEscape\(meta\.brand \|\| '-'\)\}<\/td>/,
    'The normal transaction stock picker renders the selected stock brand');
  assert.doesNotMatch(pickerRows, /관리번호/, 'The stock picker must not expose its internal row ID');
  assert.doesNotMatch(pickerSummary, /관리번호/, 'The selected stock summary must not expose its internal row ID');
  assert.doesNotMatch(source('bulkOutboundStockLabel'), /관리번호/, 'Outbound stock labels must not expose internal row IDs');
  assert.doesNotMatch(source('workOrderStockLabel'), /관리번호/, 'Work-order stock labels must not expose internal row IDs');
  assert.doesNotMatch(stockRender, /비고 \/ 관리번호|\$\{s\.stockRowId \?/, 'The desktop stock list shows notes only, never its internal row ID');
  assert.doesNotMatch(stockReport, /관리번호:/, 'The A4 stock report must not expose internal row IDs');
  assert.doesNotMatch(mobileAdmin, /관리번호 \$\{text\(row\.stockRowId\)\}/, 'The mobile stock list must not expose internal row IDs');
  assert.doesNotMatch(html, /'비고','관리번호'/, 'The stock CSV must not export internal row IDs');
  console.log('PASS: stock picker uses brand and all public stock views keep internal row IDs hidden');
}

async function testTransactionFlows(page, artifacts) {
  await page.evaluate(markup => {
    const template = document.createElement('template'); template.innerHTML = markup;
    for (const id of ['p-transactions', 'stock-adjust-modal']) document.querySelector('main').append(template.content.querySelector('#' + id));
    document.getElementById('p-production').classList.remove('active');
    document.getElementById('p-transactions').classList.add('active');
    document.getElementById('t-origin-managed').style.display = 'none';
    document.getElementById('t-origin-display').style.display = '';
  }, html);
  const names = [
    'getTProduct', 'getTOrigin', 'getTStorage', 'getTPackunit', 'getTLabelProductId', 'getTStockLocation',
    'getKnownStockLocations', 'stockLocationOptionsHtml', 'refreshLocationSelectOptions',
    'getTMoveFromLocation', 'getTMoveToLocation', 'getEditingTransaction', 'stockOptionFromTransaction',
    'bulkOutboundIdentityKey', 'bulkOutboundKeyFromValues', 'bulkOutboundStockOptions', 'sameBulkOutboundStockOption',
    'outboundStockOptionsForEdit', 'availableStockForEdit', 'availableBoxesForEdit', 'ensureOutProductOption', 'bulkOutboundStockLabel',
    'parseTransactionUnitPrice', 'selectTxnStock', 'addTransaction', 'addBulkOutboundRow', 'addBulkOutboundRows', 'clearBulkOutbound',
    'selectBulkOutboundStock', 'refreshBulkOutboundPrice', 'updateBulkOutboundAmount',
    'getOutboundPriceSuggestion', 'findPriceRow', 'getFilteredTransactions',
    'outboundStockSnapshot', 'retainSelectedTxnStock','bulkOutboundShipmentStockOptions', 'buildBulkOutboundTransactions', 'saveBulkOutbound',
    'openStockAdjust', 'closeStockAdjust', 'updateStockAdjustPermissions', 'calcStockAdjustDiff', 'saveStockAdjust'
  ];
  await page.addScriptTag({content: `
    var _editTxnId=null, bulkOutboundStockOptionsCacheMap=null, bulkOutboundStockOptionsCacheRows=null, prices=[];
    var outboundSnapshotCache=null, bulkOutboundShipmentOptionsSource=null, bulkOutboundShipmentOptionsCache=null;
    var savedTransactionCalls=[], adjustCalls=[], DBMTAuth={getSessionToken:()=> 'isolated-token',can:()=>true};
    function getTxnStockSearchOptions(){return outboundStockOptionsForEdit(getEditingTransaction());}
    function autoFillTxnPrice(){}
    function clearTransactionForm(){_editTxnId=null;}
    function renderTransactions(){}
    function updateProductList(){}
    function updateOutProductList(){}
    function showTransactionSaveStatus(){}
    function stockPersonalCan(){return true;}
    function stockCanAdjustCurrent(){return true;}
    function safeLocalStorageSet(){}
    function markLocalCoreChanged(){invalidateStockMap();}
    function renderStock(){}
    async function saveTransactionRows(rows){savedTransactionCalls.push(JSON.parse(JSON.stringify(rows)));invalidateStockMap();}
    async function sbRpc(name, body){adjustCalls.push({name,body});return {ok:true,transaction:body.p_record};}
    ${names.map(source).join('\n')}
    refreshLocationSelectOptions();
  `});
  for(const id of ['t-move-from','t-move-to']){
    const options=await page.locator('#'+id+' option').evaluateAll(nodes=>nodes.map(node=>[node.value,node.textContent]));
    assert.deepEqual(options.filter(([key])=>key.startsWith('물류창고')),[
      ['물류창고','물류창고(한국푸드)'],['물류창고(동부축산)','물류창고(동부축산)']
    ]);
  }
  await page.evaluate(rows => {userTransactions = rows; userProdEntries = []; invalidateStockMap();}, [
    {...incoming('action-A', 30, '삼성 / 3mm'),boxCount:3,welstorySpecId:'food-pork'},
    {...incoming('action-B', 70, '일반 / 5mm'),boxCount:7,welstorySpecId:'food-rib'}
  ]);
  await page.evaluate(() => {
    document.getElementById('t-date').value = '2026-09-14';
    document.getElementById('t-type').value = '출고';
    selectTxnStock(bulkOutboundStockOptions().find(item => item.stockRowId === 'action-A').key);
    document.getElementById('t-trader').value = '가상 납품처';
    document.getElementById('t-weight').value = '20';
    document.getElementById('t-box-count').value = '2';
    document.getElementById('t-price').value = '9000';
  });
  await page.evaluate(() => addTransaction());
  let saved = await page.evaluate(() => savedTransactionCalls);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].type, '출고');
  assert.equal(saved[0].stockRowId, 'action-A');
  assert.equal(saved[0].stockNote, '삼성 / 3mm');
  assert.equal(saved[0].welstorySpecId,'food-pork');
  assert.equal(saved[0].boxCount, 2);
  assert.equal(await page.evaluate(() => Object.values(getStockMap()).find(item => item.stockRowId === 'action-A').stockBoxes), 1);
  assert.equal(await page.evaluate(() => Object.values(getStockMap()).find(item => item.stockRowId === 'action-A').stock), 10);
  await page.evaluate(() => {
    document.getElementById('t-type').value = '재고이동';
    selectTxnStock(bulkOutboundStockOptions().find(item => item.stockRowId === 'action-B').key);
    document.getElementById('t-move-to').value = '물류창고';
    document.getElementById('t-weight').value = '13';
    document.getElementById('t-box-count').value = '1';
  });
  await page.evaluate(() => addTransaction());
  saved = await page.evaluate(() => savedTransactionCalls);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].type, '재고이동');
  assert.equal(saved[1].stockRowId, 'action-B');
  assert.equal(saved[1].stockNote, '일반 / 5mm');
  assert.equal(saved[1].fromLocation, '가공장'); assert.equal(saved[1].toLocation, '물류창고');
  assert.equal(await page.evaluate(() => Object.values(getStockMap()).find(item => item.stockRowId === 'action-B' && item.stockLocation === '물류창고').stock), 13);
  assert.equal(await page.evaluate(() => Object.values(getStockMap()).find(item => item.stockRowId === 'action-B' && item.stockLocation === '물류창고').stockBoxes), 1);
  await page.evaluate(() => {
    document.getElementById('bulk-out-date').value = '2026-09-14';
    document.getElementById('bulk-outbound-tbody').innerHTML = ''; addBulkOutboundRow();
    const row = document.querySelector('#bulk-outbound-tbody tr');
    const stock = bulkOutboundStockOptions().find(item => item.stockRowId === 'action-B' && item.stockLocation === '가공장');
    selectBulkOutboundStock(row.querySelector('.bulk-out-stock-input'), stock.key);
    row.querySelector('.bulk-out-trader').value = '가상 일괄 납품처';
    row.querySelector('.bulk-out-weight').value = '5';
    row.querySelector('.bulk-out-box-count').value = '1';
    row.querySelector('.bulk-out-price-input').value = '9000';
  });
  await page.evaluate(() => saveBulkOutbound());
  saved = await page.evaluate(() => savedTransactionCalls);
  assert.equal(saved.length, 3);
  assert.equal(saved[2][0].stockRowId, 'action-B');
  assert.equal(saved[2][0].stockNote, '일반 / 5mm');
  assert.equal(saved[2][0].welstorySpecId,'food-rib');
  assert.equal(saved[2][0].weight, 5);
  assert.equal(saved[2][0].boxCount, 1);
  await page.evaluate(usage => {
    // This isolated save harness starts after loading an existing usage for editing.
    userTransactions.push(usage);
    transactions=[...EXCEL_TRANSACTIONS,...userTransactions];
    invalidateStockMap();
    _editTxnId=usage.id;
    document.getElementById('t-type').add(new Option(usage.type,usage.type,false,true));
    selectTxnStock(bulkOutboundStockOptions().find(item => item.stockRowId === 'action-B' && item.stockLocation === '가공장').key);
    document.getElementById('t-weight').value = '2';
    document.getElementById('t-box-count').value = '1';
  }, consume('action-B',1,'사용',{id:'existing-use',boxCount:1}));
  await page.evaluate(() => addTransaction());
  saved = await page.evaluate(() => savedTransactionCalls);
  assert.equal(saved.length, 4);
  assert.equal(saved[3].id, 'existing-use');
  assert.equal(saved[3].type, '사용');
  assert.equal(saved[3].stockRowId, 'action-B');
  assert.equal(saved[3].stockNote, '일반 / 5mm');
  assert.equal(saved[3].price, 6000, 'General consumption keeps the selected stock cost');
  await page.evaluate(() => {
    const stock = Object.values(getStockMap()).find(item => item.stockRowId === 'action-A');
    openStockAdjust(stock.product, stock.lot, stock.origin, stock.price, stock.stock, stock.proddate,
      stock.packunit, stock.stockLocation, stock.stockRowId, stock.stockNote);
    document.getElementById('stock-adj-date').value = '2026-09-14';
    document.getElementById('stock-adj-actual').value = '8';
    document.getElementById('stock-adj-note').value = '가상 실사';
  });
  assert.equal(await page.locator('#stock-adj-row-id').inputValue(), 'action-A');
  assert.equal(await page.locator('#stock-adj-stock-note').inputValue(), '삼성 / 3mm');
  await page.evaluate(() => saveStockAdjust());
  const adjusted = await page.evaluate(() => ({calls: adjustCalls, rows: Object.values(getStockMap())}));
  assert.equal(adjusted.calls.length, 1); assert.equal(adjusted.calls[0].name, 'dbmt_erp_save_stock_adjust');
  assert.equal(adjusted.calls[0].body.p_record.stockRowId, 'action-A');
  assert.equal(adjusted.calls[0].body.p_record.stockNote, '삼성 / 3mm');
  assert.equal(adjusted.calls[0].body.p_record.weight, -2);
  const adjustedStock=adjusted.rows.find(item => item.stockRowId === 'action-A');
  assert.equal(adjustedStock.stock, 8);
  assert.equal(adjustedStock.stockBoxes, 1, 'Weight-only stock corrections preserve the recorded count');
  assert.equal(adjusted.rows.find(item => item.stockRowId === 'action-B' && item.stockLocation === '가공장').stock, 50);
  await page.evaluate(() => {
    const stock=Object.values(getStockMap()).find(item=>item.stockRowId==='action-A');
    openStockAdjust(stock.product, stock.lot, stock.origin, stock.price, stock.stock, stock.proddate,
      stock.packunit, stock.stockLocation, stock.stockRowId, stock.stockNote, stock.proddate, stock.stockBoxes);
    document.getElementById('stock-box-actual').value='4';
  });
  await page.evaluate(() => saveStockAdjust());
  assert.equal(await page.evaluate(() => Object.values(getStockMap()).find(item=>item.stockRowId==='action-A').stockBoxes),4);
  assert.equal(await page.evaluate(() => savedTransactionCalls.at(-1).boxCountAfter),4);
  const dongbu='물류창고(동부축산)';
  for(const [from,to] of [['물류창고',dongbu],[dongbu,'물류창고']]){
    const balances=await page.evaluate(async ({from,to})=>{
      document.getElementById('t-type').value='재고이동';
      document.getElementById('t-move-from').value=from;
      const stock=bulkOutboundStockOptions().find(row=>row.stockRowId==='action-B'&&row.stockLocation===from);
      selectTxnStock(stock.key);
      document.getElementById('t-move-to').value=to;
      document.getElementById('t-weight').value='13';
      document.getElementById('t-box-count').value='1';
      await addTransaction();
      const movement=savedTransactionCalls.at(-1);
      const affected=Object.values(getStockMap()).filter(row=>row.stockRowId==='action-B');
      return {
        move:[movement.fromLocation,movement.toLocation,movement.weight,movement.boxCount],
        destination:affected.filter(row=>row.stockLocation===to).map(row=>[row.stock,row.stockBoxes]),
        source:affected.filter(row=>row.stockLocation===from).reduce((sum,row)=>sum+Math.abs(row.stock)+Math.abs(row.stockBoxes),0),
        factory:affected.find(row=>row.stockLocation==='가공장').stock
      };
    },{from,to});
    assert.deepEqual(balances,{move:[from,to,13,1],destination:[[13,1]],source:0,factory:50});
  }
  const editedSale=await page.evaluate(async ()=>{
    const sale=savedTransactionCalls[0];
    const source=userTransactions.find(row=>row._isProdOut&&row.stockRowId===sale.stockRowId);
    source.welstorySpecId='new-target';source.stockNote='새 납품처';invalidateStockMap();
    document.getElementById('t-type').value='출고';
    _editTxnId=sale.id;
    selectTxnStock(bulkOutboundStockOptions().find(s=>s.stockRowId===sale.stockRowId).key);
    document.getElementById('t-weight').value=sale.weight;
    document.getElementById('t-box-count').value=sale.boxCount;
    document.getElementById('t-price').value='9500';
    await addTransaction();
    return savedTransactionCalls.at(-1);
  });
  assert.equal(editedSale.price,9500);
  assert.equal(editedSale.welstorySpecId,'food-pork');
  assert.equal(editedSale.stockNote,'삼성 / 3mm');
  await page.screenshot({path: path.join(artifacts, 'transaction-stock-rows.png'), fullPage: true});
  console.log('PASS: actual single outbound, general use, branch transfer, bulk outbound and adjustment DOM save paths preserve row IDs and stock notes');
}

async function testProductionGuards(page) {
  const results = await page.evaluate(({stock, issued, common}) => {
    const before = userTransactions;
    userTransactions = [stock, issued]; invalidateStockMap();
    const previous = {id: 'qa-guard-production', date: '2026/09/13', outputs: [{...common, qty: 100, stockRowId: 'guard-row', note: '3mm'}]};
    const next = (changes = {}) => ({...previous, outputs: [{...previous.outputs[0], ...changes}]});
    const result = {
      safeReduction: validateProductionStockRowChanges(previous, next({qty: 90})),
      unsafeReduction: validateProductionStockRowChanges(previous, next({qty: 5})),
      noteEdit: validateProductionStockRowChanges(previous, next({note: '거래처 수정'})),
      costEdit: validateProductionStockRowChanges(previous, next({price: 7500})),
      identityEdit: validateProductionStockRowChanges(previous, next({lot: 'CHANGED-LOT'})),
      deleteRow: validateProductionStockRowChanges(previous, {...previous, outputs: []}),
      duplicateId: validateProductionStockRowChanges(null, {...previous, outputs: [previous.outputs[0], previous.outputs[0]]})
    };
    userTransactions = before; invalidateStockMap();
    return result;
  }, {stock: incoming('guard-row', 100, '3mm'), issued: consume('guard-row', 10), common});
  assert.equal(results.safeReduction, '', '100 produced / 10 issued may be corrected to 90 produced');
  assert.match(results.unsafeReduction, /줄일 수 없습니다/);
  assert.equal(results.noteEdit, '');
  assert.equal(results.costEdit, '', 'Permanent stock links permit server-managed cost corrections without changing identity');
  assert.match(results.identityEdit, /변경할 수 없습니다/);
  assert.match(results.deleteRow, /삭제할 수 없습니다/);
  assert.match(results.duplicateId, /두 행/);
  console.log('PASS: production edits allow safe quantity corrections and note changes while guarding consumed stock, identity changes, row deletion and duplicate IDs');
}

async function testProductionLabelLotCorrections(page) {
  await page.evaluate(common=>{
    window.lotSavedState={entries:userProdEntries,txns:userTransactions};
    userProdEntries=[{id:'qa-label-lots',date:'2026/09/13',job_no:'3',job_type:'생산',note:'라벨 분할',inputs:[],
      _labelCompletion:{workOrderId:'qa-order'},outputs:[
        {...common,stockRowId:'lot-first',productId:'qa-product',labelProductId:'qa-product',qty:40,boxCount:2,amount:240000,note:'거래처 A'},
        {...common,stockRowId:'lot-second',productId:'qa-product',labelProductId:'qa-product',qty:60,boxCount:3,amount:360000,note:'거래처 B'}]}];
    userTransactions=[]; invalidateStockMap();
    openEditProdEntry('qa-label-lots');
    window.lotConfirmations=[]; window.lotAccept=false;
    window.confirm=message=>{lotConfirmations.push(message);return lotAccept;};
  },common);
  const calls=await page.evaluate(()=>saveCalls.length);
  assert.match(await page.locator('#prod-label-notice').innerText(),/이력번호는 수정/);
  await page.locator('#prod-out-lot-1').fill('LOT-CORRECTED-A');
  await page.locator('#prod-out-lot-2').fill('LOT-CORRECTED-B');
  await page.evaluate(()=>saveProdEntry());
  assert.equal(await page.evaluate(()=>saveCalls.length),calls,'Cancelling confirmation must not submit or modify saved rows');
  assert.equal(await page.evaluate(()=>_editProdId),'qa-label-lots');
  assert.equal(await page.evaluate(()=>userProdEntries[0].outputs[0].lot),common.lot);
  assert.equal(await page.locator('#prod-out-lot-1').inputValue(),'LOT-CORRECTED-A','Cancellation retains the draft');
  const message=await page.evaluate(()=>lotConfirmations[0]);
  assert.match(message,/강제 수정/); assert.match(message,/거래처 A/); assert.match(message,/거래처 B/);
  assert.match(message,/고유바코드는 유지/); assert.match(message,/재출력하면 정정된 이력번호와 이력번호 바코드/);
  await page.locator('#prod-out-lot-1').fill('');
  await page.evaluate(()=>saveProdEntry());
  assert.equal(await page.evaluate(()=>saveCalls.length),calls);
  assert.match(await page.evaluate(()=>notices.at(-1)),/1~100자/);
  await page.locator('#prod-out-lot-1').fill('LOT-CORRECTED-A');
  await page.evaluate(()=>{window.lotAccept=true;});
  await page.evaluate(()=>saveProdEntry());
  const saved=await page.evaluate(()=>saveCalls.at(-1));
  assert.deepEqual(saved.entry._labelLotCorrections,[
    {stockRowId:'lot-first',fromLot:common.lot,toLot:'LOT-CORRECTED-A'},
    {stockRowId:'lot-second',fromLot:common.lot,toLot:'LOT-CORRECTED-B'}]);
  assert.deepEqual(saved.entry.outputs.map(o=>[o.stockRowId,o.qty,o.boxCount]),[['lot-first',40,2],['lot-second',60,3]]);
  assert.deepEqual(saved.rows.map(t=>t.lot),['LOT-CORRECTED-A','LOT-CORRECTED-B']);
  const stock=await page.evaluate(()=>Object.values(getStockMap()).map(s=>[s.stockRowId,s.lot,s.stock,s.stockBoxes]).sort());
  assert.deepEqual(stock,[['lot-first','LOT-CORRECTED-A',40,2],['lot-second','LOT-CORRECTED-B',60,3]]);
  await page.evaluate(()=>{
    const entry=userProdEntries[0];
    window.workOrders=[{sourceInputs:[{sourceStock:{stockRowId:'lot-first'},inputWeight:1}]}];
    window.linkedLotError=validateProductionStockRowChanges(entry,{...entry,outputs:entry.outputs.map((o,i)=>i===0?{...o,lot:'OTHER'}:o)});
    window.workOrders=[];
    userProdEntries=lotSavedState.entries;userTransactions=lotSavedState.txns;invalidateStockMap();window.confirm=()=>true;
  });
  assert.match(await page.evaluate(()=>linkedLotError),/변경할 수 없습니다/);
  console.log('PASS: actual label LOT editor, multi-row confirmation/cancel, blank rejection, preserved draft/stock IDs/kg/boxes, corrected postings and multi-input work-order guard');
}

async function testProductionDefaultList(page) {
  await page.addScriptTag({content:`
    var productionListQueryActive=false,subMaterialUsages=[];
    ${['totalRecordedBoxes','setProductionListIdle','prepareProductionList','productionMatchesSearch',
      'getFilteredProductionEntries','renderProduction','productionDisplayInputs'].map(source).join('\n')}
  `});
  const dates=await page.evaluate(()=>{
    const current=localDateString(),prior=new Date(current+'T12:00:00');prior.setDate(prior.getDate()-1);
    const previous=localDateString(prior);
    userProdEntries=[{id:'today-list',date:current,job_no:'1',inputs:[],outputs:[{product:'TODAY-LIST-PRODUCT',qty:10,price:1000,amount:10000}]},
      {id:'previous-list',date:previous.replace(/-/g,'/'),job_no:'2',inputs:[],outputs:[{product:'PREVIOUS-LIST-PRODUCT',qty:5,price:1000,amount:5000}]}];
    ['prod-filter-date','prod-filter-from','prod-filter-to','prod-filter-product','prod-filter-lot'].forEach(id=>document.getElementById(id).value='');
    prepareProductionList();return {current,previous};
  });
  assert.equal(await page.locator('#prod-filter-date').inputValue(),dates.current);
  assert.match(await page.locator('#prod-body').innerText(),/TODAY-LIST-PRODUCT/);
  assert.doesNotMatch(await page.locator('#prod-body').innerText(),/PREVIOUS-LIST-PRODUCT/);
  assert.match(await page.locator('#prod-filter-status').innerText(),/1건/);
  await page.evaluate(previous=>{document.getElementById('prod-filter-date').value=previous;prepareProductionList();},dates.previous);
  assert.match(await page.locator('#prod-body').innerText(),/PREVIOUS-LIST-PRODUCT/);
  await page.evaluate(()=>{document.getElementById('prod-filter-date').value='';prepareProductionList();});
  assert.equal(await page.locator('#prod-filter-date').inputValue(),'','Returning to an all-dates query preserves that choice');
  assert.match(await page.locator('#prod-filter-status').innerText(),/전체 2건/);
  await page.evaluate(()=>{productionListQueryActive=false;document.getElementById('prod-filter-product').value='PREVIOUS-LIST';prepareProductionList();});
  assert.equal(await page.locator('#prod-filter-date').inputValue(),'','A keyword query must not be restricted to today');
  assert.match(await page.locator('#prod-body').innerText(),/PREVIOUS-LIST-PRODUCT/);
  await page.evaluate(()=>{productionListQueryActive=false;userProdEntries=[];document.getElementById('prod-filter-product').value='';prepareProductionList();});
  assert.equal(await page.locator('#prod-filter-date').inputValue(),dates.current);
  assert.match(await page.locator('#prod-body').innerText(),/생산일보가 없습니다/);
  assert.equal(await page.locator('#prod-filter-status').innerText(),'0건');
  console.log('PASS: production list opens with today automatically, preserves explicit date/all/keyword queries, normalizes historical dates and shows an empty-result message');
}

async function testProductionWorkOrder(page) {
  await page.evaluate(common=>{
    document.getElementById('p-production').classList.add('active');
    document.getElementById('prod-filter-date').value='';
    const job=(id,job_no,date='2026/09/13')=>({
      id,date,job_no,_isUser:true,inputs:[],outputs:[{...common,qty:10,amount:60000,lot:id}]
    });
    userProdEntries=[job('prior','99','2026/9/12'),job('two-a','2'),{...job('ten'),key:['2026/09/13','10']},
      job('two-b',2,'2026-09-13'),{...job('nine'),jobNo:'9'},job('legacy'),job('first','1')];
    userTransactions=[];invalidateStockMap();
    renderProduction();
  },common);
  const order=()=>page.evaluate(()=>getFilteredProductionEntries().entries.map(e=>e.id));
  const expected=['ten','nine','two-b','two-a','legacy','first','prior'];
  assert.deepEqual(await order(),expected,'Work date first, numeric job number second, permanent ID for ties');
  const labels=()=>page.locator('#prod-body td[rowspan] span:first-of-type').allTextContents();
  assert.deepEqual(await labels(),['작업10','작업9','작업2','작업2','작업','작업1','작업99']);
  for(const id of ['nine','two-b','legacy']){
    await page.locator('#prod-body tr.subtotal-row').nth(expected.indexOf(id)).getByText('수정',{exact:true}).click();
    await page.locator('#prod-note').fill('비고 수정 '+id);
    await page.evaluate(()=>saveProdEntry());
    assert.equal(await page.evaluate(()=>saveCalls.at(-1).entry.note),'비고 수정 '+id);
    assert.deepEqual(await order(),expected,'Saving an edit must not move the entry');
  }
  await page.evaluate(()=>{userProdEntries.reverse();renderProduction();});
  assert.deepEqual(await order(),expected,'A different server response order must not move tied jobs');
  assert.deepEqual(await page.evaluate(()=>getFilteredProductionEntries('asc').entries.map(e=>e.id)),[...expected].reverse());
  await page.evaluate(()=>{document.getElementById('prod-filter-date').value='2026-09-13';renderProduction();});
  assert.deepEqual(await order(),expected.slice(0,-1));
  console.log('PASS: newest work first, stable numeric job order across edits, duplicate numbers, reload, exact-date and ascending queries');
}

async function testCompletedPdaProductionNotes(page) {
  const printed = {...common, stockRowId:'qa-note-stock', qty:40, boxCount:2, amount:240000, note:'', samsung:null,
    productCode:'PRINTED', brand:'printed brand', factoryNo:'printed factory', nationalPartCode:'430430', nationalPartName:'사태', taxType:'면세', grade:'',
    archivedField:{version:1}};
  delete printed.stockLocation;
  delete printed.stockProddate;
  await page.evaluate(({printed,common})=>{
    window.noteSavedState={entries:userProdEntries,txns:userTransactions};
    const raw={product:'가상 원료육',origin:'국내산',lot:'QA-INPUT',packunit:'',proddate:'2026-09-12',stockLocation:'가공장',stockRowId:'qa-note-raw',stockUnitPrice:1000,price:1000,stockNote:'',sourceStockKey:'row|qa-note-raw|가공장'};
    const entry={id:'qa-completed-pda-note',date:'2026/09/13',job_no:'9',job_type:'생산',note:'수정 전',inputs:[{...raw,qty:50,boxCount:2,amount:50000,samsung:null}],
      _labelCompletion:{workOrderId:'qa-note-order'},outputs:[printed]};
    userProdEntries=[entry];
    userTransactions=[{...common,id:'qa-note-produced',stockRowId:printed.stockRowId,date:'2026-09-13',type:'생산입고',weight:40,boxCount:2,_prodId:entry.id},
      {...raw,id:'qa-note-raw-receipt',date:'2026-09-12',type:'입고',weight:100,boxCount:4},
      {...raw,id:'qa-note-raw-use',date:'2026-09-13',type:'사용',weight:50,boxCount:2,_prodId:entry.id},
      {...common,id:'qa-note-pda-sale',stockRowId:printed.stockRowId,date:'2026-09-13',type:'출고',weight:5,boxCount:1,
        _pdaRequestId:'qa-note-batch',_pdaLabelId:'qa-note-label',_productionCostStatus:'final',stockUnitPrice:6000}];
    invalidateStockMap();openEditProdEntry(entry.id);
  },{printed,common});
  await page.locator('#prod-note').fill('비고만 수정');
  const before=await page.evaluate(()=>saveCalls.length);
  await page.evaluate(()=>saveProdEntry());
  assert.equal(await page.evaluate(()=>saveCalls.length),before+1);
  const saved=await page.evaluate(()=>saveCalls.at(-1).entry);
  assert.equal(saved.note,'비고만 수정');
  assert.deepEqual(saved.outputs[0],printed,'Note-only edits must preserve the exact issued output snapshot, including null, absent and archived fields');
  assert.equal(await page.evaluate(()=>userTransactions.find(row=>row.id==='qa-note-pda-sale').stockUnitPrice),6000);
  await page.evaluate(()=>openEditProdEntry('qa-completed-pda-note'));
  await page.locator('#prod-in-qty-1').fill('45');await page.locator('#prod-out-price-1').fill('7000');await page.locator('#prod-note').fill('투입·단가·비고 정정');
  await page.evaluate(()=>saveProdEntry());
  const corrected=await page.evaluate(()=>saveCalls.at(-1).entry);
  assert.equal(corrected.inputs[0].qty,45);assert.equal(corrected.outputs[0].price,7000);assert.equal(corrected.outputs[0].qty,40);assert.equal(corrected.outputs[0].boxCount,2);
  assert.deepEqual(corrected.outputs[0],{...printed,price:7000,amount:280000});
  assert.equal(await page.evaluate(()=>Object.values(getStockMap()).find(row=>row.stockRowId==='qa-note-raw').stock),55);
  await page.evaluate(()=>{userProdEntries=noteSavedState.entries;userTransactions=noteSavedState.txns;invalidateStockMap();});
  console.log('PASS: completed PDA production note/input-quantity/unit-cost edits preserve exact printed metadata/null/absent/archived fields, fixed output kg/boxes and raw stock');
}

async function testBrowser() {
  const {chromium} = require('playwright');
  const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(candidate => fs.existsSync(candidate));
  const browser = await chromium.launch({headless: true, executablePath});
  const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'dbmt-production-rows-'));
  try {
    const page = await browser.newPage({viewport: {width: 1520, height: 1100}});
    await page.route('**/*', route => route.abort());
    await page.setContent('<!doctype html><html lang="ko"><head><meta charset="utf-8"></head><body><main></main></body></html>');
    await page.evaluate(markup => {
      const template = document.createElement('template'); template.innerHTML = markup;
      window.assertNoSamsung = !template.content.querySelector('#p-samsung,#nav-samsung');
      window.missingCoreControls = ['p-transactions', 't-add-btn', 'bulk-inbound-tbody', 'bulk-outbound-tbody',
        't-count', 'p-production', 'stock-body'].filter(id => !template.content.querySelector('#' + id));
      document.querySelector('main').append(template.content.querySelector('#p-production'));
      document.getElementById('p-production').classList.add('active');
    }, html);
    await page.addStyleTag({content: fs.readFileSync(path.join(repo, 'styles/main.css'), 'utf8')});
    await page.addScriptTag({content: fs.readFileSync(path.join(repo, 'work-order-stock-groups.js'), 'utf8')});
    await page.addScriptTag({content: fs.readFileSync(path.join(repo, 'stock-receipt-view.js'), 'utf8')});
    await page.addScriptTag({content: fs.readFileSync(path.join(repo, 'welstory-notes.js'), 'utf8')});
    const extraFunctions = ['autoSetJobNo', 'getProdEntryNote', 'getProdJobType', 'makeProductionTxnId', 'getWeightedTxnPrice', 'getPriceFromLot'];
    if (html.includes('function normalizeSamsungMeta(')) extraFunctions.push('normalizeSamsungMeta');
    await page.addScriptTag({content: `
      var STOCK_LOCATION_DEFAULT='가공장', STOCK_LOCATION_SECONDARY='물류창고', EXCEL_STOCK=[], EXCEL_PROD=[], EXCEL_TRANSACTIONS=[], today='2026-09-13';
      var userProdEntries=[], userTransactions=[], transactions=[], _stockMapCache=null, stockSearchDirty=true, stockQuerySnapshot=null;
      var labelProducts=[{id:'qa-product',name:${JSON.stringify(common.product)},packunit:'5 KG',origin:'국내산'}];
      var DBMT_PERF={record:()=>{}}, testSequence=0, saveCalls=[], notices=[], modalIds=[];
      var SUPABASE_ENABLED_KEY='qa-enabled', localCoreRevision=0;
      window.confirm=()=>true; window.alert=message=>notices.push(message);
      function makeAppId(prefix){return prefix+'-qa-'+(++testSequence);}
      function toast(message){notices.push(message);}
      function setStockExportEnabled(){}
      function normalizeLabelProductTaxType(value){return value || '면세';}
      function nationalPartNameForCode(){return '';}
      function getPrice(){return 0;}
      function getSamsungProductMeta(){return null;}
      function showPage(){initProdForm();}
      function renderProduction(){}
      function syncSubMaterialUsageProductionMetadata(){}
      function openSubMaterialUsageModal(id){modalIds.push(id);}
      async function saveProductionRows(entry, rows, deletedId, previous){
        saveCalls.push(JSON.parse(JSON.stringify({entry,rows,deletedId,previous})));
        invalidateStockMap();
      }
      ${stockSource}
      ${extraFunctions.map(source).join('\n')}
      ${section('let prodInputRowCount = 0;', '// ─── 생산일보 ─')}
      initProdForm();
    `});
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    assert.deepEqual(await page.evaluate(() => missingCoreControls), [], 'Core transaction, stock and production controls survive menu removal');
    assert.equal(await page.evaluate(() => assertNoSamsung), true, 'Dedicated Samsung menu is removed');
    assert.equal(await page.locator('[id^="prod-out-sw-"],[id^="prod-in-sw-"]').count(), 0, 'Production form has no Samsung-specific inputs');
    await page.evaluate(() => {selectProdOutProduct(1, 0); addProdOutputRow(); selectProdOutProduct(2, 0);});
    for (const [index, weight, note] of [[1, '30', '삼성웰스토리 / 3mm'], [2, '70', '일반 / 5mm']]) {
      await page.locator(`#prod-out-lot-${index}`).fill(common.lot);
      await page.locator(`#prod-out-qty-${index}`).fill(weight);
      await page.locator(`#prod-out-price-${index}`).fill('6000');
      await page.locator(`#prod-out-origin-${index}`).fill(common.origin);
      await page.locator(`#prod-out-note-${index}`).fill(note);
    }
    await page.evaluate(()=>{
      window.DBMTAuth={getSessionToken:()=> 'qa-production-only'};
      window.sbRpc=async (name,args)=>{
        if(name!=='dbmt_erp_get_welstory_presets'||args.p_token!=='qa-production-only')throw new Error('Unexpected RPC');
        return {ok:true,presets:[
          {spec_id:'food-pork',sales_product_id:'qa-product',trader:'푸드박스',preset:'삼성웰스토리 / 3mm',aliases:['푸드박스(제육)']},
          {spec_id:'food-pork',sales_product_id:'qa-product',trader:'푸드박스',preset:'공용 3mm',aliases:['푸드박스(제육)']},
          {spec_id:'food-other',sales_product_id:'qa-product',trader:'다른거래처',preset:'공용 3mm',aliases:[]},
          {spec_id:'food-rib',sales_product_id:'qa-product',trader:'푸드박스',preset:'푸드박스(갈비)',aliases:[]},
          {spec_id:'other-product',sales_product_id:'another',trader:'푸드박스',preset:'잘못된 품목',aliases:[]}
        ]};
      };
    });
    await page.getByRole('button',{name:'생산품 1 납품 비고 검색'}).click();
    assert.equal(await page.locator('#wel-note-results button').count(),4);
    await page.locator('#wel-note-query').fill('공용 3mm');
    assert.equal(await page.locator('#wel-note-results button').count(),2);
    await page.locator('#wel-note-results button').filter({hasText:'푸드박스'}).click();
    assert.equal(await page.locator('#prod-out-note-1').inputValue(),'공용 3mm');
    assert.equal(await page.evaluate(()=>DBMTWelstoryNotes.selectedId(document.getElementById('prod-out-note-1'),'qa-product')),'food-pork');
    await page.getByRole('button',{name:'생산품 1 납품 비고 검색'}).click();
    await page.locator('#wel-note-query').fill('푸 드 박스(제육)');
    assert.equal(await page.locator('#wel-note-results button').count(),2);
    await page.locator('#wel-note-query').fill('삼성웰스토리 / 3mm');
    await page.locator('#wel-note-query').press('Enter');
    assert.equal(await page.locator('#prod-out-note-1').inputValue(),'삼성웰스토리 / 3mm');
    const originalIds = await page.locator('[id^="prod-out-stock-row-id-"]').evaluateAll(elements => elements.map(element => element.value));
    assert.equal(new Set(originalIds).size, 2); assert.ok(originalIds.every(Boolean), 'New lines receive fixed identities');
    await page.screenshot({path: path.join(artifacts, 'production-two-rows.png'), fullPage: true});
    await page.evaluate(() => saveProdEntry());
    assert.equal(await page.evaluate(() => saveCalls.length), 1);
    const saved = await page.evaluate(() => ({entry: userProdEntries[0], rows: userTransactions}));
    assert.deepEqual(saved.entry.outputs.map(output => output.stockRowId), originalIds);
    assert.deepEqual(saved.entry.outputs.map(output => output.note), ['삼성웰스토리 / 3mm', '일반 / 5mm']);
    assert.equal(saved.entry.outputs[0].welstorySpecId,'food-pork');
    assert.equal(saved.rows.find(item=>item.stockRowId===originalIds[0]).welstorySpecId,'food-pork');
    assert.deepEqual(saved.rows.filter(item => item._isProdOut).map(item => item.stockRowId), originalIds);
    assert.deepEqual(saved.rows.filter(item => item._isProdOut).map(item => item.stockNote), ['삼성웰스토리 / 3mm', '일반 / 5mm']);
    assert.equal(await page.evaluate(() => Object.keys(getStockMap()).length), 2);

    await page.evaluate(({entryId, transaction}) => {
      userTransactions.push(transaction); invalidateStockMap(); openEditProdEntry(entryId);
    }, {entryId: saved.entry.id, transaction: consume(originalIds[0], 20, '출고', {id: 'qa-outbound', stockNote: '삼성웰스토리 / 3mm'})});
    assert.equal(await page.evaluate(()=>DBMTWelstoryNotes.selectedId(document.getElementById('prod-out-note-1'),'qa-product')),'food-pork');
    assert.equal(await page.evaluate(()=>DBMTWelstoryNotes.selectedId(document.getElementById('prod-out-note-1'),'wrong-product')),'');
    await page.locator('#prod-out-note-1').fill('삼성웰스토리 / 거래처 수정 / 3mm');
    await page.evaluate(() => document.getElementById('prod-output-rows').prepend(document.getElementById('prod-out-2')));
    await page.evaluate(() => saveProdEntry());
    const edited = await page.evaluate(() => ({entry: userProdEntries[0], rows: Object.values(getStockMap()), txns: userTransactions, calls: saveCalls.length, notices}));
    assert.equal(edited.calls, 2, 'Journal edit must save: ' + edited.notices.join(' | '));
    assert.deepEqual(edited.entry.outputs.map(output => output.stockRowId), originalIds.slice().reverse(), 'Reordering retains hidden row identities');
    assert.equal(edited.rows.find(item => item.stockRowId === originalIds[0]).stock, 10);
    assert.equal(edited.rows.find(item => item.stockRowId === originalIds[1]).stock, 70);
    assert.equal(edited.rows.find(item => item.stockRowId === originalIds[0]).stockNote, '삼성웰스토리 / 거래처 수정 / 3mm');
    assert.equal(edited.entry.outputs.find(item=>item.stockRowId===originalIds[0]).welstorySpecId,undefined);
    assert.equal(edited.txns.find(item=>item._isProdOut&&item.stockRowId===originalIds[0]).welstorySpecId,undefined);
    assert.equal(edited.txns.filter(item => item.id === 'qa-outbound').length, 1, 'Editing the journal preserves external outbound history');

    await page.evaluate(rowId => {
      initProdForm();
      const stock = Object.entries(getStockMap()).map(([key, item]) => ({key, ...item})).find(item => item.stockRowId === rowId);
      selectProdInputStock(1, stock.product, stock.lot, stock.origin, stock.packunit, stock.stock, '생산입고', stock.price,
        stock.proddate, stock.price, stock.stockLocation, stock.key, stock.stockRowId, stock.stockNote);
    }, originalIds[1]);
    assert.equal(await page.locator('#prod-in-stock-row-id-1').inputValue(), originalIds[1]);
    assert.equal(await page.locator('#prod-in-stock-note-1').inputValue(), '일반 / 5mm');
    await page.locator('#prod-in-qty-1').fill('7');
    await page.evaluate(() => saveProdEntry());
    const reused = await page.evaluate(() => ({entry: userProdEntries[userProdEntries.length - 1], rows: userTransactions, stock: Object.values(getStockMap())}));
    assert.equal(reused.entry.inputs[0].stockRowId, originalIds[1]);
    assert.equal(reused.entry.inputs[0].stockNote, '일반 / 5mm');
    assert.equal(reused.rows.find(item => item._isProdUse).stockRowId, originalIds[1]);
    assert.equal(reused.stock.find(item => item.stockRowId === originalIds[1]).stock, 63);

    const legacyMeta = {vendorId: 'legacy-vendor', vendorName: '과거 삼성 거래처', productRowId: 'legacy-product', spec: '과거 8mm', customArchive: '원본 보존'};
    const legacyEntry = {id: 'qa-legacy', date: '2026/09/12', job_no: '1', job_type: '생산', note: '', inputs: [], outputs: [
      {...common, qty: 40, note: '과거 비고', samsung: legacyMeta}
    ]};
    await page.evaluate(entry => {userProdEntries.push(entry); openEditProdEntry(entry.id);}, legacyEntry);
    assert.equal(await page.locator('#prod-out-stock-row-id-1').inputValue(), '', 'Historical merged stock remains untagged');
    assert.match(await page.locator('#prod-out-note-1').inputValue(), /과거 삼성 거래처/);
    assert.match(await page.locator('#prod-out-note-1').inputValue(), /과거 8mm/);
    await page.evaluate(() => saveProdEntry());
    const legacySaved = await page.evaluate(() => userProdEntries.find(entry => entry.id === 'qa-legacy'));
    assert.equal(legacySaved.outputs[0].stockRowId || '', '');
    assert.deepEqual(legacySaved.outputs[0].samsung, legacyMeta, 'Removing Samsung controls must preserve historical metadata');
    await testProductionGuards(page);
    await testProductionLabelLotCorrections(page);
    await testCompletedPdaProductionNotes(page);
    await testTransactionFlows(page, artifacts);
    await testProductionDefaultList(page);
    await testProductionWorkOrder(page);
    assert.deepEqual(errors, []);
    console.log('PASS: real production DOM, automatic IDs, row notes, save/reopen/reorder, outbound history retention, reuse linkage, legacy metadata preservation and Samsung controls removal');
    console.log('Artifacts: ' + artifacts);
  } finally { await browser.close(); }
}

async function main() {
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);
  testSameDayStockOrder();
  testLogic();
  testPublicStockPresentation();
  const ctx={console};vm.createContext(ctx);
  vm.runInContext(`
    let userProdEntries=[],userTransactions=[{id:'sale',stockUnitPrice:null,_productionCostStatus:'pending'}],transactions=[],EXCEL_TRANSACTIONS=[];
    const personalServerWriteToken=()=>'',normalizeRowsForUpsert=x=>x,assertPersonalServerResult=()=>{},gsShowSync=()=>{},invalidateStockMap=()=>{};
    const sbRpc=async()=>({ok:true,entry:{id:'prod'},transactionRows:[{id:'produced',_prodId:'prod'}],costLinkedTransactions:[{id:'sale',stockUnitPrice:6000,_productionCostStatus:'final'},{id:'not-loaded',stockUnitPrice:6000}]});
    ${source('supabaseSaveProductionRows')}
    async function verify(){await supabaseSaveProductionRows({id:'prod'},[],null);return userTransactions;}
  `,ctx);
  const settled=JSON.parse(JSON.stringify(await ctx.verify()));
  assert.equal(settled.find(row=>row.id==='sale').stockUnitPrice,6000);
  assert.equal(settled.find(row=>row.id==='sale')._productionCostStatus,'final');
  assert.equal(settled.length,2,'Settling visible rows must not import unrelated historical sales into the current query');
  if (process.argv.includes('--browser')) await testBrowser();
}
main().catch(error => { console.error(error); process.exitCode = 1; });
