// Real ledger and UI with fictional receipt/barcode sources. Every server write is mocked.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),os=require('node:os');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const files=['stock-locations.js','stock-ledger.js','receipt-expiry.js','work-order-stock-groups.js','stock-receipt-view.js'];
const receipts=require('./pda-raw-receipt-fixture.cjs').map(row=>({...row,price:5300,amount:Math.round(row.weight*5300)}));
const pure={};pure.window=pure;for(const file of files)vm.runInNewContext(fs.readFileSync(path.join(root,file),'utf8'),pure);
const view=pure.window.DBMTStockReceiptView,ledger=pure.DBMTStockLedger;
const stock=transactions=>ledger.rows(ledger.calculate(transactions));
const group=transactions=>view.groupRows(stock(transactions),transactions);
const receiptDate=receipts[0].date;
const original=JSON.stringify(receipts),rows=stock(receipts),rawBefore=JSON.stringify(rows),grouped=view.groupRows(rows,receipts);
assert.equal(grouped.length,1);assert.equal(grouped[0].stock,2313.93);assert.equal(grouped[0].total_in,2313.93);
assert.equal(grouped[0].stockBoxes,101);assert.equal(grouped[0]._inventoryStockRows.length,10);
assert(rows.every(row=>!row.factoryProductionDate));
assert.equal(view.displayDate(grouped[0]),receiptDate);
assert.equal(view.members(grouped[0])[0].proddate,receipts[0].proddate);
assert.equal(view.summarize(grouped).totalAmount,ledger.summarize(rows).totalAmount);
assert.equal(JSON.stringify(rows),rawBefore);assert.equal(JSON.stringify(receipts),original);
assert.equal(new Set(view.members(grouped[0]).map(row=>row.stockRowId)).size,10);
const same={...receipts[0],id:'qa-use',type:'사용',weight:38.33,boxCount:2};
const out={...receipts[1],id:'qa-out',type:'출고',weight:56.62,boxCount:3,stockUnitPrice:5300,price:9900};
const adj={...receipts[2],id:'qa-adjust',type:'재고조정',weight:-.5,boxCount:0};
const changes=[...receipts,same,out,adj],remaining=group(changes)[0];
assert.equal(remaining.stock,2218.48);assert.equal(remaining.total_use,38.33);assert.equal(remaining.total_out,56.62);
assert.equal(remaining.total_adjust,-.5);assert.equal(remaining.stockBoxes,96);
for(const key of ['total_in','total_use','total_out','total_adjust','stock'])assert.equal(Math.round(remaining[key]*100),stock(changes).reduce((sum,row)=>sum+Math.round((row[key]||0)*100),0));
for(const field of ['date','trader','traderId','labelProductId','product','lot','price','stockLocation','origin','packunit','brand','factoryNo','grade','storage','stockNote','note']){
  const changed=receipts.slice(0,2).map(row=>({...row}));changed[1][field]=field==='price'?5301:'different';
  assert.equal(group(changed).length,2,'Do not merge different '+field);
}
assert.equal(group(receipts.map(({_pdaRawRequestId,...row})=>row)).length,10,'Ordinary inbound stays independent');
assert.equal(group(receipts.map(row=>({...row,type:'생산입고'}))).length,10,'Produced stock stays independent');
assert.equal(view.filterRows(grouped,{query:receiptDate,status:'재고'}).length,1,'Search finds the displayed receipt date');
assert.equal(view.filterRows(grouped,{query:'2026-07-23',status:'재고'}).length,1,'Search finds dates within whole bundle');
assert.equal(view.filterRows(grouped,{query:'"QA 돈등심" & swift 2026-07-23 '+receiptDate}).length,1);
assert.equal(view.filterRows(grouped,{query:'2026-07-23 2026-07-30'}).length,0,'Do not combine unrelated manufacturing dates in a bundle');
const example={product:'후지(작업)',brand:'QA',grade:'A',packunit:'5KG',lot:'120008906436',stockLocation:'가공장',
  origin:'국내산',stockNote:'푸드박스(제육)',stock:24};
const samples=[example,{...example,product:'미후지(작업)',stockNote:'큐브'},
  {...example,stockLocation:'물류창고',lot:'120000602086',stockNote:'푸드박스(잡채)'},
  {...example,product:'후지 & 갈비',stock:0}];
const find=(query,options={})=>view.filterRows(samples,{query,status:'재고',...options}).map(row=>row.lot);
assert.deepEqual(find('후지(작'),samples.slice(0,3).map(row=>row.lot));
assert.deepEqual(find('가공장후지(작업)'),[example.lot]);
for(const query of ['후지 6436','후지&6436',' 6436  &&  후지 '])assert.deepEqual(find(query),[example.lot,example.lot]);
assert.deepEqual(find('"후지(작업)"'),[example.lot,samples[2].lot]);
for(const query of ['"후지(작업)" 6436','6436 & “후지(작업)”','후지 푸드박스 제육','qa & 5kg 제육 국내산']){
  assert.deepEqual(find(query),[example.lot]);
}
assert.deepEqual(find('"후지(작업)" 6436',{location:'물류창고'}),[]);
assert.deepEqual(find('"후지 & 갈비" 6436',{status:'소진'}),[example.lot]);
assert.deepEqual(find('"후지" 6436'),[]);
assert.deepEqual(find('후지 6436 잡채'),[]);
assert.deepEqual(find('후지 5KG1200'),[],'Search terms cannot span separate columns');
assert.equal(view.filterRows(grouped,{location:'물류창고'}).length,0);
const shortage=group([...receipts.slice(0,2),{...receipts[0],type:'사용',weight:receipts[0].weight+10,boxCount:receipts[0].boxCount+1}])[0];
assert(view.hasNegative(shortage));assert(shortage.stock>0);assert.equal(shortage.stockBoxes,null);
assert.equal(view.filterRows([shortage],{status:'재고'}).length,1,'Positive group cannot conceal member shortage');
assert.equal(view.filterRows([shortage],{status:'소진'}).length,0);
const zeroWithDeficit={...shortage,stock:0};assert.equal(view.filterRows([zeroWithDeficit],{status:'재고'}).length,1);
assert.equal(view.boxText(-3),'-3');assert.equal(view.boxText(null),'박스 미기록');
assert.equal(group(receipts.map((row,i)=>({...row,boxCount:i?row.boxCount:null})))[0].stockBoxes,null);
const tiny=receipts.slice(0,2).map(row=>({...row,weight:.25,boxCount:1,price:1}));
assert.equal(group(tiny)[0].stock,.5);assert.equal(view.amount(group(tiny)[0]),0,'Sum rounded source valuations, never round aggregate again');
assert.equal(ledger.rows(ledger.calculate(receipts,{asOfDate:'2026-10-19'})).length,0);
const made={id:'qa-made',type:'생산입고',product:'QA 자체 생산품',lot:'QA-MADE',stockRowId:'qa-factory',
  date:'2026-10-21',weight:10,boxCount:2,price:0,origin:'미국산',stockLocation:'가공장'};
const laterRaw={id:'qa-later-raw',type:'입고',product:'QA 원료육',lot:'QA-LATER-RAW',stockRowId:'qa-later-raw',
  date:'2026-10-23',proddate:'2026-08-01',weight:5,boxCount:1,price:5300,origin:'미국산',stockLocation:'가공장'};
const transfer=(source,fields={})=>({...source,id:'qa-move-'+source.id,type:'재고이동',date:'2026-10-22',
  fromLocation:'가공장',toLocation:'물류창고',weight:4,boxCount:1,...fields});
const legacyMade={...made,id:'qa-legacy-made',stockRowId:'',lot:'QA-LEGACY',price:5000};
const movementRows=stock([made,transfer(made),legacyMade,transfer(legacyMade,{proddate:legacyMade.date}),
  receipts[0],transfer(receipts[0])]);
const producedRows=movementRows.filter(row=>row.product===made.product);
assert.equal(producedRows.length,4,'Both ID-based and legacy production transfer to another warehouse');
assert(producedRows.every(row=>row.factoryProductionDate===made.date),'Produced dates follow stock, including zero-cost production');
assert(producedRows.every(row=>view.displayDate(row)===(row.stockLocation==='물류창고'?'2026-10-22 (2026-10-21)':made.date)));
const delayed={...made,id:'qa-next',stockRowId:'qa-next',date:'2026-11-30',proddate:'2026-11-29'};
const repeatedLot=stock([made,delayed,transfer(delayed,{date:'2026-12-16'}),
  transfer(delayed,{id:'qa-return',date:'2026-12-24',fromLocation:'물류창고',toLocation:'가공장',
    stockArrivalDate:'2026-12-16',weight:2})]);
const returned=repeatedLot.find(row=>row.stockArrivalDate==='2026-12-24');
assert.equal(view.arrivalDate(returned),'2026-12-24');
assert.equal(view.displayDate(returned),'2026-12-24 (2026-11-29)');
assert.equal(view.filterRows(repeatedLot,{query:'2026-12-24'}).length,1);
assert.deepEqual(Array.from(view.filterRows(repeatedLot,{query:'2026-11-29'}),view.displayDate).sort(),
  ['2026-11-30 (2026-11-29)','2026-12-16 (2026-11-29)','2026-12-24 (2026-11-29)'],
  'Dates follow each production receipt through transfers and returns, even with a shared lot');
const rawMoved=movementRows.find(row=>row.stockRowId===receipts[0].stockRowId&&row.stockLocation==='물류창고');
assert(rawMoved);
assert.equal(rawMoved.proddate,receipts[0].proddate);
assert.equal(rawMoved.factoryProductionDate,undefined);
assert.equal(view.displayDate(rawMoved),'2026-10-22','The destination displays the date the stock arrived there');
assert.equal(rawMoved.originalInboundDate,receiptDate);
for(const raw of [laterRaw,{...laterRaw,stockRowId:''},made,legacyMade]){
  const edited={...raw,_stockNoteEdited:true,stockNote:'신규',boxCount:2};
  const moved=transfer(raw,{stockNote:'이전',date:'2026-10-24',proddate:raw.proddate||raw.date});
  const historical={...moved,id:'qa-sold',stockLocation:'물류창고',date:'2026-10-25',stockNote:'출고 당시',type:'출고',weight:1,boxCount:0};
  for(const memo of ['신규','']){
    const balances=stock([{...edited,stockNote:memo},moved,historical]);
    assert.equal(balances.length,2);
    assert(balances.every(s=>s.stockNote===memo && s._stockNoteEdited===true),'Edited notes apply at every site');
    if(!raw.stockRowId)assert(balances.every(s=>s.legacyReceiptId===raw.id));
    assert.equal(historical.stockNote,'출고 당시');
  }
}
const pooledRaw=stock([{...laterRaw,stockRowId:''},{...laterRaw,stockRowId:'',date:'2026-10-19'}]);
assert.equal(pooledRaw.length,1);
assert.equal(view.displayDate(pooledRaw[0]),'2026-10-19','Legacy pooled stock shows the earliest known receipt');
const pool=['qa-first','qa-second'].map(id=>({...laterRaw,stockRowId:'',id,_stockNoteEdited:true,stockNote:'공통 재고'}));
const poolRows=stock([...pool,transfer(pool[0],{date:'2026-10-25',weight:4,_stockNoteEdited:false,stockNote:'이전 비고'})]);
assert(poolRows.every(row=>row.legacyReceiptIds?.length===2 && row.stockNote==='공통 재고'));
const undatedRaw=stock([{...laterRaw,date:''}])[0];
assert.equal(view.displayDate(undatedRaw),'','A missing receipt date does not fall back to the raw manufacturing date');
vm.runInNewContext(fs.readFileSync(path.join(root,'stock-report.js'),'utf8'),pure);
const lot='900001234567';
const dated=receipts.slice(0,2).map((row,i)=>({...row,lot,stockNote:'고객사 A',note:'입고 확인 / 소비기한: 2028-03-0'+(5-i)}));
const datedOriginal=JSON.stringify(dated);
const datedBundle=group(dated);
assert.equal(datedBundle.length,1,'Dates alone must not split a PDA stock bundle');
assert.equal(datedBundle[0].receiptExpiry,'2028-03-04');
assert.equal(datedBundle[0].stockNote,'고객사 A');
assert.equal(view.filterRows(datedBundle,{query:'2028-03-04'}).length,1);
assert.equal(view.filterRows(datedBundle,{query:'고객사 2028-03-04 & '+lot}).length,1);
assert.equal(group([dated[0],{...dated[1],note:'입고 확인'}]).length,1,'A missing date does not change other note text');
assert.equal(group([dated[0],{...dated[1],note:'다른 용도 / 소비기한: 2028-03-04'}]).length,2);
assert.equal(group(dated.map(row=>({...row,lot:''}))).length,2,'Missing lot numbers do not share expiry');
assert.equal(JSON.stringify(dated),datedOriginal);
const sameLot=[...dated,transfer(dated[0]),{...laterRaw,lot,note:'소비기한: 2028-01-01'},
  {...made,lot},transfer({...made,lot})];
const shared=group(sameLot);
assert.equal(shared.filter(row=>row.receiptExpiry==='2028-01-01').length,3,'Same lot across sites and raw products');
assert(shared.filter(row=>row.product===made.product).every(row=>!row.receiptExpiry),'Factory products have their own expiry');
const cutoff='2026-10-22';
const prior=view.groupRows(ledger.rows(ledger.calculate(sameLot,{asOfDate:cutoff})),sameLot,cutoff);
assert.equal(prior.filter(row=>row.receiptExpiry==='2028-03-04').length,2,'Later purchases must not affect an earlier view');
for(const kind of ['stock','count']){
  const datedReport=pure.window.DBMTStockReport.buildDocument({rows:datedBundle,kind});
  assert.match(datedReport,/소비기한 2028-03-04/);assert.doesNotMatch(datedReport,/2028-03-05/);
  const report=pure.window.DBMTStockReport.buildDocument({rows:[remaining,...producedRows],kind});
  assert.match(report,/2218.48|2,218.48/);
  assert.match(report,/이력번호 \/ 입고일\(생산일\)/);
  assert.match(report,/QA-RAW-LOT<span class="detail">2026-10-20<\/span>/);
  assert.match(report,/2026-10-22 \(2026-10-21\)/);assert.doesNotMatch(report,/2026-07-23/);assert.match(report,/PDA 입고묶음/);
}
assert.match(pure.window.DBMTStockReport.buildDocument({rows:[shortage]}),/일부 부족/);
assert.match(pure.window.DBMTStockReport.buildDocument({rows:group(tiny)}),/재고금액 <strong>0원/);
console.log('PASS: 10 PDA sources -> 1 bundle, exact quantities/cost/boxes, boundaries, dates, negative/unknown boxes, raw barcode identities intact');

const names=['localDateString','normProdDate','priceKey','priceProductKey','samePriceText','samePriceProductText',
  'normalizeOriginName','originKey','sameOriginText','normalizeStockLocation','stockLocationKey','getTxnStockLocation',
  'parseAppNumber','stockPriceKey','stockDateKey','stockMapKey','sameStockIdentity','getTxnUnitPrice','getStockTxnProddate',
  'stockLedgerDateKey','parseOptionalBoxCount','boxCountDisplay','getStockMap','invalidateStockMap','htmlEscape','jsArg',
  'stockCanAdjustCurrent','stockTableColspan','setStockExportEnabled','getStockQueryFilters','stockQueryDescription','renderStock',
  'stockManagementButtons','renderStockReceiptDetails','toggleStockReceiptDetails','stockPersonalCan','applyStockPermissionState',
  'closeStockAdjust','openStockAdjust','updateStockAdjustPermissions','calcStockAdjustDiff','saveStockAdjust',
  'getStockExportSnapshot','exportStockCSV','stockSort'];
const functions=names.map(name=>{const found=html.match(new RegExp('(?:async )?function '+name+'\\([^]*?\\n\\}'));assert(found,name);return found[0]}).join('\n');
const artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-stock-receipt-'));
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>route.abort());
    await page.setContent('<!doctype html><main></main>');
    await page.evaluate(markup=>{const template=document.createElement('template');template.innerHTML=markup;
      for(const id of ['p-stock','stock-adjust-modal','stock-note-modal'])document.querySelector('main').append(template.content.querySelector('#'+id));
      document.getElementById('p-stock').classList.add('active');
    },html);
    await page.addStyleTag({content:fs.readFileSync(path.join(root,'styles/main.css'),'utf8')});
    for(const file of [...files,'stock-report.js','stock-note-editor.js'])await page.addScriptTag({content:fs.readFileSync(path.join(root,file),'utf8')});
    await page.addScriptTag({content:`
      let userTransactions=${JSON.stringify(receipts)},transactions=[...userTransactions],EXCEL_TRANSACTIONS=[],EXCEL_STOCK=[],labelProducts=[];
      let _stockMapCache=null,stockQuerySnapshot=null,stockSearchActivated=false,stockSearchDirty=true,stockRenderTimer=null,stockSortKey='product',stockSortDir='asc';
      let canEdit=true,canView=true,canSetBoxes=true,writes=[],messages=[],csvResult=null;
      let transactionWritePending=0,productionWritePending=0,inventoryRefreshPromise=null,labelProductionRefreshPromise=null;
      let _editTxnId=null,_editProdId=null,noteWrites=[],rejectNote=false;
      let countCalls=[],rejectCount=false;
      const STOCK_LOCATION_DEFAULT='가공장',DBMTAuth={isPersonal:()=>true,can:(section,action)=>section==='transactions'?canSetBoxes:action==='view'?canView:canEdit,getSessionToken:()=> 'fictional-session'};
      const toast=value=>messages.push(value),refreshStockLocationFilter=()=>{},activePageId=()=> 'p-stock';
      const normalizeLabelProductTaxType=value=>value,markLocalCoreChanged=()=>invalidateStockMap(),safeLocalStorageSet=()=>{};
      const makeAppId=prefix=>prefix+'-fictional-'+writes.length,downloadCSV=(rows,name)=>{csvResult={rows,name}},renderTransactions=()=>{};
      const saveTransactionRows=async record=>{writes.push(structuredClone(record));invalidateStockMap()};
      const sbRpc=async(name,args)=>{
        if(name==='dbmt_erp_save_stock_count_checked'){
          countCalls.push(structuredClone(args));
          if(rejectCount)return {ok:false,message:'실사 저장 실패'};
          const {id,date,product,lot,origin,packunit,proddate,stockLocation,stockRowId,stockArrivalDate,sourceStockKey,stockUnitPrice,price}=args.p_record;
          const boxTransaction={id:'qa-box-'+id,date,product,lot,origin,packunit,proddate,stockLocation,stockRowId,
            stockArrivalDate,sourceStockKey,stockUnitPrice,price,type:'박스기준',weight:0,amount:0,boxCountAfter:args.p_box_count};
          return {ok:true,transaction:args.p_record,boxTransaction};
        }
        if(name==='dbmt_erp_save_stock_note'){
          noteWrites.push(structuredClone(args));
          if(rejectNote)throw Error('다른 사용자가 비고를 수정했습니다.');
          return {ok:true,rows:args.p_sources.map(s=>({...userTransactions.find(t=>t.id===s.id),stockNote:args.p_note,_stockNoteEdited:true}))};
        }
        if(name!=='dbmt_erp_save_stock_adjust')throw Error(name);
        writes.push(structuredClone(args.p_record));return {ok:true,transaction:args.p_record};
      };
      ${functions}
      renderStock();
    `});
    const summaries=page.locator('#stock-body>tr:not(.stock-receipt-details)');
    const quantities=row=>row.evaluate(tr=>[tr.cells[12].textContent,tr.cells[11].textContent]);
    const headers=page.locator('#stock-table > thead th');
    const headings=(await headers.allTextContents()).map(value=>value.trim());
    assert.deepEqual(headings.slice(2,7),['브랜드','원산지','등급','이력번호','입고일(생산일)']);
    assert.deepEqual(headings.slice(11,14),['박스수','재고(KG)','단가']);
    assert.equal(await summaries.count(),1);
    assert.equal(await summaries.locator('td').count(),await headers.count());
    assert.deepEqual(await quantities(summaries),['2313.93','101']);
    assert.equal(await page.locator('.stock-receipt-details > td').getAttribute('colspan'),String(await headers.count()));
    const dateHeading=page.getByRole('columnheader',{name:/입고일\(생산일\)/});
    assert.equal((await dateHeading.innerText()).trim(),'입고일(생산일)');
    assert.deepEqual((await summaries.locator('td').allTextContents()).slice(2,7),['SWIFT','미국산','-',receipts[0].lot,receiptDate]);
    assert.match(await page.locator('#stock-stats').innerText(),/2,313|2313/);
    assert.equal(await page.locator('.stock-receipt-details:visible').count(),0);
    await page.getByRole('button',{name:'입고묶음 상세',exact:true}).click();
    assert.equal(await page.locator('.stock-receipt-table tbody tr').count(),10);
    assert.doesNotMatch(await page.locator('.stock-receipt-table').innerText(),/생산일|2026-07-23/);
    const groupAction=page.locator('#stock-body .stock-col-manage [data-stock-group]');
    assert.equal(await groupAction.getAttribute('aria-expanded'),'true');
    await page.screenshot({path:path.join(artifacts,'desktop-expanded.png'),fullPage:true});
    const first=page.locator('.stock-receipt-table tbody tr').first();
    assert.deepEqual((await page.locator('.stock-receipt-table th').allTextContents()).slice(5,7),['박스수','재고(KG)']);
    assert.deepEqual((await first.locator('td').allTextContents()).slice(5,7),['14','338.33']);
    const manageReceipt=first.getByRole('button',{name:'재고정리',exact:true});
    assert.deepEqual(await first.locator('button').allTextContents(),['재고정리']);
    await manageReceipt.click();
    assert.equal(await page.locator('#stock-adj-row-id').inputValue(),receipts[0].stockRowId);
    assert.equal(await page.locator('#stock-adj-proddate').inputValue(),receipts[0].proddate);
    assert.equal(await page.locator('#stock-adj-proddate-view').inputValue(),receiptDate);
    assert(await page.locator('#stock-weight-panel').isVisible());
    assert(await page.locator('#stock-box-panel').isVisible());
    const boxes=page.locator('#stock-box-actual'),weight=page.locator('#stock-adj-actual'),save=page.locator('#stock-adjust-save');
    await weight.fill('300');await save.click();
    await page.waitForFunction(()=>writes.length===1&&stockQuerySnapshot.rows[0].stock===2275.60);
    const write=await page.evaluate(()=>writes[0]);assert.equal(write.stockRowId,receipts[0].stockRowId);assert.equal(write.weight,-38.33);
    assert.equal(write.proddate,receipts[0].proddate);
    assert.equal(write.type,'재고조정');assert.equal(write.boxCountAfter,undefined);
    assert.equal(await page.evaluate(()=>stockQuerySnapshot.rows[0].stockBoxes),101,'Blank box input keeps the original count');
    await groupAction.click();
    await manageReceipt.click();
    assert.equal(await boxes.inputValue(),'');
    await boxes.fill('12');await save.click();
    await page.waitForFunction(()=>writes.length===2);
    const boxWrite=await page.evaluate(()=>writes[1]);
    assert.equal(boxWrite.type,'박스기준');assert.equal(boxWrite.weight,0);assert.equal(boxWrite.boxCountAfter,12);
    assert.equal(boxWrite.stockRowId,receipts[0].stockRowId);assert.equal(boxWrite.proddate,receipts[0].proddate);
    assert.equal(await page.evaluate(()=>stockQuerySnapshot.rows[0].stockBoxes),99);
    assert.equal(await page.evaluate(()=>stockQuerySnapshot.rows[0].stock),2275.60,'Box-only saves preserve stock weight');
    await page.evaluate(()=>exportStockCSV());
    const csv=await page.evaluate(()=>csvResult);assert.equal(csv.rows.length,2);assert.equal(csv.rows[1][13],'2275.60');assert.equal(csv.rows[1][14],'99');
    assert.equal(csv.rows[0][7],'입고일(생산일)');assert.equal(csv.rows[1][7],receiptDate);
    await page.evaluate(()=>{document.getElementById('stock-search').value='2026-07-23';renderStock()});assert.equal(await summaries.count(),1);
    await page.evaluate(()=>{document.getElementById('stock-search').value='';document.getElementById('stock-as-of-date').value='2026-10-20';renderStock()});
    assert.equal(await page.locator('#stock-body .stock-adjust-btn').count(),0,'Historical details are read only');
    assert(await page.locator('#stock-manage-head').isHidden());
    assert.equal(await page.locator('.stock-receipt-details > td').getAttribute('colspan'),String(await summaries.locator('td').count()));
    assert(await summaries.getByRole('button',{name:receipts[0].lot,exact:true}).isVisible());
    assert.equal(await page.locator('.stock-note-edit').count(),0);
    assert.equal(await page.evaluate(()=>stockQuerySnapshot.rows[0].stock),2313.93,'As-of view excludes later adjustments');
    await page.getByRole('button',{name:'입고묶음 상세',exact:true}).click();assert(await first.isVisible());
    await page.evaluate(()=>{document.getElementById('stock-as-of-date').value='';canEdit=false;renderStock()});
    assert.equal(await page.locator('#stock-body .stock-adjust-btn').count(),0,'No adjustment controls without permission');
    assert.equal(await page.locator('.stock-note-edit').count(),0);
    assert.equal(await page.getByRole('button',{name:'입고묶음 상세',exact:true}).count(),1);
    await page.evaluate(added=>{
      userTransactions.push(...added);invalidateStockMap();canEdit=true;renderStock();
    },[{...made,proddate:'2026-10-19'},{...laterRaw,weight:80,boxCount:null}]);
    const madeDates='2026-10-21 (2026-10-19)';
    const dateCells=summaries.locator('td:nth-child(7)');
    await dateHeading.click();
    assert.deepEqual(await dateCells.allTextContents(),[receiptDate,madeDates,laterRaw.date]);
    await dateHeading.click();
    assert.deepEqual(await dateCells.allTextContents(),[laterRaw.date,madeDates,receiptDate]);
    await page.evaluate(()=>exportStockCSV());
    assert.deepEqual((await page.evaluate(()=>csvResult)).rows.slice(1).map(row=>row[7]),[laterRaw.date,madeDates,receiptDate]);
    const boxCells=summaries.locator('td:nth-child(12)');
    await headers.nth(11).click();
    assert.deepEqual(await boxCells.allTextContents(),['2','99','미기록']);
    await headers.nth(11).click();
    assert.deepEqual(await boxCells.allTextContents(),['99','2','미기록']);
    assert.equal(await page.locator('#ss-stockBoxes').textContent(),'▼');
    await headers.nth(12).click();
    assert.deepEqual(await boxCells.allTextContents(),['2','미기록','99']);
    assert.equal(await page.locator('#ss-stockBoxes').textContent(),'');
    assert.equal(await page.locator('#ss-stock').textContent(),'▲');
    const ordinaryRow=summaries.filter({hasText:made.product});
    const ordinaryActions=ordinaryRow.locator('.stock-col-manage button');
    assert.deepEqual(await ordinaryActions.allTextContents(),['재고정리']);
    const lookup=ordinaryRow.getByRole('button',{name:made.lot,exact:true});
    assert.equal(await lookup.evaluate(el=>el.closest('td').cellIndex),5);
    for(const width of [1466,1280,390]){
      await page.setViewportSize({width,height:900});
      await lookup.scrollIntoViewIfNeeded();
      const link=await lookup.boundingBox(),manage=await ordinaryActions.boundingBox();
      assert(link.width>0 && manage.width>0 && link.x+link.width<=manage.x,'Trace number must not overlap management at '+width+'px');
    }
    await page.setViewportSize({width:1280,height:900});
    await page.evaluate(()=>{canSetBoxes=false;renderStock()});
    await ordinaryActions.last().click();
    assert.equal(await page.locator('#stock-adj-proddate-view').inputValue(),madeDates);
    assert(await page.locator('#stock-weight-panel').isVisible());
    assert(await page.locator('#stock-box-panel').isHidden(),'Changing boxes requires transaction creation permission');
    await page.evaluate(()=>{document.getElementById('stock-box-actual').value='8';return saveStockAdjust()});
    assert.equal(await page.evaluate(()=>writes.length),2,'Direct save must also honor box permissions');
    await page.evaluate(()=>{closeStockAdjust();canSetBoxes=true});
    const rawRow=summaries.filter({hasText:laterRaw.product}),manageRaw=rawRow.getByRole('button',{name:'재고정리',exact:true});
    await manageRaw.click();
    assert.equal(await page.locator('#stock-box-current').inputValue(),'미기록');
    assert.equal(await boxes.inputValue(),'','Reopening must clear the previous box input');
    await boxes.fill('0');await save.click();
    await page.waitForFunction(()=>writes.length===3);
    const baseline=await page.evaluate(()=>writes[2]);
    assert.equal(baseline.stockRowId,laterRaw.stockRowId);assert.equal(baseline.boxCountAfter,0);
    assert.deepEqual(await quantities(rawRow),['80.00','0']);
    await manageRaw.click();
    await boxes.fill('8');await save.click();
    assert.equal(await page.evaluate(()=>writes[3].boxCountAfter),8);
    assert.deepEqual(await quantities(rawRow),['80.00','8']);

    await page.evaluate(()=>{
      window.DBMTInventorySync={current:()=> 'qa-rev',state:()=> 'ready'};
      rejectCount=true;
    });
    await manageRaw.click();
    await weight.fill('70');
    await page.locator('#stock-adj-note').fill('공동 실사');
    const beforeCount=await page.evaluate(()=>userTransactions.length);
    for(const invalid of ['-1','1.5']){
      await boxes.fill(invalid);await save.click();
      assert(await save.isVisible());
      assert.equal(await page.evaluate(()=>countCalls.length),0,'Invalid boxes prevent either change');
    }
    await boxes.fill('7');
    await page.locator('#stock-adjust-modal .edit-modal').screenshot({path:path.join(artifacts,'combined-count.png')});
    await save.click();
    assert.equal(await page.evaluate(()=>countCalls.length),1);
    assert.equal(await page.evaluate(()=>userTransactions.length),beforeCount,'A rejected combined save adds neither row locally');
    assert.equal(await weight.inputValue(),'70');assert.equal(await boxes.inputValue(),'7');
    assert.deepEqual(await quantities(rawRow),['80.00','8']);
    await page.evaluate(()=>rejectCount=false);
    await save.click();
    await page.locator('#stock-adjust-modal').waitFor({state:'hidden'});
    const result=await page.evaluate(()=>({calls:countCalls,singleWrites:writes.length,rows:userTransactions.slice(-2)}));
    assert.equal(result.singleWrites,4,'Combined save must not issue separate writes');
    assert.equal(result.calls.length,2,'One combined RPC per save attempt');
    const request=result.calls.at(-1);
    assert.equal(request.p_revision,'qa-rev');
    assert.equal(request.p_record.stockRowId,laterRaw.stockRowId);assert.equal(request.p_record.weight,-10);
    assert.equal(request.p_box_count,7);
    assert.match(request.p_record.note,/공동 실사/);assert.match(request.p_box_note,/공동 실사/);
    assert.deepEqual(result.rows.map(t=>t.type),['재고조정','박스기준']);
    assert.deepEqual(await quantities(rawRow),['70.00','7']);
    await page.evaluate(()=>{delete window.DBMTInventorySync;});
    console.log('PASS: simultaneous weight and box controls, unknown to zero to eight boxes, validation, failed save and atomic retry');
    const noteDialog=page.locator('#stock-note-modal'),noteField=noteDialog.locator('input');
    const noteSave=noteDialog.getByRole('button',{name:'저장',exact:true});
    const noteButton=product=>summaries.filter({hasText:product}).locator('.stock-note-edit');
    await noteButton(receipts[0].product).click();
    assert.match(await noteDialog.innerText(),/10건/);
    await noteField.fill('공동 비고 <원료>');await noteField.press('Enter');
    await noteDialog.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>noteWrites[0].p_sources.length),10);
    assert.equal(await noteButton(receipts[0].product).innerText(),'공동 비고 <원료>');
    assert.match(await summaries.filter({hasText:receipts[0].product}).innerText(),/2275\.60/);
    await noteButton(made.product).click();await noteField.fill('큐브');
    await page.evaluate(()=>rejectNote=true);await noteSave.click();
    assert.match(await noteDialog.innerText(),/다른 사용자/);
    assert.equal(await noteButton(made.product).innerText(),'비고 입력');
    await page.evaluate(()=>rejectNote=false);await noteSave.click();
    assert.equal(await noteButton(made.product).innerText(),'큐브');
    await noteButton(made.product).click();await noteField.fill('');await noteSave.click();
    assert.equal(await noteButton(made.product).innerText(),'비고 입력');
    assert.equal(await page.evaluate(()=>noteWrites.at(-1).p_sources[0].stockNote),'큐브');
    assert.equal(await page.evaluate(()=>noteWrites.at(-1).p_sources[0]._stockNoteEdited),true);
    assert.equal(await page.evaluate(()=>userTransactions.filter(t=>t.type==='재고조정')[0].stockNote),'');
    console.log('PASS: group, production, legacy, warehouse, escaped and cleared notes, stale update and current-only controls');
    await page.evaluate(source=>{
      userTransactions.push({...source,id:'qa-weight-out',type:'출고',boxCount:0,date:'2026-10-25'});
      document.getElementById('stock-filter-status').value='소진';
      invalidateStockMap();renderStock();
    },made);
    assert.deepEqual(await quantities(summaries.filter({hasText:made.product})),['0.00','2']);
    console.log('PASS: separate sortable KG and box columns, including zero KG with boxes remaining');
    await page.evaluate(seed=>{
      userTransactions=seed;transactions=[...seed];invalidateStockMap();
      document.getElementById('stock-filter-status').value='재고';
      renderStock();exportStockCSV();
    },dated);
    assert.equal(await summaries.count(),1);
    assert.equal(await summaries.locator('.stock-col-note time').innerText(),'2028-03-04');
    assert.equal(await summaries.locator('.stock-note-edit').innerText(),'고객사 A');
    assert.equal(await page.evaluate(()=>csvResult.rows[1].at(-1)),'고객사 A / 소비기한: 2028-03-04');
    console.log('PASS: lot expiry on raw receipts, transfers, dated stock, A4 and CSV without changing stock notes');
    assert.deepEqual(errors,[]);
    console.log('PASS: desktop one row/details, exact-source adjustment and box baseline, date search, historical/permission locks, grouped CSV');
  }finally{await browser.close()}
  console.log('Artifacts: '+artifacts);
})().catch(error=>{console.error(error);process.exitCode=1});
