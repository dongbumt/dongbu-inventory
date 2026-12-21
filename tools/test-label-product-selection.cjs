// Isolated live DOM/RPC/printer fixtures. No real ERP or serial access.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),vm=require('node:vm');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-product-picker-'));
const pure={window:{}};vm.runInNewContext(fs.readFileSync(path.join(repo,'label-product-selection.js'),'utf8'),pure);
const model=pure.window.DBMTLabelProducts;
assert.deepEqual([...model.useSpecs({useSpec:'구 규격',useSpecs:[' 5 mm ','5 mm','  ','7 mm']})],['5 mm','7 mm']);
assert.deepEqual([...model.useSpecs({useSpec:'구 규격',useSpecs:[]})],[]);
assert.equal(model.resolveUseSpec({labelProductId:'p',useSpecByProduct:{p:''}},{id:'p',useSpec:'기본'}),'');
assert.equal(model.resolveUseSpec({labelProductId:'p',useSpecByProduct:{p:'기존 선택'}},null),'기존 선택');
assert.equal(model.resolveUseSpec({labelProductId:'p',useSpecByProduct:{p:'기존 선택'}},{id:'outside',useSpecs:['추가 품목 기본','다른 규격']}),'추가 품목 기본');
assert.equal(model.ingredients({meattype:'소고기'}),'소고기 100%');
assert.equal(model.ingredients({meattype:'돼지고기',ingredientDetails:'  '}),'돼지고기 100%');
assert.equal(model.ingredients({meattype:'소고기',ingredientDetails:'전각(미국산) 85%, 우지방(국내산) 15%'}),'소고기 100% (전각(미국산) 85%, 우지방(국내산) 15%)');
assert.equal(model.compose({date:'2026-10-23',origin:'미국산/국내산'},{meattype:'소고기',ingredientDetails:'전각 85%, 우지방 15%'}).ingredients,'소고기 100% (전각 85%, 우지방 15%)');
assert.equal(model.compose({date:'2024-02-29'},{id:'p',name:'P',shelfdays:2}).expdate,'2024-03-01');
assert.equal(model.compose({date:'2026-12-31'},{id:'p',name:'P',shelfdays:2}).expdate,'2027-01-01');
assert.throws(()=>model.compose({date:'2026-02-30'},{id:'p'}));
const server=http.createServer((req,res)=>{const file=path.resolve(repo,new URL(req.url,'http://local').pathname.slice(1)||'label-print.html');if(!file.startsWith(repo+path.sep)||!fs.existsSync(file)){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));});
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const browser=await chromium.launch({headless:true,executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const context=await browser.newContext({viewport:{width:1280,height:1024}}),page=await context.newPage(),errors=[];
    const order={id:'wo-a',title:'원료 돈등심 작업',date:'2026-09-15',product:'돈등심(기본)',labelProductId:'p0',weight:5,inputWeight:100,origin:'국내산',grade:'1등급',lot:'RAW-LOT',mfgdate:'2026-09-15',expdate:'2027-09-14',itemno:'ORIGINAL',ingredients:'돼지고기 100%',temptype:'냉동',sourceStock:{key:'raw',product:'돈등심',origin:'국내산',lot:'RAW-LOT',stock:100,price:5000}};
    const p1={id:'p1',name:'돈등심(돈까스 10mm)',productCode:'P001',packunit:'2KG',origin:'국내산',storage:'냉장',kind:'제품',meattype:'돼지고기',shelfdays:30,itemno:'REPORT-10',brand:'DBMT',nationalPartCode:'CUT-001',nationalPartName:'삼겹살',ingredientDetails:'돈등심(국내산) 100%',useSpec:'튀김용 · 슬라이스'};
    const p2={...p1,id:'p2',name:'돈등심(잡채 3mm)',productCode:'P002',packunit:'5KG',storage:'냉동',shelfdays:60,itemno:'REPORT-3',useSpec:''};
    const baseSpec='기본 · 규격 A';
    let products=[{...p1,id:'p0',name:order.product,useSpec:baseSpec},p1,p2,{...p1,id:'belly-1',name:'냉장삼겹살',brand:'가상 브랜드 A'},{...p1,id:'belly-2',name:'삼겹살(작업)',brand:'가상 브랜드 B'},...Array.from({length:15},(_,i)=>({...p1,id:'extra-'+i,name:'추가 품목 '+i}))];
    order.outputProductIds=['p0','p1'];
    const legacyOrder={...order,id:'wo-b',lot:'OTHER-LOT'};
    delete legacyOrder.outputProductIds;
    const selectedSpec='튀김용 · 두께 10 mm';
    order.useSpecByProduct={p1:selectedSpec};
    let logs=[],saves=0,done=false,fail=false,failMembership=false;
    const completions=()=>done?[{workOrderId:order.id,productionId:'prod-qa',deleted:false}]:[];
    const innerFixture=require('./label-inner-test-fixture.cjs')();
    const mockErp=async route=>{
      if(await innerFixture(route))return;
      const name=route.request().url().split('/').pop(),body=route.request().postDataJSON();let data={};
      if(name==='dbmt_label_print_get_data')data={appData:{workOrders:[order,legacyOrder],labelProducts:products,labelPrintLogs:logs},completions:completions()};
      if(name==='dbmt_label_set_output_product'){
        assert.equal(body.p_work_order_id,order.id);
        assert.equal(body.p_pin,'0000');
        if(failMembership){
          await route.fulfill({status:409,body:JSON.stringify({message:'출력 품목 설정을 다시 확인해주세요.'})});
          return;
        }
        const ids=new Set(order.outputProductIds);
        if(body.p_enabled)ids.add(body.p_product_id);
        else {ids.delete(body.p_product_id);delete order.useSpecByProduct[body.p_product_id];}
        order.outputProductIds=[...ids];
        data={ok:true,outputProductIds:order.outputProductIds,useSpecByProduct:order.useSpecByProduct};
      }
      if(name==='dbmt_label_print_save_logs'){
        if(fail){await route.fulfill({status:400,body:JSON.stringify({message:'품목 기준정보 변경. 새로고침해주세요.'})});return;}
        saves++;
        for(const changed of body.p_logs){const index=logs.findIndex(log=>log.id===changed.id);if(index<0)logs.push(changed);else logs[index]=changed;}
        data={ok:true,logs,completions:completions()};
      }
      if(name==='dbmt_label_complete_production'){done=true;data={ok:true,completions:completions()};}
      await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
    };
    await context.route('https://**/*',mockErp);
    await context.addInitScript(()=>{window.__prints=[];window.print=()=>{if(parent!==window){parent.__prints.push([...document.querySelectorAll('.print-label')].map(e=>e.textContent));setTimeout(()=>dispatchEvent(new Event('afterprint')),0);}};});
    page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
    const connect=async()=>{await page.locator('#app-password').fill('0000');await page.locator('#connect-btn').click();await page.waitForFunction(()=>!state.loading&&state.workOrders.length);};
    const wait=()=>page.waitForFunction(()=>!state.loading);
    const choose=async(q,id,apply=true)=>{await page.locator('#product-open').click();await page.locator('#product-search').fill(q);await page.locator(`[data-product="${id}"]`).click();if(apply)await page.locator('#product-apply').click();};
    const edit=async(field,n)=>{await page.locator(`#outer-${field}-btn`).click();await page.locator('#number-input').fill(String(n));await page.locator('#number-apply').click();};
    await page.goto(`http://127.0.0.1:${server.address().port}/label-print.html`);await connect();
    const quick=page.locator('#output-product-select');
    const spec=page.locator('#output-use-spec');
    const specValues=()=>spec.locator('option').evaluateAll(options=>options.map(o=>o.value));
    assert(await spec.isVisible());
    assert.deepEqual(await specValues(),[baseSpec,''],'Legacy single specification can also be omitted');
    assert.equal(await spec.locator('option[value=""]').textContent(),'표시 안 함');
    const quickIds=()=>quick.locator('option').evaluateAll(options=>options.map(o=>o.value));
    assert.deepEqual(await quickIds(),['','p1'],'Office choices arrive with the work order');
    await choose('3mm','p2',false);
    failMembership=true;
    await page.locator('#product-membership').click();
    await wait();
    assert.deepEqual(order.outputProductIds,['p0','p1'],'Failed updates leave saved choices intact');
    failMembership=false;
    await page.locator('#product-membership').click();await wait();
    assert.deepEqual(order.outputProductIds,['p0','p1','p2']);
    await page.locator('[data-close=product-dialog]').click();
    assert.equal(await quick.inputValue(),'','Adding a choice does not silently change the active label');
    assert.equal(logs.length,0,'Configuring the list does not issue any labels');
    await page.reload();await connect();
    assert.deepEqual(await quickIds(),['','p1','p2']);
    const otherStation=await browser.newContext();
    try{
      await otherStation.route('https://**/*',mockErp);
      const second=await otherStation.newPage();
      await second.goto(page.url());
      await second.locator('#app-password').fill('0000');
      await second.locator('#connect-btn').click();
      await second.waitForFunction(()=>!state.loading&&state.workOrders.length);
      assert.deepEqual(await second.locator('#output-product-select option').evaluateAll(opts=>opts.map(o=>o.value)),['','p1','p2'],'Choices are shared across printing stations');
      assert.equal(await second.locator('#output-product-select').inputValue(),'','The new station starts with the default');
    }finally{await otherStation.close();}
    await quick.selectOption('p1');
    assert.equal(await page.locator('#selected-name').textContent(),p1.name);
    await quick.selectOption('');
    assert.equal(await page.evaluate(()=>DBMTLabelTouch.printOrder().itemno),'ORIGINAL','Default uses the saved work-order label');
    await page.locator('#product-open').click();
    await page.locator('#product-search').fill('삼겹살');
    assert.deepEqual(await page.locator('#product-list strong').allTextContents(),['냉장삼겹살','삼겹살(작업)'],'A matching national part name must not include unrelated product names');
    assert.match(await page.locator('[data-product="belly-1"] small').textContent(),/브랜드 가상 브랜드 A/);
    assert.match(await page.locator('[data-product="belly-2"] small').textContent(),/브랜드 가상 브랜드 B/);
    await page.locator('#product-dialog').screenshot({path:path.join(dir,'product-name-search.png')});
    for(const query of ['P001','CUT-001','DBMT','2KG','국내산','돼지고기','냉장 전용']){
      await page.locator('#product-search').fill(query);assert.equal(await page.locator('#product-list [data-product]').count(),0,`Exclude non-name metadata: ${query}`);
    }
    await page.locator('#product-search').fill('10MM');assert.deepEqual(await page.locator('#product-list strong').allTextContents(),[p1.name]);
    await page.locator('#product-search-clear').click();assert.match(await page.locator('#product-page').textContent(),/20품목/);
    await page.locator('[data-close=product-dialog]').click();
    await page.locator('#print-btn').click();await wait();assert.equal(logs.length,1);assert.equal(await page.evaluate(()=>__prints.length),1,await page.locator('#status').textContent());const original=JSON.stringify(logs[0]);
    assert.equal(logs[0].workOrderSnapshot.useSpec,baseSpec,'An order created before the field existed uses its current registered product');
    assert(!Object.hasOwn(logs[0].workOrderSnapshot,'useSpecSelectionVersion'));
    assert((await page.evaluate(()=>__prints.at(-1)[0])).includes(baseSpec));
    await edit('copies',4);await choose('10mm','p1',false);
    assert.equal(await page.evaluate(()=>DBMTLabelTouch.printOrder().product),'돈등심(기본)','Pending selection is not applied');
    assert.match(await page.locator('#product-selection-detail').textContent(),/2026-10-14/);
    await page.locator('#product-dialog').screenshot({path:path.join(dir,'product-picker.png')});
    await page.locator('[data-close=product-dialog]').click();assert.equal(await page.evaluate(()=>DBMTLabelTouch.copies('outer')),4);
    await choose('10mm','p1');assert.equal(await page.evaluate(()=>DBMTLabelTouch.copies('outer')),1);assert.equal(await page.evaluate(()=>DBMTLabelTouch.weight('outer')),5);
    assert.equal(await spec.inputValue(),selectedSpec,'Keep the saved work-order selection even after a catalog edit');
    assert((await specValues()).includes(p1.useSpec),'The current catalog choice is also available');
    assert.equal(await page.evaluate(()=>DBMTLabelTouch.printOrder().ingredients),'돼지고기 100% (돈등심(국내산) 100%)');
    assert.equal(await page.locator('#selected-name').textContent(),p1.name);assert.deepEqual(await page.evaluate(()=>state.workOrders[0]),order);
    assert.match(await page.locator('#selected-meta').textContent(),/브랜드 DBMT/);
    await page.locator('#preview-btn').click();const label=page.frameLocator('#label-preview-frame').locator('.print-label');await label.waitFor();
    const text=await label.textContent();for(const part of [p1.name,p1.itemno,selectedSpec,'2026.10.14','냉장','RAW-LOT','국내산'])assert(text.includes(part),part);await page.locator('#label-preview-close').click();
    const saveBefore=saves;await page.locator('#inner-print-btn').click();await wait();assert.equal(saves,saveBefore);assert.equal(logs.length,1);
    assert((await page.evaluate(()=>__prints.at(-1)?.[0])).includes(p1.name),'The inner label uses the selected product');
    assert(!(await page.evaluate(()=>__prints.at(-1)[0])).includes(selectedSpec),'Inner label does not display the specification');
    await edit('copies',2);await page.locator('#print-btn').click();await wait();assert.equal(logs.length,3);assert.equal(JSON.stringify(logs[0]),original);assert.equal(logs[1].workOrderSnapshot.productSelectionVersion,1);assert.equal(logs[1].workOrderSnapshot.itemno,p1.itemno);
    await quick.selectOption('p2');await edit('weight',7.35);await page.locator('#print-btn').click();await wait();assert.equal(await page.locator('#metric-output').textContent(),'22.35 kg');
    assert(await spec.isHidden(),'Products with no specification do not show the selector');
    assert.equal(logs[3].workOrderSnapshot.labelProductId,p2.id);
    assert.equal(logs[1].workOrderSnapshot.useSpec,selectedSpec);
    assert.equal(logs[3].workOrderSnapshot.useSpec,'','Cleared specification must not carry over from the previous output product');
    await choose('10mm','p1',false);
    await page.locator('#product-membership').click();await wait();
    await page.locator('[data-close=product-dialog]').click();
    assert.deepEqual(await quickIds(),['','p2'],'Removing a choice keeps the other products');
    assert.equal(await quick.inputValue(),'p2');
    await choose('10mm','p1',false);await page.locator('#product-membership').click();await wait();
    await page.locator('#product-apply').click();
    assert.equal(await page.evaluate(()=>snapshotOrder(DBMTLabelTouch.printOrder()).useSpec),p1.useSpec,'Re-adding a removed product uses its current master default');
    await quick.selectOption('p2');
    await page.locator('#product-totals-open').click();assert.equal(await page.locator('.product-total-row').count(),3);assert.match(await page.locator('#product-totals-summary').textContent(),/4장.*22.35 kg/);await page.locator('#product-totals-dialog').screenshot({path:path.join(dir,'product-totals.png')});await page.locator('[data-close=product-totals-dialog]').click();
    products[0].useSpec='변경한 기본 규격';await page.locator('#reload-btn').click();await wait();
    await page.locator('#reprint-open').click();assert.match(await page.locator('#history-body').textContent(),/돈까스 10mm/);await page.locator('[data-act=reprint]').last().click();await wait();assert.equal(logs.length,4);assert.match(await page.evaluate(()=>__prints.at(-1)[0]),/돈등심\(기본\)/);await page.locator('[data-close=history-dialog]').click();
    assert((await page.evaluate(()=>__prints.at(-1)[0])).includes(baseSpec),'Reprint uses the original specification');
    assert.equal(await page.evaluate(log=>{
      delete log.workOrderSnapshot.useSpec;
      return labelDataFromLog(log).useSpec;
    },logs[0]),'','An older print without the field does not acquire the live catalog specification');
    await page.locator('#work-order-open').click();await page.locator('[data-id=wo-b]').click();assert.equal(await page.evaluate(()=>DBMTLabelTouch.printOrder().product),order.product);await page.locator('#work-order-open').click();await page.locator('[data-id=wo-a]').click();assert.equal(await page.evaluate(()=>DBMTLabelTouch.printOrder().product),p2.name);
    await page.reload();await connect();assert.equal(await page.evaluate(()=>DBMTLabelTouch.printOrder().product),p2.name,'Product choice survives refresh, unlike weight settings');
    fail=true;const printed=await page.evaluate(()=>__prints.length);await page.locator('#print-btn').click();await wait();assert.equal(logs.length,4);assert.equal(await page.evaluate(()=>__prints.length),printed);fail=false;
    products=products.filter(p=>p.id!=='p2');await page.locator('#reload-btn').click();await wait();assert(await page.locator('#print-btn').isDisabled());assert(await page.locator('#inner-print-btn').isDisabled());assert.match(await page.locator('#selected-meta').textContent(),/削除|삭제/);
    await page.locator('#reprint-open').click();await page.locator('[data-act=reprint]').first().click();await wait();assert.match(await page.evaluate(()=>__prints.at(-1)[0]),/잡채 3mm/);await page.locator('[data-close=history-dialog]').click();
    await page.locator('#product-open').click();await page.locator('#product-default').click();await page.locator('#product-apply').click();assert(await page.locator('#print-btn').isEnabled());
    await page.locator('#complete-production-btn').click();await wait();await choose('10mm','p1');assert(await page.locator('#print-btn').isDisabled());assert(await page.locator('#inner-print-btn').isEnabled());
    for(const width of [1280,1024,736,360]){
      await page.setViewportSize({width,height:1024});await page.locator('#product-open').click();
      assert(!(await page.locator('#product-dialog').evaluate(el=>el.scrollWidth>el.clientWidth)));
      assert(await page.locator('#product-apply').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
      await page.locator('#product-next').click();assert.match(await page.locator('#product-page').textContent(),/^2/);
      await page.keyboard.press('Escape');
      const bad=await page.evaluate(()=>[...document.querySelectorAll('.shell button,.pack-fields small')].filter(e=>e.getClientRects().length).filter(e=>{const r=e.getBoundingClientRect(),p=e.closest('.panel')?.getBoundingClientRect();return r.right>innerWidth+1||r.left<0||(p&&r.bottom>p.bottom+1);}).map(e=>e.id||e.textContent));assert.deepEqual(bad,[],`layout ${width}`);
    }
    await page.setViewportSize({width:1280,height:1024});await page.screenshot({path:path.join(dir,'operating-1280.png'),fullPage:true});
    const alternateSpec='구이용 <5 mm> & 탕';
    products[0].useSpecs=[products[0].useSpec,alternateSpec];
    legacyOrder.outputProductIds=['p0','p1'];
    legacyOrder.useSpecByProduct={p1:''};
    await page.goto(`http://127.0.0.1:${server.address().port}/label-print.html?workOrderId=wo-b`);await connect();
    assert.equal(await page.evaluate(()=>state.selectedId),'wo-b','The work-order list opens the selected order in the dedicated label screen');
    assert.deepEqual(await specValues(),[products[0].useSpec,alternateSpec,'']);
    await spec.selectOption(alternateSpec);
    await quick.selectOption('p1');
    assert.equal(await spec.inputValue(),'','Honor an explicit omission from the work order');
    await spec.selectOption(p1.useSpec);
    const picked=await page.evaluate(()=>snapshotOrder(DBMTLabelTouch.printOrder()));
    assert.equal(picked.useSpec,p1.useSpec);
    assert.equal(picked.useSpecSelectionVersion,1);
    await quick.selectOption('');
    assert.equal(await spec.inputValue(),alternateSpec,'Remember the choice for this product and work order');
    assert.deepEqual(await page.evaluate(()=>selectedOrder()),legacyOrder,'A station choice must not rewrite the work order');
    const inner=await page.evaluate(()=>snapshotOrder(DBMTLabelTouch.printOrder(),'inner'));
    assert(!Object.hasOwn(inner,'useSpec')&&!Object.hasOwn(inner,'useSpecSelectionVersion'));
    const printOverride=async(value,size)=>{
      await page.locator('#print-size').selectOption(size);
      await spec.selectOption(value);
      await page.locator('#preview-btn').click();
      await page.locator('#label-preview-dialog').waitFor();
      const preview=await page.locator('#label-preview-frame').evaluate(frame=>{
        const doc=new DOMParser().parseFromString(frame.srcdoc,'text/html');
        return [...doc.querySelectorAll('.dl-use-spec')].map(row=>row.querySelector('.dl-spec-value').textContent);
      });
      assert.deepEqual(preview,value?[value]:[]);
      await page.locator('#label-preview-close').click();
      const count=logs.length;
      await page.locator('#print-btn').click();await wait();
      assert.equal(logs.length,count+1);
      const saved=logs.at(-1),printed=await page.evaluate(()=>__prints.at(-1)[0]);
      assert.equal(saved.sizeKey,size);
      assert.equal(saved.workOrderSnapshot.useSpec,value);
      assert.equal(saved.workOrderSnapshot.useSpecSelectionVersion,1);
      assert(value?printed.includes(value):!printed.includes('용도및스펙'));
      return saved.id;
    };
    const shown=await printOverride(alternateSpec,'7x10');
    const omitted=await printOverride('','10x10');
    await page.locator('#reload-btn').click();await wait();
    assert.equal(await spec.inputValue(),'','Omission survives a refresh of unchanged data');
    await spec.selectOption(alternateSpec);
    products[0].useSpecs=[products[0].useSpec];
    await page.locator('#reload-btn').click();await wait();
    assert(await page.locator('#print-btn').isDisabled(),'A removed station choice must not print on new labels');
    assert(await page.locator('#preview-btn').isDisabled());
    assert(await page.locator('#inner-print-btn').isEnabled(),'Only outer labels use the specification');
    await page.locator('#reprint-open').click();
    for(const id of [shown,omitted]){
      await page.locator(`[data-act=reprint][data-id="${id}"]`).click();await wait();
      const text=await page.evaluate(()=>__prints.at(-1)[0]);
      assert(id===shown?text.includes(alternateSpec):!text.includes('용도및스펙'),'Reprint keeps the original station choice');
    }
    await page.locator('[data-close=history-dialog]').click();
    await spec.selectOption('');
    assert(await page.locator('#print-btn').isEnabled(),'Explicit omission clears the stale selection');
    await page.reload();await connect();
    assert.equal(await spec.inputValue(),products[0].useSpec,'Local overrides are not permanent');
    assert.deepEqual(errors,[]);assert.equal(context.pages().length,1);
    console.log('PASS: shared work-order output list, add/remove/failure, quick selection and one-off search, inner/outer labels, snapshots, totals, original reprint, per-order selection/reload, missing products, completion lock and touch layouts.');console.log('Artifacts: '+dir);
  }finally{await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;server.close();});
