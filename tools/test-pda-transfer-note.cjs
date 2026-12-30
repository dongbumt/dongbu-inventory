// Actual ERP, simulated inventory and note-only RPC. Optional published files are GET-only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const {loadErp}=require('./test-workspace-tabs.cjs');
const root=path.resolve(__dirname,'..'),web=process.env.DBMT_PDA_WEB_BASE;
const date='2026-12-29',plant='가공장',warehouse='물류창고';
const audit=hour=>({_serverAudit:{savedAt:date+'T'+hour+':00:00+09:00'}});
const product={product:'가상 제품',origin:'국내산',lot:'QA-LOT-1',labelProductId:'qa-product',
  stockRowId:'qa-product-stock',stockNote:'원본 제품 비고',stockLocation:plant,price:4500,proddate:'2026-12-28',_isUser:true};
const raw={...product,product:'가상 원료육',lot:'QA-LOT-2',labelProductId:'qa-raw',
  stockRowId:'qa-raw-stock',stockNote:'원본 원료육 비고',stockLocation:warehouse,price:0};
const fixtures=[
  {...product,id:'source-p',type:'생산입고',date:product.proddate,weight:20,boxCount:2,amount:90000},
  {...raw,id:'source-r',type:'입고',date:raw.proddate,weight:15,boxCount:3,amount:0},
  ...[1,2].map(n=>({...product,id:'product-'+n,type:'재고이동',date,fromLocation:plant,toLocation:warehouse,
    boxCount:1,weight:10,stockUnitPrice:4500,amount:45000,note:'',_pdaAction:'transfer',_pdaRequestId:'move-'+n,
    _pdaLabelId:'label-'+n,_pdaCode:'DB2612291200-ABC10'+n,...audit('09')})),
  ...[1,2].map(n=>({...raw,id:'raw-'+n,type:'재고이동',date,fromLocation:warehouse,toLocation:plant,
    boxCount:n,weight:5*n,stockUnitPrice:0,amount:0,note:'초기 비고',_pdaAction:'transfer',_pdaRawRequestId:'batch-'+n,
    // One older posting with no box array and one posting for two boxes.
    ...(n===2?{_pdaRawBoxes:[{id:'box-2',weight:4.5},{id:'box-3',weight:5.5}]}:{}),...audit('10')})),
  {...product,id:'after-move',type:'출고',date,stockLocation:warehouse,boxCount:1,weight:10,stockUnitPrice:4500,
    price:6000,amount:60000,note:'후속 출고',_pdaAction:'ship',_pdaRequestId:'shipment',_pdaLabelId:'label-1',
    _pdaCode:'DB2612291200-ABC101',...audit('11')}
];
async function test(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1500,height:930},serviceWorkers:'block'});
    page.setDefaultTimeout(web?45000:6000);
    await page.routeWebSocket('**/*',ws=>ws.close());
    const errors=[],stamp=Date.now();
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()});
    await loadErp(page,web?async(route,url)=>{
      const name=url.pathname.slice(1)||'index.html',file=path.resolve(root,name);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!/\.(html|js|css|woff2?|ico|png|jpe?g|webp|svg)$/i.test(name))return route.abort();
      const target=new URL(name,web);
      if(!target.href.startsWith(web))return route.abort();
      target.searchParams.set('qa',stamp);
      const response=await page.request.get(target.href,{maxRedirects:0});
      assert.equal(response.status(),200,name);
      return route.fulfill({body:await response.body(),contentType:response.headers()['content-type']});
    }:undefined);
    await page.evaluate(async({rows,date})=>{
      const prior=window.sbRpc;
      Object.assign(qa,{rows,revision:2,writes:[]});
      window.sbRpc=async(name,args,opts)=>{
        if(['dbmt_erp_check_inventory','dbmt_erp_check_inventory_changes','dbmt_erp_get_inventory_snapshot','dbmt_erp_get_all'].includes(name)){
          const revision='qa-'+qa.revision;
          return {ok:true,inventoryRevision:revision,revision,unchanged:false,prod:[],transactions:structuredClone(qa.rows)};
        }
        if(name==='dbmt_erp_update_pda_transfer_note'){
          qa.writes.push(structuredClone(args));
          const selected=qa.rows.filter(r=>args.p_ids.includes(r.id));
          if(args.p_revision!=='qa-'+qa.revision||!selected.length||args.p_ids.length!==selected.length||
             selected.some(r=>r._pdaAction!=='transfer'||r.note!==args.p_expected_note))
            return {ok:false,code:'inventory_changed',message:'다른 사용자 수정'};
          if(qa.fail)return {ok:false,code:'denied',message:'모의 저장 실패'};
          for(const row of selected)row.note=args.p_note;
          qa.revision++;
          return {ok:true,updatedCount:selected.length,note:args.p_note};
        }
        return prior(name,args,opts);
      };
      await showPage('p-transactions');
      document.getElementById('t-filter-type').value='재고이동';
      document.getElementById('t-search-date').value=date;
      await runTransactionExactDateSearch();
    },{rows:fixtures,date});
    const button=(el,name)=>el.getByRole('button',{name,exact:true});
    const edit=el=>button(el,'비고 수정');
    const rows=page.locator('#t-body tr');
    const products=rows.filter({hasText:product.product}),materials=rows.filter({hasText:raw.product});
    const details=page.locator('#txn-pda-detail-dialog'),dialog=page.locator('#txn-pda-move-note-dialog');
    const note=dialog.locator('#txn-pda-move-note'),save=button(dialog,'비고 저장'),cancel=button(dialog,'취소');
    const scope=dialog.locator('#txn-pda-move-scope'),error=dialog.getByRole('alert');
    const stock=()=>page.evaluate(()=>DBMTStockLedger.calculate(userTransactions,{openingStock:[],products:[]}));
    const originalStock=await stock();
    for(const [source,site,kg,boxes] of [[product,warehouse,10,1],[raw,plant,15,3]]){
      const bucket=Object.values(originalStock).find(r=>r.stockRowId===source.stockRowId&&r.stockLocation===site);
      assert(bucket,source.stockRowId);
      assert.deepEqual([bucket.stock,bucket.stockBoxes,bucket.stockNote],[kg,boxes,source.stockNote]);
    }
    const expected=structuredClone(fixtures);
    async function verify(){
      assert.deepEqual(await page.evaluate(()=>userTransactions),expected,'Only the intended transaction notes may change');
      assert.deepEqual(await page.evaluate(()=>qa.rows),expected);
      assert.deepEqual(await stock(),originalStock,'Stock, box counts, prices, locations and arrivals must be unchanged');
    }
    const writes=()=>page.evaluate(()=>qa.writes.length);
    async function commit(ids,value){
      const before=await writes(),old=expected.find(r=>r.id===ids[0]).note;
      assert.equal(await note.inputValue(),old,'Edit only the transaction note, never the source note');
      await note.fill(value);
      await save.click();
      await dialog.waitFor({state:'hidden'});
      if(await details.isVisible())await page.keyboard.press('Escape');
      assert.equal(await writes(),before+1);
      const request=await page.evaluate(()=>qa.writes.at(-1));
      assert.deepEqual(Object.keys(request).sort(),['p_expected_note','p_ids','p_note','p_revision','p_token']);
      assert.deepEqual([...request.p_ids].sort(),[...ids].sort());
      assert.equal(request.p_note,value);
      assert.equal(request.p_expected_note,old);
      assert.equal(request.p_token,'fictional-session');
      for(const row of expected)if(ids.includes(row.id))row.note=value;
      await verify();
    }
    assert.equal(await rows.count(),2);
    assert.equal(await button(rows,'삭제').count(),0);
    await edit(products).click();
    assert.match(await scope.textContent(),/이동 2건/);
    assert.match(await dialog.innerText(),/가공장 → 물류창고.*2박스.*20\.00/);
    assert.equal(await dialog.locator('input').count(),1);
    assert.equal(await note.getAttribute('maxlength'),'500');
    await note.fill('저장 안 함');
    await cancel.click();
    assert.equal(await writes(),0);
    await edit(products).click();
    await commit(['product-1','product-2'],'제품 이동');
    assert.match(await products.innerText(),/제품 이동.*원본 제품 비고/);
    await button(products,'박스별').click();
    const line=details.locator('tbody tr');
    assert.equal(await edit(line).count(),2);
    await edit(line.first()).click();
    await commit(['product-1'],'개별 비고');
    assert.equal(await products.count(),2);
    await edit(products.filter({hasText:'개별 비고'})).click();
    await commit(['product-1'],'');
    assert.match(await products.filter({hasNotText:'제품 이동'}).innerText(),/원본 제품 비고/);
    await edit(materials).click();
    assert.match(await dialog.innerText(),/물류창고.*→ 가공장.*3박스.*15\.00/);
    await commit(['raw-1','raw-2'],'단가: 9,999 / 시험 <비고>');
    assert.match(await materials.innerText(),/시험 <비고>/);
    await button(materials,'상세').click();
    await edit(line.filter({hasText:'4.50 / 5.50'})).click();
    assert.match(await scope.innerText(),/이동 1건.*2박스/);
    await commit(['raw-2'],'원료육 두 박스');
    assert.equal(await materials.count(),2);
    await page.evaluate(()=>runTransactionExactDateSearch());
    await verify();
    const changed=materials.filter({hasText:'원료육 두 박스'});
    const priorCount=await writes();
    await edit(changed).click();
    await save.click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(await writes(),priorCount,'Unchanged notes need no write');
    await edit(changed).click();
    await page.evaluate(()=>{qa.fail=true});
    await note.fill('재시도할 비고');
    const count=await writes();
    await save.click();
    await page.waitForFunction(n=>qa.writes.length>n,count);
    await error.waitFor();
    assert.match(await error.innerText(),/모의 저장 실패/);
    assert.equal(await note.inputValue(),'재시도할 비고');
    await verify();
    await cancel.click();
    await edit(changed).click();
    await page.evaluate(()=>{
      qa.fail=false;
      qa.rows.find(r=>r.id==='raw-2').note='동시 수정';
      qa.revision++;
    });
    await note.fill('덮어쓰기 금지');
    await save.click();
    await page.waitForFunction(()=>userTransactions.some(r=>r.note==='동시 수정'));
    await error.waitFor();
    assert.match(await error.innerText(),/변경/);
    assert.equal(await note.inputValue(),'덮어쓰기 금지');
    assert.equal(await writes(),count+1);
    expected.find(r=>r.id==='raw-2').note='동시 수정';
    await verify();
    if(await dialog.isVisible())await cancel.click();
    await page.evaluate(async()=>{
      const prior=window.sbRpc;
      window.sbRpc=async(name,args,opts)=>{
        const data=await prior(name,args,opts);
        if(name==='dbmt_erp_session')data.permissions.find(p=>p.menuCode==='transactions').canUpdate=false;
        return data;
      };
      await DBMTAuth.initializeSession(true);
      renderTransactions();
    });
    assert.equal(await page.evaluate(()=>DBMTAuth.can('transactions','update')),false);
    for(const control of await edit(rows).all())assert(await control.isHidden()||await control.isDisabled());
    await page.evaluate(()=>DBMTPdaTransferNote.open('product-1'));
    assert(await dialog.isHidden());
    assert.equal(await writes(),count+1);
    assert.deepEqual(errors,[]);
    console.log('PASS:',web?'published':'local','PDA product/raw transfers, grouped and per-movement note edits, cleared notes, rejection, concurrency, permissions, protected barcodes and branch stock');
  }finally{await browser.close()}
}
test().catch(error=>{console.error(error);process.exitCode=1});
