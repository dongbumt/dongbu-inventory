// Exercise the original editors offline. Only the persistence and login layers are mocked.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
function section(start,end){
  const i=html.indexOf(start),j=html.indexOf(end,i+start.length);
  assert(i>=0&&j>i,start);
  return html.slice(i,j);
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1400,height:920}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(3500);
    await page.route('**/*',r=>r.abort());
    await page.setContent('<!doctype html><html lang="ko"><main class="main"></main></html>');
    await page.evaluate(markup=>{
      const t=document.createElement('template');
      t.innerHTML=markup;
      for(const id of ['p-product-specs','p-prices','p-expense'])
        document.querySelector('main').append(t.content.querySelector('#'+id));
    },html);
    for(const file of ['main','product-specs','expense-stores','sheet-entry','sheet-other'])
      await page.addStyleTag({path:path.join(root,'styles',file+'.css')});
    await page.addScriptTag({content:`
      var today='2026-12-22', prices=[], expenseList=[], _editExpId=null, priceSortKey='product',priceSortDir='asc';
      var labelProducts=[{name:'시험 제품',id:'mock',origin:'국내산',kind:'제품',brand:'예시'}];
      var write=true, saves=[], dialogs=[], picked=0;
      var DBMTAuth={isPersonal:()=>true,getSessionToken:()=>'test',can:(menu,action)=>action==='view'||write};
      var priceKey=v=>String(v||'').trim(),samePriceText=(a,b)=>priceKey(a)===priceKey(b),ensurePriceId=x=>x;
      function openTxnProductPicker(){picked++}
      function savePriceRows(){saves.push('price')}
      function saveExpenses(){saves.push('expense')}
      function toast(){}function queueAppDataChangeDetail(){}function dataChangeDateLabel(v){return v;}
      window.confirm=msg=>{dialogs.push(msg);return false};
      async function sbRpc(name,params){
        if(name==='dbmt_erp_get_expense_store_exclusions')return {ok:true,stores:[]};
        if(name==='dbmt_erp_get_product_specs')return {ok:true,specs:[]};
        if(name==='dbmt_erp_save_product_spec'){
          saves.push('spec');return {ok:true,spec:{...params.p_record,id:'saved',revision:1}};
        }
        throw Error('unexpected RPC '+name);
      }
    `+section('function htmlEscape(value)','// ── 앱데이터 레지스트리')+
        section('function normalizeOriginName(value)','function refreshTxnManagedProductControls(')+
        section('function ensurePriceProductSourceReady(','function deletePrice(')+
        section('function expSetThisMonth(','function parsePdfStatement(')});
    for(const file of ['product-specs','expense-stores','sheet-entry','sheet-other'])
      await page.addScriptTag({path:path.join(root,file+'.js')});
    await page.evaluate(()=>{clearExpenseForm();renderExpenses();renderPrices();return DBMTProductSpecs.init()});
    const q=sel=>page.locator(sel);
    const mode=async m=>q('.active [data-sheet-mode="'+m+'"]').click();
    const open=async id=>page.evaluate(id=>document.querySelectorAll('main>.tab-panel').forEach(p=>p.classList.toggle('active',p.id===id)),id);
    const paste=async(selector,tsv)=>{
      await q(selector).focus();
      await q(selector).evaluate((el,value)=>{
        const d=new DataTransfer();d.setData('text/plain',value);
        el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));
      },tsv);
    };
    const focused=()=>page.evaluate(()=>document.activeElement.id);

    await open('p-product-specs');
    await q('#spec-trader').fill('임시 거래처');
    await mode('excel');
    await q('#spec-distribution-choice').selectOption('__custom__');
    await q('#spec-distribution').fill('가상유통');
    await q('#spec-distribution').press('Tab');
    assert.equal(await focused(),'spec-material','the read-only picker remains keyboard accessible');
    await q('#spec-material').press('Enter');
    assert.equal(await page.evaluate(()=>picked),1,'native material picker');
    await page.evaluate(()=>DBMTProductSpecs.selectMaterial('mock'));
    await paste('#spec-brand','수정 브랜드\t호주산\t1mm\t1kg\t5팩\t34.5\t12,300\t61,500\t포장');
    assert.equal(await q('#spec-price-box').inputValue(),'61500');
    await paste('#spec-material','다른 제품\t잘못된 브랜드');
    assert.equal(await q('#spec-material-product-id').inputValue(),'mock');
    assert.equal(await q('#spec-brand').inputValue(),'수정 브랜드');
    await mode('legacy');
    assert.equal(await q('#spec-trader').inputValue(),'임시 거래처');
    assert.equal(await q('#spec-monthly-usage').inputValue(),'34.5');
    await mode('excel');
    await q('#spec-price-kg').press('Control+s');
    await q('#spec-rows td:nth-child(10)').dblclick();
    assert.equal(await focused(),'spec-price-kg');
    assert.equal(await q('#spec-price-kg').inputValue(),'12300');
    assert.equal(await q('#spec-distribution').inputValue(),'가상유통');
    await page.evaluate(()=>{write=false;DBMTProductSpecs.applyPermissions()});
    assert(await q('#spec-editor').isHidden());
    await page.evaluate(()=>{write=true;DBMTProductSpecs.applyPermissions()});

    await open('p-prices');await mode('excel');
    await paste('#pr-product','미등록\t한국\t업체\t123');
    assert.equal(await q('#pr-price').inputValue(),'','unknown product blocks entire range');
    await paste('#pr-trader','임시 업체\t8,000');
    await q('#pr-price').press('Control+s');
    await q('#pr-price').press('Control+z');
    assert.equal(await q('#pr-trader').inputValue(),'','a failed submit preserves undo');
    await paste('#pr-product','시험 제품\t국내산\t업체\t12,345');
    assert.equal(await q('#pr-price').inputValue(),'12345');
    await q('#pr-price').press('Control+z');
    assert.equal(await q('#pr-product').inputValue(),'');
    await paste('#pr-product','시험 제품\t국내산\t<b>업체</b>\t12,345');
    await q('#pr-price').press('Control+s');
    assert.equal(await page.evaluate(()=>prices[0].price),12345);
    assert.equal(await q('#price-body td:nth-child(3)').innerText(),'<b>업체</b>');
    assert.equal(await q('#price-body b').count(),0);
    await q('#price-body td:nth-child(4)').dblclick();
    assert.equal(await focused(),'pr-price');
    await mode('legacy');
    assert.equal(await q('#pr-edit-idx').inputValue(),'0');

    await open('p-expense');await mode('excel');
    await q('#exp-store').fill('<b>구매처</b>');
    assert(await q('#exp-store-popup').isVisible());
    await q('#exp-store-toggle').click();
    assert(await q('#exp-store-popup').isHidden());
    await paste('#exp-item','종이\t1,000\n가위\t2,000');
    assert.equal(await q('#exp-item').inputValue(),'','single-record forms reject extra rows without partial changes');
    await paste('#exp-item','<b>가상 포장비</b>\t-1,200\t<i>환불</i>');
    assert.equal(await q('#exp-amount').inputValue(),'-1200');
    await q('#exp-item').press('Enter');
    assert.equal(await focused(),'exp-amount');
    await q('#exp-amount').press('Control+s');
    assert.equal(await page.evaluate(()=>expenseList[0].amount),-1200);
    assert.equal(await q('#exp-body td:nth-child(4)').innerText(),'<b>구매처</b>');
    assert.equal(await q('#exp-body td:nth-child(6)').innerText(),'<b>가상 포장비</b>');
    assert.equal(await q('#exp-body b,#exp-body i').count(),0);
    await page.evaluate(()=>{write=false});
    await q('#exp-item').fill('임시 내용');
    await q('#exp-amount').fill('5500');
    await q('#exp-amount').press('Control+s');
    await q('#exp-body td:nth-child(7)').dblclick();
    assert.equal(await q('#exp-item').inputValue(),'임시 내용');
    assert.equal(await page.evaluate(()=>dialogs.length),0);
    await page.evaluate(()=>{write=true});
    await q('#exp-body td:nth-child(7)').dblclick();
    assert.equal(await page.evaluate(()=>dialogs.length),1);
    assert.equal(await q('#exp-item').inputValue(),'임시 내용','declining an edit protects the draft');
    await q('#p-expense button[onclick^="clearExpenseForm("]').click();
    await q('#exp-body td:nth-child(7)').dblclick();
    assert.equal(await focused(),'exp-amount');
    assert.equal(await q('#exp-note').inputValue(),'<i>환불</i>');
    assert.deepEqual(await page.evaluate(()=>saves),['spec','price','expense']);
    assert.deepEqual(errors,[]);
    console.log('PASS: single-record mode, product picker, permissions, TSV, expense refund, price validation, edit targeting and native saves.');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
