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
    for(const js of ['ledger-model','stock-ledger','welstory-model','welstory-catalog-model','welstory-catalog-match','welstory-catalog-review','welstory-catalog']){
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
    // The matching sheet is separate from normal editing. Applying a draft must
    // never post the single-item RPC or check the row on the operator's behalf.
    await page.evaluate(()=>{
      const previous=window.sbRpc;
      const item=(code,name,links=[])=>({code,name,spec:'2KG*5PAC/BOX',unit:'BOX',revision:1,links});
      const link={product_id:'a',memos:['가상']};
      const spec=(id,cut,preset)=>({id,trader:'가상',material:'삼겹살(작업)',origin:'국내산',cutting_spec:cut,inner_packaging_spec:'2KG 진공',outer_packaging_spec:'2KG*5PAC/BOX',sales_products:[{id:'a',name:'삼겹살(작업)'}],presets:[preset]});
      qa.items=[item('001','(가상)삼겹살(제육용),국내산,30*60*3MM'),item('002','(가상)삼겹살,국내산,20MM큐브'),item('003','(가상)삼겹살,국내산,2MM슬라이스'),
        item('004','(미등록)다른품목'),item('005','(가상)삼겹살(제육),국내산',[link])];
      qa.batch=[];qa.writes=[];
      window.sbRpc=async (name,body)=>{
        if(name==='dbmt_erp_get_welstory_catalog_candidates'){
          const {items,products}=await previous('dbmt_erp_get_welstory_catalog',{p_product_ids:[]});
          return {ok:true,items,products,specs:[spec('s1','3*30*60mm 제육','가상(제육)'),spec('s2','20mm큐브','가상(큐브)'),spec('s3','3mm슬라이스','가상(슬라이스)')]};
        }
        if(name==='dbmt_erp_save_welstory_catalog_links'){
          qa.batch.push(body);
          if(qa.fail)throw Error('저장 오류 예시');
          const result={ok:true,saved:[],skipped:[]};
          for(const r of body.p_rows){
            const i=qa.items.find(i=>i.code===r.code);
            if(i.links.length||i.revision!==r.revision)result.skipped.push(r.code);
            else{i.links=r.links;i.revision++;result.saved.push(r.code);}
          }
          return result;
        }
        return previous(name,body);
      };
      return DBMTWelstoryCatalog.open();
    });
    const review=k=>page.locator('[data-review="'+k+'"]'),choice=code=>page.locator('[data-check="'+code+'"]');
    const adjust=code=>page.locator('[data-adjust="'+code+'"]');
    await field('suggest').click();
    assert.equal(await review('rows').locator('[data-match]').count(),4);
    assert.equal(await choice('005').count(),0);
    assert.equal(await review('rows').locator(':checked[type=checkbox]').count(),0);
    assert(await choice('004').isDisabled());
    assert(await review('save').isDisabled());
    assert.match(await page.locator('[data-match="001"]').innerText(),/가상\(제육\)/);
    assert.match(await page.locator('[data-match="003"]').innerText(),/확인 필요/);
    await shot('review');
    await review('filter').selectOption('none');
    await adjust('004').click();
    await field('search').fill('원물');await btn('add').click();await field('save').click();
    assert.equal(await choice('004').isChecked(),false);
    assert.match(await page.locator('[data-match="004"]').innerText(),/전체 재고/);
    await adjust('001').click();
    assert.equal(await memo.inputValue(),'가상(제육)');
    await btn('unlink').click();
    await field('search').fill('B2');await btn('add').click();
    await memo.fill('제육');await field('save').click();
    assert.equal(await choice('001').isChecked(),false);
    assert.match(await page.locator('[data-match="001"]').innerText(),/B2/);
    assert.deepEqual(await page.evaluate(()=>[qa.batch.length,qa.writes.length]),[0,0]);
    await review('query').fill('B2');
    await review('all').check();
    assert(await choice('004').isChecked());assert(await choice('001').isChecked());
    await choice('004').uncheck();
    await review('query').fill('큐브');
    await choice('002').check();
    assert.match(await review('selection').innerText(),/선택 2건.*숨김 1건/);
    await review('filter').selectOption('checked');await review('query').fill('');
    assert.equal(await review('rows').locator('tr').count(),2);
    page.once('dialog',d=>d.dismiss());await review('save').click();
    assert.equal(await page.evaluate(()=>qa.batch.length),0);
    await page.evaluate(()=>{qa.fail=true;});
    page.once('dialog',d=>d.accept());await review('save').click();
    assert.match(await review('message').innerText(),/저장 오류/);
    assert(await choice('001').isChecked());
    await page.evaluate(()=>{qa.fail=false;qa.items[1].links=[{product_id:'b',memos:['다른 사용자']}];});
    page.once('dialog',d=>d.accept());await review('save').click();
    assert.match(await review('message').innerText(),/1건 저장 완료.*1건 제외.*002/);
    const submitted=await page.evaluate(()=>qa.batch[1].p_rows);
    assert.deepEqual(submitted.map(r=>r.code),['001','002']);
    assert.deepEqual(submitted[0],{code:'001',revision:1,links:[{product_id:'b',memos:['제육']}]});
    assert.deepEqual(await page.evaluate(()=>qa.items.map(i=>i.links[0]?.memos[0]||'')),['제육','다른 사용자','','','가상']);
    page.once('dialog',d=>d.accept());await review('close').click();
    await btn('reset').click();
    assert.equal(await page.locator('[data-action=stock]').count(),3);
    await field('suggest').click();
    assert.equal(await review('rows').locator('[data-match]').count(),2);
    const alternate=page.locator('[data-choice="003"]');
    const alternateIndex=await alternate.locator('option').evaluateAll(nodes=>nodes.findIndex(n=>n.textContent.includes('큐브')));
    assert(alternateIndex>0);
    await alternate.selectOption(String(alternateIndex));
    assert.match(await page.locator('[data-match="003"]').innerText(),/가상\(큐브\)/);
    assert.equal(await choice('003').isChecked(),false);
    await choice('003').check();
    await review('clear').click();
    assert(await review('save').isDisabled());
    await adjust('003').click();
    assert.equal(await memo.inputValue(),'가상(큐브)');
    await page.evaluate(()=>{qa.edit=false;DBMTWelstoryCatalog.applyPermissions();});
    assert(await field('suggest').isHidden());
    assert(await field('dialog').isHidden());
    assert.equal(await page.evaluate(()=>qa.batch.length),2);
    assert(await review('rows').isHidden());
    assert.equal(await review('rows').locator('tr').count(),0);
    assert(await field('create').isHidden());assert.equal(await btn('edit').count(),0);
    await page.evaluate(()=>{qa.hold=true;DBMTWelstoryCatalog.open();});
    await page.evaluate(()=>{qa.session='';DBMTWelstoryCatalog.applyPermissions();qa.release();});
    assert.equal(await rows.count(),0);
    assert.deepEqual(failed,[]);
    console.log('PASS catalog filters, mapping, preview, permissions and late responses. Review drafts, checked-only batch, retries and concurrent links.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
