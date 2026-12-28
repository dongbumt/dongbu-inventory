// Actual office form, picker and print renderer. Fictional masters; no server writes or hardware printing.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),os=require('node:os'),vm=require('node:vm');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..'),index=fs.readFileSync(path.join(repo,'index.html'),'utf8');
const artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-manual-label-'));
const source=name=>{const m=index.match(new RegExp(`function ${name}\\([^]*?\\n\\}`));assert(m,name);return m[0];};
const stationHtml=fs.readFileSync(path.join(repo,'label-print.html'),'utf8');
const stationSource=name=>{const m=stationHtml.match(new RegExp(`function ${name}\\([^]*?\\n    \\}`));assert(m,name);return m[0];};
const bothNotice='본 제품은 소고기, 돼지고기를 사용한 제품과 같은 제조시설에서 제조하고 있습니다';
for(const [infer,notice,read] of [['inferLabelMeatType','labelCrossFacilityNoticeFromText',source],['inferMeatType','crossFacilityNotice',stationSource]]){
 const model={};vm.runInNewContext(`${read(infer)}\n${read(notice)};this.infer=${infer};this.notice=${notice};`,model);
 for(const product of ['양어깨살','양갈비','양정육','양다리','램숄더랙','냉동램숄더랙','LAMB shoulder','MUTTON']){
  assert.equal(model.infer(product,''),'양고기');assert.equal(model.notice(product,''),bothNotice,product);
 }
 assert.equal(model.notice('등록명','양고기 100%'),bothNotice);
 assert.equal(model.notice('양념 돈목살','돼지고기 100%'),'본 제품은 소고기를 사용한 제품과 같은 제조시설에서 제조하고 있습니다');
 assert.equal(model.notice('돈목살','돼지고기 100% (100그램)'),'본 제품은 소고기를 사용한 제품과 같은 제조시설에서 제조하고 있습니다');
 assert.equal(model.notice('한우 등심','소고기 100%'),'본 제품은 돼지고기를 사용한 제품과 같은 제조시설에서 제조하고 있습니다');
}
const block=(a,b)=>index.slice(index.indexOf(a),index.indexOf(b,index.indexOf(a)));
for(const match of index.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))new vm.Script(match[1]);
const products=[{id:'p-a',name:'가상 삼겹살(작업)',brand:'가상 A',kind:'제품',origin:'스페인',storage:'냉동',shelfdays:365,grade:'1',itemno:'REPORT-A',meattype:'돼지고기',productCode:'QA001'},
 {id:'p-b',name:'가상 삼겹살(작업)',brand:'가상 B',kind:'제품',origin:'칠레',storage:'냉장',shelfdays:30,itemno:'REPORT-B',meattype:'돼지고기',productCode:'QA002',ingredientDetails:'삼겹살 95%, 지방 5%',useSpec:'구이용 · 7 mm'},
 {id:'p-lamb',name:'양어깨살',brand:'THOMAS(토마스)',kind:'제품',origin:'호주산',storage:'냉동',shelfdays:730,meattype:'양고기',productCode:'QA003'},
 {id:'p-blend',name:'우민찌(지방15%)',kind:'제품',origin:'미국산/국내산',storage:'냉동',grade:'가상 기존 등급',itemno:'QA-BLEND-REPORT',meattype:'소고기',ingredientDetails:'전각(미국산)85%, 우지방(국내산)15%'},
 {id:'raw',name:'가상 원료육',kind:'원료육',origin:'국내산',storage:'냉동'},
 {id:'stopped',name:'중지 제품',kind:'제품',isActive:false}];
const server=http.createServer((req,res)=>{
 const file=path.resolve(repo,new URL(req.url,'http://localhost').pathname.slice(1));
 if(!file.startsWith(repo+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'})[path.extname(file)]||'text/html');res.end(fs.readFileSync(file));
});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
 try{
  const context=await browser.newContext({viewport:{width:1400,height:1000}}),page=await context.newPage(),errors=[],external=[];
  let failImage=false;
  await context.route('**/HACCP2.png',route=>failImage?route.fulfill({status:404,body:''}):route.continue());
  await context.route('https://**/*',route=>{external.push(route.request().url());return route.abort();});
  await context.addInitScript(()=>{
    window.__printRequests=[];window.__waitingFrames=[];window.__printMode='async';window.__popupCalls=0;
    window.open=()=>{window.__popupCalls++;return null;};
    window.print=()=>{
      if(parent===window)throw Error('Physical printing is forbidden');
      if(parent.__printMode==='throw')throw Error('QA printer unavailable');
      parent.__printRequests.push({count:document.querySelectorAll('.lbl-label').length,
        artwork:document.querySelector('.dbmt-label-body')?.outerHTML,
        css:document.querySelector('style').textContent,
        imagesReady:[...document.images].every(img=>img.complete&&img.naturalWidth>0),
        hidden:window.frameElement?.getAttribute('aria-hidden')});
      if(parent.__printMode==='hold'){parent.__waitingFrames.push(window);return;}
      setTimeout(()=>window.dispatchEvent(new Event('afterprint')),10);
    };
  });
  await page.route(base+'/fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ko"><meta charset="utf-8"><body></body></html>'}));
  page.on('pageerror',e=>errors.push(e.message));await page.goto(base+'/fixture');
  await page.evaluate(html=>{const t=document.createElement('template');t.innerHTML=html;for(const id of ['p-label','p-distribution-products','txn-product-picker-modal'])document.body.append(t.content.querySelector('#'+id));document.getElementById('p-label').classList.add('active');},index);
  await page.addStyleTag({url:base+'/styles/main.css'});await page.addStyleTag({url:base+'/styles/manual-label.css'});
  await page.addStyleTag({content:'body{padding:16px}#p-label{max-width:1120px;margin:auto}'});
  for(const file of ['label-weight.js','label-product-selection.js','work-order-blend.js','vendor/jsbarcode/JsBarcode.code128.min.js','label-layout.js','label-print-document.js'])await page.addScriptTag({url:base+'/'+file});
  await page.addScriptTag({content:`
    var labelProducts=${JSON.stringify(products)},workOrders=[],labelPrintLogs=[],userProduction=[],transactions=[];
    const LBL_DEFAULTS={licenseno:'가상 허가번호',prodtype:'포장육(비가열제품)',packaging:'내포장(PE), 외포장(종이)',manufacturer:'주식회사 동부엠티',phone:'032-766-1812',address:'인천광역시 검단구 소담2로 36, 2동 201호 (금곡동)'};
    var allowed=true,loggedIn=true,session='session-a',alerts=[];window.alert=msg=>alerts.push(msg);const toast=window.alert;
    window.DBMTAuth={isPersonal:()=>loggedIn,can:()=>allowed,getSessionToken:()=>session};
    var distributionProducts=[{...labelProducts[1],id:'dist-b',itemno:'QA-DIST-REPORT',origin:'미국산',grade:'수정 등급',shelfdays:37,useSpec:''},{...labelProducts[2],id:'dist-lamb'}];
    window.sbRpc=async(name)=>{if(name!=='dbmt_erp_get_distribution_products')throw Error('Unexpected RPC: '+name);return {ok:true,products:structuredClone(distributionProducts)}};
    const traceLookups=[];
    window.sbFunctionRequest=(name,payload)=>new Promise((resolve,reject)=>traceLookups.push({name,payload,resolve,reject}));
    const normalizeOriginName=v=>v||'',nationalPartNameForCode=()=>'',normalizeLabelProductTaxType=()=> '면세';
    const labelProductSearchText=p=>Object.values(p).join(' '),samePriceText=(a,b)=>a===b,sameOriginText=samePriceText;
    const priceKey=v=>String(v||'').trim().toLowerCase();
    ${['htmlEscape','localDateString','inferLabelMeatType','labelCrossFacilityNoticeFromText','fmtLblDate','getDefaultShelfDays','buildLabelBody','printLabelData','updateLabelPreview','printLabel'].map(source).join('\n')}
    ${block("document.addEventListener('dbmt-company-master-changed'",'function workOrderId(')}
    ${block('let txnProductPickerKind =','function handleManagedProductInputKeydown(')}
    ${source('revealTxnPickerRow')}
  `});
  await page.addScriptTag({url:base+'/company-master.js'});
  await page.addScriptTag({url:base+'/distribution-products.js'});
  await page.addScriptTag({url:base+'/manual-label.js'});await page.evaluate(()=>DBMTManualLabel.init());
  const specField=page.locator('#lbl-use-spec-field'),spec=page.locator('#lbl-use-spec');
  const specOptions=()=>spec.locator('option').evaluateAll(options=>options.map(o=>[o.value,o.textContent]));
  assert(await specField.isHidden(),'A blank label has no use/spec choices');
  assert.equal(await page.locator('#lbl-workorder-select').count(),0);assert.equal(await page.locator('#lbl-product').getAttribute('readonly'),'');
  await page.locator('#manual-label-print').click();assert.match(await page.evaluate(()=>alerts.at(-1)),/등록된 제품/);
  await page.locator('#lbl-product').click();assert.equal(await page.locator('#tpp-kind-product').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#tpp-result-body tr').count(),4,'Only active registered products: '+errors.join(';'));
  await page.locator('#tpp-search-brand').selectOption('가상 B');await page.locator('#tpp-result-body tr').dblclick();
  assert.equal(await page.locator('#lbl-product-id').inputValue(),'p-b');assert.equal(await page.locator('#lbl-origin').inputValue(),'칠레');
  assert.equal(await page.locator('#lbl-ingredients').inputValue(),'돼지고기 100% (삼겹살 95%, 지방 5%)');
  assert.equal(await page.locator('#lbl-itemno').inputValue(),'REPORT-B');assert.equal(await page.locator('#lbl-temptype').inputValue(),'냉장');
  await page.locator('#lbl-mfgdate').fill('2026-10-20');await page.locator('#lbl-mfgdate').dispatchEvent('change');assert.equal(await page.locator('#lbl-expdate').inputValue(),'2026-11-18');
  for(const [id,value] of [['origin','미국산'],['grade','수정 등급'],['weight','12.34'],['expdate','2026-11-25'],['lot','L12603096675003'],['itemno','202502930933'],['ingredients','돼지고기 95%, 정제수 5%']])await page.locator('#lbl-'+id).fill(value);
  await page.locator('#lbl-print-count').fill('2');await page.evaluate(()=>DBMTManualLabel.updatePreview());
  await page.evaluate(()=>DBMTManualLabel.init());assert.equal(await page.locator('#lbl-weight').inputValue(),'12.34','Reopening the menu preserves the draft');
  const preview=page.frameLocator('#lbl-preview-frame');await preview.locator('.dbmt-label-body').waitFor();
  await page.locator('#lbl-preview-frame').evaluate(frame=>frame.contentWindow.DBMTLabelPrintReady);
  const code=await preview.locator('[data-barcode-kind=product]').first().getAttribute('data-barcode-value');assert.match(code,/^ML[A-Z0-9]+$/);
  assert.match(await preview.locator('.dbmt-label-body').innerText(),/구이용 · 7 mm/);
  assert(await specField.isVisible());
  assert.deepEqual(await specOptions(),[['구이용 · 7 mm','구이용 · 7 mm'],['','표시 안 함']]);
  assert.equal(await spec.inputValue(),'구이용 · 7 mm','Single legacy useSpec remains the default');
  await spec.selectOption('');
  await preview.locator('.dl-use-spec').waitFor({state:'detached'});
  await page.evaluate(()=>DBMTManualLabel.init());
  assert.equal(await spec.inputValue(),'','Reopening the menu keeps an explicit omission');
  await spec.selectOption('구이용 · 7 mm');
  await preview.locator('.dl-spec-value').filter({hasText:'구이용 · 7 mm'}).waitFor();
  assert.equal(await page.locator('#lbl-manufacturer-choice').inputValue(),'default');
  assert.equal(await preview.locator('.dl-company-name').textContent(),'주식회사 동부엠티');
  const maker=page.locator('#lbl-manufacturer-choice');
  const chooseMaker=async kind=>{await maker.selectOption(kind);await page.evaluate(id=>DBMTManualLabel.selectProduct(id),kind==='dongbu_distribution'?'dist-b':'p-b');};
  const draft=await page.evaluate(()=>Object.fromEntries(['product-id','weight','mfgdate','expdate','lot'].map(key=>[key,document.getElementById('lbl-'+key).value])));
  const mtCompany=await page.evaluate(()=>Object.fromEntries(['phone','address','licenseno'].map(key=>[key,document.getElementById('lbl-'+key).value])));
  const distribution={phone:'032-579-3920',address:'인천광역시 서해구 가좌로96번길 11',licenseno:'2014-0209300'};
  await maker.selectOption('dongbu_distribution');
  assert.equal(await page.locator('#lbl-product-id').inputValue(),'','Changing company clears the previous catalog identity');
  assert(await specField.isHidden(),'Changing catalogs clears the previous product specification');
  assert(await page.locator('#lbl-preview-frame').isHidden());
  await page.evaluate(()=>DBMTManualLabel.openPicker());
  assert.deepEqual(await page.evaluate(()=>txnProductPickerRows.map(row=>row.id)),['dist-b','dist-lamb']);
  assert.match(await page.locator('#tpp-result-body').innerText(),/품목보고번호 QA-DIST-REPORT/);
  await page.locator('#tpp-search-all').fill('QA-DIST-REPORT');assert.equal(await page.locator('#tpp-result-body tr[data-tpp-index]').count(),1);
  await page.locator('#tpp-confirm').click();
  await preview.locator('.dl-company-name').filter({hasText:'(주)동부축산유통'}).waitFor();
  assert.equal(await page.locator('#lbl-manufacturer').inputValue(),'(주)동부축산유통');
  assert.deepEqual(await page.evaluate(()=>Object.fromEntries(['product-id','weight','mfgdate','expdate','lot'].map(key=>[key,document.getElementById('lbl-'+key).value]))),{...draft,'product-id':'dist-b'});
  assert.deepEqual(await page.evaluate(()=>Object.fromEntries(['phone','address','licenseno'].map(key=>[key,document.getElementById('lbl-'+key).value]))),distribution);
  assert.equal(await page.locator('#lbl-itemno').inputValue(),'QA-DIST-REPORT');assert(await page.locator('#lbl-itemno').evaluate(input=>input.readOnly));
  assert.equal(await preview.locator('img[alt="HACCP"]').count(),0);
  assert.equal(await preview.locator('.dl-report-value').textContent(),'QA-DIST-REPORT');
  assert.doesNotMatch(await preview.locator('.dbmt-label-body').innerText(),/용도및스펙|구이용 · 7 mm/);
  assert(await specField.isHidden(),'A product without a registered specification has no selector');
  assert.equal(await preview.locator('[data-barcode-kind=product]').first().getAttribute('data-barcode-value'),code);
  await page.evaluate(()=>{DBMTManualLabel.init();document.dispatchEvent(new CustomEvent('dbmt-company-master-changed'));});
  assert.equal(await maker.inputValue(),'dongbu_distribution','Reopening and master refresh preserve manufacturer selection');
  // Real company defaults and the main ERP's listener must not refill cleared
  // distribution fields with the primary manufacturer's identity.
  await page.evaluate(()=>{
    const master=DBMTCompanyMaster.getMaster();window.__masterBefore=structuredClone(master);
    const site=master.companies[0].sites[0];site.phone='QA MT PHONE';site.roadAddress='QA MT ADDRESS';site.livestockBusinessLicenseNo='QA MT LICENSE';
    document.getElementById('lbl-phone').value='';
    DBMTCompanyMaster.setMaster(master,{source:'server',mergeLegacy:false,persist:false});
  });
  assert.equal(await page.locator('#lbl-phone').inputValue(),'','Primary master refresh cannot leak MT data into distribution fields');
  await page.evaluate(()=>DBMTCompanyMaster.setMaster(__masterBefore,{source:'server',mergeLegacy:false,persist:false}));
  await page.locator('.manual-label-advanced').evaluate(details=>details.open=true);
  await page.locator('#lbl-phone').fill(distribution.phone);
  await chooseMaker('default');await preview.locator('.dl-company-name').filter({hasText:'주식회사 동부엠티'}).waitFor();
  assert.deepEqual(await page.evaluate(()=>Object.fromEntries(['phone','address','licenseno'].map(key=>[key,document.getElementById('lbl-'+key).value]))),mtCompany);
  assert.equal(await page.locator('#lbl-itemno').inputValue(),'REPORT-B');
  assert.equal(await preview.locator('img[alt="HACCP"]').count(),1);
  await maker.selectOption('custom');
  assert(await page.locator('#lbl-manufacturer').isVisible());assert(await page.locator('#lbl-preview-frame').isHidden());
  await page.locator('#manual-label-print').click();assert.match(await page.evaluate(()=>alerts.at(-1)),/제조판매원을 입력/);
  assert.equal(await page.evaluate(()=>__printRequests.length),0);
  await page.locator('#lbl-manufacturer').fill('가상 제조원');
  await preview.locator('.dl-company-name').filter({hasText:'가상 제조원'}).waitFor();assert.equal(await maker.inputValue(),'custom');
  await page.locator('#lbl-manufacturer').fill('주식회사 동부엠티');
  await preview.locator('.dl-company-name').filter({hasText:'주식회사 동부엠티'}).waitFor();assert.equal(await maker.inputValue(),'default');
  await chooseMaker('dongbu_distribution');await preview.locator('.dl-company-name').filter({hasText:'(주)동부축산유통'}).waitFor();
  await page.evaluate(async()=>{distributionProducts[0].itemno='REPORT-B';await DBMTDistributionProducts.refresh();DBMTManualLabel.updatePreview()});
  assert.equal(await preview.locator('.dl-report-value').textContent(),'','MT report numbers cannot appear even when entered manually');
  await page.locator('#manual-label-print').click();assert.match(await page.evaluate(()=>alerts.at(-1)),/동부엠티에 등록된 품목보고번호/);
  assert.equal(await page.evaluate(()=>__printRequests.length),0);
  await page.evaluate(async()=>{distributionProducts[0].itemno='QA-DIST-REPORT';await DBMTDistributionProducts.refresh();DBMTManualLabel.updatePreview()});
  await page.locator('.manual-label-advanced').evaluate(details=>details.open=false);
  assert.equal(await preview.locator('[data-barcode-kind=product]').count(),1);assert.equal(await preview.locator('[data-barcode-kind=trace]').count(),1);
  for(const text of ['가상 삼겹살(작업)','미국산','수정 등급','12.34','2026.11.25','돼지고기'])assert((await preview.locator('.dbmt-label-body').innerText()).includes(text),text);
  await page.screenshot({path:path.join(artifacts,'office-desktop.png'),fullPage:true});
  const expected=await preview.locator('.dbmt-label-body').evaluate(node=>node.outerHTML);
  assert.equal(await page.evaluate(()=>__printRequests.length),0,'Preview never auto-prints');
  await page.locator('#manual-label-print').click();
  await page.waitForFunction(()=>__printRequests.length===1&&!document.getElementById('manual-label-print').disabled);
  const printed=await page.evaluate(()=>__printRequests[0]);
  assert.equal(printed.count,2);assert.equal(printed.artwork,expected,'Print uses exactly the preview artwork and barcode');
  assert(printed.artwork.includes('(주)동부축산유통'),'Selected manufacturer is printed');
  for(const text of [...Object.values(distribution),'QA-DIST-REPORT'])assert(printed.artwork.includes(text),text);
  assert(!printed.artwork.includes('alt="HACCP"'));assert(!printed.artwork.includes('REPORT-B'));
  assert(printed.imagesReady);assert.equal(printed.hidden,'true');assert.match(printed.css,/size:70mm 100mm/);
  assert.equal(context.pages().length,1);assert.equal(await page.evaluate(()=>__popupCalls),0);
  assert.equal(await page.locator('iframe[data-dbmt-label-print]').count(),0);
  // A second click cannot enqueue duplicate labels while the first native
  // print lifecycle is open, including permission refreshes during printing.
  await page.evaluate(()=>{__printMode='hold';printLabel();DBMTManualLabel.print();printLabel();DBMTManualLabel.applyPermissions();});
  await page.waitForFunction(()=>__waitingFrames.length===1);
  assert.equal(await page.evaluate(()=>__printRequests.length),2);assert(await page.locator('#manual-label-print').isDisabled());
  assert.equal(await page.locator('#manual-label-print').getAttribute('aria-busy'),'true');
  await page.evaluate(()=>__waitingFrames.shift().dispatchEvent(new Event('afterprint')));
  await page.waitForFunction(()=>!document.getElementById('manual-label-print').disabled);
  assert.equal(await page.locator('#lbl-weight').inputValue(),'12.34','Printing preserves the draft');
  await page.evaluate(()=>__printMode='async');
  await page.locator('#lbl-size').selectOption('10x10');await preview.locator('.dbmt-label-body').waitFor();
  assert.equal(await preview.locator('[data-barcode-kind=product]').first().getAttribute('data-barcode-value'),code,'Edits preserve the preview code');
  await page.locator('#lbl-preview-frame').evaluate(frame=>frame.contentWindow.DBMTLabelPrintReady);
  const narrow=await page.locator('#lbl-preview-frame').evaluate(frame=>{const label=frame.contentDocument.querySelector('.lbl-label'),r=label.getBoundingClientRect();return {width:r.width,height:r.height};});
  assert(narrow.width>0&&narrow.height>0);
  await page.locator('#manual-label-print').click();
  await page.waitForFunction(()=>__printRequests.length===3&&!document.getElementById('manual-label-print').disabled);
  assert.match(await page.evaluate(()=>__printRequests[2].css),/size:100mm 100mm/);
  await chooseMaker('default');await preview.locator('img[alt="HACCP"]').waitFor();
  failImage=true;await page.locator('#manual-label-print').click();
  await page.waitForFunction(()=>!document.getElementById('manual-label-print').disabled);
  assert.equal(await page.evaluate(()=>__printRequests.length),3,'Missing artwork never prints');
  assert.match(await page.evaluate(()=>alerts.at(-1)),/현재 화면에서 다시 출력/);
  assert.doesNotMatch(await page.evaluate(()=>alerts.at(-1)),/출력이력/);
  assert.equal(await page.locator('iframe[data-dbmt-label-print]').count(),0);
  failImage=false;await chooseMaker('dongbu_distribution');await preview.locator('.dl-company-name').filter({hasText:'(주)동부축산유통'}).waitFor();
  await page.evaluate(()=>__printMode='throw');await page.locator('#manual-label-print').click();
  await page.waitForFunction(()=>!document.getElementById('manual-label-print').disabled);
  assert.match(await page.evaluate(()=>alerts.at(-1)),/QA printer unavailable/);
  assert.equal(await page.evaluate(()=>__printRequests.length),3,'Native errors are not automatically retried');
  assert.equal(await page.locator('iframe[data-dbmt-label-print]').count(),0);
  await page.evaluate(()=>__printMode='async');await page.locator('#manual-label-print').click();
  await page.waitForFunction(()=>__printRequests.length===4&&!document.getElementById('manual-label-print').disabled);
  assert.equal(context.pages().length,1);assert.equal(await page.evaluate(()=>__popupCalls),0);
  console.log('PASS: hidden printing without popups, duplicate-click guard, native end/cancel cleanup, both paper sizes, artwork/native failures and manual retry');
  for(const width of [1100,768,360]){
    await page.setViewportSize({width,height:1000});await page.waitForTimeout(180);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal page overflow at '+width);
    assert(await page.locator('#lbl-preview-frame').evaluate(frame=>frame.getBoundingClientRect().right<=innerWidth),'Preview fits at '+width);
  }
  await page.screenshot({path:path.join(artifacts,'office-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1400,height:1000});
  await page.evaluate(()=>{document.getElementById('lbl-product').value='등록하지 않은 제품'});await page.locator('#manual-label-print').click();assert.match(await page.evaluate(()=>alerts.at(-1)),/등록된 제품/);
  await page.evaluate(()=>DBMTManualLabel.selectProduct('dist-b'));await page.locator('#lbl-weight').fill('-1');await page.locator('#manual-label-print').click();assert.match(await page.evaluate(()=>alerts.at(-1)),/중량/);
  await page.locator('#lbl-weight').fill('1');await page.locator('#lbl-print-count').fill('1.5');await page.locator('#manual-label-print').click();assert.match(await page.evaluate(()=>alerts.at(-1)),/출력 매수/);
  await page.locator('#lbl-print-count').fill('1');await page.evaluate(async()=>{distributionProducts=distributionProducts.filter(p=>p.id!=='dist-b');await DBMTDistributionProducts.refresh();});await page.locator('#manual-label-print').click();assert.match(await page.evaluate(()=>alerts.at(-1)),/등록된 제품/);
  await page.evaluate(()=>DBMTManualLabel.selectProduct('dist-lamb'));
  assert.equal(await page.locator('#lbl-ingredients').inputValue(),'양고기 100%');
  assert.equal(await page.locator('#lbl-itemno').inputValue(),'','Changing products never copies an MT report number for distribution');
  for(const size of ['7x10','10x10']){
   await page.locator('#lbl-size').selectOption(size);
   await page.locator('#lbl-preview-frame').evaluate(frame=>frame.contentWindow.DBMTLabelPrintReady);
   assert.equal(await preview.locator('.dl-cross-notice').textContent(),'· '+bothNotice);
   const fits=await preview.locator('.dbmt-label-body').evaluate(body=>{
    const notice=body.querySelector('.dl-cross-notice').getBoundingClientRect(),manufacturer=body.querySelector('.dl-manufacturer').getBoundingClientRect();
    return notice.bottom<=manufacturer.top+0.5&&body.querySelector('.dl-company-address').getBoundingClientRect().bottom<=body.getBoundingClientRect().bottom+0.5;
   });
   assert(fits,'Lamb notice and manufacturer fit '+size);
   const count=await page.evaluate(()=>__printRequests.length);
   await page.locator('#manual-label-print').click();
   await page.waitForFunction(n=>__printRequests.length===n+1&&!document.getElementById('manual-label-print').disabled,count);
   assert((await page.evaluate(()=>__printRequests.at(-1).artwork)).includes(bothNotice),'Printed lamb notice matches preview');
   assert.equal(await preview.locator('.dl-company-name').textContent(),'(주)동부축산유통');
   assert.equal(await preview.locator('img[alt="HACCP"]').count(),0);
   assert.equal(await preview.locator('.dl-report-value').textContent(),'');
   await preview.locator('.dbmt-label-body').screenshot({path:path.join(artifacts,'lamb-'+size+'.png')});
  }
  console.log('PASS: lamb/pork/beef notice rules in office and station, lamb preview/print and footer fit at both sizes');
  await maker.selectOption('default');
  const special='수육 <3cm> & "절단"';
  const master=await page.evaluate(second=>{
    const item={...labelProducts[0],id:'p-spec',name:'가상 후지(작업)',useSpec:'제육',
      useSpecs:[' 제육 ','',second,'제육',' '+second+' ']};
    labelProducts.push(item);
    const before=structuredClone(item);
    DBMTManualLabel.selectProduct(item.id);
    return before;
  },special);
  assert.deepEqual(await specOptions(),[['제육','제육'],[special,special],['','표시 안 함']]);
  assert.equal(await spec.inputValue(),'제육');
  await preview.locator('.dl-spec-value').filter({hasText:'제육'}).waitFor();
  for(const [size,choice] of [['7x10',special],['10x10','']]){
    await page.locator('#lbl-size').selectOption(size);
    await spec.selectOption(choice);
    await page.locator('#lbl-weight').fill('1.25');
    await page.evaluate(()=>DBMTManualLabel.init());
    assert.equal(await spec.inputValue(),choice,'Edits and re-opening preserve the chosen specification');
    if(choice)await preview.locator('.dl-spec-value').filter({hasText:choice}).waitFor();
    else await preview.locator('.dl-use-spec').waitFor({state:'detached'});
    await page.locator('#lbl-preview-frame').evaluate(frame=>frame.contentWindow.DBMTLabelPrintReady);
    const shown=await preview.locator('.dbmt-label-body').evaluate(node=>node.outerHTML);
    if(choice){
      assert.equal(await preview.locator('.dl-spec-value').textContent(),choice);
      assert.match(shown,/&lt;3cm&gt; &amp;/);
    }else assert.doesNotMatch(shown,/용도및스펙|제육|수육/);
    const count=await page.evaluate(()=>__printRequests.length);
    await page.locator('#manual-label-print').click();
    await page.waitForFunction(n=>__printRequests.length===n+1&&!document.getElementById('manual-label-print').disabled,count);
    assert.equal(await page.evaluate(()=>__printRequests.at(-1).artwork),shown,'Printed artwork matches '+size+' preview');
    assert.equal(await spec.inputValue(),choice,'Printing preserves the draft');
  }
  assert.deepEqual(await page.evaluate(()=>labelProducts.find(p=>p.id==='p-spec')),master,'Manual choices never change the master record');
  await page.evaluate(()=>DBMTManualLabel.selectProduct('p-b'));
  assert.equal(await spec.inputValue(),'구이용 · 7 mm','An omitted spec must not carry over to another product');
  await page.evaluate(()=>DBMTManualLabel.selectProduct('p-a'));
  assert(await specField.isHidden());
  await page.evaluate(()=>DBMTManualLabel.selectProduct('p-spec'));
  await spec.selectOption(special);
  await page.evaluate(()=>DBMTManualLabel.reset());
  assert(await specField.isHidden());
  await page.evaluate(()=>DBMTManualLabel.selectProduct('p-spec'));
  assert.equal(await spec.inputValue(),'제육','Reset restores the first registered option');
  await page.locator('#lbl-weight').fill('1');
  console.log('PASS: 라벨출력 registered specs, explicit omission, escaped options, preview/print parity, reset and master isolation');
  await page.evaluate(()=>DBMTManualLabel.selectProduct('p-blend'));
  await page.locator('#lbl-size').selectOption('7x10');
  await page.locator('#lbl-lot').fill('803000000071');
  const fatLot=page.locator('#lbl-fat-lot'),slaughterhouse=page.locator('#lbl-slaughterhouse');
  const lookup=page.locator('#lbl-slaughterhouse-lookup'),gradeField=page.locator('#lbl-grade-field');
  assert(await gradeField.isHidden());
  assert(await fatLot.isVisible());assert(await slaughterhouse.isVisible());
  await preview.locator('.dl-slaughterhouse-row').waitFor();
  assert.match(await preview.locator('.dl-slaughterhouse-row').innerText(),/도축장/);
  assert.doesNotMatch(await preview.locator('.dl-slaughterhouse-row').innerText(),/성별및등급|가상 기존 등급/);
  const beforeBlendPrint=await page.evaluate(()=>__printRequests.length);
  await page.locator('#manual-label-print').click();
  assert.match(await page.evaluate(()=>alerts.at(-1)),/한우지방.*이력번호/);
  await fatLot.fill('123');
  assert(await lookup.isDisabled());
  await page.locator('#manual-label-print').click();
  assert.match(await page.evaluate(()=>alerts.at(-1)),/한우지방.*이력번호/);
  await fatLot.fill('0010-0000-0071');
  await page.locator('#manual-label-print').click();
  assert.match(await page.evaluate(()=>alerts.at(-1)),/도축장/);
  assert.equal(await page.evaluate(()=>__printRequests.length),beforeBlendPrint);
  await lookup.click();
  await page.waitForFunction(()=>traceLookups.length===1);
  await fatLot.fill('001000000072');
  await lookup.click();
  await page.waitForFunction(()=>traceLookups.length===2);
  const requests=await page.evaluate(()=>traceLookups.map(({name,payload})=>({name,payload})));
  assert.deepEqual(requests,['001000000071','001000000072'].map(traceNo=>({name:'livestock-trace-lookup',payload:{
   sessionToken:'session-a',traceNo,speciesHint:'cattle',permissionAction:'create',purpose:'manual-label-slaughterhouse'
  }})));
  await page.evaluate(()=>traceLookups[1].resolve({traceNo:'001000000072',slaughterHouses:['가상 한우 도축장']}));
  await page.waitForFunction(()=>document.getElementById('lbl-slaughterhouse').value==='가상 한우 도축장');
  await page.evaluate(()=>traceLookups[0].resolve({traceNo:'001000000071',slaughterHouses:['지난 조회 도축장']}));
  assert.equal(await slaughterhouse.inputValue(),'가상 한우 도축장','An earlier lookup cannot replace the current result');
  await preview.locator('.dl-slaughterhouse-value').filter({hasText:'가상 한우 도축장'}).waitFor();
  await page.locator('#lbl-preview-frame').evaluate(frame=>frame.contentWindow.DBMTLabelPrintReady);
  const blendArtwork=await preview.locator('.dbmt-label-body').evaluate(node=>node.outerHTML);
  assert.match(blendArtwork,/803000000071/);
  assert.doesNotMatch(blendArtwork,/001000000072|지난 조회 도축장/);
  await page.locator('#manual-label-print').click();
  await page.waitForFunction(count=>__printRequests.length===count+1&&!document.getElementById('manual-label-print').disabled,beforeBlendPrint);
  assert.equal(await page.evaluate(()=>__printRequests.at(-1).artwork),blendArtwork,'Manual print uses the same slaughterhouse and finished product LOT as preview');
  await fatLot.fill('001000000073');
  assert.equal(await slaughterhouse.inputValue(),'','Changing fat LOT clears the displayed slaughterhouse');
  await lookup.click();
  await page.waitForFunction(()=>traceLookups.length===3);
  await page.evaluate(()=>traceLookups[2].resolve({traceNo:'001000000073',slaughterHouses:[' ','  가상   도축장 Z ','가상 도축장 A','가상 도축장 Z']}));
  const firstHouseStatus=page.locator('#lbl-slaughterhouse-status').filter({hasText:/2곳 중 첫 번째.*가상 도축장 Z.*가상 도축장 A/});
  await firstHouseStatus.waitFor();
  assert.equal(await slaughterhouse.inputValue(),'가상 도축장 Z','Use the first nonempty name in the original lookup order');
  await preview.locator('.dl-slaughterhouse-value').filter({hasText:/^\s*가상 도축장 Z\s*$/}).waitFor();
  await slaughterhouse.fill('가상 도축장 A');
  await preview.locator('.dl-slaughterhouse-value').filter({hasText:/^\s*가상 도축장 A\s*$/}).waitFor();
  assert.equal(await page.locator('#lbl-slaughterhouse-status').textContent(),'');
  await page.evaluate(()=>DBMTManualLabel.selectProduct('p-b'));
  assert(await fatLot.isHidden());assert(await slaughterhouse.isHidden());assert(await gradeField.isVisible());
  await preview.locator('.dl-grade-row').filter({hasText:'성별및등급'}).waitFor();
  await page.evaluate(()=>DBMTManualLabel.selectProduct('p-blend'));
  assert.equal(await fatLot.inputValue(),'');assert.equal(await slaughterhouse.inputValue(),'');
  await page.evaluate(async()=>{
    distributionProducts.push({...labelProducts.find(row=>row.id==='p-blend'),id:'dist-blend',grade:'유통 전용 등급',itemno:'QA-DIST-BLEND'});
    await DBMTDistributionProducts.refresh();
  });
  await maker.selectOption('dongbu_distribution');
  await page.evaluate(()=>DBMTManualLabel.selectProduct('dist-blend'));
  assert(await fatLot.isHidden());assert(await gradeField.isVisible());
  await preview.locator('.dl-grade-row').filter({hasText:'유통 전용 등급'}).waitFor();
  console.log('PASS: blend manual labels keep fat trace separate; guarded lookup, stale results, first result and manual edits, matching print artwork, and catalog isolation');
  await page.evaluate(()=>{
    DBMTManualLabel.reset();
    traceLookups.length=0;
    for(const name of ['냉장지등심(작업)','냉장돈안심(작업)','냉장돈등심(작업)']){
      labelProducts.push({id:name,name,kind:'제품',origin:'국내산',storage:'냉장',grade:'가상 돈육 등급',meattype:'돼지고기'});
    }
    DBMTManualLabel.selectProduct('냉장지등심(작업)');
  });
  const lot=page.locator('#lbl-lot');
  assert(await gradeField.isHidden()&&await fatLot.isHidden()&&await slaughterhouse.isVisible());
  await page.locator('#manual-label-print').click();
  assert.match(await page.evaluate(()=>alerts.at(-1)),/돼지 이력번호/);
  await lot.fill('L12603096675003');
  await page.waitForFunction(()=>traceLookups.length===1);
  assert.deepEqual(await page.evaluate(()=>traceLookups[0].payload),{
    sessionToken:'session-a',traceNo:'L12603096675003',speciesHint:'pig',permissionAction:'create',purpose:'manual-label-slaughterhouse'
  });
  await lot.fill('1200-0000-0001');
  await page.waitForFunction(()=>traceLookups.length===2);
  assert.equal(await page.evaluate(()=>traceLookups[1].payload.traceNo),'120000000001');
  await page.evaluate(()=>{
    traceLookups[1].resolve({traceNo:'120000000001',slaughterHouses:['가상 돼지 도축장']});
    traceLookups[0].resolve({slaughterHouses:['지난 도축장']});
  });
  await preview.locator('.dl-slaughterhouse-value').filter({hasText:'가상 돼지 도축장'}).waitFor();
  const checkHousePrint=async (name,traceNo,house)=>{
    const record=await preview.locator('.dbmt-label-body').evaluate(node=>node.outerHTML);
    for(const part of [name,traceNo,'도축장',house])assert(record.includes(part),part);
    assert.doesNotMatch(record,/가상 돈육 등급|지난 도축장|성별및등급/);
    const count=await page.evaluate(()=>__printRequests.length);
    await page.locator('#manual-label-print').click();
    await page.waitForFunction(n=>__printRequests.length===n+1&&!document.getElementById('manual-label-print').disabled,count);
    assert.equal(await page.evaluate(()=>__printRequests.at(-1).artwork),record);
  };
  await checkHousePrint('냉장지등심(작업)','1200-0000-0001','가상 돼지 도축장');
  await page.locator('#lbl-size').selectOption('10x10');
  await page.evaluate(()=>DBMTManualLabel.selectProduct('냉장돈안심(작업)'));
  assert.equal(await slaughterhouse.inputValue(),'');
  await page.waitForFunction(()=>traceLookups.length===3);
  await page.evaluate(()=>traceLookups[2].reject(Error('가상 조회 오류')));
  await page.locator('#lbl-slaughterhouse-status').filter({hasText:'가상 조회 오류'}).waitFor();
  await lookup.click();
  await page.evaluate(()=>traceLookups[3].resolve({slaughterHouses:['가상 도축장 Z / 가상 도축장 A']}));
  await firstHouseStatus.waitFor();
  assert.equal(await slaughterhouse.inputValue(),'가상 도축장 Z');
  await preview.locator('.dl-slaughterhouse-value').filter({hasText:/^\s*가상 도축장 Z\s*$/}).waitFor();
  await checkHousePrint('냉장돈안심(작업)','1200-0000-0001','가상 도축장 Z');
  await slaughterhouse.fill('가상 도축장 A / 가상 도축장 B');
  await page.locator('#manual-label-print').click();
  assert.match(await page.evaluate(()=>alerts.at(-1)),/도축장 한 곳/);
  await slaughterhouse.fill('가상 도축장 B');
  await preview.locator('.dl-slaughterhouse-value').filter({hasText:/^\s*가상 도축장 B\s*$/}).waitFor();
  await checkHousePrint('냉장돈안심(작업)','1200-0000-0001','가상 도축장 B');
  await lot.fill('120000000002');
  assert.equal(await slaughterhouse.inputValue(),'');
  await page.waitForFunction(()=>traceLookups.length===5);
  await slaughterhouse.fill('직접 확인 도축장');
  await page.evaluate(()=>traceLookups[4].resolve({slaughterHouses:['늦은 응답']}));
  assert.equal(await slaughterhouse.inputValue(),'직접 확인 도축장');
  await page.evaluate(()=>DBMTManualLabel.selectProduct('냉장돈등심(작업)'));
  assert(await slaughterhouse.isHidden()&&await gradeField.isVisible());
  await preview.locator('.dl-grade-row').filter({hasText:'가상 돈육 등급'}).waitFor();
  console.log('PASS: two pork products use the label LOT, auto-lookup, retry, first result and manual edits, late-response isolation, and matching preview/print.');
  const cattleProducts=['차돌박이(작업)','냉장우둔(작업)'];
  await page.evaluate(products=>{
    for(const name of [...products,'차돌양지(작업)']){
      labelProducts.push({id:name,name,kind:'제품',origin:'국내산',storage:name.startsWith('냉장')?'냉장':'냉동',grade:'가상 소 등급',meattype:'소고기'});
    }
  },cattleProducts);
  for(const name of cattleProducts){
    await page.evaluate(product=>{
      DBMTManualLabel.reset();
      traceLookups.length=0;
      DBMTManualLabel.selectProduct(product);
    },name);
    assert(await gradeField.isHidden()&&await fatLot.isHidden()&&await slaughterhouse.isVisible());
    await lot.fill('002000000001');
    await page.waitForFunction(()=>traceLookups.length===1);
    assert.deepEqual(await page.evaluate(()=>traceLookups[0].payload),{
      sessionToken:'session-a',traceNo:'002000000001',speciesHint:'cattle',permissionAction:'create',purpose:'manual-label-slaughterhouse'
    });
    await page.evaluate(()=>traceLookups[0].resolve({traceNo:'002000000001',slaughterHouses:['가상 소 도축장','다른 도축장']}));
    await preview.locator('.dl-slaughterhouse-value').filter({hasText:'가상 소 도축장'}).waitFor();
    await checkHousePrint(name,'002000000001','가상 소 도축장');
    await page.locator('#lbl-origin').fill('미국산');
    await preview.locator('.dl-grade-row').filter({hasText:'가상 소 등급'}).waitFor();
    assert(await slaughterhouse.isHidden()&&await gradeField.isVisible());
    assert.equal(await preview.locator('.dl-slaughterhouse-value').count(),0);
  }
  await page.evaluate(()=>DBMTManualLabel.selectProduct('차돌양지(작업)'));
  assert(await slaughterhouse.isHidden()&&await gradeField.isVisible());
  assert.equal(await page.locator('#lbl-origin').inputValue(),'국내산');
  console.log('PASS: domestic 차돌박이(작업) and 냉장우둔(작업) print the first cattle house for the label LOT, imported and 차돌양지 labels keep grade.');
  await page.evaluate(()=>DBMTManualLabel.reset());
  assert.equal(await maker.inputValue(),'default');assert.equal(await page.locator('#lbl-manufacturer').inputValue(),'주식회사 동부엠티');
  console.log('PASS: manufacturer-specific license/phone/address, MT report blocking, distribution custom reports, no HACCP, master-refresh isolation, both paper sizes and default restoration');
  await page.evaluate(()=>{allowed=false;DBMTManualLabel.applyPermissions();});assert(await page.locator('#manual-label-print').isDisabled());
  await page.evaluate(()=>{allowed=true;session='';loggedIn=false;DBMTManualLabel.applyPermissions();});assert.equal(await page.locator('#lbl-product-id').inputValue(),'');assert(await page.locator('#lbl-preview-frame').isHidden());
  assert.deepEqual(await page.evaluate(()=>[workOrders,labelPrintLogs,userProduction,transactions]),[[],[],[],[]]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log('PASS: no work orders, registered product/brand picker, editable fields, expiry, arbitrary barcodes, identical preview/print, multiple copies, sizes/mobile, stale/invalid products, permissions/logout, no operational writes');console.log('Artifacts: '+artifacts);
 }finally{await browser.close();await new Promise(r=>server.close(r));}
})().catch(error=>{console.error(error);process.exitCode=1;server.close();});
