// Run with node tools/test-welstory-dispatch-stock.cjs. Only synthetic, offline ERP data.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..');
const chrome=process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe';

require('../welstory-model.js');
require('../welstory-catalog-model.js');
require('../welstory-dispatch-stock.js');
const {lookup}=DBMTWelstoryDispatchStock;
const makeItem=(code,cut,sku)=>({code,name:'(가상업체)부채살,'+cut+',호주산,5KG/BOX',unit:'BOX',
  links:[{product_id:sku,memos:['납품']}]});
const items=[makeItem('011','11MM슬라이스','a'),makeItem('001','1MM슬라이스','b'),makeItem('002','1MM큐브','c')];
const inventory={items,byProduct:new Map(['a','b','c'].map((k,i)=>[k,[{stockNote:'납품',stock:i+1}]]))};
const legacy={name:'가상업체 호주산 부채살 1mm 슬라이스',unit:'BOX',qty:1,boxKg:5};
assert.equal(lookup(legacy,inventory).current,2,'legacy name, size and unit');
assert.equal(lookup(legacy,inventory).short,true,'box conversion with no recorded total kg');
assert.equal(lookup({...legacy,name:'가상업체 호주산 부채살'},inventory),null,'ambiguous SKU');
assert.equal(lookup({...legacy,unit:'KG'},inventory),null,'wrong unit');
assert.equal(lookup({...legacy,itemCodes:['999']},inventory),null,'no fallback for unknown SKU');
assert.equal(lookup({...legacy,itemCodes:[]},inventory),null,'incomplete source codes');
assert.equal(lookup({...legacy,itemCodes:['002']},inventory).current,3,'code takes priority');
assert.equal(lookup({...legacy,itemCodes:['001','002','002']},inventory).current,5,'one stock total for a combined order');
assert.equal(lookup({...legacy,itemCodes:['001','999']},inventory),null,'no partial stock');
assert.equal(lookup({...legacy,itemCode:'011',boxKg:null},inventory).short,false,'unknown ordered kg');

(async()=>{
  const browser=await chromium.launch({headless:true,...(fs.existsSync(chrome)?{executablePath:chrome}:{})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:850}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>route.abort());
    await page.setContent('<!doctype html><html lang="ko"><body><main class="main"><div class="tab-panel active" id="p-welstory-dispatch"></div></main></body></html>');
    for(const style of ['main','welstory-management','welstory-catalog','welstory-dispatch'])
      await page.addStyleTag({path:path.join(repo,'styles',style+'.css')});
    for(const script of ['ledger-model','stock-ledger','welstory-model','welstory-catalog-model','welstory-catalog-match',
      'welstory-catalog-review','welstory-catalog','welstory-dispatch-stock','welstory-dispatch'])
      await page.addScriptTag({path:path.join(repo,script+'.js')});
    await page.evaluate(()=>{
      const product={id:'a',name:'부채살(작업)',origin:'호주산',kind:'제품',productCode:'A1'};
      const receipt=(id,weight,stockNote)=>({id,type:'생산입고',product:product.name,labelProductId:product.id,
        date:'2026-12-10',origin:product.origin,stockRowId:id,stockLocation:'가공장',lot:'LOT-'+id,weight,stockNote});
      const ledger=[receipt('A',6.01,'예시 큐 브'),receipt('B',3.98,'예시 큐브'),receipt('C',8,'슬라이스'),
        {...receipt('D',2,'슬라이스'),lot:'LOT-C'}];
      const item=(code,memo)=>({code,name:'(예시)부채살 '+memo,unit:'BOX',spec:'5KG/BOX',
        links:memo?[{product_id:product.id,memos:[memo]}]:[]});
      const items=[item('0001','큐브'),item('0002','슬라이스'),item('0003','찹스테이크'),item('0004','')];
      const summary=['0001','0002','0003','0004','9999'].map((code,i)=>({
        name:'출고품 '+i,itemCodes:[code],allocations:'평택 1 2 BOX',pack:'5K × 2박스',qty:2,unit:'BOX',boxKg:5,kg:10
      }));
      window.qa={session:'TEST',catalogError:false,ledger,unexpected:[]};
      window.DBMTAuth={getSessionToken:()=>qa.session,isPersonal:()=>!!qa.session,
        can:(menu,action)=>menu==='welstory_management'&&action==='view'};
      window.sbRpc=async name=>{
        if(name==='dbmt_erp_get_welstory_dispatch')
          return {ok:true,snapshot:{checkedAt:Date.now(),totalKg:50,summary}};
        if(name==='dbmt_erp_get_welstory_catalog'){
          if(qa.catalogError)throw Error('mock catalog unavailable');
          return structuredClone({ok:true,items,products:[product],ledger});
        }
        qa.unexpected.push(name);
        throw Error('Unexpected RPC');
      };
      return DBMTWelstoryDispatch.open('menu');
    });

    const rows=page.locator('[data-wsr=body] tr');
    const cell=i=>rows.nth(i).locator('td:last-child');
    const stock=i=>cell(i).locator('button.wsr-stock');
    const lots=page.locator('dialog[data-wsr=lots]');
    assert.equal(await page.locator('.wsr-table th:last-child').innerText(),'현재고');
    assert.equal(await rows.count(),5);
    assert.equal(await stock(0).innerText(),'9.99 kg');
    const short=await stock(0).evaluate(button=>{
      const css=getComputedStyle(button);
      const [r,g,b]=css.color.match(/\d+/g).map(Number);
      return !!button.closest('.wsr-short')&&r>g&&r>b&&Number(css.fontWeight)>=700;
    });
    assert(short,'2 × 5 kg demand exceeds 9.99 kg by 0.01 kg, displayed bold red');
    assert.equal(await stock(1).innerText(),'10 kg');
    assert.equal(await rows.nth(1).locator('.wsr-short').count(),0,'exactly enough stock');
    assert.equal(await stock(2).innerText(),'0 kg');
    assert.equal(await rows.nth(2).locator('.wsr-short').count(),1);
    for(const i of [3,4]){
      assert.match(await cell(i).innerText(),/미연결/);
      assert.equal(await stock(i).count(),0,'unmapped items are not zero stock');
    }
    await stock(0).click();
    await lots.waitFor({state:'visible'});
    const detail=await lots.innerText();
    for(const term of ['LOT-A','LOT-B','가공장','예시 큐브','6.01','3.98'])assert(detail.includes(term),term);
    assert(!detail.includes('LOT-C'),'excludes other preparation notes on the same product');
    await lots.getByRole('button',{name:'닫기',exact:true}).last().click();
    await stock(1).click();
    assert.match(await lots.locator('tr').filter({hasText:'LOT-C 합계'}).innerText(),/10 kg/);
    await page.keyboard.press('Escape');
    await stock(2).click();
    await lots.waitFor({state:'visible'});
    assert(!(await lots.innerText()).includes('LOT-A'),'empty stock has its own detail');
    await page.keyboard.press('Escape');
    await lots.waitFor({state:'hidden'});

    await page.evaluate(()=>{qa.ledger[0].weight=7;return DBMTWelstoryDispatch.open('resume');});
    assert.equal(await stock(0).innerText(),'10.98 kg');
    assert.equal(await rows.nth(0).locator('.wsr-short').count(),0);
    await page.evaluate(()=>{
      qa.catalogError=true;
      document.querySelector('[data-wsr=date]').value='2026-12-23';
      return DBMTWelstoryDispatch.open('menu');
    });
    assert.equal(await rows.count(),5,'catalog failure does not hide the orders');
    assert.equal(await stock(0).count(),0,'no stale quantity on failed refresh');
    await page.evaluate(()=>{qa.session='';DBMTWelstoryDispatch.applyPermissions();});
    assert.equal(await rows.count(),0);
    assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
    assert.deepEqual(errors,[]);
    console.log('PASS: current stock, box conversion, strict shortage, lot details, unmapped items, refresh, failure and logout');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
