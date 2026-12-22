/* Real DOM + isolated RPC fixtures. No production data, real logins, or printer jobs. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),os=require('node:os');
const {chromium}=require('playwright');
const {setOuter}=require('./label-touch-test-helpers.cjs');
const repo=path.resolve(__dirname,'..'),index=fs.readFileSync(path.join(repo,'index.html'),'utf8');
const artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-label-completion-'));
const block=(start,end)=>{const at=index.indexOf(start);assert(at>=0,start);const stop=index.indexOf(end,at);assert(stop>at,end);return index.slice(at,stop);};
const source=name=>{const match=index.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`));assert(match,name);return match[0];};
const order={id:'qa-wo',date:'2026-09-10',title:'QA 생산완료',product:'냉장돈등심',labelProductId:'qa-product',inputWeight:100,weight:0,lot:'OUT-LOT',origin:'국내산',mfgdate:'2026-09-10',sourceStock:{key:'qa-stock',product:'돈등심 원료',lot:'RAW-LOT',origin:'국내산',price:5000,stock:100,stockLocation:'가공장'}};
const logs=[{id:'a',labelWeight:5,status:'active'},{id:'b',labelWeight:7.35,status:'active'},{id:'c',labelWeight:10,status:'void'}].map(row=>({...row,workOrderId:order.id,product:order.product,workOrderSnapshot:{...order,weight:row.labelWeight},reprintCount:0}));
const entry={id:'prod_label_qa',date:'2026/09/10',job_no:'1',job_type:'생산',key:['2026/09/10','1'],note:'QA 생산완료',_isUser:true,
  _labelCompletion:{workOrderId:order.id,lockedInputCount:1,completedAt:'2026-09-10T01:00:00Z'},
  inputs:[{product:'돈등심 원료',lot:'RAW-LOT',qty:100,price:5000,amount:500000,origin:'국내산',stockLocation:'가공장',sourceStockKey:'qa-stock'}],
  outputs:[{product:'냉장돈등심',productId:'qa-product',labelProductId:'qa-product',lot:'OUT-LOT',qty:12.35,boxCount:2,price:40486,amount:500003,origin:'국내산',proddate:'2026-09-10'}]};
const server=http.createServer((req,res)=>{const file=path.resolve(repo,new URL(req.url,'http://localhost').pathname.slice(1)||'label-print.html');if(!file.startsWith(repo+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}const mime={'.js':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'};res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));});
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${server.address().port}`;
  const browser=await chromium.launch({headless:true,executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const context=await browser.newContext({viewport:{width:1366,height:1000}});let calls=[],fail=true,completed=false,deleted=false,currentProductionId=entry.id,serverLogs=structuredClone(logs),resubmits=[];
    const status=()=>completed?[{workOrderId:order.id,productionId:currentProductionId,date:entry.date,jobNo:'1',completedAt:'2026-09-10T01:00:00Z',deleted}]:[];
    await context.addInitScript(()=>{window.__printedLabels=[];window.print=()=>{
      if(window.parent!==window){
        window.parent.__printedLabels.push([...document.querySelectorAll('.print-label')].map(el=>el.textContent));
        setTimeout(()=>window.dispatchEvent(new Event('afterprint')),0);
      }
    };});
    await context.route('https://**/*',async route=>{
      const fn=route.request().url().split('/').pop(),body=route.request().postDataJSON();
      let result={};
      if(fn==='dbmt_label_print_get_data') result={appData:{workOrders:[order],labelProducts:[{id:'qa-product',name:order.product,packunit:'5KG'}],labelPrintLogs:serverLogs},completions:status()};
      else if(fn==='dbmt_label_complete_production'){
        calls.push(body);assert.deepEqual(body.p_log_ids.sort(),['a','b']);
        if(fail){await route.fulfill({status:500,contentType:'application/json',body:'{"message":"QA 통신 오류"}'});return;}
        completed=true;result={ok:true,productionId:entry.id,completions:status()};
      }else if(fn==='dbmt_label_resubmit_production'){
        resubmits.push(body);assert.equal(body.p_previous_production_id,entry.id);
        assert(!body.p_log_ids.includes('a'));assert(body.p_log_ids.includes('b'));assert.equal(body.p_log_ids.length,2);
        if(fail){await route.fulfill({status:500,contentType:'application/json',body:'{"message":"QA 재전송 오류"}'});return;}
        deleted=false;currentProductionId='prod_label_replacement';result={ok:true,productionId:currentProductionId,completions:status()};
      }else if(fn==='dbmt_label_print_save_logs'){
        for(const changed of body.p_logs){const index=serverLogs.findIndex(log=>log.id===changed.id);if(index<0)serverLogs.push(changed);else serverLogs[index]=changed;}
        result={ok:true,logs:serverLogs,completions:status()};
      }
      await route.fulfill({contentType:'application/json',body:JSON.stringify(result)});
    });
    const page=await context.newPage(),errors=[],dialogs=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',dialog=>{dialogs.push(dialog.message());return dialog.accept();});
    await page.goto(url+'/label-print.html');assert(await page.locator('#complete-production-btn').isDisabled());
    await page.locator('#app-password').fill('0927');await page.locator('#connect-btn').click();await page.waitForFunction(()=>!state.loading);
    assert.equal(await page.locator('#metric-output').textContent(),'12.35 kg');
    assert.match(await page.locator('#completion-status').textContent(),/외포장 라벨 1장당 생산품 1박스/);
    await page.locator('#complete-production-btn').click();await page.waitForFunction(()=>!state.loading);
    assert.match(dialogs.at(-1),/2장 = 2박스/);
    assert.match(await page.locator('#status').textContent(),/QA 통신 오류/);assert(await page.locator('#complete-production-btn').isEnabled());
    fail=false;await page.locator('#complete-production-btn').click();await page.waitForFunction(()=>!state.loading);
    assert.match(await page.locator('#status').textContent(),/2박스 · 12.35 kg/);
    assert(await page.locator('#complete-production-btn').isDisabled());assert(await page.locator('#print-btn').isDisabled());
    assert.equal(await page.locator('#history-body button[data-act="void"]:enabled').count(),0);
    assert.match(await page.locator('#completion-status').textContent(),/2026\/09\/10 #1/);
    await page.evaluate(()=>completeProduction());assert.equal(calls.length,2);
    await page.screenshot({path:path.join(artifacts,'label-completed.png'),fullPage:true});
    await page.locator('#reprint-open').click();await page.locator('#history-body button[data-act="reprint"]:enabled').first().click();await page.waitForFunction(()=>!state.loading&&__printedLabels.length===1);await page.locator('[data-close="history-dialog"]').click();
    assert.equal(context.pages().length,1,'Completed-label reprint must not open a popup');
    assert.equal(await page.locator('#metric-output').textContent(),'12.35 kg');
    await page.reload();await page.locator('#app-password').fill('0927');await page.locator('#connect-btn').click();await page.waitForFunction(()=>!state.loading);assert(await page.locator('#complete-production-btn').isDisabled());assert.deepEqual(errors,[]);
    console.log('PASS: completion UI, failure/retry, void exclusion, duplicate guard, completed lock, reprint, browser restart');
    deleted=true;await page.locator('#reload-btn').click();await page.waitForFunction(()=>!state.loading);
    assert(await page.locator('#outer-weight-btn').isEnabled());assert(await page.locator('#complete-production-btn').isEnabled());
    assert(await page.locator('#print-btn').isDisabled(),'Reopened work still needs a valid label weight');
    assert(await page.locator('#print-weight').isEnabled());assert.equal(await page.locator('#history-body button[data-act="void"]:enabled').count(),2);
    assert.match(await page.locator('#completion-status').textContent(),/전송 전 상태/);assert.match(await page.locator('#complete-production-btn').textContent(),/재전송/);
    assert.equal(await page.evaluate(()=>state.logs.length),3,'Reopening must preserve print history');
    await page.locator('#reprint-open').click();await page.locator('#history-body button[data-act="void"][data-id="a"]').click();await page.waitForFunction(()=>!state.loading);await page.locator('[data-close="history-dialog"]').click();
    assert.equal(await page.locator('#metric-output').textContent(),'7.35 kg');
    await setOuter(page,9);
    await page.locator('#print-btn').click();await page.waitForFunction(()=>!state.loading&&__printedLabels.length===1);
    assert.equal(context.pages().length,1,'Corrected output must not open a popup');
    assert.equal(await page.locator('#metric-output').textContent(),'16.35 kg');assert.equal(await page.evaluate(()=>state.logs.length),4);
    await page.screenshot({path:path.join(artifacts,'label-reopened.png'),fullPage:true});
    fail=true;await page.locator('#complete-production-btn').click();await page.waitForFunction(()=>!state.loading);
    assert.match(await page.locator('#status').textContent(),/QA 재전송 오류/);assert(await page.locator('#print-btn').isEnabled());
    fail=false;await page.locator('#complete-production-btn').click();await page.waitForFunction(()=>!state.loading);
    assert.equal(resubmits.length,2);assert.equal(calls.length,2,'Resubmission must use its own generation-aware endpoint');
    assert(await page.locator('#print-btn').isDisabled());assert(await page.locator('#complete-production-btn').isDisabled());assert.equal(await page.locator('#history-body button[data-act="void"]:enabled').count(),0);
    await page.evaluate(()=>completeProduction());assert.equal(resubmits.length,2);
    await page.reload();await page.locator('#app-password').fill('0927');await page.locator('#connect-btn').click();await page.waitForFunction(()=>!state.loading);
    assert(await page.locator('#complete-production-btn').isDisabled());assert.equal(await page.evaluate(()=>state.completions[0].productionId),'prod_label_replacement');assert.deepEqual(errors,[]);
    console.log('PASS: deleted journal reopen, history preservation, void/new output, corrected totals, generation-aware retry, relock and restart');

    const erp=await browser.newPage({viewport:{width:1550,height:1200}});await erp.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<main></main>'}));await erp.goto(url+'/fixture');
    await erp.evaluate(html=>{const t=document.createElement('template');t.innerHTML=html;document.body.append(t.content.querySelector('#p-production'));document.getElementById('p-production').classList.add('active');},index);
    await erp.addStyleTag({content:fs.readFileSync(path.join(repo,'styles/main.css'),'utf8')});
    await erp.addScriptTag({content:`
      const SUPABASE_ENABLED_KEY='qa-enabled',STOCK_LOCATION_DEFAULT='가공장',EXCEL_TRANSACTIONS=[],today='2026-09-10';
      localStorage.setItem(SUPABASE_ENABLED_KEY,'1');let userProdEntries=[${JSON.stringify(entry)}],userTransactions=[],transactions=[];
      window.messages=[];window.requests=[];window.modalIds=[];window.failSave=false;
      window.confirm=()=>true;window.alert=s=>messages.push(s);const toast=s=>messages.push(s);
      const showPage=()=>initProdForm(),autoSetJobNo=()=>{},getProdEntryNote=e=>e.note,getProdJobType=e=>e.job_type;
      const getProdInputStockLabel=e=>e.product,normalizeSamsungMeta=()=>null,samsungMetaOptionKey=()=>'';
      const refreshProdInputSamsungOptions=()=>{},refreshProdOutSamsungProducts=()=>{};
      const samsungVendorOptionsHtml=()=>'<option value="">선택 안 함</option>';
      ${source('normalizeOriginName')}
      ${source('clearProdInputStockSelection')}
      ${block('function getCommonProdInputOrigin()', 'function openProdOutputProductPicker(')}
      const getProdInputSamsungMeta=()=>null,normalizeStockLocation=v=>v||'가공장',parseAppNumber=v=>Number(v)||0;
      const getProdOutSamsungMeta=()=>null,getPrice=()=>0,nationalPartNameForCode=()=>'',normalizeLabelProductTaxType=v=>v||'면세';
      const labelProducts=[{id:'qa-product',name:'냉장돈등심'},{id:'qa-other',name:'수정 생산품',packunit:'EA',origin:'미국산'}];
      const samePriceText=(a,b)=>String(a||'')===String(b||''),samsungTxnFields=()=>({samsung:null});
      const makeProductionTxnId=(id,kind,n)=>'tx_'+id+'_'+kind+'_'+n,makeAppId=()=> 'normal-new';
      const personalServerWriteToken=()=> 'fixture-token',normalizeRowsForUpsert=v=>v;
      const assertPersonalServerResult=r=>{if(!r.ok)throw Error('permission denied');};
      let localCoreRevision=0;const markLocalCoreChanged=()=>localCoreRevision++,normalizeLocalTransactionIds=()=>{},recordProductionChange=()=>{},safeLocalStorageSet=()=>{},gsShowSync=()=>{};
      const getSupabasePassword=()=> 'fixture-token';window.remoteProduction=null;
      const refreshProtectedCoreAfterFailure=async()=>{},syncSubMaterialUsageProductionMetadata=()=>{},renderProduction=()=>{};
      const openSubMaterialUsageModal=id=>modalIds.push(id);
      const sbRpc=async(fn,body)=>{
        if(fn==='dbmt_erp_get_label_productions') return remoteProduction;
        requests.push({fn,body});if(failSave)throw Error('QA 저장 실패');
        const entry=JSON.parse(JSON.stringify(body.p_entry));
        return {ok:true,entry,transactionRows:body.p_transaction_rows};
      };
      ${['htmlEscape','parseOptionalBoxCount','productionStockNote','productionLegacySamsung','productionRowSamsungSnapshot','productionLegacySamsungTxnFields','productionOutputStockIdentity','productionLabelLotCorrections','confirmProductionLabelLotCorrections','validateProductionStockRowChanges','validateProductionStockInputs','selectProdInputStock','setProdInputStockIdentityReadOnly'].map(source).join('\n')}
      ${block('let prodInputRowCount = 0;','function getStockOptions(){')}
      ${block('function addProdInputRow(){','function selectProdInputStock(')}
      ${block('function addProdOutputRow(','function labelProductPackUnitText(')}
      ${block('function labelProductPackUnitText(','async function saveProdEntry(){')}
      ${block('async function supabaseSaveProductionRows(','async function supabaseLoadSubMaterialUsages(')}
      ${block('async function saveProdEntry(){','async function deleteProdEntry(')}
      ${block('let _editProdId=null;','// ─── 생산일보 ─')}
      openEditProdEntry('prod_label_qa');
    `});
    assert(await erp.locator('#prod-label-notice').isVisible());
    assert.match(await erp.locator('#prod-label-notice').textContent(),/라벨 분할된 생산품의 품목·중량·박스수는 직접 변경할 수 없습니다/);
    assert.match(await erp.locator('#prod-label-notice').textContent(),/이미 인쇄된 라벨과 재출력 내용은 유지/);
    const snapshot=structuredClone(entry);
    Object.assign(snapshot.outputs[0],{stockRowId:'qa-snapshot-a',origin:'미국산/국내산',grade:'CH',packunit:'5KG',brand:'출력 당시 브랜드',factoryNo:'QA-01',productCode:'QA-ORIGINAL',stockLocation:'가공장'});
    snapshot.outputs.push({...snapshot.outputs[0],stockRowId:'qa-snapshot-b',origin:'국내산',qty:5,boxCount:1,note:'분할 생산품'});
    await erp.evaluate(record=>{userProdEntries=[record];openEditProdEntry(record.id);},snapshot);
    await erp.evaluate(()=>{
      selectProdInputStock(1,'수정 원료','RAW-A','미국산','',100,'입고',5000);
      addProdInputRow();
      selectProdInputStock(2,'추가 원료','RAW-B','국내산','',10,'입고',6000);
    });
    const origins=()=>erp.locator('[id^="prod-out-origin-"]').evaluateAll(fields=>fields.map(el=>el.value));
    assert.deepEqual(await origins(),['미국산/국내산','국내산'],'Adding a different origin must preserve each printed output');
    await erp.evaluate(()=>{addProdOutputRow();clearProdInputStockSelection(2);});
    assert.deepEqual(await origins(),['미국산/국내산','국내산','미국산'],'Only a new output follows the common input origin');
    await erp.evaluate(()=>selectProdInputStock(2,'추가 원료','RAW-B','국내산','',10,'입고',6000));
    assert.deepEqual(await origins(),['미국산/국내산','국내산','']);
    await erp.locator('#prod-in-qty-1').fill('90');
    await erp.locator('#prod-out-origin-1').fill(''); // Exercise the save fallback independently of the UI.
    await erp.evaluate(()=>saveProdEntry());await erp.waitForFunction(()=>modalIds.length===1);
    const inputCorrection=await erp.evaluate(()=>requests.at(-1).body);
    assert.equal(inputCorrection.p_entry.inputs[0].qty,90);
    assert.deepEqual(inputCorrection.p_entry.inputs.map(row=>row.origin),['미국산','국내산']);
    for(let i=0;i<2;i++){
      const output=inputCorrection.p_entry.outputs[i],original=snapshot.outputs[i];
      for(const key of ['stockRowId','origin','grade','packunit','brand','factoryNo','productCode','stockLocation','qty','boxCount'])assert.equal(output[key],original[key],key+' must retain the printed snapshot while inputs change');
      const receipt=inputCorrection.p_transaction_rows.find(row=>row.type==='생산입고'&&row.stockRowId===original.stockRowId);
      assert.equal(receipt.origin,original.origin);
    }
    await erp.evaluate(()=>openEditProdEntry('prod_label_qa'));
    assert.deepEqual(await origins(),['미국산/국내산','국내산']);
    await erp.evaluate(record=>{
      record.outputs[1].origin='';
      userProdEntries=[record];userTransactions=[];transactions=[];openEditProdEntry(record.id);
      selectProdInputStock(1,'교체 원료','RAW-D','호주산','',100,'입고',5000);
    },snapshot);
    assert.deepEqual(await origins(),['미국산/국내산',''],'Replacing the only input must also preserve a blank label origin');
    await erp.evaluate(()=>saveProdEntry());
    assert.deepEqual(await erp.evaluate(()=>requests.at(-1).body.p_transaction_rows.filter(row=>row.type==='생산입고').map(row=>row.origin)),['미국산/국내산','']);
    await erp.evaluate(record=>{delete record._labelCompletion;userProdEntries=[record];openEditProdEntry(record.id);
      selectProdInputStock(1,'일반 원료','RAW-C','호주산','',100,'입고',5000);
    },snapshot);
    assert.deepEqual(await origins(),['호주산','호주산'],'Ordinary production keeps automatic origin selection');
    console.log('PASS: printed origins retained per stock row in editor, journal and receipts, normal automatic origin selection');
    await erp.evaluate(record=>{userProdEntries=[record];userTransactions=[];transactions=[];requests=[];modalIds=[];openEditProdEntry(record.id);},entry);
    assert.equal(await erp.locator('#prod-out-box-count-1').inputValue(),'2','Automatically counted outer boxes load into the ordinary production editor');
    for(const id of ['prod-date','prod-job-no','prod-note','prod-job-type','prod-in-product-1','prod-in-qty-1','prod-in-price-1','prod-out-product-1','prod-out-qty-1','prod-out-price-1','prod-output-add-btn']) assert(await erp.locator('#'+id).isEnabled(),id);
    assert.equal(await erp.locator('#prod-input-rows button:disabled,#prod-output-rows button:disabled').count(),0);
    await erp.locator('#prod-date').fill('2026-09-09');await erp.locator('#prod-job-no').fill('7');await erp.locator('#prod-note').fill('수정 테스트');await erp.locator('#prod-job-type').selectOption('묶음');
    await erp.evaluate(()=>selectProdInputStock(1,'수정 원료','NEW-RAW','국내산','',90,'입고',4000));
    await erp.evaluate(()=>selectProdOutProduct(1,1));await erp.locator('#prod-out-lot-1').fill('NEW-OUT');await erp.locator('#prod-out-qty-1').fill('10.72');await erp.locator('#prod-out-price-1').fill('6285');await erp.locator('#prod-out-origin-1').fill('미국산');
    await erp.locator('#prod-in-box-count-1').fill('9');await erp.locator('#prod-out-box-count-1').fill('2');
    await erp.locator('button[onclick="addProdInputRow()"]').click();assert(await erp.locator('#prod-in-qty-2').isEnabled());
    await erp.evaluate(()=>selectProdInputStock(2,'추가 돈등심','ADD-LOT','국내산','',10,'입고',6000));
    await erp.locator('#prod-output-add-btn').click();await erp.evaluate(()=>selectProdOutProduct(2,0));await erp.locator('#prod-out-qty-2').fill('3');await erp.locator('#prod-out-price-2').fill('2000');
    await erp.screenshot({path:path.join(artifacts,'erp-full-edit.png'),fullPage:true});
    await erp.evaluate(()=>failSave=true);await erp.locator('button[onclick="saveProdEntry()"]').click();assert.equal(Number(await erp.locator('#prod-in-qty-2').inputValue()),10);assert(await erp.locator('#prod-out-qty-1').isEnabled());
    await erp.evaluate(()=>failSave=false);await erp.locator('button[onclick="saveProdEntry()"]').click();
    await erp.waitForFunction(()=>modalIds.length===1);
    const saved=await erp.evaluate(()=>({entry:userProdEntries[0],requests,modalIds,transactions:userTransactions}));
    assert.equal(saved.entry.inputs[0].product,'수정 원료');assert.equal(saved.entry.inputs[0].qty,90);assert.equal(saved.entry.inputs[1].qty,10);
    assert.equal(saved.entry.inputs[0].boxCount,9);assert.equal(saved.entry.inputs[1].boxCount,null);
    assert.equal(saved.entry.outputs[0].product,'수정 생산품');assert.equal(saved.entry.outputs[0].lot,'NEW-OUT');assert.equal(saved.entry.outputs[0].qty,10.72);assert.equal(saved.entry.outputs[0].price,6285);assert.equal(saved.entry.outputs[0].amount,67375,'10.72kg × 6,285원 is rounded to the nearest won, not rounded upward');
    assert.equal(saved.entry.outputs[0].boxCount,2);assert.equal(saved.entry.outputs[1].boxCount,null);
    assert.equal(saved.entry.date,'2026/09/09');assert.equal(saved.entry.job_no,'7');assert.equal(saved.entry.note,'수정 테스트');assert.equal(saved.entry.job_type,'묶음');assert.deepEqual(saved.entry._labelCompletion,entry._labelCompletion);assert.deepEqual(saved.modalIds,[entry.id]);
    assert.equal(saved.requests[1].body.p_transaction_rows.length,4);assert.equal(saved.transactions.length,4);assert(saved.transactions.every(row=>row.date==='2026-09-09'&&row.note.includes('수정 테스트')));
    assert.equal(saved.transactions.find(row=>row._isProdUse&&row.product==='수정 원료').boxCount,9);
    assert.equal(saved.transactions.find(row=>row._isProdOut&&row.product==='수정 생산품').boxCount,2);
    assert.equal(saved.transactions.find(row=>row._isProdOut&&row.product==='수정 생산품').proddate,'2026-09-10','Preserve historical manufactured date');
    assert(await erp.locator('#prod-date').isEnabled());assert(await erp.locator('#prod-output-add-btn').isEnabled());assert(await erp.locator('#prod-label-notice').isHidden());
    assert.equal(await erp.evaluate(()=>_editProdId),null);
    await erp.evaluate(()=>openEditProdEntry('prod_label_qa'));assert.equal(await erp.locator('#prod-in-qty-2').inputValue(),'10');assert(await erp.locator('#prod-in-qty-2').isEnabled());
    assert.equal(await erp.locator('#prod-out-qty-1').inputValue(),'10.72');
    await erp.locator('#prod-in-1 button.btn-danger').click();await erp.locator('#prod-out-1 button.btn-danger').click();
    await erp.locator('#prod-out-price-2').fill('');await erp.locator('button[onclick="saveProdEntry()"]').click();await erp.waitForFunction(()=>modalIds.length===2);
    assert.equal(await erp.evaluate(()=>userProdEntries[0].inputs.length),1);assert.equal(await erp.evaluate(()=>userProdEntries[0].outputs.length),1);assert.equal(await erp.evaluate(()=>userProdEntries[0].outputs[0].price),20000,'Use the ordinary automatic price calculation');
    await erp.evaluate(()=>{labelProducts[0].isActive=false;openEditProdEntry('prod_label_qa');});
    assert.equal(await erp.locator('#prod-out-product-id-1').inputValue(),'qa-product','Inactive historical output stays selected');
    await erp.locator('#prod-note').fill('사용안함 품목의 과거 기록 수정');
    await erp.evaluate(()=>saveProdEntry());await erp.waitForFunction(()=>modalIds.length===3);
    assert.equal(await erp.evaluate(()=>userProdEntries[0].outputs[0].productId),'qa-product');
    assert.equal(await erp.evaluate(()=>userProdEntries[0].note),'사용안함 품목의 과거 기록 수정');
    await erp.evaluate(async()=>{
      const normal={id:'normal',inputs:[],outputs:[]};userProdEntries.push(normal);userTransactions.push({id:'normal-tx',_prodId:'normal'});
      remoteProduction={ok:true,productionIds:['prod_label_qa','prod_label_remote'],entries:[{...userProdEntries[0],id:'prod_label_remote'}],transactions:[{id:'remote-tx',_prodId:'prod_label_remote',weight:12.35}]};
      await refreshLabelProductions();
    });
    assert.deepEqual(await erp.evaluate(()=>userProdEntries.map(e=>e.id)),['normal','prod_label_remote']);
    assert.deepEqual(await erp.evaluate(()=>userTransactions.map(e=>e.id)),['normal-tx','remote-tx']);
    await erp.evaluate(async()=>{productionWritePending=1;remoteProduction={ok:true,productionIds:['normal'],entries:[],transactions:[]};await refreshLabelProductions();productionWritePending=0;});
    assert.equal(await erp.evaluate(()=>userProdEntries.length),2,'Refresh must not race a pending production save');
    console.log('PASS: ERP full editing, original input/output changes, dates/types/LOTs/prices, row add/remove, manual/auto prices, failure retention, re-edit, provenance and manufactured date retention, refresh guards');
    console.log('Artifacts: '+artifacts);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;server.close();});
