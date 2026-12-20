// loadErp serves only local ERP files and aborts external traffic. All RPC data below is fictional.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {loadErp}=require('./test-workspace-tabs.cjs');

async function initialize(page){
  await loadErp(page);
  await page.evaluate(async()=>{
    const output={product:'가상 살치살(작업)',origin:'미국산',lot:'L12345678901234',qty:4,boxCount:1,price:5000,amount:20000};
    const entry={id:'qa-prod',_isUser:true,_labelCompletion:true,date:'2026/12/20',key:['2026/12/20','1'],job_no:'1',job_type:'생산',note:'공통 비고',
      inputs:[{product:'가상 살치살',stockNote:'투입 비고',qty:10,price:4000,amount:40000}],
      outputs:[{...output,stockRowId:'qa-first',note:'첫 비고'},{...output,stockRowId:'qa-second',note:''}]};
    const rows=entry.outputs.map(o=>({id:'receipt-'+o.stockRowId,_isProdOut:true,_isUser:true,_prodId:entry.id,
      date:'2026-12-20',type:'생산입고',product:o.product,origin:o.origin,lot:o.lot,stockLocation:STOCK_LOCATION_DEFAULT,
      weight:o.qty,boxCount:o.boxCount,price:o.price,amount:o.amount,stockRowId:o.stockRowId,stockNote:o.note,note:'생산완료 2026/12/20 #1 / 공통 비고'}));
    const rpc=window.sbRpc;
    let revision='output-0';
    qa.requests=[];
    window.sbRpc=async(name,args)=>{
      if(name==='dbmt_erp_session'){
        const result=await rpc(name,args);
        const production=result.permissions.find(p=>p.menuCode==='production');
        production.canDelete=production.canUpdate=!qa.readOnly;
        return result;
      }
      if(name==='dbmt_erp_check_inventory'||name==='dbmt_erp_check_inventory_changes'){
        return structuredClone({ok:true,revision,unchanged:args.p_revision===revision,prod:[entry],transactions:rows});
      }
      if(name==='dbmt_erp_save_production_output_note'){
        qa.requests.push(structuredClone(args));
        if(qa.fail)return {ok:false,message:'가상 저장 실패'};
        const target=entry.outputs[args.p_index];
        const row=rows.find(r=>r.stockRowId===target.stockRowId);
        target.note=row.stockNote=args.p_note;
        revision='output-'+qa.requests.length;
        return structuredClone({ok:true,entry,rows:[row]});
      }
      if(name==='dbmt_erp_append_change_logs')return {ok:true};
      return rpc(name,args);
    };
    await DBMTAuth.initializeSession(true);
    await showPage('p-production',document.getElementById('nav-production'));
    document.getElementById('prod-filter-date').value='2026-12-20';
    await runProductionSearch();
  });
}

async function checkQuantities(page){
  const headers=await page.locator('#prod-list-table thead th').allTextContents();
  assert.equal(headers.length,17);
  assert.deepEqual([3,4,11,12].map(i=>headers[i].trim()),['투입박스수','투입량(KG)','생산박스수','생산량(KG)']);
  const layouts=await page.evaluate(()=>{
    const entry=userProdEntries.find(e=>e.id==='qa-prod'),{inputs,outputs}=entry;
    function read(){
      renderProduction();
      return [...document.querySelectorAll('#prod-body tr')].map((row,i)=>{
        const subtotal=row.classList.contains('subtotal-row');
        const columns=[...row.cells].flatMap(c=>Array(c.colSpan).fill(c.textContent.trim()));
        if(i&&!subtotal)columns.unshift(''); // Work date spans both detail rows.
        return [columns.length,...[3,4,11,12].map(j=>columns[j])];
      });
    }
    const first=read();
    entry.inputs=[{...inputs[0],boxCount:0},{...inputs[0],product:'가상 등심',boxCount:3,qty:1.25}];
    entry.outputs=[{...outputs[0],boxCount:0}];
    const second=read();
    Object.assign(entry,{inputs,outputs});
    renderProduction();
    return [first,second];
  });
  assert.deepEqual(layouts,[
    [[17,'-','10.00','1','4.00'],[17,'','','1','4.00'],[17,'-','10.00','2','8.00']],
    [[17,'0','10.00','0','4.00'],[17,'3','1.25','',''],[17,'3','11.25','0','4.00']]
  ]);
}

async function checkPlacement(page){
  const list=page.locator('#prod-body'),actions=list.locator('.label-split-output-manage');
  for(const completed of [false,true]){
    await page.evaluate(value=>{
      userProdEntries.find(e=>e.id==='qa-prod')._labelCompletion=value;
      renderProduction();
    },completed);
    assert.equal(await actions.count(),2);
    assert.equal(await list.locator('button.prod-output-note-edit').count(),2);
    for(const width of [1500,1280]){
      await page.setViewportSize({width,height:900});
      const manage=list.locator('.subtotal-row td:last-child');
      assert.deepEqual(await manage.locator('button:visible').allInnerTexts(),['부자재','수정','삭제']);
      assert(await manage.evaluate(cell=>{
        const bounds=cell.getBoundingClientRect(),buttons=[...cell.querySelectorAll('button')].map(b=>b.getBoundingClientRect());
        return buttons.every((b,i)=>b.left>=(buttons[i-1]?.right??bounds.left)-1 && b.right<=bounds.right+1 &&
          Math.abs(b.y+b.height/2-buttons[0].y-buttons[0].height/2)<2);
      }),width+'px subtotal buttons fit side by side');
      assert(await list.locator('.prod-list-lot').evaluateAll(lots=>lots.length>0 && lots.every(el=>el.scrollWidth<=el.clientWidth+1)),width+'px lot fits');
      for(const cell of await actions.all()){
        const buttons=cell.locator('button:visible');
        assert.deepEqual(await buttons.allInnerTexts(),completed?['라벨 분할','비고 수정']:['비고 수정']);
        const bounds=await cell.boundingBox();
        const edit=await cell.locator('button.prod-output-note-edit').boundingBox();
        const split=cell.locator('.label-split-open');
        assert.equal(await split.count(),completed?1:0);
        assert(edit.x>=bounds.x-1 && edit.x+edit.width<=bounds.x+bounds.width+1,width+'px note button fits');
        if(completed){
          const label=await split.boundingBox();
          assert(label.x>=bounds.x-1 && label.x+label.width<=edit.x+1,width+'px split button fits before note button');
          assert(Math.abs(label.y+label.height/2-edit.y-edit.height/2)<2,width+'px actions share a line');
        }
      }
    }
  }
  await page.setViewportSize({width:1500,height:900});
}

async function exercise(page){
  const list=page.locator('#prod-body'),edits=list.locator('.label-split-output-manage button.prod-output-note-edit');
  const cell=list.locator('td').filter({hasText:'가상 살치살(작업)'}).nth(1);
  const input=cell.locator('input.prod-output-note-input'),save=cell.locator('button.prod-output-note-save');
  async function checkData(note){
    const actual=await page.evaluate(()=>{
      const entry=userProdEntries.find(e=>e.id==='qa-prod');
      const receipts=transactions.filter(t=>t._prodId===entry.id).map(t=>[t.stockRowId,t.stockNote,t.weight,t.boxCount,t.amount]).sort();
      const stock=Object.values(getStockMap()).filter(s=>s.lot==='L12345678901234').map(s=>[s.stockRowId,s.stockNote,s.stock]).sort();
      return {job:entry.note,inputs:entry.inputs.map(o=>o.stockNote),outputs:entry.outputs.map(o=>o.note),receipts,stock};
    });
    assert.deepEqual(actual,{job:'공통 비고',inputs:['투입 비고'],outputs:['첫 비고',note],
      receipts:[['qa-first','첫 비고',4,1,20000],['qa-second',note,4,1,20000]],
      stock:[['qa-first','첫 비고',4],['qa-second',note,4]]});
    assert.equal(await page.locator('#prod-note').inputValue(),'미저장 작업 메모');
    assert.equal(await page.locator('[id^="prod-out-note-"]').first().inputValue(),'미저장 생산품 메모');
    assert.equal(await page.locator('#prod-filter-date').inputValue(),'2026-12-20');
  }
  await page.locator('#prod-note').fill('미저장 작업 메모');
  await page.locator('[id^="prod-out-note-"]').first().fill('미저장 생산품 메모');
  await checkData('');
  assert.equal(await edits.count(),2);
  const original=await page.evaluate(()=>userProdEntries.find(e=>e.id==='qa-prod').outputs[1]);
  for(const cancel of ['escape','button']){
    await edits.nth(1).click();
    await input.fill('저장하지 않음');
    if(cancel==='escape')await input.press('Escape');
    else await cell.locator('button.prod-output-note-cancel').click();
    await input.waitFor({state:'hidden'});
  }
  assert.deepEqual(await page.evaluate(()=>qa.requests),[]);
  await edits.nth(1).click();
  assert.equal(await input.inputValue(),'');
  const text='가상 거래처 "특수" <b>규격</b> & 포장';
  await input.fill(text);
  await page.evaluate(()=>renderProduction());
  assert.equal(await input.inputValue(),text);
  assert(await input.evaluate(el=>el===document.activeElement),'Keep the draft focused across inventory refresh');
  await input.dispatchEvent('keydown',{key:'Enter',isComposing:true});
  assert.deepEqual(await page.evaluate(()=>qa.requests),[]);
  await input.press('Enter');
  await input.waitFor({state:'hidden'});
  await checkData(text);
  assert((await cell.textContent()).includes(text),'The note must be rendered as literal text');
  const expected={p_token:'fictional-session',p_id:'qa-prod',p_index:1,p_previous:original,p_note:text};
  assert.deepEqual(await page.evaluate(()=>qa.requests),[expected]);

  await edits.nth(1).click();
  assert.equal(await input.inputValue(),text);
  await page.evaluate(()=>{qa.fail=true});
  await input.fill('재시도할 비고');
  await save.click();
  await page.waitForFunction(()=>qa.requests.length===2&&!productionWritePending);
  assert.equal(await input.inputValue(),'재시도할 비고');
  await checkData(text);
  await page.evaluate(()=>{qa.fail=false});
  await input.fill('');
  await save.click();
  await input.waitFor({state:'hidden'});
  await checkData('');
  assert.deepEqual(await page.evaluate(()=>qa.requests[2]),{...expected,p_previous:{...original,note:text},p_note:''});
  await page.evaluate(async()=>{qa.readOnly=true;await DBMTAuth.initializeSession(true);renderProduction()});
  assert.equal(await page.evaluate(()=>DBMTAuth.can('production','update')),false);
  assert((await list.innerText()).includes('첫 비고'));
  assert.equal(await list.locator('button.prod-output-note-edit:visible:enabled').count(),0);
  assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1500,height:900},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(5000);
    await initialize(page);
    await checkQuantities(page);
    await checkPlacement(page);
    await exercise(page);
    assert.deepEqual(errors,[]);
    console.log('PASS: inline production output notes, stock linkage, draft retention, errors and permissions');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
