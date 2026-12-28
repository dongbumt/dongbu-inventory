/* Isolated ERP fixtures and local label page. No production reads/writes or printer jobs. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http'),os=require('node:os');
const {chromium}=require('playwright');
const {setOuter}=require('./label-touch-test-helpers.cjs');
const repo=path.resolve(__dirname,'..'),index=fs.readFileSync(path.join(repo,'index.html'),'utf8');
const artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-workorders-'));
for(const name of ['index.html','label-print.html'])for(const match of fs.readFileSync(path.join(repo,name),'utf8').matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))new vm.Script(match[1],{filename:name});
new vm.Script(fs.readFileSync(path.join(repo,'label-weight.js'),'utf8'));
const block=(start,end)=>index.slice(index.indexOf(start),index.indexOf(end,index.indexOf(start)));
const source=name=>{const match=index.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`));assert(match,name);return match[0]};
const server=http.createServer((req,res)=>{
  const file=path.resolve(repo,new URL(req.url,'http://localhost').pathname.slice(1)||'label-print.html');
  if(!file.startsWith(repo+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
  const mime={'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'};
  res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));
});

async function testSlaughterhouseOrders(page){
  const requests=[];
  const lots=['L12612010000001','L12612010000002','L12612010000003'];
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route('**/functions/v1/livestock-trace-lookup',async route=>{
    const payload=route.request().postDataJSON();
    requests.push(payload);
    if(payload.permissionAction==='update'&&payload.traceNo===lots[0])await gate;
    await route.fulfill({json:{ok:true,traceNo:payload.traceNo,slaughterHouses:[' ',' 조회   도축장 ','가상 도축장']}});
  });
  await page.evaluate(lots=>{
    resetWorkOrderForm();
    ['냉장지등심(작업)','냉장돈안심(작업)','냉장돈등심(작업)'].forEach((name,index)=>
      labelProducts.push({id:'qa-pig-'+index,name,kind:'제품',origin:'국내산',meattype:'돼지고기',storage:'냉장',grade:'1'}));
    window.transactions=[
      {type:'입고',lot:lots[0],stockRowId:'pig-0',livestockSlaughterHouses:['입고 도축장']},
      {type:'입고',lot:lots[2],stockRowId:'pig-2',livestockSlaughterHouses:['(주)하늘 도축장 / 가상 공판장']}
    ];
    selectWorkOrderLabelProduct('qa-pig-0');
    lots.forEach((lot,i)=>{
      const key='pig-'+i;
      stocks.push({key,stockRowId:key,product:'냉장지등심',lot,origin:'국내산',stock:5,stockBoxes:1,stockLocation:'가공장',source:'입고'});
      if(i)addWorkOrderSourceRow();
      selectWorkOrderStock(key,workOrderSourceRows().at(-1).querySelector('.wo-stock-search'));
    });
  },lots);
  const fields=page.locator('.wo-pork-field input');
  assert(await page.locator('#wo-grade-field').isHidden());
  assert.equal(await fields.count(),1);
  assert.equal(await fields.first().inputValue(),'입고 도축장');
  assert.equal(requests.length,0,'Only selected label LOTs need lookups, receipts are preferred');
  await page.locator('#wo-output-lot-add').click();
  await page.waitForFunction(()=>document.querySelectorAll('.wo-pork-field input')[1]?.value==='조회 도축장');
  assert.deepEqual(requests,[{sessionToken:'qa-personal-session',traceNo:lots[1],speciesHint:'pig',
    purpose:'work-order-slaughterhouse',permissionAction:'create'}]);
  await page.locator('#wo-output-lot-add').click();
  assert.equal(await fields.last().inputValue(),'(주)하늘 도축장');
  assert.deepEqual(await page.locator('.wo-pork-field').last().locator('datalist option').allTextContents(),
    ['(주)하늘 도축장','가상 공판장']);
  assert.match(await page.locator('.wo-pork-field small').nth(1).innerText(),/첫 번째.*조회 도축장 \/ 가상 도축장/);
  assert.equal(await page.evaluate(lot=>collectWorkOrderForm().porkSlaughterhouses[lot],lots[2]),'(주)하늘 도축장');
  await fields.last().fill('가상 공판장');
  await page.locator('[data-wo-output-default="1"]').check();
  const expected={[lots[0]]:'입고 도축장',[lots[1]]:'조회 도축장',[lots[2]]:'가상 공판장'};
  assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderFormForPreview()).slaughterhouseName),'입고 도축장');
  assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderForm()).slaughterhouseName),'조회 도축장');
  await page.evaluate(async()=>{await saveWorkOrder();editWorkOrder('qa-workorder');});
  assert.deepEqual(await page.evaluate(()=>collectWorkOrderForm().porkSlaughterhouses),expected);
  assert.equal(requests.length,1,'Opening a saved work order should use confirmed LOT names');
  await page.locator('.wo-pork-field button').last().click();
  await page.waitForFunction(()=>document.querySelectorAll('.wo-pork-field input')[2].value==='조회 도축장');
  await page.locator('#wo-editor').screenshot({path:path.join(artifacts,'pork-work-order.png')});
  try{
    const call=page.waitForRequest(r=>r.url().endsWith('/livestock-trace-lookup'));
    await page.locator('.wo-pork-field button').first().click();
    assert.equal((await call).postDataJSON().permissionAction,'update');
    await fields.first().fill('수기 도축장');
    const response=page.waitForResponse(r=>r.url().endsWith('/livestock-trace-lookup'));
    release();await (await response).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await fields.first().inputValue(),'수기 도축장','A late result cannot overwrite a manual confirmation');
  }finally{release();}
  await page.evaluate(()=>selectWorkOrderLabelProduct('qa-pig-1'));
  assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderFormForPreview()).slaughterhouseName),'수기 도축장');
  await page.evaluate(()=>selectWorkOrderLabelProduct('qa-pig-2'));
  assert(await page.locator('#wo-grade-field').isVisible());
  assert.equal(await fields.count(),0);
  assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderFormForPreview()).grade),'1');
  await page.evaluate(()=>setWorkOrderExtraProducts(['qa-pig-1']));
  assert.equal(await fields.count(),3);
  assert(await page.locator('#wo-grade-field').isVisible());
  await page.locator('#wo-extra-products button').click();
  assert.equal(await fields.count(),0);
  assert.equal(await page.evaluate(()=>collectWorkOrderForm().porkSlaughterhouses),undefined);
  await page.evaluate(()=>{
    resetWorkOrderForm();
    selectWorkOrderLabelProduct('qa-pig-1');
    selectWorkOrderStock('raw-1',workOrderSourceRows()[0].querySelector('.wo-stock-search'));
  });
  assert(await fields.first().isDisabled());
  assert.equal(await page.evaluate(()=>collectWorkOrderForm()),null);
  assert.match(await page.evaluate(()=>alerts.at(-1)),/돼지 이력번호/);
  console.log('PASS: exact pork products, first name in receipt/API order, saved names, manual override, first/default previews, additional products.');

  requests.length=0;
  const cattleLots=['002000000001','L02612010000001'];
  await page.evaluate(lots=>{
    resetWorkOrderForm();
    labelProducts.push({id:'qa-beef',name:'차돌박이(작업)',kind:'제품',origin:'국내산',meattype:'소고기',storage:'냉동',grade:'1+'});
    window.transactions=[{type:'입고',lot:lots[0],stockRowId:'beef-0',livestockSpecies:'cattle',livestockSlaughterHouses:'입고 소 도축장'}];
    selectWorkOrderLabelProduct('qa-beef');
    lots.forEach((lot,i)=>{
      const key='beef-'+i;
      stocks.push({key,stockRowId:key,product:'차돌박이',lot,origin:'국내산',stock:5,stockBoxes:1,stockLocation:'가공장',source:'입고'});
      if(i)addWorkOrderSourceRow();
      selectWorkOrderStock(key,workOrderSourceRows().at(-1).querySelector('.wo-stock-search'));
    });
  },cattleLots);
  assert(await page.locator('#wo-grade-field').isHidden());
  assert.equal(await fields.first().inputValue(),'입고 소 도축장');
  assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderFormForPreview()).slaughterhouseName),'입고 소 도축장');
  await page.locator('#wo-output-lot-add').click();
  await page.waitForFunction(()=>document.querySelectorAll('.wo-pork-field input')[1]?.value==='조회 도축장');
  assert.deepEqual(requests,[{sessionToken:'qa-personal-session',traceNo:cattleLots[1],speciesHint:'cattle',
    purpose:'work-order-slaughterhouse',permissionAction:'create'}]);
  await page.locator('[data-wo-output-default="1"]').check();
  assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderFormForPreview()).slaughterhouseName),'조회 도축장');
  assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderForm()).slaughterhouseName),'조회 도축장');
  await page.evaluate(()=>{
    labelProducts.push({id:'qa-round',name:'냉장우둔(작업)',kind:'제품',origin:'국내산',meattype:'소고기',storage:'냉장'});
    selectWorkOrderLabelProduct('qa-round');
  });
  assert(await page.locator('#wo-grade-field').isHidden());
  assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderFormForPreview()).slaughterhouseName),'조회 도축장');
  assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderForm()).product),'냉장우둔(작업)');
  assert.equal(requests.length,1,'The same selected LOT keeps its confirmed slaughterhouse');
  await page.locator('#wo-origin').fill('미국산');
  assert(await page.locator('#wo-grade-field').isVisible());
  assert.equal(await fields.count(),0);
  assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderFormForPreview()).slaughterhouseName),undefined);
  console.log('PASS: domestic 차돌박이(작업) and 냉장우둔(작업) use receipt and cattle bundle lookup per LOT, origin change restores grade.');
}

async function testBlendOrder(page){
  const product='우민찌(지방15%)';
  const firstFat='009999999991',secondFat='009999999992',chuckLot='QA-US-LOT';
  const slaughterhouseName='한우축산물공판장';
  const requests=[];
  let releaseFirst;
  const firstGate=new Promise(resolve=>{releaseFirst=resolve});
  await page.route('**/functions/v1/livestock-trace-lookup',async route=>{
    const payload=route.request().postDataJSON();
    requests.push(payload);
    if(payload.traceNo===firstFat)await firstGate;
    await route.fulfill({json:{ok:true,traceNo:payload.traceNo,slaughterHouses:[
      '',payload.traceNo===firstFat?'이전 선택 가상도축장':slaughterhouseName,'가상축산물공판장'
    ]}});
  });
  await page.evaluate(({product,firstFat,secondFat,chuckLot})=>{
    resetWorkOrderForm();
    labelProducts.push({id:'qa-blend',name:product,kind:'제품',origin:'미국산/국내산',
      meattype:'소고기',storage:'냉동',itemno:'QA-REPORT',ingredientDetails:'전각(미국산) 85%, 우지방(국내산) 15%',useSpec:'패티용 · 분쇄'});
    const base={stock:100,stockBoxes:0,price:5000,stockLocation:'가공장',source:'입고'};
    stocks.push(
      {...base,key:'qa-blend-chuck',product:'전각',lot:chuckLot,origin:'미국산'},
      {...base,key:'qa-blend-chuck-other',product:'전각',lot:'QA-AU-LOT',origin:'호주산'},
      {...base,key:'qa-blend-fat-a',stockRowId:'qa-fat-receipt-a',product:'한우지방',lot:firstFat,origin:'국내산'},
      {...base,key:'qa-blend-fat-b',stockRowId:'qa-fat-receipt-b',product:'한우지방',lot:secondFat,origin:'국내산'},
      {...base,key:'qa-blend-fat-other',product:'한우지방',lot:'QA-FAT-OTHER',origin:'미국산'}
    );
  },{product,firstFat,secondFat,chuckLot});
  await page.locator('#wo-product').fill(product);
  await page.locator('#wo-product').press('Enter');
  await page.locator('#tpp-search-all').press('Enter');
  await page.locator('.wo-source-row[data-blend-role="chuck"] .wo-stock-search:focus').waitFor();

  const sourceRow=role=>page.locator(`.wo-source-row[data-blend-role="${role}"]`);
  const target=page.locator('#wo-blend-target-weight');
  const slaughterhouse=page.locator('#wo-blend-slaughterhouse');
  const pickerRows=page.locator('#tsp-result-body tr[data-tsp-index]');
  const shownLots=()=>page.evaluate(()=>txnStockPickerRows.map(stock=>stock.lot).sort());
  const openStock=role=>sourceRow(role).getByRole('button',{name:'검색',exact:true}).click();
  const selectStock=async lot=>{
    await pickerRows.filter({hasText:lot}).click();
    await page.locator('#tsp-confirm').click();
  };
  const weight=async role=>Number(await sourceRow(role).locator('.wo-input-weight').inputValue());

  try{
    assert.equal(await page.locator('.wo-source-row').count(),2);
    assert.match(await sourceRow('chuck').innerText(),/미국산 전각/);
    assert.match(await sourceRow('fat').innerText(),/한우지방/);
    assert(await page.locator('#wo-grade-field').isHidden());
    assert(await target.isVisible());
    await target.fill('100');
    assert.match(await page.locator('#wo-blend-target-summary').innerText(),/85\.00 KG.*15\.00 KG/);

    await openStock('chuck');
    assert.deepEqual(await shownLots(),[chuckLot]);
    await selectStock(chuckLot);
    assert.equal(await weight('chuck'),85);
    assert.equal(requests.length,0,'Imported chuck never supplies the slaughterhouse lookup');

    await openStock('fat');
    assert.deepEqual(await shownLots(),[firstFat,secondFat]);
    const initialRequest=page.waitForRequest(request=>request.url().endsWith('/livestock-trace-lookup')&&request.postDataJSON()?.traceNo===firstFat);
    await selectStock(firstFat);
    await initialRequest;
    assert.equal(await weight('fat'),15);
    await openStock('fat');
    const finalResponse=page.waitForResponse(response=>response.url().endsWith('/livestock-trace-lookup')&&response.request().postDataJSON()?.traceNo===secondFat);
    await selectStock(secondFat);
    await finalResponse;
    await page.waitForFunction(expected=>document.getElementById('wo-blend-slaughterhouse').value===expected,slaughterhouseName);
    const firstResponse=page.waitForResponse(response=>response.url().endsWith('/livestock-trace-lookup')&&response.request().postDataJSON()?.traceNo===firstFat);
    releaseFirst();
    await (await firstResponse).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await slaughterhouse.inputValue(),slaughterhouseName,'A late lookup for the previous fat lot cannot overwrite the current lot');
    assert.match(await page.locator('#wo-blend-lookup-status').innerText(),/첫 번째.*한우축산물공판장 \/ 가상축산물공판장/);
    assert.deepEqual(requests,[firstFat,secondFat].map(traceNo=>({
      sessionToken:'qa-personal-session',traceNo,speciesHint:'cattle',permissionAction:'create',purpose:'work-order-slaughterhouse'
    })));

    await sourceRow('chuck').locator('.wo-input-weight').fill('84.25');
    await sourceRow('fat').locator('.wo-input-weight').fill('15.50');
    await page.locator('#wo-save-btn').click();
    await page.waitForFunction(name=>workOrders.some(order=>order.product===name)&&!workOrderSaving,product);
    const saved=await page.evaluate(name=>workOrders.find(order=>order.product===name),product);
    assert.deepEqual(saved.sourceInputs.map(input=>[input.sourceStock.lot,input.inputWeight]),[[chuckLot,84.25],[secondFat,15.5]]);
    assert.equal(saved.inputWeight,99.75);
    assert.equal(saved.useSpec,'패티용 · 분쇄');
    assert.equal(saved.blendTargetWeight,100);
    assert.equal(saved.slaughterhouseLot,secondFat);
    assert.equal(saved.slaughterhouseName,slaughterhouseName);
    await page.evaluate(id=>editWorkOrder(id),saved.id);
    assert.equal(Number(await target.inputValue()),100);
    assert.equal(await weight('chuck'),84.25);
    assert.equal(await weight('fat'),15.5);
    assert.equal(await slaughterhouse.inputValue(),slaughterhouseName);
    assert.equal(requests.length,2,'Editing restores saved slaughterhouse without an unnecessary lookup');
    assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderFormForPreview()).slaughterhouseName),slaughterhouseName);
    assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderFormForPreview()).useSpec),'패티용 · 분쇄');
    await page.evaluate(lot=>{
      window.transactions=[{type:'입고',lot,stockRowId:'qa-fat-receipt-b',livestockSlaughterHouses:['호 도축장 / 가 도축장']}];
      return lookupWorkOrderSlaughterhouse();
    },secondFat);
    assert.equal(await slaughterhouse.inputValue(),'호 도축장');
    await page.evaluate(()=>lookupWorkOrderSlaughterhouse(true));
    assert.equal(await slaughterhouse.inputValue(),slaughterhouseName);
    await page.locator('#wo-editor').screenshot({path:path.join(artifacts,'blend-work-order.png')});
    console.log('PASS: blend stock filters, 85/15 targets and editable actual weights, scoped fat trace lookup, stale response protection, save and reopen.');
  }finally{releaseFirst();}
}

(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${server.address().port}`;
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:1000}}),officeErrors=[];
    page.on('pageerror',error=>officeErrors.push(error.message));
    await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<main></main>'}));
    await page.goto(base+'/fixture');
    await page.evaluate(html=>{
      const template=document.createElement('template');template.innerHTML=html;
      document.head.append(...template.content.querySelectorAll('style'));
      for(const id of ['p-workorders','p-label','txn-product-picker-modal','txn-stock-picker-modal'])document.body.append(template.content.querySelector('#'+id));
      document.getElementById('p-workorders').classList.add('active');
    },index);
    await page.addStyleTag({content:fs.readFileSync(path.join(repo,'styles/main.css'),'utf8')});
    await page.addScriptTag({content:fs.readFileSync(path.join(repo,'stock-locations.js'),'utf8')});
    await page.addScriptTag({content:fs.readFileSync(path.join(repo,'label-weight.js'),'utf8')});
    await page.addScriptTag({content:fs.readFileSync(path.join(repo,'label-product-selection.js'),'utf8')});
    await page.addScriptTag({content:fs.readFileSync(path.join(repo,'work-order-blend.js'),'utf8')});
    await page.addScriptTag({content:`
      const STOCK_LOCATION_DEFAULT='가공장',STOCK_LOCATION_SECONDARY='물류창고';let workOrders=[];
      const labelProducts=[{id:'raw',name:'돈등심 원료',kind:'원료육',brand:'원료',origin:'국내산'},
        {id:'prod-a',name:'냉장돈등심(치즈용)',kind:'제품',brand:'A',origin:'국내산',meattype:'돼지고기',storage:'냉장',shelfdays:30,itemno:'202502930935',grade:'1',packunit:'5KG',useSpecs:['1cm','2cm']},
        {id:'prod-b',name:'냉장돈등심(치즈용)',kind:'제품',brand:'B',origin:'국내산',meattype:'돼지고기',storage:'냉장',shelfdays:30,itemno:'202502930936',grade:'2',packunit:'10KG',useSpec:'찜용'}];
      let stocks=[{key:'raw-1',product:'돈등심 원료',lot:'LOT-111',origin:'국내산',stock:100,stockBoxes:12,price:5000,stockLocation:'가공장',brand:'원료',grade:'1',factoryNo:'F1'},
        {key:'raw-2',product:'돈등심 원료',lot:'LOT-222',origin:'국내산',stock:155,stockBoxes:15,price:6000,stockLocation:'가공장',stockRowId:'qa-source-row',stockNote:'가상 거래처 / 5mm'},
        {key:'raw-3',product:'돈등심 원료',lot:'LOT-333',origin:'국내산',stock:80,price:5000,stockLocation:'외부창고'},
        {key:'raw-4',product:'돈등심 원료',lot:'LOT-444',origin:'국내산',stock:33.33,stockBoxes:null,price:5000,stockLocation:'가공장'},
        {key:'raw-5',product:'돈등심 원료',lot:'LOT-555',origin:'국내산',stock:8,stockBoxes:0,price:5000,stockLocation:'가공장'}];
      const LBL_DEFAULTS={};window.calls=[];window.alerts=[];window.alert=message=>alerts.push(message);
      const htmlEscape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
      const jsArg=v=>htmlEscape(JSON.stringify(v)),priceKey=v=>String(v??'').replace(/\\s/g,'').toLowerCase();
      const bulkOutboundSearchKey=priceKey,bulkOutboundIdentityKey=priceKey,stockLocationKey=priceKey;
      const samePriceText=(a,b)=>priceKey(a)===priceKey(b),sameOriginText=samePriceText;
      const normalizeOriginName=v=>v||'',normalizeStockLocation=v=>v||STOCK_LOCATION_DEFAULT;
      const labelProductSearchText=p=>Object.values(p).join(' '),bulkOutboundSearchText=labelProductSearchText,bulkOutboundStockLabel=labelProductSearchText;
      const bulkOutboundStockOptions=()=>stocks,getTxnStockSearchOptions=()=>stocks;
      const parseAppNumber=v=>Number(v)||0,localDateString=()=> '2026-09-10',nationalPartNameForCode=()=>'',normalizeLabelProductTaxType=()=> '면세';
      ${source('parseOptionalBoxCount')}
      ${source('boxCountDisplay')}
      ${source('totalRecordedBoxes')}
      const inferLabelMeatType=()=> '돼지고기',labelCrossFacilityNoticeFromText=()=> '본 제품은 소고기를 사용한 제품과 같은 제조시설에서 제조하고 있습니다';
      const fmtLblDate=v=>v,buildLabelBody=d=>'<div>'+htmlEscape(d.product)+' / '+htmlEscape(d.weight)+'</div>';
      const labelSizeConfigByKey=()=>({widthCm:7,previewW:264,previewH:378,scale:1,label:'7x10'});
      const workOrderId=()=> 'qa-workorder',toast=()=>{},showPage=()=>{};
      const SUPABASE_URL=${JSON.stringify(base)},SUPABASE_PUBLISHABLE_KEY='qa-public-key';
      const DBMTAuth={isPersonal:()=>true,getSessionToken:()=> 'qa-personal-session',
        canAction:(menu,action)=>menu==='workorders'&&['create','update'].includes(action),
        requireAction:(menu,action)=>DBMTAuth.canAction(menu,action)};
      ${source('sbFunctionRequest')}
      ${block('window.workOrderEditVersion=null;','function inferLabelMeatType(')}
      window.DBMTWorkOrders={versionFor:()=> 'fixture-version',refresh:()=>Promise.resolve(),write:async row=>{
        const i=workOrders.findIndex(item=>item.id===row.id);if(i<0)workOrders.unshift(row);else workOrders[i]=row;renderWorkOrders();
      }};
      const getPriceFromLot=()=>5000;
      const selectProdInputStock=(...args)=>calls.push(['production-stock',...args]),selectProdOutProduct=(...args)=>calls.push(['production-product',...args]);
      const selectBulkProduct=(input,id)=>calls.push(['bulk-product',id]),selectBulkOutboundStock=(input,key)=>calls.push(['bulk-stock',key]),selectTxnStock=key=>calls.push(['transaction-stock',key]);
      const selectManagedProduct=id=>{calls.push(['transaction-product',id]);closeTxnProductPicker(false);};
      const updateLabelPreview=()=>updateSelectedWorkOrderLabelPreview(),printLabelData=(...args)=>calls.push(['erp-print',...args]);
      ${block("let txnProductPickerKind =",'function handleManagedProductInputKeydown(')}
      ${block('let txnStockPickerRows =','function selectTxnStock(')}
${block('function workOrderSourceInputs(order){','// 📦 품목관리 (labelProducts)')}
      initWorkOrderForm();
    `});

    await page.addScriptTag({content:fs.readFileSync(path.join(repo,'label-lots.js'),'utf8')});
    await page.addScriptTag({content:fs.readFileSync(path.join(repo,'work-order-picks.js'),'utf8')});
    await page.addScriptTag({content:fs.readFileSync(path.join(repo,'work-order-output-lots.js'),'utf8')});
    await page.addStyleTag({content:fs.readFileSync(path.join(repo,'styles/work-order-output-lots.css'),'utf8')});
    await page.locator('#wo-product').press('F4');
    await page.locator('#tpp-search-brand').selectOption('A');
    await page.locator('#tpp-result-body tr[data-tpp-index]').dblclick();
    await page.locator('.wo-source-row:first-child .wo-stock-search:focus').waitFor();
    await page.evaluate(()=>{
      selectWorkOrderStock('raw-1',workOrderSourceRows()[0].querySelector('.wo-stock-search'));
      addWorkOrderSourceRow();
    });
    await page.locator('#wo-product').press('F4');
    await page.locator('#tpp-confirm').click();
    await page.locator('.wo-source-row:nth-child(2) .wo-stock-search:focus').waitFor();
    await page.evaluate(()=>{
      for(const key of ['raw-2','raw-4','raw-5']){
        const input=workOrderSourceRows().at(-1).querySelector('.wo-stock-search');selectWorkOrderStock(key,input);if(key!=='raw-5')addWorkOrderSourceRow();
      }
    });
    assert.equal(await page.locator('.wo-source-row').count(),4);
    await page.locator('#wo-add-output-product').click();
    assert.equal(await page.locator('#tpp-result-body tr[data-tpp-index]').count(),1,'Default ID is excluded, while the same name with a different brand is selectable');
    await page.locator('#tpp-confirm').click();
    assert.match(await page.locator('#wo-extra-products').textContent(),/10KG/);
    await page.locator('#wo-add-output-product').click();
    assert.equal(await page.locator('#tpp-result-body tr[data-tpp-index]').count(),0,'Already designated products cannot be added twice');
    await page.locator('[data-tpp-kind="원료육"]').click();
    await page.locator('#tpp-confirm').click();
    assert.deepEqual(await page.evaluate(()=>workOrderOutputProductIds()),['prod-a','prod-b','raw']);
    const specA=page.locator('#wo-product-specs select[data-product-id="prod-a"]');
    const specB=page.locator('#wo-product-specs select[data-product-id="prod-b"]');
    assert.equal(await page.evaluate(()=>collectWorkOrderForm()),null,'Multiple choices must be selected explicitly');
    assert.equal(await specB.inputValue(),'찜용','Single legacy spec is preselected');
    await specA.selectOption('1cm');
    await page.evaluate(()=>{labelProducts.find(p=>p.id==='prod-a').useSpecs=['새 규격','2cm'];document.dispatchEvent(new Event('dbmt-product-catalog-changed'));});
    assert.equal(await page.evaluate(()=>collectWorkOrderForm()),null,'A removed unsaved choice requires reselection');
    await specA.selectOption('2cm');await specB.selectOption('');
    const waiting=await page.evaluate(()=>{
      const field=document.getElementById('wo-pda-waiting');field.checked=true;
      const value=collectWorkOrderForm();field.checked=false;return value;
    });
    assert.equal(waiting.pdaWaiting,true);assert.deepEqual(waiting.sourceInputs,[]);
    assert.equal(waiting.inputWeight,0);assert.equal(waiting.lot,'');assert(!waiting.outputLots);
    assert.equal(await page.evaluate(()=>workOrderLabelData(collectWorkOrderFormForPreview()).useSpec),'2cm');
    assert.equal(await page.locator('[data-wo-output-index]').count(),1,'Additional raw LOTs are not silently added for printing');
    await page.locator('#wo-output-lot-add').click();await page.locator('#wo-output-lot-add').click();
    assert(await page.locator('#wo-output-lot-add').isDisabled());
    await page.locator('[data-wo-output-default="1"]').check();
    const row=await page.evaluate(()=>collectWorkOrderForm());
    assert.deepEqual(row.useSpecByProduct,{'prod-a':'2cm','prod-b':'',raw:''});assert.equal(row.useSpec,'2cm');
    assert.deepEqual(row.outputLots,['LOT-111','LOT-222','LOT-444']);assert.equal(row.defaultOutputLot,'LOT-222');
    assert.equal(row.lot,'LOT-222');assert.equal(row.sourceInputs.length,4);assert.equal(row.inputWeight,296.33);
    assert.equal(await page.evaluate(()=>collectWorkOrderFormForPreview().lot),'LOT-111','Preview always uses the first raw LOT, independently of default');
    await page.evaluate(()=>saveWorkOrder());
    assert.equal(await page.locator('#wo-extra-products input').count(),0,'New drafts start with no additional products');
    assert.equal(await page.locator('#wo-product-specs select').count(),0,'Reset also clears chosen specifications');
    await page.evaluate(()=>{labelProducts.find(p=>p.id==='prod-a').useSpecs=['새 규격'];labelProducts.find(p=>p.id==='raw').useSpecs=['신규 원료 규격'];});
    await page.evaluate(()=>editWorkOrder('qa-workorder'));
    assert.equal(await specA.inputValue(),'2cm','A saved work order retains its choice after removal from master data');
    assert.equal(await specB.inputValue(),'');
    assert.equal(await page.locator('#wo-product-specs select[data-product-id="raw"]').inputValue(),'','Adding a first specification in the catalog must not change a previously blank work order');
    assert.equal(await page.evaluate(()=>DBMTLabelProducts.compose(collectWorkOrderForm(),labelProducts.find(p=>p.id==='raw')).useSpec),'');
    assert.deepEqual(await page.evaluate(()=>collectWorkOrderForm().outputProductIds),['prod-a','prod-b','raw']);
    await page.locator('#wo-extra-products button').last().click();
    assert.deepEqual(await page.evaluate(()=>collectWorkOrderForm().outputProductIds),['prod-a','prod-b']);
    await page.evaluate(()=>selectWorkOrderLabelProduct('prod-b'));
    assert.deepEqual(await page.evaluate(()=>collectWorkOrderForm().outputProductIds),['prod-b'],'Promoting an additional product to default removes the duplicate');
    assert.deepEqual(await page.evaluate(()=>collectWorkOrderForm().useSpecByProduct),{'prod-b':''});
    await page.evaluate(()=>{workOrders.push({...workOrders[0],id:'manual-default',labelProductId:'',brand:'기존 기록',outputProductIds:['prod-a','prod-b']});editWorkOrder('manual-default');});
    const manualDefault=await page.evaluate(()=>collectWorkOrderForm());
    assert.equal(manualDefault.labelProductId,'');
    assert.equal(manualDefault.brand,'기존 기록');
    assert.deepEqual(manualDefault.outputProductIds,['prod-a','prod-b'],'Editing a manual default keeps both same-name catalog variants');
    await page.evaluate(()=>editWorkOrder('qa-workorder'));
    assert.equal(await page.locator('[data-wo-output-index]').count(),3);assert(await page.locator('[data-wo-output-default="1"]').isChecked());
    await page.evaluate(()=>{workOrderSourceRows()[0].querySelector('.wo-input-weight').value='60';updateWorkOrderInputTotal();});
    assert.match(await page.locator('.wo-output-lot-row').first().textContent(),/60/);
    await page.evaluate(()=>{const legacy={...workOrders[0],id:'legacy',lot:'OLD-LOT'};for(const k of ['outputLotSelectionVersion','outputLots','defaultOutputLot'])delete legacy[k];workOrders.push(legacy);editWorkOrder('legacy');});
    const legacy=await page.evaluate(()=>collectWorkOrderForm());assert.equal(legacy.lot,'OLD-LOT');assert(!('outputLotSelectionVersion' in legacy));
    await page.locator('#wo-output-lot-add').click();assert.equal((await page.evaluate(()=>collectWorkOrderForm())).outputLotSelectionVersion,1);
    await page.evaluate(()=>{editWorkOrder('qa-workorder');document.getElementById('wo-list-date').value='2026-09-10';renderWorkOrders();});
    assert.match(await page.locator('#wo-list-wrap').textContent(),/LOT-111/);
    await page.locator('#p-workorders').screenshot({path:path.join(artifacts,'output-lots-office.png')});
    await page.locator('#wo-product').press('F4');
    await page.locator('#tpp-confirm').click();
    await page.locator('.wo-source-row:first-child .wo-stock-search:focus').waitFor();
    await page.evaluate(()=>{
      const original=workOrders.find(order=>order.id==='qa-workorder');
      const carried={...original,id:'focus-carry',_carryoverFrom:{id:original.id,lockedSourceCount:original.sourceInputs.length}};
      workOrders.push(carried);editWorkOrder(carried.id);
    });
    assert.equal(await page.locator('.wo-stock-search:disabled').count(),4);
    await page.locator('#wo-product').press('F4');
    await page.locator('#tpp-confirm').click();
    await page.locator('#wo-add-source:focus').waitFor();
    await testBlendOrder(page);
    await testSlaughterhouseOrders(page);
    assert.deepEqual(officeErrors,[]);
    await page.close();

    const context=await browser.newContext({viewport:{width:1280,height:1024}}),label=await context.newPage(),errors=[];
    let outer=[],inner=[],fail=false;
    const order={...row,id:'kiosk',sourceStock:row.sourceInputs[0].sourceStock};
    const innerReply=body=>{
      const active=inner.filter(r=>r.status!=='void'),totals=order.outputLots.map(lot=>({lot,count:active.filter(r=>r.lot===lot).length,weight:active.filter(r=>r.lot===lot).reduce((n,r)=>n+r.labelWeight,0)}));
      return {ok:true,workOrderId:order.id,totals,logs:inner.filter(r=>!body.p_lot||r.lot===body.p_lot),nextBeforeId:null};
    };
    await context.route('https://**/*',async route=>{
      const name=route.request().url().split('/').pop(),body=route.request().postDataJSON();let data={};
      if(name==='dbmt_label_print_get_data')data={appData:{workOrders:[order],labelProducts:[],labelPrintLogs:outer},completions:[]};
      if(name==='dbmt_label_inner_prints')data=innerReply(body);
      if(name==='dbmt_label_save_inner_prints'||name==='dbmt_label_print_save_logs'){
        if(fail){await route.fulfill({status:400,body:JSON.stringify({message:'QA save failure'})});return;}
        const target=name==='dbmt_label_save_inner_prints'?inner:outer;
        for(const log of body.p_logs){const i=target.findIndex(r=>r.id===log.id);if(i<0)target.push(log);else target[i]=log;}
        data=name==='dbmt_label_save_inner_prints'?innerReply(body):{ok:true,logs:outer,completions:[]};
      }
      await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
    });
    await context.route('**/label-scale.js?*',route=>route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(repo,'label-scale.js'),'utf8')+`;DBMTScale.create=()=>({status:()=>({value:3.45,ready:true,message:'QA scale',connecting:false,connected:true}),connect:async()=>{},disconnect:async()=>{}});`}));
    await context.addInitScript(()=>{window.__prints=[];window.print=()=>{if(parent!==window){parent.__prints.push([...document.querySelectorAll('.print-label')].map(e=>e.textContent));setTimeout(()=>dispatchEvent(new Event('afterprint')),0);}};});
    label.on('pageerror',e=>errors.push(e.message));label.on('dialog',d=>d.accept());
    await label.goto(base+'/label-print.html');await label.locator('#app-password').fill('0000');await label.locator('#connect-btn').click();
    await label.waitForFunction(()=>!state.loading&&state.workOrders.length&&document.querySelectorAll('[data-output-lot]').length===3);
    assert.equal(await label.evaluate(()=>DBMTLabelTouch.printOrder().lot),'LOT-222');
    for(const kind of ['inner','outer'])for(const mode of ['fixed','scale'])assert.equal(await label.locator(`[data-package="${kind}"] [data-mode="${mode}"]`).count(),1);
    const edit=async(kind,field,n)=>{await label.locator(`#${kind}-${field}-btn`).click();await label.locator('#number-input').fill(String(n));await label.locator('#number-apply').click();};
    const wait=()=>label.waitForFunction(()=>!state.loading);
    await edit('outer','weight',20);await label.locator('#print-btn').click();await wait();const original=JSON.stringify(outer[0]);
    await label.locator('[data-output-lot="LOT-111"]').click();await edit('inner','weight',1);await edit('inner','copies',2);
    await label.locator('#inner-print-btn').click();await wait();assert.equal(inner.length,2);assert(inner.every(l=>l.lot==='LOT-111'&&l.packageKind==='inner'&&l.code.startsWith('IN')));
    assert.equal(outer.length,1);assert.equal(await label.locator('#metric-output').textContent(),'20 kg');
    assert.match(await label.locator('#output-lot-rows tr').first().textContent(),/2장 \/ 2 KG/);
    await label.locator('#print-btn').click();await wait();assert.equal(outer[1].lot,'LOT-111');assert.equal(JSON.stringify(outer[0]),original);
    await label.locator('[data-output-lot="LOT-444"]').click();await label.locator('[data-package="outer"] [data-mode="scale"]').click();
    await label.evaluate(()=>{document.getElementById('scale-value').textContent='3.45';DBMTLabelTouch.sync();});
    await label.waitForFunction(()=>DBMTLabelTouch.weight('outer')===3.45);await label.locator('#print-btn').click();await wait();assert.equal(outer.at(-1).labelWeight,3.45);assert.equal(outer.at(-1).lot,'LOT-444');
    await label.locator('[data-inner-detail="LOT-111"]').click();await label.locator('[data-inner-action="reprint"]').first().click();await wait();assert.equal(inner.length,2);assert.match(await label.locator('#inner-lot-history-status').textContent(),/재출력/);
    await label.locator('[data-inner-action="void"]').first().click();await wait();assert.equal(inner.filter(r=>r.status!=='void').length,1);await label.locator('#inner-lot-close').click();
    assert.match(await label.locator('#output-lot-rows tr').first().textContent(),/1장 \/ 1 KG/);
    fail=true;const printCount=await label.evaluate(()=>__prints.length);await label.locator('#inner-print-btn').click();await wait();assert.equal(await label.evaluate(()=>__prints.length),printCount);assert.match(await label.locator('#status').textContent(),/保存|저장 실패/);fail=false;
    await label.evaluate(()=>setStatus('연결됨','ok'));
    const layout=await label.evaluate(()=>{const r=document.querySelector('.right');return {scroll:r.scrollHeight-r.clientHeight,buttons:[...document.querySelectorAll('.pack-actions button,#complete-production-btn')].filter(e=>e.getClientRects().length).map(e=>({id:e.id,bottom:e.getBoundingClientRect().bottom})),height:innerHeight};});
    assert(layout.scroll<=2,JSON.stringify(layout));assert(layout.buttons.every(b=>b.bottom<layout.height),JSON.stringify(layout));
    await label.screenshot({path:path.join(artifacts,'output-lots-kiosk-1280.png'),fullPage:true});
    await label.setViewportSize({width:1280,height:900});assert(await label.locator('.right').evaluate(e=>e.scrollHeight<=e.clientHeight+1),'Three LOTs fit an operator window with browser/taskbar visible');
    for(const [width,height] of [[1024,768],[736,620],[360,640]]){await label.setViewportSize({width,height});assert(!(await label.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1)),`horizontal overflow ${width}`);}
    assert.deepEqual(errors,[]);console.log('PASS: office raw selection/max3/default/preview-first/legacy/date list; kiosk fixed+scale per LOT; inner separate/reprint/void/failure; immutable outer barcodes; 3-LOT 1280x1024 layout.');console.log('Artifacts: '+artifacts);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;server.close();});
