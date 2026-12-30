/* Original production editor with simulated read/write RPCs. No logins, printer jobs or live writes.
 * Pass the deployment SHA to compare the published index and scripts with this checkout.
 */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),sha=process.argv[2];
async function asset(file){
  const local=fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');
  if(!sha)return local;
  const response=await fetch('https://dongbumt.github.io/dongbu-inventory/'+file+'?qa='+encodeURIComponent(sha),
    {signal:AbortSignal.timeout(30000)});
  assert.ok(response.ok,file);
  const published=(await response.text()).replace(/\r\n/g,'\n');
  assert.ok(local===published,'Stale deployment: '+file);
  return published;
}
const old={product:'QA 전지',productId:'original',labelProductId:'original',productCode:'P100',
  origin:'미국산/국내산',packunit:'1KG',grade:'A',stockLocation:'가공장',proddate:'2026-12-30',
  lot:'QA-ORIGINAL',price:4026,note:'가상 고객',extraMetadata:'keep'};
const original={id:'qa-prod',date:'2026/12/30',job_no:'5',job_type:'생산',note:'QA',_isUser:true,
  _labelCompletion:{workOrderId:'qa-work'},_serverAudit:{savedAt:'2026-12-30T01:00:00Z'},
  inputs:[{product:'가상 원료',lot:'QA-INPUT',stockRowId:'input',origin:'국내산',stockLocation:'가공장',
    qty:22.79,price:4000,amount:91160,boxCount:2,extraMetadata:'keep'}],
  outputs:[{...old,stockRowId:'root',qty:20.44,boxCount:5,amount:82291},
    {...old,stockRowId:'child',qty:2,boxCount:2,amount:8052}]};

async function mount(page){
  const [html,stock,sheet,production]=await Promise.all(['index.html','stock-ledger.js','sheet-entry.js','sheet-production.js'].map(asset));
  const source=name=>{
    const match=html.match(new RegExp('(?:async )?function '+name+'\\([^]*?\\n\\}'));
    assert.ok(match,name);return match[0];
  };
  const section=(start,end)=>{
    const at=html.indexOf(start),stop=html.indexOf(end,at);
    assert(at>=0&&stop>at,start);return html.slice(at,stop);
  };
  await page.route('**/*',route=>route.request().url()==='http://qa.test/'
    ?route.fulfill({contentType:'text/html',body:'<!doctype html><main class="main"></main>'}):route.abort());
  await page.goto('http://qa.test/');
  await page.evaluate(markup=>{
    const template=document.createElement('template');template.innerHTML=markup;
    document.querySelector('main').append(template.content.querySelector('#p-production'));
    document.getElementById('p-production').classList.add('active');
  },html);
  for(const name of ['main','sheet-entry','sheet-production'])await page.addStyleTag({path:path.join(root,'styles',name+'.css')});
  await page.addScriptTag({content:await asset('stock-locations.js')});
  await page.addScriptTag({content:stock});
  await page.addScriptTag({content:`
    const seed=${JSON.stringify(original)},today='2026-12-30',STOCK_LOCATION_DEFAULT='가공장',
      SUPABASE_ENABLED_KEY='qa',EXCEL_TRANSACTIONS=[],workOrders=[];
    localStorage.setItem('qa','1');
    let userProdEntries=[],userTransactions=[],transactions=[],qa;
    const labelProducts=[{id:'original',name:'QA 전지',productCode:'P100',packunit:'1KG'},
      ...['P200','P201'].map(productCode=>({id:'new-'+productCode,name:'QA 전지(작업)',productCode,grade:'B',packunit:'3KG'}))];
    const toast=s=>qa.messages.push(s),normalizeRowsForUpsert=v=>v,getPriceFromLot=()=>4000,makeAppId=()=>'new',
      getPrice=()=>4000,normalizeLabelProductTaxType=v=>v||'면세',nationalPartNameForCode=()=>'',
      autoSetJobNo=()=>{},showPage=()=>initProdForm(),markLocalCoreChanged=()=>{},normalizeLocalTransactionIds=()=>{},
      safeLocalStorageSet=()=>{},recordProductionChange=()=>{},renderProduction=()=>{},syncSubMaterialUsageProductionMetadata=()=>{},
      openSubMaterialUsageModal=()=>{},gsShowSync=()=>{},getSupabasePassword=()=>'token',personalServerWriteToken=getSupabasePassword,
      getStockMap=()=>DBMTStockLedger.calculate(userTransactions),refreshProtectedCoreAfterFailure=async()=>{};
    window.DBMTInventorySync={watchEdit(){},beforeSave:async()=>{qa.checked++;return 'fresh';},conflict(){qa.conflict=true;}};
    window.confirm=text=>{if(!text.startsWith('선택한 생산품의 품목'))return true;qa.confirms.push(text);return qa.accept;};
    window.alert=toast;
    function receipts(entry){
      return entry.outputs.map((row,i)=>({...row,id:'old-'+i,type:'생산입고',date:today,weight:row.qty,_prodId:entry.id}));
    }
    function reset(){
      qa={messages:[],confirms:[],checked:0,requests:[],reads:[],accept:true,assigned:true};
      userProdEntries=[structuredClone(seed)];
      userTransactions=receipts(seed);transactions=[...userTransactions];
      openEditProdEntry(seed.id);selectProdOutProduct(2,2);
    }
    async function sbRpc(name,body){
      if(name==='dbmt_erp_get_label_split'){
        qa.reads.push(body.p_stock_row_id);
        if(qa.delay)await new Promise(resolve=>qa.resume=resolve);
        return {ok:true,isAssigned:qa.assigned,version:'version-'+body.p_stock_row_id,canSplit:false,productChangeReason:qa.reason||'',
          labels:qa.labels||[{selectable:!qa.used},{selectable:true}]};
      }
      qa.requests.push(structuredClone({name,body}));
      if(qa.reject)return {ok:false,code:'inventory_changed',message:'최신 재고로 다시 확인하세요.'};
      const entry=structuredClone(body.p_entry);delete entry._labelProductChanges;
      return {ok:true,entry,transactionRows:receipts(entry)};
    }
    ${['htmlEscape','parseAppNumber','parseOptionalBoxCount','priceKey','samePriceText','normalizeOriginName',
       'normalizeStockLocation','stockLocationKey','getProdEntryNote','getProdJobType','makeProductionTxnId',
       'stockDateKey','normProdDate','originKey','stockPriceKey','assertPersonalServerResult'].map(source).join('\n')}
    ${section('async function supabaseSaveProductionRows(','async function supabaseLoadSubMaterialUsages(')}
    ${section('let prodInputRowCount = 0;','// ─── 생산일보 ─')}
    reset();
  `});
  for(const content of [sheet,production])await page.addScriptTag({content});
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1520,height:980}}),errors=[];
    page.setDefaultTimeout(5000);page.on('pageerror',err=>errors.push(err.message));
    await mount(page);assert.deepEqual(errors,[]);
    const save=async()=>{
      await page.locator('button[onclick="saveProdEntry()"]').click();
      await page.waitForFunction(()=>!productionWritePending);
      assert.deepEqual(errors,[]);
      return page.evaluate(()=>({qa,editing:_editProdId,current:userProdEntries[0],rows:transactions}));
    };
    for(const excel of [false,true]){
      if(excel)await page.locator('#p-production [data-sheet-mode="excel"]').click();
      await page.evaluate(()=>{reset();qa.accept=false;});
      await page.locator('#prod-out-note-2').fill('샘플');
      const cancelled=await save();
      assert.equal(cancelled.qa.requests.length,0);assert.deepEqual(cancelled.current,original);
      assert.match(cancelled.qa.confirms[0],/P100.*P201/);
      assert.match(cancelled.qa.confirms[0],/품목보고번호/);
      assert.equal(await page.locator('#prod-out-note-2').inputValue(),'샘플');
      await page.evaluate(()=>{qa.accept=true;qa.reject=true;});
      const conflict=await save();
      assert.ok(conflict.qa.conflict);assert.deepEqual(conflict.current,original);assert.equal(conflict.editing,original.id);
      assert.equal(await page.locator('#prod-out-product-id-2').inputValue(),'new-P201');
      await page.evaluate(()=>qa.reject=false);
      const {qa,current,rows,editing}=await save();
      assert.equal(qa.checked,3);assert.deepEqual(qa.reads,['child','child','child']);
      const {name,body}=qa.requests.at(-1);
      assert.equal(name,'dbmt_erp_save_production_checked');
      assert.equal(body.p_revision,'fresh');assert.deepEqual(body.p_transaction_rows,[]);
      assert.deepEqual(body.p_entry._labelProductChanges,[{stockRowId:'child',fromProductId:'original',toProductId:'new-P201',
        fromProduct:'QA 전지',toProduct:'QA 전지(작업)',version:'version-child'}]);
      const expected=structuredClone(original);
      Object.assign(expected.outputs[1],{product:'QA 전지(작업)',productCode:'P201',productId:'new-P201',labelProductId:'new-P201',note:'샘플'});
      assert.deepEqual(current,expected);assert.equal(editing,null);
      assert.deepEqual(rows.map(t=>[t.id,t.stockRowId,t.product,t.weight,t.boxCount]),[
        ['old-0','root','QA 전지',20.44,5],['old-1','child','QA 전지(작업)',2,2]]);
      assert.deepEqual(await page.evaluate(()=>Object.values(getStockMap()).map(s=>[s.product,s.stock,s.stockBoxes])),
        [['QA 전지',20.44,5],['QA 전지(작업)',2,2]]);
      await page.evaluate(()=>{openEditProdEntry(seed.id);selectProdOutProduct(2,1);});
      const sameName=await save();
      assert.equal(sameName.current.outputs[1].productCode,'P200');
      assert.match(sameName.qa.confirms.at(-1),/P201.*P200/);
      await page.evaluate(()=>{
        reset();
        qa.labels=[1,2].map(()=>({selectable:false,productChangeAllowed:true,lockReason:'출고 취소',pdaState:'in_stock'}));
      });
      const restored=await save();
      assert.equal(restored.qa.confirms.length,1);assert.equal(restored.qa.requests.length,1);
      assert.deepEqual(restored.current.outputs[0],original.outputs[0]);
      assert.equal(restored.current.outputs[1].productCode,'P201');
      assert.equal(restored.current.outputs[1].boxCount,2);assert.equal(restored.current.outputs[1].qty,2);
      await page.evaluate(()=>{
        reset();
        qa.labels=[{selectable:false,productChangeAllowed:true},{selectable:false,productChangeAllowed:false}];
      });
      const partial=await save();
      assert.equal(partial.qa.requests.length,0);assert.equal(partial.qa.confirms.length,0);
      assert.deepEqual(partial.current,original);
    }
    for(const [id,value] of [['prod-in-qty-1','20'],['prod-out-price-2','3000'],['prod-out-qty-2','4'],
      ['prod-out-box-count-2','3'],['prod-out-lot-2','NEW'],['prod-out-note-1','다른 행'],['prod-note','다른 작업']]){
      await page.evaluate(()=>reset());await page.locator('#'+id).fill(value);
      const {qa,current}=await save();assert.equal(qa.requests.length,0,id);assert.deepEqual(current,original);
      assert.match(qa.messages.at(-1),/따로 저장/);
    }
    await page.evaluate(()=>{reset();qa.used=true;});
    const used=await save();
    assert.equal(used.qa.requests.length,0);assert.match(used.qa.messages.at(-1),/미사용 라벨만/);
    await page.evaluate(()=>{reset();qa.reason='작업지시에 연결된 생산품입니다.';});
    const linked=await save();
    assert.equal(linked.qa.requests.length,0);assert.match(linked.qa.messages.at(-1),/작업지시/);
    await page.evaluate(()=>{reset();onProdOutProductSearch(2);});
    const duplicate=await save();
    assert.equal(duplicate.qa.requests.length,0);assert.match(duplicate.qa.messages.at(-1),/품목코드/);
    await page.evaluate(()=>{reset();qa.delay=true;});
    await page.locator('button[onclick="saveProdEntry()"]').click();
    await page.waitForFunction(()=>!!qa.resume);
    await page.locator('#prod-out-note-2').fill('확인 중 수정');
    await page.evaluate(()=>qa.resume());
    await page.waitForFunction(()=>!productionWritePending);
    assert.equal(await page.evaluate(()=>qa.requests.length),0);
    assert.match(await page.evaluate(()=>qa.messages.at(-1)),/확인 중/);
    await page.evaluate(()=>{reset();qa.assigned=false;});
    const normal=await save();
    assert.equal(normal.qa.confirms.length,0);assert.equal(normal.qa.requests[0].body.p_transaction_rows.length,3);
    assert.deepEqual(errors,[]);
    console.log('PASS:',sha?'Pages':'local','production product correction, both editors, restored shipments, partial cancellation, exact code, stable IDs/kg/boxes/metadata, retries, mixed changes, used and stale labels, unsplit fallback');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
