/* Pass a deployed SHA as argv[2] to verify Pages assets. All RPCs use fictional data. */
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),vm=require('node:vm');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
async function assets(published){
  const base='https://dongbumt.github.io/dongbu-inventory/';
  const local=file=>fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');
  async function get(file){
    const response=await fetch(new URL(file,base),{signal:AbortSignal.timeout(30000)});
    assert.ok(response.ok,`${file} HTTP ${response.status}`);
    return (await response.text()).replace(/\r\n/g,'\n');
  }
  const index=local('index.html');
  const html=published?await get('?qa='+encodeURIComponent(published)):index;
  assert.ok(/DBMTLabelStockSplit\.buttonHtml\(e,\s*out\)/.test(html),'Each saved label-produced output needs its own split button');
  return Promise.all(['label-stock-split.js','styles/label-stock-split.css','styles/main.css'].map(async file=>{
    const ref=index.split('"').find(text=>text.startsWith(file+'?v='));
    assert.ok(ref && html.includes('"'+ref+'"'),'Missing or stale asset reference: '+file);
    const text=published?await get(ref):local(file);
    assert.ok(text===local(file),'Unexpected deployed asset: '+file);
    return text;
  }));
}
const fixture={ok:true,productionId:'fixture-production',stockRowId:'fixture-stock',version:'version1',canSplit:true,reason:'',
  product:'가상 목전지(작업)',row:{product:'가상 목전지(작업)',stockRowId:'fixture-stock',origin:'미국산',lot:'QA-LOT',qty:100,boxCount:5,price:5000,amount:500000},
  labels:Array.from({length:5},(_,i)=>({id:'label'+i,code:'DB2610171200-ABC12'+i,weight:20,pdaState:i===1?'in_stock':null,selectable:true,lockReason:'',printedAt:'2026-10-17T03:0'+(i<2?'0':'1')+':00Z',batchId:i<2?'batchA':'batchB'})),totalWeight:100,boxCount:5};
fixture.labels.forEach((row,i)=>{row.useSpec=i<2?'제육':'갈비';});
const entry={id:'fixture-production',date:'2026/10/17',job_no:'1',note:'원본 메모',_labelCompletion:{workOrderId:'fixture-work-order'},
  inputs:[{product:'가상 목전지 원료',qty:100,price:5000}],outputs:[fixture.row]};
const setup=`
var fixtureData=${JSON.stringify(fixture)},serverEntry=${JSON.stringify(entry)},serverRows=[],userProdEntries=[${JSON.stringify(entry)}],userTransactions=[{id:'original-posting',_prodId:'fixture-production',weight:100,stockRowId:'fixture-stock'},{id:'pda-shipment',weight:20,type:'출고',stockRowId:'fixture-stock',price:8000,amount:160000}];
var EXCEL_TRANSACTIONS=[{id:'legacy-untouched',weight:1}],transactions=[...EXCEL_TRANSACTIONS,...userTransactions];
var productionWritePending=0,_editProdId=null,localCoreRevision=0,rendered=0,renderedTransactions=0,renderedStock=0,messages=[],writes=[];
var sessionToken='fixture-token',permission=true,loadPlan=[],savePlan=[],reloadPlan=[],pending=[],rpcCalls=[],requestResults={};
var DBMTAuth={isPersonal:()=>Boolean(sessionToken),can:()=>permission,getSessionToken:()=>sessionToken};
function markLocalCoreChanged(){localCoreRevision++}
function safeLocalStorageSet(key,value){writes.push({key,value});return true}
function renderProduction(){rendered++}
function renderTransactions(){renderedTransactions++}
function renderStock(){renderedStock++}
function toast(message){messages.push(message)}
function splitResult(body){
  if(requestResults[body.p_request_id])return {...structuredClone(requestResults[body.p_request_id]),alreadySaved:true};
  const selected=fixtureData.labels.filter(row=>body.p_label_ids.includes(row.id)),rest=fixtureData.labels.filter(row=>!body.p_label_ids.includes(row.id));
  const first={...fixtureData.row,qty:selected.reduce((n,r)=>n+r.weight,0),boxCount:selected.length,stockRowId:'new-stock'};
  first.amount=first.qty*first.price;
  const remaining={...fixtureData.row,qty:rest.reduce((n,r)=>n+r.weight,0),boxCount:rest.length};remaining.amount=remaining.qty*remaining.price;
  serverEntry={...serverEntry,outputs:[remaining,first]};
  serverRows=serverEntry.outputs.map((row,i)=>({...row,id:'posting-'+i,type:'생산입고',weight:row.qty,_prodId:serverEntry.id}));
  const linkedTransactions=[...userTransactions.filter(row=>row.id==='pda-shipment'),...(fixtureData.linked||[])];
  const result={ok:true,productionId:serverEntry.id,remainingStockRowId:remaining.stockRowId,splitStockRowId:first.stockRowId,entry:serverEntry,transactionRows:serverRows,linkedTransactions};
  requestResults[body.p_request_id]=structuredClone(result);return structuredClone(result);
}
async function sbRpc(name,body){
  rpcCalls.push({name,body:structuredClone(body)});
  const plans=name==='dbmt_erp_get_label_split'?loadPlan:name==='dbmt_erp_split_label_stock'?savePlan:reloadPlan;
  const plan=plans.shift();
  if(plan?.defer)return new Promise((resolve,reject)=>pending.push({name,body,resolve,reject}));
  if(plan?.error){if(plan.afterCommit)splitResult(body);const error=new Error(plan.error);if(plan.code)error.code=plan.code;if(plan.status)error.status=plan.status;throw error;}
  if(plan?.result)return structuredClone(plan.result);
  if(name==='dbmt_erp_get_label_split')return structuredClone({...fixtureData,productionId:body.p_production_id,stockRowId:body.p_stock_row_id});
  if(name==='dbmt_erp_split_label_stock')return splitResult(body);
  if(name==='dbmt_erp_get_label_productions')return {ok:true,productionIds:[serverEntry.id],entries:[structuredClone(serverEntry)],transactions:structuredClone(serverRows)};
  throw Error('Unexpected RPC '+name);
}
`;
(async()=>{
  const [source,splitCss,mainCss]=await assets(process.argv[2]);
  new vm.Script(source);
  const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html lang="ko"><meta charset="utf-8"><body><main><h1>생산일보</h1><div id="saved-production"></div></main><section id="p-stock" class="active"></section></body></html>')});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  const artifacts=path.join(root,'outputs','playwright','label-stock-split-qa');fs.mkdirSync(artifacts,{recursive:true});
  const errors=[];
  try{
    const page=await browser.newPage({viewport:{width:1453,height:981}});page.on('pageerror',error=>errors.push(error.message));
    await page.route('https://**/*',route=>route.abort());
    async function reset(){
      await page.goto(origin);
      await page.addStyleTag({content:mainCss});
      await page.addStyleTag({content:splitCss});
      await page.addScriptTag({content:setup});await page.addScriptTag({content:source});
      await page.evaluate(()=>document.getElementById('saved-production').innerHTML=DBMTLabelStockSplit.buttonHtml(userProdEntries[0],userProdEntries[0].outputs[0]));
    }
    const label=i=>page.locator('input[data-label-id="label'+i+'"]');
    const purpose=spec=>page.locator('#label-split-purposes button[data-use-spec="'+spec+'"]');
    const purposeText=async spec=>(await purpose(spec).textContent()).replace(/\s+/g,' ').trim();
    async function open(count=5){await page.locator('.label-split-open').click();await page.waitForFunction(n=>document.querySelectorAll('#label-split-labels input').length===n,count)}
    const splitCalls=()=>page.evaluate(()=>rpcCalls.filter(call=>call.name==='dbmt_erp_split_label_stock'));

    await reset();await open();
    assert.deepEqual(await page.locator('.label-split-table th').allTextContents(),['선택','바코드','용도','출력일시','상태','중량']);
    assert.deepEqual(await page.locator('td.label-split-use-spec').allTextContents(),['제육','제육','갈비','갈비','갈비']);
    assert.deepEqual(await page.locator('#label-split-batches strong').allTextContents(),['제육','갈비']);
    assert.deepEqual(await page.locator('.label-split-pda-state').allTextContents(),['미사용','재고','미사용','미사용','미사용']);
    assert.equal(await page.locator('#label-split-save').isDisabled(),true);
    assert.equal(await page.locator('#label-split-remaining-weight').innerText(),'100.00 KG');
    assert.equal(await page.locator('#label-split-remaining-boxes').innerText(),'5 박스');
    await label(0).check();await label(1).check();
    assert.equal(await page.locator('#label-split-selected-weight').innerText(),'40.00 KG');
    assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'2 박스');
    assert.equal(await page.locator('#label-split-remaining-weight').innerText(),'60.00 KG');
    assert.equal(await page.locator('#label-split-remaining-boxes').innerText(),'3 박스');
    assert.equal(await page.locator('#label-split-save').isDisabled(),false);
    await page.screenshot({path:path.join(artifacts,'desktop.png'),fullPage:true});
    await page.locator('button[data-batch-id="batchA"]').click();assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'0 박스');
    await page.locator('button[data-batch-id="batchA"]').click();assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'2 박스');
    await page.locator('#label-split-select-all').check();assert.equal(await page.locator('#label-split-save').isDisabled(),true);
    assert.match(await page.locator('#label-split-hint').innerText(),/전체 라벨/);
    await page.locator('#label-split-select-all').uncheck();await page.locator('button[data-batch-id="batchA"]').click();
    await page.locator('#label-split-save').click();await page.waitForFunction(()=>!document.getElementById('label-split-dialog').open);
    const saved=await page.evaluate(()=>({entry:userProdEntries[0],transactions,productionWritePending,rendered,renderedTransactions,renderedStock,writes}));
    assert.deepEqual(saved.entry.outputs.map(row=>[row.qty,row.boxCount]),[[60,3],[40,2]]);
    assert.equal(saved.entry.inputs[0].qty,100);assert.equal(saved.transactions.filter(row=>row._prodId==='fixture-production').length,2);
    assert.ok(saved.transactions.some(row=>row.id==='legacy-untouched'));assert.ok(!saved.transactions.some(row=>row.id==='original-posting'));
    assert.equal(saved.transactions.find(row=>row.id==='pda-shipment').stockRowId,'fixture-stock');
    assert.equal(saved.transactions.filter(row=>row.id==='pda-shipment').length,1,'Preserve existing shipments without duplication');
    assert.equal(saved.transactions.find(row=>row.id==='pda-shipment').amount,160000);
    assert.equal(saved.productionWritePending,0);assert.ok(saved.rendered&&saved.renderedTransactions&&saved.renderedStock);
    assert.equal((await splitCalls()).length,1);

    // Select across print batches, including a mixed batch and five shipped boxes.
    await reset();await page.evaluate(()=>{
      fixtureData.labels=Array.from({length:90},(_,i)=>{
        const shipped=i<15 && i%3===2, batch=Math.floor(i/6);
        return {id:'label'+i,code:'DB2612311312-QA'+String(i).padStart(3,'0'),useSpec:i<15?'갈비':'제육',
          weight:shipped?10:i<15?9.5:i===89?7.36:10,selectable:!shipped,pdaState:shipped?'shipped':null,lockReason:shipped?'출고':'',
          batchId:'batch'+batch,printedAt:'2026-12-31T04:'+(12+batch)+':00Z'};
      });
      Object.assign(fixtureData,{totalWeight:892.36,boxCount:90});
      Object.assign(fixtureData.row,{qty:892.36,boxCount:90,amount:4461800});
    });
    await open(90);
    const ribs=purpose('갈비'),expectedIds=[0,1,3,4,6,7,9,10,12,13].map(i=>'label'+i);
    assert.equal(await purposeText('갈비'),'갈비 10박스 95KG');
    assert.equal(await purposeText('제육'),'제육 75박스 747.36KG');
    await ribs.click();
    assert.equal(await ribs.getAttribute('aria-pressed'),'true');
    assert.deepEqual(await page.locator('#label-split-labels input:checked').evaluateAll(nodes=>nodes.map(n=>n.dataset.labelId)),expectedIds);
    assert.equal(await page.locator('#label-split-labels input:disabled').count(),5);
    assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'10 박스');
    assert.equal(await page.locator('#label-split-selected-weight').innerText(),'95.00 KG');
    assert.equal(await page.locator('#label-split-remaining-weight').innerText(),'797.36 KG');
    await page.screenshot({path:path.join(artifacts,'purpose.png'),fullPage:true,animations:'disabled'});
    await label(15).check();await ribs.click();
    assert.equal(await ribs.getAttribute('aria-pressed'),'false');
    assert.ok(await label(15).isChecked());
    assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'1 박스');
    await label(15).uncheck();await label(1).check();
    assert.equal(await ribs.getAttribute('aria-pressed'),'mixed');
    await ribs.click();
    assert.equal((await splitCalls()).length,0);
    await page.locator('#label-split-save').click();await page.waitForFunction(()=>!document.getElementById('label-split-dialog').open);
    assert.deepEqual((await splitCalls()).map(call=>call.body.p_label_ids),[expectedIds.sort()]);

    // A mixed 19-box report: two shipped and two weight-split originals stay on the source.
    await reset();
    const original=await page.evaluate(()=>{
      const weights=[...Array(10).fill(3),...Array(6).fill(6),2.22,20,20];
      fixtureData.labels=weights.map((weight,i)=>{
        const pdaState=i===11||i===14?'shipped':i>=17?'split':null;
        const batchId=i<10?'A':i<16?'B':i===16?'C':'D';
        return {id:'label'+i,code:'QA-BOX-'+i,weight,pdaState,selectable:!pdaState,useSpec:i<10?undefined:i===10?' ':i===16?'':'갈비',
          lockReason:pdaState==='split'?'분할완료':pdaState?'출고':'',batchId,printedAt:'2026-12-29T00:'+({A:'01',B:'08',C:'13',D:'14'})[batchId]+':00Z'};
      });
      Object.assign(fixtureData,{totalWeight:108.22,boxCount:19});
      Object.assign(fixtureData.row,{qty:108.22,boxCount:19,amount:541100});
      serverEntry.outputs=[fixtureData.row];
      Object.assign(userTransactions[1],{weight:6,boxCount:1,amount:48000,_pdaLabelId:'label11'});
      fixtureData.linked=[
        {...userTransactions[1],id:'second-shipment',_pdaLabelId:'label14'},
        ...[17,18].map(i=>({id:'adjust-'+i,type:'재고조정',weight:0,boxCount:1,stockRowId:'fixture-stock',_labelWeightSplitId:'cut-'+i}))
      ];
      userTransactions.push(fixtureData.linked[1]); // one adjustment cached, one only known to the server
      return {labels:fixtureData.labels,shipment:userTransactions[1]};
    });
    await open(19);
    await purpose('').click();
    assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'12 박스');
    await purpose('').click();
    assert.equal(await page.locator('button[data-batch-id="A"] strong').count(),0);
    assert.match(await page.locator('button[data-batch-id="B"]').innerText(),/용도 혼합/);
    for(const i of [0,10,16])assert.equal(await page.locator('td.label-split-use-spec').nth(i).innerText(),'—');
    assert.match(await page.locator('#label-split-context').innerText(),/108.22 KG \/ 19 박스 · 선택 가능 56.22 KG \/ 15 박스/);
    for(const i of [11,14,17,18]){
      assert.ok(await label(i).isDisabled());
      const row=page.locator('tr[data-label-row="label'+i+'"]');
      assert.equal(await row.locator('.label-split-use-spec').innerText(),'갈비');
      assert.equal(await row.locator('.label-split-pda-state').innerText(),i<17?'출고':'분할완료');
      await row.locator('code').click();assert.equal(await label(i).isChecked(),false);
    }
    const batch=id=>page.locator('button[data-batch-id="'+id+'"]');
    assert.ok(await batch('D').isDisabled());
    assert.match(await batch('B').innerText(),/4\/6박스 가능/);
    await batch('B').click();
    assert.equal(await purpose('갈비').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('#label-split-selected-weight').innerText(),'24.00 KG');
    assert.ok(await page.locator('#label-split-select-all').evaluate(input=>input.indeterminate));
    await batch('B').click();
    assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'0 박스');
    await page.locator('#label-split-select-all').check();
    assert.equal(await page.locator('#label-split-labels input:checked:disabled').count(),0);
    assert.equal(await page.locator('#label-split-selected-weight').innerText(),'56.22 KG');
    assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'15 박스');
    assert.equal(await page.locator('#label-split-remaining-weight').innerText(),'52.00 KG');
    assert.equal(await page.locator('#label-split-remaining-boxes').innerText(),'4 박스');
    assert.equal(await page.locator('#label-split-save').isDisabled(),false);
    await page.screenshot({path:path.join(artifacts,'mixed.png'),fullPage:true});
    await page.locator('#label-split-save').click();
    await page.waitForFunction(()=>!document.getElementById('label-split-dialog').open);
    assert.deepEqual((await splitCalls())[0].body.p_label_ids,original.labels.filter(row=>row.selectable).map(row=>row.id).sort());
    assert.deepEqual(await page.evaluate(()=>userProdEntries[0].outputs.map(row=>[row.qty,row.boxCount])),[[52,4],[56.22,15]]);
    assert.deepEqual(await page.evaluate(()=>transactions.filter(row=>row.id==='pda-shipment')),[original.shipment]);
    assert.deepEqual(await page.evaluate(()=>userTransactions.filter(row=>row._labelWeightSplitId).map(row=>row.id).sort()),['adjust-17','adjust-18']);
    assert.deepEqual(await page.evaluate(()=>userTransactions.reduce(([kg,boxes],row)=>{
      const direction=row.type==='출고'?-1:1;
      return [kg+direction*row.weight,boxes+direction*row.boxCount];
    },[0,0])),[96.22,19]);

    // Refresh drops locked selections while retaining eligible ones, including in mixed batches.
    await reset();await open();await page.locator('#label-split-select-all').check();
    await page.evaluate(()=>{
      Object.assign(fixtureData.labels[0],{selectable:false,pdaState:'split',lockReason:'합치기완료'});
      Object.assign(fixtureData.labels[1],{selectable:false,pdaState:'in_stock',lockReason:'사용 이력'});
      Object.assign(fixtureData.labels[2],{selectable:false,pdaState:'work_input',lockReason:'작업 투입'});
      Object.assign(fixtureData.labels[3],{selectable:false,pdaState:'shipped',lockReason:'출고'});
      return DBMTLabelStockSplit.refresh();
    });
    assert.deepEqual(await page.locator('.label-split-pda-state').allTextContents(),['합치기완료','사용 이력','작업 투입','출고','미사용']);
    assert.ok(await page.locator('#label-split-select-all').isChecked());
    assert.ok(await batch('batchA').isDisabled());
    assert.ok(await purpose('제육').isDisabled());
    assert.equal(await purposeText('갈비'),'갈비 1박스 20KG');
    assert.equal(await purpose('갈비').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'1 박스');
    assert.ok(await page.locator('#label-split-save').isEnabled());
    await page.evaluate(()=>{Object.assign(fixtureData.labels[4],{selectable:false,pdaState:'split',lockReason:'분할완료'});return DBMTLabelStockSplit.refresh()});
    assert.ok(await purpose('갈비').isDisabled());
    assert.equal(await purposeText('갈비'),'갈비 0박스 0KG');
    assert.equal(await purpose('갈비').getAttribute('aria-pressed'),'false');
    assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'0 박스');
    assert.ok(await page.locator('#label-split-select-all').isDisabled());
    assert.ok(await page.locator('#label-split-save').isDisabled());
    assert.equal((await splitCalls()).length,0);

    // Before a server update only labels with no PDA package are known to be unused.
    await reset();await page.evaluate(()=>{
      fixtureData.labels.forEach(row=>{delete row.selectable;delete row.lockReason;delete row.useSpec});
      fixtureData.labels[2].pdaState='split';
      fixtureData.labels[3].pdaState='shipped';
      fixtureData.labels[4].pdaState='work_input';
    });
    await open();await page.locator('#label-split-select-all').check();
    assert.ok(await page.locator('#label-split-purposes').isHidden());
    assert.equal(await page.locator('#label-split-labels input:checked').count(),1);
    assert.ok(await label(0).isChecked());
    assert.equal(await page.locator('#label-split-labels input:disabled').count(),4);
    assert.equal(await page.locator('tr[data-label-row="label2"] .label-split-pda-state').innerText(),'분할완료');

    // Unknown result: freeze selection; reopen and retry the exact UUID/selection safely.
    await reset();await open();await page.locator('button[data-batch-id="batchA"]').click();
    await page.evaluate(()=>savePlan.push({error:'QA network disconnected',afterCommit:true}));
    await page.locator('#label-split-save').click();await page.waitForFunction(()=>document.getElementById('label-split-save').textContent.includes('다시 시도'));
    assert.equal(await label(0).isDisabled(),true);assert.equal(await page.locator('#label-split-refresh').isDisabled(),true);
    assert.ok(await purpose('갈비').isDisabled());
    await page.locator('#label-split-close').click();await page.locator('.label-split-open').click();
    assert.equal(await page.locator('#label-split-selected-weight').innerText(),'40.00 KG');
    assert.equal(await page.evaluate(()=>rpcCalls.filter(call=>call.name==='dbmt_erp_get_label_split').length),1,'Reopen preserves unresolved request instead of loading new selection');
    await page.locator('#label-split-save').click();await page.waitForFunction(()=>!document.getElementById('label-split-dialog').open);
    const retried=await splitCalls();assert.equal(retried.length,2);assert.deepEqual(retried[0].body,retried[1].body);
    assert.equal(await page.evaluate(()=>userProdEntries[0].outputs.length),2);

    // Unknown-result receipt after office cancellation removes the old generation.
    await reset();await open();await label(0).check();
    await page.evaluate(()=>savePlan.push({error:'QA response lost',afterCommit:true}));await page.locator('#label-split-save').click();
    await page.waitForFunction(()=>document.getElementById('label-split-save').textContent.includes('다시 시도'));
    await page.evaluate(()=>{savePlan.push({result:{ok:true,alreadySaved:true,cancelled:true,productionId:'fixture-production',entry:null,transactionRows:[]}});reloadPlan.push({result:{ok:true,productionIds:['fixture-production'],entries:[],transactions:[]}})});
    await page.locator('#label-split-save').click();await page.waitForFunction(()=>!document.getElementById('label-split-dialog').open);
    assert.equal(await page.evaluate(()=>userProdEntries.length),0);assert.equal(await page.evaluate(()=>userTransactions.length),1);
    assert.equal(await page.evaluate(()=>transactions.length),2,'Unrelated legacy and PDA transactions remain');
    assert.match(await page.evaluate(()=>messages.at(-1)),/취소/);assert.equal((await splitCalls()).length,2);

    // A malformed response cannot prove rejection: retain the request ID for safe replay.
    await reset();await open();await label(0).check();
    await page.evaluate(()=>savePlan.push({result:{unexpected:true}}));await page.locator('#label-split-save').click();
    await page.waitForFunction(()=>document.getElementById('label-split-save').textContent.includes('다시 시도'));
    assert.equal(await label(0).isDisabled(),true);await page.locator('#label-split-save').click();
    await page.waitForFunction(()=>!document.getElementById('label-split-dialog').open);
    const malformedRetry=await splitCalls();assert.equal(malformedRetry.length,2);assert.deepEqual(malformedRetry[0].body,malformedRetry[1].body);

    // A definitive stale error unlocks reload, preserves extant selected IDs and sends a new version/UUID.
    await reset();await open();await label(0).check();await label(1).check();
    await page.evaluate(()=>{savePlan.push({error:'생산일보 또는 라벨 정보가 변경되었습니다. 다시 조회해주세요.',code:'P0001',status:400});fixtureData.version='version2'});
    await page.locator('#label-split-save').click();await page.waitForFunction(()=>document.getElementById('label-split-message').textContent.includes('변경'));
    assert.equal(await page.locator('#label-split-save').isDisabled(),true);assert.equal(await page.locator('#label-split-refresh').isDisabled(),false);
    await page.locator('#label-split-refresh').click();await page.waitForFunction(()=>!document.getElementById('label-split-save').disabled);
    assert.equal(await page.locator('#label-split-selected-boxes').innerText(),'2 박스');
    await page.locator('#label-split-save').click();await page.waitForFunction(()=>!document.getElementById('label-split-dialog').open);
    const stale=await splitCalls();assert.equal(stale.length,2);assert.equal(stale[1].body.p_version,'version2');assert.notEqual(stale[0].body.p_request_id,stale[1].body.p_request_id);

    // Saved result with a failed refresh is never sent for splitting a second time.
    await reset();await open();await label(0).check();
    await page.evaluate(()=>reloadPlan.push({error:'QA refresh failure'}));await page.locator('#label-split-save').click();
    await page.waitForFunction(()=>document.getElementById('label-split-message').textContent.includes('분할은 저장됐습니다'));
    assert.equal(await page.locator('#label-split-save').isDisabled(),true);assert.equal(await page.evaluate(()=>userProdEntries[0].outputs.length),2);
    await page.locator('#label-split-refresh').click();await page.waitForFunction(()=>!document.getElementById('label-split-dialog').open);
    assert.equal((await splitCalls()).length,1);

    // Saving disables close and duplicate submission; local updates wait for the request result.
    await reset();await open();await label(0).check();await page.evaluate(()=>savePlan.push({defer:true}));
    await page.locator('#label-split-save').click();await page.waitForFunction(()=>pending.length===1);
    assert.equal(await page.locator('#label-split-close').isDisabled(),true);assert.equal(await page.locator('#label-split-save').isDisabled(),true);
    await page.evaluate(()=>{DBMTLabelStockSplit.close();DBMTLabelStockSplit.save()});assert.equal((await splitCalls()).length,1);
    await page.keyboard.press('Escape');assert.equal(await page.locator('#label-split-dialog').isVisible(),true);
    await page.evaluate(()=>{const job=pending.shift();job.resolve(splitResult(job.body))});await page.waitForFunction(()=>!document.getElementById('label-split-dialog').open);

    // A later open wins over delayed GET and closed/auth-lost dialogs never receive stale results.
    await reset();await page.evaluate(()=>{loadPlan.push({defer:true});DBMTLabelStockSplit.open('old-production','old-stock')});
    await page.waitForFunction(()=>pending.length===1);await page.evaluate(()=>DBMTLabelStockSplit.open('new-production','new-stock'));
    await page.waitForFunction(()=>document.querySelectorAll('#label-split-labels input').length===5);
    await page.evaluate(()=>pending.shift().resolve({...fixtureData,productionId:'old-production',stockRowId:'old-stock',product:'旧 stale product'}));
    assert.equal(await page.locator('#label-split-product').innerText(),fixture.product);
    await page.evaluate(()=>{DBMTLabelStockSplit.close();loadPlan.push({defer:true});DBMTLabelStockSplit.open('fixture-production','fixture-stock')});
    await page.waitForFunction(()=>pending.length===1);await page.evaluate(()=>{sessionToken='other-token';DBMTLabelStockSplit.applyPermissions();pending.shift().resolve(fixtureData)});
    assert.equal(await page.locator('#label-split-dialog').isVisible(),false);assert.equal(await page.evaluate(()=>userProdEntries[0].outputs.length),1);

    // Permission loss while SAVE is pending cannot update the new user's local records.
    await reset();await open();await label(0).check();await page.evaluate(()=>savePlan.push({defer:true}));await page.locator('#label-split-save').click();
    await page.waitForFunction(()=>pending.length===1);await page.evaluate(()=>{sessionToken='new-session';DBMTLabelStockSplit.applyPermissions();const job=pending.shift();job.resolve(splitResult(job.body))});
    await page.waitForFunction(()=>productionWritePending===0);
    assert.equal(await page.locator('#label-split-dialog').isVisible(),false);assert.equal(await page.evaluate(()=>userProdEntries[0].outputs.length),1);

    // Existing editors/writes and read-only roles cannot open an allocation dialog.
    await reset();await page.evaluate(()=>{_editProdId='editing';DBMTLabelStockSplit.open('fixture-production','fixture-stock')});
    assert.equal(await page.locator('#label-split-dialog').isVisible(),false);assert.match(await page.evaluate(()=>messages.at(-1)),/입력 중/);
    await page.evaluate(()=>{_editProdId=null;productionWritePending=1;DBMTLabelStockSplit.open('fixture-production','fixture-stock')});assert.equal(await page.locator('#label-split-dialog').isVisible(),false);
    await page.evaluate(()=>{productionWritePending=0;permission=false;DBMTLabelStockSplit.applyPermissions()});assert.equal(await page.locator('.label-split-open').isVisible(),false);
    assert.equal(await page.evaluate(()=>DBMTLabelStockSplit.buttonHtml(userProdEntries[0],userProdEntries[0].outputs[0])), '');
    await page.evaluate(()=>{permission=true;fixtureData.canSplit=false;fixtureData.reason='이미 출고된 생산품입니다.'});await page.evaluate(()=>DBMTLabelStockSplit.open('fixture-production','fixture-stock'));
    assert.equal(await page.locator('#label-split-save').isDisabled(),true);assert.equal(await label(0).isDisabled(),true);assert.match(await page.locator('#label-split-message').innerText(),/이미 출고/);

    // Saved text is escaped, and long label lists scroll within a responsive dialog with visible actions.
    await reset();await page.evaluate(()=>{
      fixtureData.product='<img src=x onerror=alert(1)>';
      fixtureData.labels=Array.from({length:80},(_,i)=>({...fixtureData.labels[0],id:'long'+i,code:'<script>bad'+i+'</script>',
        useSpec:i===1?'"><img src=x onerror=alert(1)>':i===2?'긴용도'.repeat(13):'제육',batchId:'batch'+i}));
    });
    await page.evaluate(()=>DBMTLabelStockSplit.open('fixture-production','fixture-stock'));
    assert.equal(await page.locator('#label-split-dialog img,#label-split-dialog script').count(),0);
    for(const [width,height] of [[1453,981],[1280,720],[1024,768],[768,600],[390,844]]){
      await page.setViewportSize({width,height});
      assert.ok(await page.locator('td.label-split-use-spec').first().isVisible());
      assert.equal(await page.locator('td.label-split-printed-at').first().isVisible(),width>600);
      for(const selector of ['.label-split-table-wrap','#label-split-batches','#label-split-purposes']){
        assert.ok(await page.locator(selector).evaluate(n=>n.scrollWidth<=n.clientWidth+1),selector+' overflows at '+width);
      }
      const layout=await page.locator('#label-split-dialog').evaluate(n=>({top:n.getBoundingClientRect().top,bottom:n.getBoundingClientRect().bottom,left:n.getBoundingClientRect().left,right:n.getBoundingClientRect().right,scroll:n.scrollWidth>n.clientWidth+1}));
      assert.ok(layout.top>=4&&layout.bottom<=height-4&&layout.left>=0&&layout.right<=width,JSON.stringify({width,height,layout}));assert.equal(layout.scroll,false);
      const button=await page.locator('#label-split-save').boundingBox();assert.ok(button.y>=0&&button.y+button.height<=height);
      if(width===390){
        for(const selector of ['#label-split-labels','.label-split-summary']){
          const visible=await page.locator(selector).evaluate(node=>{const box=node.getBoundingClientRect(),pane=document.querySelector('.label-split-workspace').getBoundingClientRect();return {top:box.top,bottom:box.bottom,paneTop:pane.top,paneBottom:pane.bottom}});
          assert.ok(visible.top>=visible.paneTop&&visible.top<visible.paneBottom,selector+' must be visible without scrolling the whole dialog: '+JSON.stringify(visible));
        }
      }
    }
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(artifacts,'mobile.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('PASS: '+(process.argv[2]?'Pages':'local')+' split dialog, locked labels, mixed batch/all selection, 56.22KG/15 + 52KG/4 totals, refresh/local stock postings, unknown UUID retry/reopen, cancelled receipt cleanup, stale reload, save/refresh failures, duplicate/close locks, load/auth races, editors/permissions and escaped responsive long lists');
    console.log('Artifacts: '+artifacts);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1});
