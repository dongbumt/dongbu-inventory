/* Node.js regression checks. Browser checks require playwright, pdf-lib, pdfjs-dist
   (NODE_PATH may point to bundled dependencies). Only fictional in-memory data is used. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {pathToFileURL} = require('node:url');
const repo = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
const printSource = fs.readFileSync(path.join(repo, 'stock-report.js'), 'utf8');
const auth = fs.readFileSync(path.join(repo, 'm02-auth.js'), 'utf8');
const functions = ['stock-locations.js','stock-ledger.js','work-order-stock-groups.js','stock-receipt-view.js'].map(file=>fs.readFileSync(path.join(repo,file),'utf8')).join('\n') + '\nvar DBMTStockReceiptView=window.DBMTStockReceiptView;\n' + [
  'localDateString','normProdDate','priceKey','priceProductKey','samePriceText','samePriceProductText',
  'normalizeOriginName','originKey','sameOriginText','normalizeStockLocation','stockLocationKey','getTxnStockLocation',
  'parseAppNumber','stockPriceKey','stockDateKey','stockMapKey','sameStockIdentity','getTxnUnitPrice','getStockTxnProddate',
  'stockLedgerDateKey','parseOptionalBoxCount','boxCountDisplay','getStockMap','invalidateStockMap','htmlEscape','jsArg',
  'stockCanAdjustCurrent','stockTableColspan','setStockExportEnabled','getStockQueryFilters','stockQueryDescription',
  'showStockQueryState','markStockSearchPending','runStockSearch','resetStockAsOfDate','renderStock',
  'stockManagementButtons','renderStockReceiptDetails','toggleStockReceiptDetails','openStockDocuments','showLotDocuments',
  'stockPersonalCan','applyStockPermissionState','closeStockAdjust','openStockAdjust','updateStockAdjustPermissions','saveStockAdjust',
  'getStockExportSnapshot','printStockReport','printStockCountSheet','exportStockCSV','stockSort'
].map(name => {
  const match = html.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`));
  assert.ok(match, `Missing ${name}`);
  new vm.Script(match[0]);
  return match[0];
}).join('\n');
for(const [i, match] of [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].entries()) new vm.Script(match[1], {filename:`inline-${i}`});
new vm.Script(auth);
assert.match(auth, /printStockReport:\['stock','view'\]/);
assert.match(auth, /printStockCountSheet:\['stock','view'\]/);
assert.match(auth, /exportStockCSV:\['stock','view'\]/);

const base = {product:'테스트 원료육', origin:'국내산', lot:'000123', packunit:'10 KG', price:5000, stockLocation:'가공장', proddate:'2026-08-31', brand:'테스트 브랜드', grade:'1등급'};
const made = {product:'테스트 생산품', origin:'국내산', lot:'000987', packunit:'5 KG', price:6000, stockLocation:'가공장'};
const fixture = [
  {...base, date:'2026-09-10', type:'입고', weight:100}, // deliberately stored out of order
  {...base, date:'2026/9/1', type:'입고', weight:100},
  {...base, date:'2026-09-02', type:'사용', weight:30, _isProdUse:true},
  {...made, date:'2026-09-02', type:'생산입고', weight:25, _isProdOut:true},
  {...made, date:'2026-09-03', type:'출고', weight:5, stockUnitPrice:6000},
  {...base, date:'2026-09-04', type:'재고이동', weight:20, fromLocation:'가공장', toLocation:'물류창고', stockUnitPrice:5000},
  {...base, date:'2026-09-05', type:'재고조정', weight:-5},
  {...base, date:'2026-09-05T23:59:59+09:00', type:'재고조정', weight:2},
  {...base, date:'2026-09-06', type:'출고', weight:5, stockLocation:'물류창고', stockUnitPrice:5000},
  {...base, date:'2026-09-07', type:'입고', weight:40, product:'나중 입고', lot:'FUTURE', proddate:'2026-08-01'},
  {...base, date:'', type:'입고', weight:9, product:'날짜 누락'},
  {...base, date:'2026-02-30', type:'입고', weight:9, product:'잘못된 날짜'}
];
const setup = `
  var STOCK_LOCATION_DEFAULT='가공장', EXCEL_STOCK=[], labelProducts=[];
  var _stockMapCache=null, stockQuerySnapshot=null, stockSearchActivated=false, stockSearchDirty=true;
  var stockRenderTimer=null, stockSortKey='product', stockSortDir='asc';
  var userTransactions=${JSON.stringify(fixture)};
  var DBMTAuth={isPersonal:()=>true, can:()=>true};
  var DBMT_PERF={record:()=>{}};
  function normalizeLabelProductTaxType(v){return v;}
  function refreshStockLocationFilter(){}
  function activePageId(){return 'p-stock';}
  function toast(message){globalThis.lastMessage=message;}
  function downloadCSV(rows,name){globalThis.csvResult={rows,name};}
`;

function harness(){
  const elements = {};
  for(const id of ['stock-as-of-date','stock-search','stock-location-filter','stock-filter-status','stock-search-btn',
    'stock-print-btn','stock-count-print-btn','stock-csv-btn','stock-query-note','stock-stats','stock-body','stock-manage-head','stock-adjust-modal']){
    elements[id] = {value:'', innerHTML:'', textContent:'', disabled:false, style:{}, classList:{add(){},remove(){}}};
  }
  const modalClasses=new Set(['hidden']);
  elements['stock-adjust-modal'].classList={add:value=>modalClasses.add(value),remove:value=>modalClasses.delete(value),contains:value=>modalClasses.has(value)};
  elements['stock-filter-status'].value = '재고';
  const context = {document:{getElementById:id=>elements[id]}, elements, setTimeout, clearTimeout, performance, console};
  context.window = context;
  vm.createContext(context);
  vm.runInContext(setup + functions + printSource, context);
  return context;
}
function sum(map){return Object.values(map).reduce((total, row)=>total + row.stock, 0);}
function bucket(map, product, location='가공장'){
  return Object.values(map).find(row=>row.product === product && row.stockLocation === location);
}

async function testLogic(){
  const ctx = harness();
  for(const date of ['2026/9/5','2026-09-05','2026-09-05T23:59:59+09:00']) assert.equal(ctx.stockLedgerDateKey(date), '2026-09-05');
  for(const date of ['', 'abc', '2026-02-30', '2026-13-01']) assert.equal(ctx.stockLedgerDateKey(date), '');
  assert.throws(()=>ctx.getStockMap('2026-02-30'), /기준일/);
  assert.equal(Object.keys(ctx.getStockMap('2026-08-31')).length, 0);
  assert.equal(sum(ctx.getStockMap('2026-09-01')), 100);
  assert.equal(sum(ctx.getStockMap('2026-09-02')), 95);
  assert.equal(sum(ctx.getStockMap('2026-09-03')), 90);
  assert.equal(sum(ctx.getStockMap('2026-09-04')), 90, 'transfer conserves stock');
  const atDate = ctx.getStockMap('2026-09-05');
  assert.equal(sum(atDate), 87, 'inclusive through end of chosen day');
  assert.equal(bucket(atDate, base.product).stock, 47);
  assert.equal(bucket(atDate, base.product).total_in, 100);
  assert.equal(bucket(atDate, base.product).total_use, 30);
  assert.equal(bucket(atDate, base.product).total_adjust, -23);
  assert.equal(bucket(atDate, base.product, '물류창고').stock, 20);
  assert.equal(bucket(atDate, made.product).stock, 20);
  assert.equal(bucket(atDate, '나중 입고'), undefined, 'must use transaction date, not production date');
  assert.equal(sum(ctx.getStockMap('2026-09-06')), 82);
  assert.equal(sum(ctx.getStockMap('2026-09-07')), 122);
  assert.equal(bucket(ctx.getStockMap('2026-09-07'), '나중 입고').stock, 40);
  const current = ctx.getStockMap();
  const currentJson = JSON.stringify(current);
  ctx.getStockMap('2026-09-01');
  assert.equal(ctx.getStockMap(), current, 'historical query must not replace current cache');
  assert.equal(JSON.stringify(current), currentJson);
  ctx.userTransactions.push({...base, date:'2026-09-05', type:'재고조정', weight:1});
  ctx.invalidateStockMap();
  assert.equal(sum(ctx.getStockMap('2026-09-05')), 88, 'backdated saved changes are recalculated');
  ctx.userTransactions.pop(); ctx.invalidateStockMap();
  ctx.EXCEL_STOCK.push({...base, stock:100});
  assert.throws(()=>ctx.getStockMap('2026-09-01'), /기초재고/);
  ctx.EXCEL_STOCK.pop();

  const el = ctx.elements;
  assert.equal(ctx.getStockExportSnapshot(), null, 'cannot print before query');
  el['stock-as-of-date'].value = '2026-09-05'; ctx.renderStock();
  assert.equal(ctx.stockQuerySnapshot.rows.length, 3);
  assert.match(ctx.stockQuerySnapshot.warning, /2건/);
  assert.match(el['stock-query-note'].textContent, /2026-09-05 마감/);
  assert.equal(el['stock-print-btn'].disabled, false);
  assert.equal(el['stock-count-print-btn'].disabled, false);
  assert.equal(ctx.stockCanAdjustCurrent(), false);
  ctx.openStockAdjust('x'); assert.match(ctx.lastMessage, /조회 전용/);
  await ctx.saveStockAdjust(); assert.match(ctx.lastMessage, /조회 전용/);
  el['stock-location-filter'].value = '물류창고'; ctx.markStockSearchPending();
  assert.equal(el['stock-print-btn'].disabled, true);
  assert.equal(el['stock-count-print-btn'].disabled, true);
  assert.equal(ctx.getStockExportSnapshot(), null, 'stale results blocked');
  ctx.renderStock();
  assert.equal(ctx.stockQuerySnapshot.rows.length, 1);
  assert.equal(ctx.stockQuerySnapshot.rows[0].stock, 20);
  ctx.exportStockCSV();
  assert.equal(ctx.csvResult.name, '재고현황_2026-09-05.csv');
  assert.equal(ctx.csvResult.rows.length, 2);
  assert.equal(ctx.csvResult.rows[1][0], '2026-09-05');
  assert.equal(ctx.csvResult.rows[1][13], '20.00');
  assert.equal(ctx.csvResult.rows[1][14], '', 'Legacy records export blank boxes, not zero');
  ctx.window.DBMTStockReport.open = data=>{ctx.printed=data; return true;};
  ctx.printStockReport(); assert.equal(ctx.printed.rows[0].stock, 20);
  assert.equal(ctx.printed.filters.location, '물류창고');
  ctx.printStockCountSheet();
  assert.equal(ctx.printed.kind, 'count');
  assert.equal(ctx.printed.rows[0].stock, 20);
  assert.equal(ctx.printed.filters.location, '물류창고');
  el['stock-location-filter'].value = '';
  el['stock-search'].value = '"테스트 생산품" & 0987'; ctx.renderStock();
  assert.equal(ctx.stockQuerySnapshot.rows.length, 1);
  ctx.exportStockCSV();
  assert.equal(ctx.csvResult.rows.length, 2);
  assert.equal(ctx.csvResult.rows[1][6], made.lot);
  for(const print of [ctx.printStockReport,ctx.printStockCountSheet]){
    print();
    assert.deepEqual(Array.from(ctx.printed.rows,r=>r.lot),[made.lot]);
    assert.equal(ctx.printed.filters.query, el['stock-search'].value);
  }
  el['stock-search'].value = '검색결과 없음'; ctx.renderStock();
  assert.equal(ctx.stockQuerySnapshot.rows.length, 0);
  assert.match(el['stock-body'].innerHTML, /항목 없음/);
  el['stock-search'].value = ''; el['stock-location-filter'].value = '';
  ctx.stockSort('stock');
  const sorted = ctx.stockQuerySnapshot.rows.map(row=>row.stock);
  assert.deepEqual([...sorted], [...sorted].sort((a,b)=>a-b));
  el['stock-as-of-date'].value = ''; ctx.markStockSearchPending(); ctx.renderStock();
  assert.equal(ctx.stockCanAdjustCurrent(), true);
  assert.equal(ctx.stockQuerySnapshot.warning, '');
  ctx.DBMTAuth.can=()=>false;
  assert.equal(ctx.getStockExportSnapshot(), null);
  assert.match(ctx.lastMessage, /권한/);

  const split = harness();
  split.userTransactions = [
    {...base, date:'2026-09-01', type:'입고', price:10, weight:100},
    {...base, date:'2026-09-01', type:'입고', price:20, weight:200},
    {...base, date:'2026-09-02', type:'사용', price:20, stockUnitPrice:20, weight:80},
    {...base, date:'2026-09-02', type:'출고', price:999, stockUnitPrice:10, weight:30},
    {...base, date:'2026-09-03', type:'입고', price:30, weight:1000}
  ];
  const splitRows = Object.values(split.getStockMap('2026-09-02'));
  assert.equal(splitRows.length, 2);
  assert.equal(splitRows.find(row=>row.price===10).stock, 70);
  assert.equal(splitRows.find(row=>row.price===20).stock, 120);
  const deficit = harness();
  deficit.userTransactions=[{...base,date:'2026-09-01',type:'출고',weight:5,stockUnitPrice:5000}];
  assert.equal(sum(deficit.getStockMap('2026-09-01')), -5, 'negative stock is retained');
  const repack=harness();
  const repackBase={...made,stockRowId:'qa_repack_source',proddate:'2026-09-01'};
  repack.userTransactions=[
    {...repackBase,date:'2026-09-01',type:'생산입고',weight:20,boxCount:1},
    {...repackBase,date:'2026-09-02',type:'출고',weight:20,boxCount:4,stockUnitPrice:6000,price:8000},
    {...repackBase,date:'2026-09-02',type:'재고조정',weight:0,boxCount:1,_labelWeightSplitId:'qa_first'},
    {...repackBase,date:'2026-09-02',type:'재고조정',weight:0,boxCount:2,_labelWeightSplitId:'qa_second'}
  ];
  assert.equal(bucket(repack.getStockMap('2026-09-01'),made.product).stockBoxes,1);
  assert.equal(bucket(repack.getStockMap('2026-09-02'),made.product).stockBoxes,0,'Same-day repack box deltas apply before child shipments, even if RPC rows arrive out of order');
  assert.equal(sum(repack.getStockMap('2026-09-02')),0);
  repack.userTransactions.splice(1,1);repack.invalidateStockMap();
  assert.equal(bucket(repack.getStockMap(),made.product).stockBoxes,4);
  assert.equal(sum(repack.getStockMap()),20,'Repacking must not add KG');
  const merge={...repackBase,date:'2026-09-02',type:'재고조정',weight:0,boxCount:-3,
    _labelWeightSplitId:'qa_merge',_labelWeightMergeId:'qa_merge',_labelWeightMergedLabelId:'qa_new',stockArrivalDate:''};
  repack.userTransactions.unshift(merge);repack.invalidateStockMap();
  assert.equal(bucket(repack.getStockMap(),made.product).stockBoxes,1,'Split then merge even when the merge arrives first');
  assert.equal(sum(repack.getStockMap()),20);
  assert.equal(repack.boxCountDisplay(-3,'-',merge),'-3');
  assert.equal(repack.boxCountDisplay(-3,'-',{...merge,_labelWeightMergeId:''}),'-');
  assert.equal(repack.boxCountDisplay(-3,'-',{...merge,type:'입고'}),'-');
  const arrival=harness();
  const atDepot={...repackBase,stockLocation:'물류창고'};
  const move={...repackBase,type:'재고이동',fromLocation:'가공장',toLocation:'물류창고',stockUnitPrice:6000};
  arrival.userTransactions=[
    {...repackBase,date:'2026-09-01',type:'생산입고',weight:40,boxCount:4},
    {...move,date:'2026-09-02',weight:10,boxCount:1},
    {...move,date:'2026-09-03',weight:30,boxCount:3},
    {...merge,...atDepot,date:'2026-09-04',boxCount:-2,stockArrivalDate:'2026-09-03'},
    {...atDepot,date:'2026-09-05',type:'출고',weight:30,boxCount:1,stockUnitPrice:6000,_pdaLabelId:'qa_new'}
  ];
  const balances=date=>Object.values(arrival.getStockMap(date)).filter(row=>row.stock>0)
    .map(row=>[row.stockArrivalDate,row.stock,row.stockBoxes]).sort();
  assert.deepEqual(balances('2026-09-04'),[['2026-09-02',10,1],['2026-09-03',30,1]]);
  assert.deepEqual(balances('2026-09-05'),[['2026-09-02',10,1]],'Merged PDA label ships only its own arrival');
  arrival.userTransactions.splice(-1,1,
    {...atDepot,date:'2026-09-05',type:'재고조정',weight:0,boxCount:1,stockArrivalDate:'2026-09-03',
      _labelWeightSplitId:'qa_resplit',_labelWeightChildIds:['qa_child1','qa_child2']},
    {...atDepot,date:'2026-09-06',type:'재고이동',fromLocation:'물류창고',toLocation:'가공장',weight:15,boxCount:1,
      stockUnitPrice:6000,_pdaLabelId:'qa_child1'});
  arrival.invalidateStockMap();
  assert.deepEqual(balances('2026-09-06'),[['2026-09-02',10,1],['2026-09-03',15,1],['2026-09-06',15,1]]);
  console.log('PASS: cutoff, inclusive dates, production, transfers, adjustments, cost/LOT buckets, cache isolation, filters, permissions, CSV, stale guards');
}

async function testStockDocuments(page){
  await page.addScriptTag({path:path.join(repo,'welstory-stock-documents.js')});
  await page.evaluate(()=>{
    DBMTAuth.can=(menu,action)=>menu==='stock' && action==='view';
    DBMTAuth.getSessionToken=()=>'viewer-session';
    const receipts=[
      ['가상 수입육','호주산','801000000001'], ['가상 국내육','국내산','L02610011234001'],
      ['도축장 미기록','국내산','120000000001'],
      ['늦은 응답','호주산','801000000002'], ['빈 결과','미국산','801000000003'], ['번호 없음','국내산','']
    ];
    userTransactions=receipts.map(([product,origin,lot])=>({product,origin,lot,date:'2026-09-01',
      type:'입고',stockLocation:'가공장',weight:10,price:1000}));
    invalidateStockMap();
    window.documentCalls=[];
    window.sbFunctionRequest=async(endpoint,params)=>{
      documentCalls.push({endpoint,...params});
      if(params.traceNo==='801000000002') return new Promise(resolve=>{
        window.releaseDocument=()=>resolve({ok:true,documents:[{number:'OLD-BL',date:'2026-01-01'}]});
      });
      const documents=params.traceNo==='801000000001' ? [
        {number:'BL-ONE',date:'2026-04-16'}, {number:'BL-TWO',date:'2026-03-07'}
      ] : params.traceNo==='L02610011234001' ? [
        {number:'CERT-FIRST',date:'',slaughterHouse:'가상 축산물공판장'},
        {number:'CERT-SECOND',date:'2026-05-09',slaughterHouse:'다른 공판장'}
      ] : params.traceNo==='120000000001' ? [{number:'CERT-NO-HOUSE',date:'2026-07-15'}] : [];
      return {ok:true,documents};
    };
  });
  await page.locator('#stock-search').fill('');
  await page.locator('#stock-search-btn').click();
  const buttons=page.locator('#stock-body > tr > td:nth-child(6) .stock-documents-btn');
  await buttons.first().waitFor();
  assert.equal(await buttons.count(),5);
  assert(await page.locator('#stock-manage-head').isHidden());
  assert.equal(await page.locator('#stock-body .stock-col-manage').count(),0);
  assert.equal(await page.locator('#stock-body').getByRole('button',{name:'조회',exact:true}).count(),0);
  assert.equal(await page.locator('#stock-body .stock-adjust-btn').count(),0);
  const lotButton=lot=>page.locator('#stock-body').getByRole('button',{name:lot,exact:true});
  const dialog=page.locator('#stock-documents-modal');
  const records=dialog.locator('#stock-documents-body tr');
  const headings=dialog.locator('th:visible');
  const close=()=>dialog.locator('#stock-documents-close').click();

  await lotButton('801000000001').click();
  await records.getByText('BL-TWO',{exact:true}).waitFor();
  assert.deepEqual(await headings.allTextContents(),['발급번호(B/L)','등록일자(수입연월일)']);
  assert((await dialog.locator('#stock-documents-context').innerText()).includes('801000000001'));
  assert.deepEqual(await records.evaluateAll(rows=>rows.map(row=>[...row.cells].map(cell=>cell.innerText))),
    [['BL-ONE','2026-04-16'],['BL-TWO','2026-03-07']]);
  await close();
  await lotButton('801000000002').click();
  await page.waitForFunction(()=>!!window.releaseDocument);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await lotButton('L02610011234001').press('Enter');
  await records.getByText('CERT-FIRST',{exact:true}).waitFor();
  await page.evaluate(()=>releaseDocument());
  assert.equal(await records.count(),1);
  assert.deepEqual(await headings.allTextContents(),['발급번호(확인서번호)','등록일자(발급일자)','도축장']);
  assert.deepEqual(await records.locator('td').allTextContents(),['CERT-FIRST','—','가상 축산물공판장']);
  assert.doesNotMatch(await dialog.innerText(),/OLD-BL|CERT-SECOND|2026-05-09|다른 공판장/);
  await close();
  await lotButton('120000000001').click();
  await records.getByText('CERT-NO-HOUSE',{exact:true}).waitFor();
  assert.deepEqual(await records.locator('td').allTextContents(),['CERT-NO-HOUSE','2026-07-15','—']);
  await close();
  await lotButton('801000000001').click();
  await records.getByText('BL-TWO',{exact:true}).waitFor();
  assert.equal(await headings.count(),2);
  assert.equal(await records.first().locator('td').count(),2);
  await close();
  await lotButton('801000000003').click();
  await dialog.locator('#stock-documents-status').getByText(/없/).waitFor();
  assert.equal(await records.count(),0);
  await close();
  const missing=page.locator('#stock-body > tr').filter({hasText:'번호 없음'}).locator('td').nth(5);
  assert.equal(await missing.innerText(),'-');
  assert.equal(await missing.locator('button').count(),0);
  const calls=await page.evaluate(()=>window.documentCalls);
  assert.deepEqual(calls.map(call=>[call.endpoint,call.traceNo]),[
    ['meatwatch-lookup','801000000001'],['meatwatch-lookup','801000000002'],
    ['livestock-trace-lookup','L02610011234001'],['livestock-trace-lookup','120000000001'],['meatwatch-lookup','801000000003']
  ]);
  assert(calls.every(call=>call.purpose==='inventory-stock-documents' && call.sessionToken==='viewer-session'));
  console.log('PASS: view-only stock documents, paired import records, first domestic certificate, missing trace, no data and stale dialog response');
}

async function testBrowser(){
  const {chromium} = require('playwright');
  const {PDFDocument} = require('pdf-lib');
  const {getDocument} = await import(pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href);
  const executablePath = process.env.CHROME_PATH || [chromium.executablePath(), 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(candidate=>fs.existsSync(candidate));
  const browser = await chromium.launch({headless:true, executablePath});
  const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'dbmt-stock-report-'));
  try{
    const page = await browser.newPage({viewport:{width:1440,height:1000}});
    page.on('pageerror',error=>console.error('Print page error:',error.message));
    await page.addInitScript(()=>{window.print=()=>{window.printCalled=true;};});
    await page.goto('about:blank');
    const pageHtml = html.slice(html.indexOf('<div class="tab-panel" id="p-stock">'), html.indexOf('<!-- ═', html.indexOf('id="stock-adjust-modal"')));
    const css = fs.readFileSync(path.join(repo, 'styles/main.css'), 'utf8');
    await page.setContent(`<html lang="ko"><head><meta charset="utf-8"><style>${css}</style></head><body><main>${pageHtml}</main></body></html>`);
    await page.evaluate(()=>document.getElementById('p-stock').classList.add('active'));
    await page.addScriptTag({content:setup + functions + printSource});
    assert.equal(await page.locator('#stock-print-btn').isDisabled(), true);
    await page.locator('#stock-as-of-date').fill('2026-09-05');
    await page.locator('#stock-search-btn').click();
    await page.waitForFunction(()=>!stockSearchDirty && !!stockQuerySnapshot);
    assert.equal(await page.locator('#stock-body tr').count(), 3);
    assert.equal(await page.locator('.stock-adjust-btn').count(), 0);
    await page.screenshot({path:path.join(artifacts,'stock-page.png'),fullPage:true});
    const popupEvent = page.waitForEvent('popup');
    await page.locator('#stock-print-btn').click();
    const popup = await popupEvent;
    await popup.waitForFunction(()=>document.documentElement.dataset.printReady === 'true');
    assert.equal(await popup.locator('h1').innerText(), '재고현황');
    assert.equal(await popup.locator('tbody tr').count(), 3);
    assert.deepEqual((await popup.locator('thead th').allTextContents()).slice(10,13), ['재고(KG)','박스수','단가']);
    assert.equal(await popup.locator('tbody tr:first-child td').count(),15);
    assert.equal(await popup.locator('tbody tr:first-child td').nth(11).innerText(),'미기록');
    assert.ok((await popup.locator('article').innerText()).includes('455,000원'));
    await popup.close();
    const countPopupEvent = page.waitForEvent('popup');
    await page.locator('#stock-count-print-btn').click();
    const countPopup = await countPopupEvent;
    await countPopup.waitForFunction(()=>document.documentElement.dataset.printReady === 'true');
    assert.equal(await countPopup.locator('h1').innerText(), '재고 실사조사표');
    assert.deepEqual(await countPopup.locator('thead th').allTextContents(),
      ['No.','지점','품목 / 포장 / 비고','브랜드 / 등급','이력번호 / 입고일(생산일)','원산지','조정','현재고','실재고','차이']);
    assert.ok(!(await countPopup.locator('.summary').innerText()).includes('재고금액'));
    assert.equal(await countPopup.locator('tbody tr:first-child td').count(), 10);
    const firstStock=await page.evaluate(()=>stockQuerySnapshot.rows[0].stock.toFixed(2));
    assert.equal(await countPopup.locator('tbody tr:first-child td').nth(7).innerText(), firstStock);
    assert.equal(await countPopup.locator('tbody tr:first-child td').nth(8).innerText(), '');
    assert.equal(await countPopup.locator('tbody tr:first-child td').nth(9).innerText(), '');
    await countPopup.close();
    await page.locator('#stock-search').fill('"테스트 생산품" & 0987');
    await page.locator('#stock-search').press('Enter');
    await page.waitForFunction(()=>!stockSearchDirty);
    assert.deepEqual(await page.locator('#stock-body tr td:nth-child(6)').allTextContents(),[made.lot]);
    assert.ok(await page.locator('#stock-search-help').isVisible());
    await page.locator('#stock-search').fill('생산품');
    assert.equal(await page.locator('#stock-print-btn').isDisabled(), true);
    await page.locator('#stock-search-btn').click();
    await page.waitForFunction(()=>!stockSearchDirty);
    assert.equal(await page.locator('#stock-body tr').count(), 1);
    await page.locator('button', {hasText:'현재'}).click();
    await page.waitForFunction(()=>!stockSearchDirty);
    assert.equal(await page.locator('#stock-as-of-date').inputValue(), '');
    assert.equal(await page.locator('.stock-adjust-btn').count(), 1);
    await testStockDocuments(page);

    const ctx = harness();
    const report = ctx.window.DBMTStockReport;
    const rows = Object.values(ctx.getStockMap('2026-09-05'));
    const model = {filters:{asOfDate:'2026-09-05',status:'재고'},rows,queriedAt:'2026. 9. 7. 오전 10:00:00'};
    const attack = '<script>window.INJECTED=true</script><img src=x onerror=alert(1)>';
    const cases = [
      ['normal', {...model,rows:[{...rows[0],stock:0,stockBoxes:12,stockArrivalDate:'2026-09-04',factoryProductionDate:'2026-09-01'},...rows.slice(1)]}],
      ['medium', {...model,rows:Array.from({length:15},(_,i)=>({...rows[i%rows.length],lot:`0000000000${i}`}))}],
      ['long', {...model,rows:Array.from({length:60},(_,i)=>({...rows[i%rows.length],lot:`TEST-LOT-${String(i).padStart(4,'0')}`,product:'긴 품목명과 포장규격 줄바꿈 확인용 테스트 원료육'}))}],
      ['count', {...model,kind:'count',rows:Array.from({length:30},(_,i)=>({...rows[i%rows.length],lot:`COUNT-LOT-${String(i).padStart(4,'0')}`}))}],
      ['empty', {...model,rows:[]}],
      ['escaped', {...model,companyName:attack,filters:{...model.filters,query:attack},rows:[{...rows[0],product:attack,lot:attack}],warning:attack}]
    ];
    for(const [name, data] of cases){
      await page.setContent(report.buildDocument(data));
      await page.waitForFunction(()=>document.documentElement.dataset.printReady==='true');
      const geometry=await page.evaluate(()=>{
        const sheet=document.querySelector('.sheet').getBoundingClientRect(), report=document.querySelector('.report').getBoundingClientRect();
        return {width:report.width,maxWidth:sheet.width,fontSize:parseFloat(getComputedStyle(document.querySelector('.report')).fontSize),zoom:document.querySelector('.report').style.zoom};
      });
      assert.ok(geometry.width<=geometry.maxWidth+1, `${name}: horizontal overflow ${JSON.stringify(geometry)}`);
      assert.ok(geometry.fontSize>=12.5 && !geometry.zoom, `${name}: print text was scaled down ${JSON.stringify(geometry)}`);
      const pages=await page.evaluate(()=>[...document.querySelectorAll('.sheet')].map(sheet=>({
        height:sheet.querySelector('.report').getBoundingClientRect().height,
        rows:sheet.querySelectorAll('tbody tr').length,
        header:!!sheet.querySelector('thead')
      })));
      assert.ok(pages.every(sheet=>sheet.height<=188*96/25.4+2 && sheet.rows>0 && sheet.header),
        `${name}: page boundary or repeated heading ${JSON.stringify(pages)}`);
      if(name==='normal')assert.deepEqual((await page.locator('tbody tr:first-child td').allTextContents()).slice(10,12),['0.00','12']);
      if(name==='empty')assert.equal(await page.locator('tbody td').getAttribute('colspan'),'15');
      if(name==='count'){
        assert.ok(pages.length>1, 'Count sheet should paginate');
        assert.deepEqual(await page.locator('thead').first().locator('th').allTextContents(),
          ['No.','지점','품목 / 포장 / 비고','브랜드 / 등급','이력번호 / 입고일(생산일)','원산지','조정','현재고','실재고','차이']);
        assert.equal(await page.locator('tbody tr').first().locator('td').count(),10);
        assert.equal(await page.locator('tbody tr').first().locator('td').nth(8).innerText(),'');
        assert.equal(await page.locator('tbody tr').first().locator('td').nth(9).innerText(),'');
      }
      if(name==='long'){
        assert.ok(pages.length<=5 && pages[0].rows>=14,
          `${name}: report should fit about twice as many rows per page ${JSON.stringify(pages)}`);
      }
      assert.equal(await page.evaluate(()=>window.INJECTED),undefined);
      await page.screenshot({path:path.join(artifacts,`${name}.png`),fullPage:true});
      const pdf = await page.pdf({path:path.join(artifacts,`${name}.pdf`),preferCSSPageSize:true,printBackground:true,displayHeaderFooter:false});
      const parsed = await PDFDocument.load(pdf);
      assert.equal(parsed.getPageCount(),pages.length,`${name}: one PDF page per report sheet`);
      if(name==='long') assert.ok(parsed.getPageCount()>1,`${name}: rows must span multiple pages`);
      for(const pdfPage of parsed.getPages()){
        const size = pdfPage.getSize();
        assert.ok(Math.abs(size.width-841.89)<2 && Math.abs(size.height-595.28)<2,`${name}: A4 landscape`);
      }
      const doc = await getDocument({data:new Uint8Array(pdf),useSystemFonts:true}).promise;
      let text='';
      for(let pageNo=1;pageNo<=doc.numPages;pageNo++){
        const pdfPage=await doc.getPage(pageNo);
        text+=(await pdfPage.getTextContent()).items.map(item=>item.str).join('').replace(/\s/g,'');
      }
      assert.ok(text.includes('2026-09-05마감'),`${name}: cutoff missing`);
      if(name==='normal')assert.ok(text.includes('2026-09-04(2026-09-01)'),'Both dates must be legible in the printed PDF');
      assert.ok(text.includes(name==='count' ? '실재고와차이는현장실사후기입하세요.' : '기준일이후거래는날짜별조회에서제외됩니다.'),`${name}: footer missing`);
      for(const row of data.rows) assert.ok(text.includes(row.lot.replace(/\s/g,'')),`${name}: missing LOT ${row.lot}`);
      await doc.destroy();
      console.log(`${name}: ${parsed.getPageCount()} A4 landscape pages, ${data.rows.length} rows, ${geometry.fontSize}px text`);
    }
    console.log(`Artifacts: ${artifacts}`);
  }finally{await browser.close();}
}
(async()=>{await testLogic(); if(!process.argv.includes('--unit-only')) await testBrowser();})().catch(error=>{console.error(error);process.exitCode=1;});
