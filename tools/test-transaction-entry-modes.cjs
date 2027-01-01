// Exercise the actual ERP document with synthetic permissions and no live database access.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {loadErp}=require('./test-workspace-tabs.cjs');

async function exercise(page){
  const nav=page.locator('#nav-transactions');
  if(!await nav.isVisible())await page.locator('.nav-group').filter({has:nav}).locator('.nav-group-title').click();
  await nav.click();
  const q=s=>page.locator('#p-transactions').locator(s);
  const controls={single:'#t-date',inbound:'#bulk-in-date',outbound:'#bulk-out-date',transfer:'#bulk-transfer-date'};
  async function check(mode){
    assert.equal(await q('[data-txn-mode][aria-pressed=true]').getAttribute('data-txn-mode'),mode);
    for(const [key,field] of Object.entries(controls))assert.equal(await q(field).isVisible(),key===mode,mode+' / '+field);
    assert(await q('#t-search-trader').isVisible(),'Keep the transaction list visible');
  }
  async function switchTo(mode){
    await q('[data-txn-mode="'+mode+'"]').click();
    await check(mode);
  }
  const width=async()=>Math.round((await q('#t-primary-row').boundingBox()).width);
  const newTypes=['입고','출고','재고이동'];
  const typeOptions=()=>q('#t-type option').evaluateAll(options=>options.map(o=>o.value));
  async function checkActions(label){
    const [note,save,reset]=await q('.txn-note-field :is(input,button)').evaluateAll(
      nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()));
    assert(note.width>60&&note.right<=save.left&&save.right<=reset.left,label+' note, save and reset order');
    assert.equal(note.top,save.top,label+' save aligned with note');
    assert.equal(note.top,reset.top,label+' reset aligned with note');
  }
  await check('single');
  assert.deepEqual(await typeOptions(),newTypes);
  assert.equal(await q('#t-add-btn').innerText(),'저장');
  const narrow=await width();
  await page.setViewportSize({width:1920,height:1080});
  assert(await width()>narrow+300,'The entry form should use the available width above 1440px');
  for(const w of [320,390,768,1024,1280,1366,1680,1920]){
    await page.setViewportSize({width:w,height:900});
    const layout=await q('.txn-list-filters').evaluate(bar=>{
      const controls=[...bar.querySelectorAll('input,select,button')].map(el=>el.getBoundingClientRect());
      const header=bar.closest('.txn-list-header');
      return {
        visible:controls.filter(rect=>rect.width>0).length,
        lines:new Set(controls.map(rect=>Math.round(rect.top+rect.height/2))).size,
        separate:bar.querySelector('.txn-query-dates').getBoundingClientRect().bottom<=
          bar.querySelector('.txn-query-details').getBoundingClientRect().top,
        scroll:[header,bar,...bar.querySelectorAll('div,button')].some(el=>el.scrollWidth>el.clientWidth)
      };
    });
    assert.equal(layout.visible,15,w+'px transaction controls');
    assert(layout.separate,w+'px separate date and detail rows');
    assert(!layout.scroll,w+'px query toolbar overflow');
    if(w>=1024)assert.equal(layout.lines,2,w+'px transaction queries and output');
    for(const type of ['출고','재고이동','입고']){
      await q('#t-type').selectOption(type);
      const label=w+'px '+type;
      const form=await q('#txn-entry-card').evaluate(card=>{
        const fields=selector=>Array.from(card.querySelectorAll(selector+' > .form-group'))
          .filter(el=>el.offsetWidth).map(el=>({label:el.querySelector('label').innerText,top:el.offsetTop}));
        return {height:card.offsetHeight,overflow:card.scrollWidth>card.clientWidth,
          first:fields('#t-primary-row'),second:fields('.txn-detail-row')};
      });
      assert(!form.overflow,label+' form fits the card');
      await checkActions(label);
      assert.equal(await q('#t-save-price-btn').isVisible(),type==='출고',label+' outbound price button');
      if(w===1920){
        const [lot,boxes]=await q('#t-lot,#t-box-count').evaluateAll(inputs=>inputs.map(el=>el.offsetWidth));
        const [oldLot,oldBoxes]=type==='입고'?[349,261]:[253,213];
        assert(Math.abs(lot/oldLot-2/3)<0.04,label+' LOT width');
        assert(Math.abs(boxes/oldBoxes-1/2)<0.04,label+' box count width');
      }
      const location=({출고:'출고지',재고이동:'이동'})[type]||'지점';
      const stock=type!=='입고';
      assert.deepEqual(form.first.map(f=>f.label),['날짜','구분',location,'거래처',stock?'재고 품목':'품목명'],label);
      assert.deepEqual(form.second.map(f=>f.label),[...(type==='입고'?[]:['원산지']),'이력번호',...(stock?['생산일']:[]),
        type==='출고'?'박스수(공란 시 유지)':'박스수(선택)','중량(KG)','단가 (원/KG)','금액 (자동계산)','비고'],label);
      if(w>=1280){
        assert(form.height<200,label+' compact entry');
        assert.equal(new Set(form.first.map(f=>f.top)).size,1,label+' first row');
        assert.equal(new Set(form.second.map(f=>f.top)).size,1,label+' second row');
        assert(form.first[0].top<form.second[0].top,label+' row order');
      }
    }
  }
  const reset=q('#txn-single-form').getByRole('button',{name:'초기화',exact:true});
  await page.evaluate(()=>{
    const receipt=userTransactions.find(row=>row.id==='qa-receipt');
    for(const type of ['사용','생산입고']){
      userTransactions.push({...receipt,id:'legacy-'+type,type,weight:1});
    }
  });
  for(const type of ['사용','생산입고']){
    await page.evaluate(type=>loadTxnToForm('legacy-'+type),type);
    assert.equal(await q('#t-type').inputValue(),type);
    assert.deepEqual(await typeOptions(),[...newTypes,type]);
    assert.equal(await q(type==='사용'?'#t-stock-search':'#t-product-input').isVisible(),true);
  }
  await reset.click();
  assert.equal(await q('#t-type').inputValue(),'입고');
  assert.deepEqual(await typeOptions(),newTypes);
  await page.evaluate(()=>{loadTxnToForm('legacy-사용');loadTxnToForm('qa-receipt');});
  assert.deepEqual(await typeOptions(),newTypes);
  assert.match(await q('#t-add-btn').innerText(),/수정 저장/);
  await checkActions('edit');
  await reset.click();
  assert.equal(await q('#t-add-btn').innerText(),'저장');
  await q('#t-type').focus();
  for(const id of ['t-stock-location','t-trader','t-product-managed']){
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.id),id);
  }
  await q('#t-trader').fill('가상 거래처');
  await page.evaluate(()=>selectManagedProduct('qa-product'));
  await page.waitForFunction(()=>document.activeElement.id==='t-lot');
  assert.equal(await q('#t-trader').inputValue(),'가상 거래처');
  await reset.click();
  await q('#t-search-trader').fill('미조회 검색어');
  await q('#t-note').fill('개별 거래 초안');
  await q('#t-weight').fill('3.5');
  await q('#t-price').fill('7800');
  assert.match(await q('#t-amount-preview').inputValue(),/27,300/);

  await switchTo('inbound');
  for(const id of ['bulk-in-product-apply','bulk-in-trader-common','bulk-in-meatwatch-lookup-all-btn'])assert(await q('#'+id).isVisible(),id);
  const rows=q('#bulk-inbound-tbody tr'),count=await rows.count();
  await q('#bulk-inbound-body').getByRole('button',{name:'+ 5행',exact:true}).click();
  await q('#bulk-in-price-common').fill('9750');
  await q('[onclick="applyBulkInboundPrice()"]').click();
  await rows.last().locator('.bulk-in-lot').fill('QA-LOT');
  await q('#bulk-inbound-toggle').click();
  assert(await q('#bulk-in-date').isHidden());
  await switchTo('outbound');
  for(const id of ['bulk-out-apply-trader','bulk-out-save-price-btn','bulk-out-save-btn'])assert(await q('#'+id).isVisible(),id);
  await q('.bulk-out-weight').first().fill('5.25');
  await q('.bulk-out-price-input').first().fill('8000');
  await switchTo('transfer');
  await q('#bulk-transfer-add').click();
  await q('.bulk-transfer-note').last().fill('이동 초안');
  assert(await q('#bulk-transfer-save-btn').isVisible());
  await page.locator('[data-workspace-page="p-schedule"]').click();
  await page.locator('[data-workspace-page="p-transactions"]').click();
  await check('transfer');
  assert.equal(await q('.bulk-transfer-note').last().inputValue(),'이동 초안');
  await switchTo('outbound');
  assert.equal(await q('.bulk-out-amount-cell').first().innerText(),'42,000');
  await switchTo('inbound');
  assert.equal(await rows.count(),count+5);
  assert.equal(await q('#bulk-in-price-common').inputValue(),'9750');
  assert.equal(await rows.last().locator('.bulk-in-price').inputValue(),'9750');
  assert.equal(await rows.last().locator('.bulk-in-lot').inputValue(),'QA-LOT');
  await switchTo('single');
  assert.equal(await q('#t-note').inputValue(),'개별 거래 초안');
  assert.match(await q('#t-amount-preview').inputValue(),/27,300/);
  assert.equal(await q('#t-search-trader').inputValue(),'미조회 검색어');
  for(const w of [1280,1366,1920,2560]){
    await page.setViewportSize({width:w,height:900});
    for(const mode of Object.keys(controls)){
      await switchTo(mode);
      assert(await q('#txn-entry-card').evaluate(el=>el.scrollWidth<=el.clientWidth),w+'px '+mode);
      for(const table of await q('.txn-entry-grid:visible, .bulk-transfer-table-wrap:visible').all()){
        assert(await table.evaluate(el=>el.scrollWidth<=el.clientWidth),w+'px '+mode+' table');
      }
    }
  }
  assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    const errors=[];
    page.setDefaultTimeout(5000);
    page.on('pageerror',error=>errors.push(error.message));
    await loadErp(page);
    await exercise(page);
    assert.deepEqual(errors,[]);
    console.log('PASS: compact transaction entry, two-row filters without horizontal scroll, mode switching and draft retention');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
