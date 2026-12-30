// Run the real ERP transaction panel against fictional data, with all external requests blocked.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..'),origin='https://txn-sheet.test';
async function serve(route){
  const url=new URL(route.request().url());
  if(url.origin!==origin)return route.abort();
  const name=url.pathname.slice(1)||'index.html';
  if(name==='m02-auth.js')return route.fulfill({contentType:'text/javascript',body:
    "window.DBMTAuth={isPersonal:()=>true,canOpenPage:()=>true,getSessionToken:()=>'test',can:()=>true,canAction:()=>true,auditIdentity:()=>({userId:'test'})}"});
  const file=path.resolve(repo,name);
  if(!file.startsWith(repo+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
  return route.fulfill({path:file});
}
async function paste(cell,tsv){
  await cell.focus();
  await cell.evaluate((input,text)=>{
    const data=new DataTransfer();
    data.setData('text/plain',text);
    input.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
  },tsv);
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',d=>d.dismiss());
    await page.route('**/*',serve);
    await page.goto(origin);
    await page.evaluate(()=>{
      document.body.classList.remove('erp-auth-locked');
      document.getElementById('m02-login-modal').classList.add('hidden');
      document.querySelectorAll('.tab-panel').forEach(panel=>panel.classList.toggle('active',panel.id==='p-transactions'));
      labelProducts=[{id:'mock',name:'가상상품',origin:'국내산'}];
      window.saves=[];
      window.DBMTInventorySync={beforeSave:async mode=>{saves.push(mode);return false;}};
    });
    const panel=page.locator('#p-transactions');
    const mode=m=>panel.locator('[data-sheet-mode="'+m+'"]').click();
    const tab=m=>panel.locator('[data-txn-mode="'+m+'"]').click();
    const cell=(name,i=0)=>panel.locator('tbody .bulk-'+name).nth(i);
    assert.equal(await panel.locator('.sheet-txn-summary').count(),0);
    await mode('excel');
    await cell('in-lot').waitFor();
    await page.evaluate(()=>selectBulkProduct(document.querySelector('#bulk-inbound-tbody .bulk-in-product'),'mock'));
    await paste(cell('in-lot'),'00123\t0\t4.5\t1,200\t가상\n00456\t\t1.25\t200\t소포장');
    assert.equal(await cell('in-lot').inputValue(),'00123');
    assert.equal(await cell('in-box-count').inputValue(),'0');
    assert.equal(await cell('in-box-count',1).inputValue(),'');
    assert.equal(await cell('in-note',1).inputValue(),'소포장');
    await page.waitForFunction(()=>document.querySelector('#bulk-inbound-body .sheet-txn-summary').textContent.includes('5,650원'));
    await cell('in-weight').press('Enter');
    assert(await cell('in-weight',1).evaluate(e=>e===document.activeElement));
    await cell('in-weight',1).press('Tab');
    assert(await cell('in-price',1).evaluate(e=>e===document.activeElement));
    await cell('in-meatwatch-expiry').evaluate(e=>e.value='2027-12-01');
    await paste(cell('in-lot'),'NEW\t2\nTWO\t4');
    await paste(cell('in-product'),'잘못된 품목\n다른 품목');
    assert.equal(await cell('in-lot').inputValue(),'00123');
    assert.equal(await cell('in-lot',1).inputValue(),'00456');
    assert.equal(await cell('in-meatwatch-expiry').inputValue(),'2027-12-01');
    assert.equal(await cell('in-product-id').inputValue(),'mock');
    await mode('legacy');
    assert.equal(await page.evaluate(()=>currentTxnEntryMode()),'single');
    await tab('inbound');
    assert.equal(await cell('in-weight').inputValue(),'4.5');
    await tab('outbound');
    await page.evaluate(()=>{
      document.getElementById('bulk-out-date').value='2026-12-30';
      transactionAppliedFilters={...readTransactionSearchFilters(),ft:'입고',exactDate:'2026-12-30'};
      traderInfoMap={'가상거래처':{tradeType:'매출'},'등록업체':{tradeType:'매출'},'신규업체':{tradeType:'매출'}};
      const product={product:'가상상품',origin:'국내산'};
      prices=[{...product,trader:'등록업체',price:1700}];
      const shipment={...product,type:'출고',weight:2,trader:'가상거래처',date:'2026-12-29',price:1200,amount:2400};
      transactions=userTransactions=[
        {...shipment,id:'latest'},
        {...shipment,id:'earlier',date:'2026-12-28',price:1000,amount:2000},
        {...shipment,id:'listed',trader:'등록업체'},
        {...shipment,id:'pda',date:'2026-12-30',price:0,amount:0,_pdaAction:'ship'},
        {...shipment,id:'future',date:'2026-12-31',price:3000,amount:6000}
      ];
      const stock={...product,key:'orig',stockLocation:'가공장',stock:5,stockBoxes:3,lot:'LOT-001'};
      selectBulkOutboundStock(document.querySelector('.bulk-out-stock-input'),stock.key,stock);
    });
    await mode('excel');
    const trader=async prefix=>{
      await cell('out-trader').fill(prefix);
      await cell('out-trader').press('Enter');
    };
    await trader('등록');
    assert.equal(await cell('out-price-input').inputValue(),'1700','price list wins over prior shipment');
    await trader('신규');
    assert.equal(await cell('out-price-input').inputValue(),'','no match clears the old automatic price');
    await trader('가상');
    assert.equal(await cell('out-trader').inputValue(),'가상거래처');
    assert.equal(await cell('out-price-input').inputValue(),'1200','latest priced shipment through the selected date regardless of list filters');
    assert.equal(await cell('out-amount-cell').innerText(),'6,000');
    await page.waitForFunction(()=>document.querySelector('#bulk-outbound-body .sheet-txn-summary').textContent.includes('6,000원'));
    await paste(cell('out-box-count'),'2\t7.5\t2,100');
    assert.equal(await cell('out-amount-cell').innerText(),'15,750');
    assert.match(await cell('out-weight').getAttribute('title'),/-2.50/);
    await page.keyboard.press('Control+z');
    assert.equal(await cell('out-weight').inputValue(),'5.00');
    assert.equal(await cell('out-price-input').inputValue(),'1200');
    assert.match(await cell('out-price-input').getAttribute('title'),/최근 출고단가.*2026-12-29/);
    assert.notEqual(await cell('out-price-input').getAttribute('data-manual'),'1');
    await paste(cell('out-weight'),'5\t0');
    await trader('등록');
    assert.equal(await cell('out-price-input').inputValue(),'0','a manually pasted free shipment remains free');
    assert.equal(await cell('out-amount-cell').innerText(),'0');
    await paste(cell('out-stock-input'),'임의 품목\n임의 품목');
    assert.equal(await cell('out-key').inputValue(),'orig');
    await cell('out-weight').press('Control+s');
    await tab('transfer');
    await page.evaluate(()=>{
      const stock={key:'move-1',product:'가상상품',stockLocation:'가공장',stock:8,currentWeight:8,lot:'LOT-002'};
      DBMTBulkTransfer.selectStock(document.querySelector('.bulk-transfer-stock'),stock);
    });
    await paste(cell('transfer-boxes'),'1\t3.7\t가상 이동');
    assert.equal(await cell('transfer-note').inputValue(),'가상 이동');
    assert.match(await panel.locator('#bulk-transfer-total').innerText(),/3.70 KG/);
    await paste(cell('transfer-stock'),'다른 재고\n두번째');
    assert.equal(await cell('transfer-stock').getAttribute('data-stock-key'),'move-1');
    await cell('transfer-weight').press('Control+s');
    assert.deepEqual(await page.evaluate(()=>saves),['bulk','transfer'],'stock checks precede saves');
    await mode('legacy');
    assert.equal(await cell('transfer-weight').inputValue(),'3.7');
    assert.equal(await panel.locator('.sheet-txn-summary').count(),0);
    await tab('single');
    await panel.locator('#t-note').fill('작성 중');
    await mode('excel');
    assert.equal(await page.evaluate(()=>currentTxnEntryMode()),'single');
    assert.equal(await panel.locator('#t-note').inputValue(),'작성 중');
    assert.deepEqual(errors,[]);
    console.log('PASS: transaction grid, outbound price list and shipment history, manual price, draft preservation, protected receipts and stock IDs, totals, undo and pre-save stock checks');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
