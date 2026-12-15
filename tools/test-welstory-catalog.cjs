// Browser checks use a local ERP shell and synthetic stock only. No live writes.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..');
const index=fs.readFileSync(path.join(repo,'index.html'),'utf8');
assert.match(index,/data-nav-group="welstory"[^]*?id="nav-welstory-catalog">📋 납품품목정보/);
assert.match(index,/case 'p-welstory-catalog':\s+asyncTask = DBMTWelstoryCatalog.open\(reason\)/);
assert.match(fs.readFileSync(path.join(repo,'m02-auth.js'),'utf8'),/'nav-welstory-catalog':'welstory_management'/);
const shots=process.env.WS_ARTIFACTS;
const chrome=process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
(async()=>{
  const browser=await chromium.launch({headless:true,...(fs.existsSync(chrome)?{executablePath:chrome}:{})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:825}});
    page.setDefaultTimeout(4500);
    const failed=[];
    page.on('pageerror',error=>failed.push(error.message));
    await page.setContent('<html lang="ko"><body><main class="main"><div class="tab-panel active" id="p-welstory-catalog"></div></main></body></html>');
    for(const style of ['main','welstory-management','welstory-catalog'])await page.addStyleTag({path:path.join(repo,'styles',style+'.css')});
    for(const js of ['ledger-model','stock-ledger','welstory-model','welstory-catalog-model','welstory-catalog']){
      assert(index.includes('src="'+js+'.js?'));
      await page.addScriptTag({path:path.join(repo,js+'.js')});
    }
    await page.evaluate(()=>{
      window.qa={session:'TEST',edit:true,view:true,writes:[],items:Array.from({length:77},(_,i)=>({
        code:'00012345'+String(i).padStart(2,'0'),name:i?'(가상)수육용 / 냉장, 국내산, 1KG 포장 (납품용) '+i:'(예시)삼겹살(제육) <b>신규</b>',
        spec:i?'2KG*3PAC/BOX':'1.5*1.5*4CM,3KG/BOX',unit:i?'KG':'BOX',revision:1,links:[]
      }))};
      const products=[
        {id:'a',kind:'제품',name:'삼겹살(작업)',productCode:'A1',brand:'가상',origin:'국내산'},
        {id:'b',kind:'원료육',name:'삼겹살',productCode:'B2',brand:'샘플',origin:'국내산'},
        {id:'c',kind:'제품',name:'삼겹살(작업)',productCode:'C3',isActive:false}
      ];
      const receipt=(id,sku,weight,stockNote)=>({id,weight,stockNote,type:'입고',product:sku.name,labelProductId:sku.id,
        origin:sku.origin,stockRowId:id,stockLocation:'가공장',lot:'QA'+id,date:'2026-12-10'});
      const ledger=[receipt('1',products[0],6.41,'예 시 (제육)'),receipt('2',products[0],13,'갈비'),receipt('3',products[1],10,'제육')];
      window.DBMTAuth={getSessionToken:()=>qa.session,isPersonal:()=>!!qa.session,can:(menu,action)=>menu==='welstory_management'&&(action==='view'?qa.view:qa.edit)};
      window.sbRpc=async(name,body)=>{
        if(name==='dbmt_erp_get_welstory_catalog'){
          if(qa.hold)await new Promise(resolve=>{qa.release=resolve;});
          if(qa.error)throw Error('재고 조회 실패');
          const ids=new Set([...qa.items.flatMap(i=>i.links.map(l=>l.product_id)),...body.p_product_ids]);
          return structuredClone({ok:true,items:qa.items,products,ledger:ledger.filter(r=>ids.has(r.labelProductId))});
        }
        if(name!=='dbmt_erp_save_welstory_catalog_item')throw Error('wrong RPC');
        qa.writes.push(body);
        const found=qa.items.find(i=>i.code===body.p_code);
        if((found?.revision||0)!==body.p_revision)throw Error('다른 사용자 수정');
        const item={code:body.p_code,name:body.p_name,spec:body.p_spec,unit:body.p_unit,revision:body.p_revision+1,links:body.p_links};
        if(found)Object.assign(found,item);else qa.items.push(item);
        return {ok:true,item};
      };
      return DBMTWelstoryCatalog.open();
    });
    const field=k=>page.locator('[data-wc="'+k+'"]'),btn=k=>page.locator('[data-action="'+k+'"]').first();
    const memo=page.locator('[data-memo]'),rows=field('rows').locator('tr.wc-start');
    const shot=async name=>{if(shots){fs.mkdirSync(shots,{recursive:true});await page.screenshot({path:path.join(shots,name+'.png')});}};
    assert.equal(await rows.count(),77);
    assert.equal(await field('rows').locator('b').count(),0);
    await field('unit-filter').selectOption('BOX');assert.equal(await rows.count(),1);
    await btn('edit').click();
    assert(await field('code').evaluate(el=>el.readOnly));
    await field('search').fill('삼겹살');
    assert.equal(await field('choice').locator('option').count(),3);
    await field('choice').selectOption('a');
    await btn('add').click();
    assert.equal(await memo.count(),1);
    assert.equal(await page.locator('.wc-memos option').count(),2);
    assert.match(await field('preview').innerText(),/19.41 kg/);
    await memo.fill('예시');await btn('add-memo').click();await memo.last().fill('제육');
    assert.match(await field('preview').innerText(),/6.41 kg/);
    await memo.last().fill('예 시');await field('save').click();
    assert.match(await field('feedback').textContent(),/중복/);
    await memo.last().fill('제육');
    await field('search').fill('원물');
    assert.equal(await field('choice').inputValue(),'b');
    await page.evaluate(()=>{qa.error=true;});
    await btn('add').click();
    assert(await field('save').isDisabled());
    await page.evaluate(()=>{qa.error=false;});
    await btn('retry').click();
    assert.match(await field('preview').innerText(),/16.41 kg/);
    await shot('editor');
    await page.setViewportSize({width:390,height:820});
    assert(await field('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot('narrow');
    await page.setViewportSize({width:1440,height:825});
    await field('save').click();
    const calls=await page.evaluate(()=>qa.writes);
    assert.equal(calls.length,1);
    assert.deepEqual(calls[0].p_links,[{product_id:'a',memos:['예시','제육']},{product_id:'b',memos:[]}]);
    assert.equal(calls[0].p_code,'0001234500');
    await btn('reset').click();
    await shot('list');
    assert.equal(await btn('stock').textContent(),'16.41 kg');
    await btn('stock').click();
    assert.match(await field('body').innerText(),/QA1/);
    assert.doesNotMatch(await field('body').innerText(),/QA2/);
    await btn('close').click();
    await field('query').fill('샘플 제육');
    assert.equal(await rows.count(),1);
    await btn('edit').click();
    assert.equal(await memo.count(),3);
    await btn('unlink').click();await field('save').click();
    assert.equal(await btn('stock').textContent(),'10 kg');
    await btn('edit').click();await btn('unlink').click();
    page.once('dialog',dialog=>dialog.accept());
    await field('save').click();
    await btn('reset').click();
    assert.equal(await page.locator('[data-action="stock"]').count(),0);
    await btn('create').click();
    for(const [k,v] of Object.entries({code:'0001234500',name:'품목',unit:'PAC',spec:'300g'}))await field(k).fill(v);
    await field('save').click();
    assert.match(await field('feedback').innerText(),/등록된/);
    await field('code').fill('0001239999');
    await field('save').click();
    await field('filter').selectOption('no');
    assert.equal(await rows.count(),78);
    await page.evaluate(()=>{qa.edit=false;DBMTWelstoryCatalog.applyPermissions();});
    assert(await field('create').isHidden());assert.equal(await btn('edit').count(),0);
    await page.evaluate(()=>{qa.hold=true;DBMTWelstoryCatalog.open();});
    await page.evaluate(()=>{qa.session='';DBMTWelstoryCatalog.applyPermissions();qa.release();});
    assert.equal(await rows.count(),0);
    assert.deepEqual(failed,[]);
    console.log('PASS catalog filters, mapping, preview, retry, duplicate prevention, unlink, creation, permissions and late responses');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
