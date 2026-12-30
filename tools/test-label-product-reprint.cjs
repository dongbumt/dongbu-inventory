/* Exercise the label station with synthetic RPCs only. Native printing is never invoked.
 * Pass a commit SHA to also compare the published station files with the checkout.
 */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),sha=process.argv[2];
const station='http://qa.test/',published='https://dongbumt.github.io/dongbu-inventory/';
const order={id:'order-a',date:'2026-12-30',product:'QA 전지',title:'QA 생산',lot:'123456789012',weight:1,
  origin:'스페인',grade:'QA-A',mfgdate:'2026-12-30',expdate:'2027-12-29',packunit:'1KG',useSpec:'QA 슬라이스',
  ingredients:'돼지고기 100%',itemno:'1000000000001',inputWeight:6};
const initial=['changed','original','blank'].map((id,i)=>({
  id,code:'DB2612300901-ABC12'+i,status:'active',workOrderId:order.id,product:order.product,
  workOrderSnapshot:{...order,weight:i+1},sizeKey:i===2?'10x10':'7x10',lot:order.lot,labelWeight:i+1,
  printedAt:new Date(Date.UTC(2026,11,30,0,i)).toISOString(),reprintCount:0
}));
const replacements=[
  {id:'changed',code:initial[0].code,product:'QA 전지(작업)',itemno:'2000000000002'},
  {id:'blank',code:initial[2].code,product:'QA 번호 미등록',itemno:''}
];
const afterEdit={...replacements[0],product:'QA 재변경 <전지>',itemno:'3000000000003'};

async function assets(){
  const loaded=new Map();
  async function read(file){
    const local=fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n');
    if(!sha){loaded.set('/'+file,local);return;}
    const res=await fetch(published+file+'?qa='+encodeURIComponent(sha),{signal:AbortSignal.timeout(30000)});
    assert.ok(res.ok,file+' HTTP '+res.status);
    const source=(await res.text()).replace(/\r\n/g,'\n');
    assert.ok(source===local,'Deployed file differs: '+file);
    loaded.set('/'+file,source);
  }
  await Promise.all(['label-print.html','label-touch.js','label-layout.js','label-print-document.js'].map(read));
  return loaded;
}

// Read the real generated markup, including both rendered Code 128 images.
function artwork(section){
  const field=selector=>section.querySelector(selector).textContent.trim();
  const barcode=kind=>section.querySelector('[data-barcode-kind="'+kind+'"]');
  return {product:field('.dl-product-name'),itemno:field('.dl-report-value'),weight:field('.dl-weight-value strong'),
    origin:field('.dl-origin-value'),grade:field('.dl-grade-value'),spec:field('.dl-spec-value'),dates:field('.dl-date-value'),
    code:barcode('product').dataset.barcodeValue,trace:barcode('trace').dataset.barcodeValue,
    caption:field('.dl-top-code .dl-code-number').replace(/\s/g,''),image:barcode('product').getAttribute('src')};
}

async function run(browser,files,touch){
  const context=await browser.newContext({viewport:{width:1366,height:940},serviceWorkers:'block'});
  const page=await context.newPage(),errors=[],submissions=[];
  page.setDefaultTimeout(5500);
  page.on('pageerror',err=>errors.push(err.message));
  await context.addInitScript(()=>{window.print=()=>{throw new Error('Unexpected native print call');};});
  let revision=10,logs=structuredClone(initial),products=structuredClone(replacements),failure='';
  const completed=[{workOrderId:order.id,productionId:'qa-production',deleted:false}];
  const summary=[{workOrderId:order.id,totalCount:3,count:3,weight:6}];
  const meta=scope=>({logScope:{workOrderId:scope,...touch&&{revision:String(revision)}},logSummaries:summary,
    completions:completed,reprintProducts:scope?products:[]});
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin+'/'===station){
      const file=path.resolve(root,url.pathname.slice(1));
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});
      // Also exercise the base screen when its optional touch enhancement is absent.
      if(!touch&&url.pathname==='/label-touch.js')return route.fulfill({contentType:'text/javascript',body:'/* base */'});
      if(files.has(url.pathname))return route.fulfill({contentType:file.endsWith('.html')?'text/html':'text/javascript',
        body:files.get(url.pathname)});
      return route.fulfill({path:file});
    }
    if(!url.pathname.startsWith('/rest/v1/rpc/'))return route.abort();
    const name=url.pathname.split('/').pop(),body=req.postDataJSON();
    if(name==='dbmt_label_print_get_data'){
      const scope=body.p_work_order_id;
      return route.fulfill({json:{...meta(scope),appData:{workOrders:[order],labelProducts:[],labelPrintLogs:scope?logs:[]}}});
    }
    if(name==='dbmt_label_inner_prints')return route.fulfill({json:{ok:true,totals:[],logs:[]}});
    if(name==='dbmt_work_pick_print'&&body.p_action==='list')return route.fulfill({json:{jobs:[]}});
    if(name==='dbmt_label_print_get_company_master')return route.fulfill({json:{}});
    if(name!==(touch?'dbmt_label_print_save_logs_delta':'dbmt_label_print_save_logs')){
      errors.push('Unexpected RPC '+name);
      return route.fulfill({status:400,json:{message:'Unexpected RPC'}});
    }
    submissions.push(body.p_logs);
    if(failure==='server')return route.fulfill({status:500,json:{message:'QA failed save'}});
    revision++;
    logs=logs.map(l=>body.p_logs.find(c=>c.id===l.id)||l);
    const result={ok:true,...meta(order.id),...touch?{changedLogs:body.p_logs}:{logs}};
    if(failure==='missing')delete result.reprintProducts;
    if(failure==='duplicate')result.reprintProducts=[...products,products[0]];
    if(failure==='mismatch')result.reprintProducts=[{...products[0],code:logs[1].code},products[1]];
    return route.fulfill({json:result});
  });
  try{
    await page.goto(station+'label-print.html');
    await page.addScriptTag({content:'window.qaArtwork='+artwork.toString()});
    await page.evaluate(()=>{
      window.qaPrints=[];
      DBMTLabelPrint.printHidden=async options=>{
        const doc=new DOMParser().parseFromString(DBMTLabelPrint.createDocument({...options,autoPrint:false}),'text/html');
        qaPrints.push({size:options.sizeKey,labels:[...doc.querySelectorAll('.print-label')].map(qaArtwork)});
      };
    });
    const baseline=await page.evaluate(rows=>rows.map(log=>{
      const section=document.createElement('section');
      section.innerHTML=buildLabelBody(labelDataFromLog(log));
      const view=qaArtwork(section);
      if(DBMTLabelLayout.decodePrintCode(view.code)!==log.code)throw new Error('Invalid barcode');
      return view;
    }),initial);
    for(const [i,row] of baseline.entries()){
      assert.equal(row.product,order.product);assert.equal(row.itemno,order.itemno);
      assert.equal(row.weight,(i+1).toFixed(2));assert.equal(row.trace,order.lot);
      assert.match(row.image,/^data:image\/svg\+xml;base64,/);assert.equal(row.code,row.caption);
    }
    const expected=(i,override=products.find(p=>p.id===initial[i].id))=>{
      const row=baseline[i];
      return override?{...row,product:override.product,itemno:override.itemno}:row;
    };
    await page.locator('#app-password').fill('0000');
    await page.locator('#connect-btn').click();
    await page.waitForFunction(()=>!state.loading&&state.logs.length===3);
    if(touch)await page.locator('#reprint-open').click();
    const action=(id,act='reprint')=>page.locator('#history-body button[data-id="'+id+'"][data-act="'+act+'"]');
    const printed=()=>page.evaluate(()=>qaPrints);
    const waitDone=()=>page.waitForFunction(()=>!state.loading);
    const click=async locator=>{await locator.click();await waitDone();};
    const rowText=await action('changed').evaluate(b=>b.closest('tr,.touch-history-row').textContent);
    assert.ok(rowText.includes(products[0].product)&&rowText.includes(products[0].itemno),'Corrected product in history');
    if(touch){
      await action('changed','preview').click();
      const section=page.frameLocator('#label-preview-frame').locator('.print-label');
      assert.deepEqual(await section.evaluate(artwork),expected(0));
      await page.locator('#label-preview-close').click();
      assert.equal(submissions.length,0);assert.deepEqual(await printed(),[]);
    }
    // A different terminal corrects the product after this preview.
    products[0]=afterEdit;
    await click(action('changed'));
    assert.deepEqual(await printed(),[{size:'7x10',labels:[expected(0)]}]);
    if(touch){
      for(const l of initial)await page.locator('#history-body input[data-log="'+l.id+'"]').check();
      await click(page.locator('#history-print'));
      const mixed=(await printed()).slice(1);
      assert.deepEqual(mixed.map(group=>[group.size,group.labels.length]),[['7x10',2],['10x10',1]]);
      for(const [i,view] of baseline.entries()){
        const label=mixed.flatMap(group=>group.labels).find(v=>v.code===view.code);
        assert.deepEqual(label,expected(i));
      }
    }else{
      await click(action('changed'));
      assert.deepEqual((await printed())[1].labels,[expected(0)]);
    }
    const unchanged=rows=>{
      for(const row of rows){
        const {reprintCount,lastReprintedAt,...rest}=row;
        const original=initial.find(l=>l.id===row.id);
        assert.deepEqual({...rest,reprintCount:0},original,'No projected fields in original print logs');
      }
    };
    assert.equal(submissions.length,2);
    assert.equal(submissions[1].find(r=>r.id==='changed').reprintCount,2);
    submissions.forEach(unchanged);
    unchanged(await page.evaluate(()=>state.logs));
    const before=(await printed()).length;
    for(const error of ['server','mismatch','duplicate','missing']){
      const requests=submissions.length;
      failure=error;
      await click(action('changed'));
      assert.equal(submissions.length,requests+1);
      assert.equal((await printed()).length,before,'Do not print on '+error);
      unchanged(submissions.at(-1));
      failure='';
      if(touch)await page.locator('[data-close="history-dialog"]').click();
      await page.locator('#reload-btn').click();
      await page.waitForFunction(()=>!state.loading&&state.logs.length===3);
      if(touch)await page.locator('#reprint-open').click();
    }
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
(async()=>{
  const files=await assets();
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    for(const touch of [false,true])await run(browser,files,touch);
    console.log('PASS:',sha?'Pages':'local','single and mixed-size reprints, preview, current product/report, original Code 128 and trace, immutable print logs and blocked invalid responses');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
