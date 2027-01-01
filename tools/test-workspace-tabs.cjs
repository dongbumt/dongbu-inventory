// Real ERP shell and permission checks, served entirely from local files with synthetic RPC data.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),origin='https://workspace-tabs.test';

async function loadErp(page,serveStatic){
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()!=='GET'||url.origin!==origin)return route.abort();
    if(serveStatic)return serveStatic(route,url);
    const file=path.resolve(root,url.pathname.slice(1)||'index.html');
    return file.startsWith(root+path.sep)&&fs.existsSync(file)?route.fulfill({path:file}):route.abort();
  });
  await page.addInitScript(()=>{
    sessionStorage.setItem('dbmt_erp_user_session_token','fictional-session');
    window.qa={menus:['schedule','transactions','stock','production','label_products','traders','prices','expense_settings','cost_calculator','import','production_schedule','workorders'],unexpected:[]};
    document.addEventListener('DOMContentLoaded',()=>{
      const products=[{id:'qa-product',name:'가상 품목',origin:'국내산',storage:'냉장'}];
      const snapshot={ok:true,inventoryRevision:'qa-1',transactions:[
        {id:'qa-receipt',type:'입고',date:'2026-01-05',product:'가상 품목',origin:'국내산',lot:'QA-LOT',stockLocation:'가공장',price:1000,weight:12,boxCount:2,trader:'가상 거래처',_isUser:true}
      ],prod:[],prices:[{product:'가상 품목',origin:'국내산',price:9000}],appData:{labelProducts:products}};
      window.sbRpc=async(name,args)=>{
        switch(name){
          case 'dbmt_erp_read_calendar_holidays':return {ok:true,revision:0,overrides:{},publicDays:{},status:'pending',source:'',lastSuccess:null};
          case 'dbmt_erp_session':return {ok:true,user:{id:'qa',displayName:'가상 사용자'},
            permissions:qa.menus.map(menuCode=>({menuCode,canView:true,canCreate:true,canUpdate:true}))};
          case 'dbmt_erp_get_all':
          case 'dbmt_erp_get_inventory_snapshot':return structuredClone(snapshot);
          case 'dbmt_erp_check_inventory':
          case 'dbmt_erp_check_inventory_changes':
            if(qa.pauseCheck){
              qa.pauseCheck=false;
              await new Promise(resolve=>{qa.resumeCheck=resolve});
            }
            return {...structuredClone(snapshot),revision:'qa-1',unchanged:args.p_revision==='qa-1'};
          case 'dbmt_erp_get_label_products':return {ok:true,products,revision:'qa-1'};
          case 'dbmt_erp_get_production_schedule':return {ok:true,events:[]};
          case 'dbmt_erp_get_work_orders':return {ok:true,rows:[],versions:{},revision:'qa-1'};
          case 'dbmt_erp_get_company_master':
          case 'dbmt_erp_logout':return {ok:true};
          case 'dbmt_erp_get_submaterial_usages':return [];
          default:qa.unexpected.push(name);throw Error('Unexpected RPC: '+name);
        }
      };
    });
  });
  await page.goto(origin);
  await page.waitForSelector('body:not(.erp-auth-locked)');
}

async function exercise(page){
  const q=selector=>page.locator(selector);
  const tab=name=>q('#workspace-tab-list [data-workspace-page="p-'+name+'"]:visible');
  const order=()=>q('#workspace-tab-list [data-workspace-page]:visible').evaluateAll(nodes=>nodes.map(n=>n.dataset.workspacePage.slice(2)));
  const active=async name=>{
    assert.equal(await q('.tab-panel.active').getAttribute('id'),'p-'+name);
    assert.equal(await q('.nav-tab.active').getAttribute('id'),'nav-'+name);
    assert.equal(await tab(name).getAttribute('aria-pressed'),'true');
  };
  async function open(name){
    const item=q('#nav-'+name);
    if(!await item.isVisible())await q('.nav-group').filter({has:item}).locator('.nav-group-title').click();
    await item.click();
    await active(name);
  }
  const shortcut=async(n,name)=>{await page.keyboard.press('Alt+Digit'+n);await active(name)};
  async function dragTab(from,to,current,cancel=false){
    const expected=await order(),target=expected.indexOf(to);
    const start=await tab(from).boundingBox(),end=await tab(to).locator('..').boundingBox();
    await page.mouse.move(start.x+start.width/2,start.y+start.height/2);
    await page.mouse.down();
    await page.mouse.move(end.x+end.width/2,end.y+end.height/2,{steps:12});
    assert.equal(await q('#workspace-tab-list [data-drop-side]').count(),1);
    if(cancel){
      await page.mouse.move(end.x+end.width/2,end.y+100,{steps:4});
    }else{
      expected.splice(expected.indexOf(from),1);
      expected.splice(target,0,from);
    }
    await page.mouse.up();
    assert.equal(await q('#workspace-tab-list :is(.is-dragging,[data-drop-side])').count(),0);
    await active(current);
    const numbered=expected.map((name,i)=>[name,i<9?'Alt+'+(i+1):String(i+1),i<9?'Alt+'+(i+1):null]);
    for(const selector of ['[data-workspace-page]','[data-workspace-jump]']){
      const actual=await q(selector).evaluateAll(nodes=>nodes.map(n=>[
        (n.dataset.workspacePage||n.dataset.workspaceJump).slice(2),
        n.querySelector('.workspace-key').textContent,n.getAttribute('aria-keyshortcuts')
      ]));
      assert.deepEqual(actual,numbered,selector+' order and shortcuts after dragging '+from+' to '+to);
    }
  }
  await active('schedule');
  assert.equal(await q('[data-workspace-close]:visible').count(),0,'The sole tab must stay open');
  await q('#sch-month').fill('2026-01');
  await open('transactions');
  const size=await tab('transactions').locator('..').boundingBox();
  assert(size.width<=128&&size.height<=32,'Compact desktop tabs should be about 70% of 166 × 40px');
  await q('#t-search-date').fill('2026-01-05');
  await q('#t-filter-type').selectOption('입고');
  await q('#t-search-trader').fill('가상 거래처');
  await q('#t-search-lot').fill('QA-LOT');
  await q('#p-transactions').getByRole('button',{name:'조건 조회',exact:true}).click();
  await q('#t-body').getByText('가상 품목',{exact:false}).first().waitFor();
  await page.evaluate(()=>selectManagedProduct('qa-product'));
  await q('#t-weight').fill('7.25');
  assert.equal(await q('#t-price').inputValue(),'9000');
  await q('#t-price').fill('7520');
  await q('#t-note').fill('미저장 메모');
  await open('stock');
  await q('#stock-search').fill('가상');
  await q('#stock-location-filter').selectOption('가공장');
  await q('#stock-as-of-date').fill('2026-01-06');
  // A stock query already in flight should still finish while its tab is hidden.
  await page.evaluate(()=>{qa.pauseCheck=true});
  await q('#stock-search-btn').click();
  await page.waitForFunction(()=>typeof qa.resumeCheck==='function');
  await shortcut(2,'transactions');
  await page.evaluate(()=>qa.resumeCheck());
  await page.waitForFunction(()=>!document.getElementById('stock-search-btn').disabled);
  await shortcut(3,'stock');
  await q('#stock-body').getByText('가상 품목',{exact:false}).first().waitFor();
  await q('#stock-note-modal').evaluate(dialog=>dialog.showModal());
  await shortcut(2,'stock');
  await q('#stock-note-modal').evaluate(dialog=>dialog.close());
  await open('production');
  assert.equal(await q('#t-price').inputValue(),'7520','First production initialization must not touch a transaction draft');
  await q('#prod-filter-product').fill('미조회 검색어');
  await q('#prod-note').fill('미저장 작업');
  await q('#prod-output-add-btn').click();
  const rows=q('#prod-output-rows .production-output-row');
  const count=await rows.count(),lot=rows.last().locator('[id^=prod-out-lot-]');
  await lot.fill('DRAFT-');
  await page.keyboard.press('2');
  await active('production');
  await dragTab('stock','schedule','production',true);
  await dragTab('production','schedule','production');
  await shortcut(3,'transactions');
  await dragTab('production','stock','transactions');
  await shortcut(4,'production');
  await shortcut(2,'transactions');
  for(const [key,value] of Object.entries({'t-search-trader':'가상 거래처','t-search-date':'2026-01-05','t-filter-type':'입고','t-search-lot':'QA-LOT','t-note':'미저장 메모','t-weight':'7.25','t-price':'7520'})){
    assert.equal(await q('#'+key).inputValue(),value,key);
  }
  assert.match(await q('#t-body').innerText(),/가상 품목/);
  await tab('stock').click();
  await active('stock');
  assert.equal(await q('#stock-search').inputValue(),'가상');
  assert.equal(await q('#stock-location-filter').inputValue(),'가공장');
  assert.equal(await q('#stock-as-of-date').inputValue(),'2026-01-06');
  assert.match(await q('#stock-body').innerText(),/가상 품목/);
  await open('production');
  assert.deepEqual(await order(),['schedule','transactions','stock','production'],'Reopening an existing menu must not duplicate or reorder tabs');
  assert.equal(await q('#prod-filter-product').inputValue(),'미조회 검색어');
  assert.equal(await q('#prod-note').inputValue(),'미저장 작업');
  assert.equal(await rows.count(),count);
  assert.equal(await lot.inputValue(),'DRAFT-2');
  await shortcut(1,'schedule');
  assert.equal(await q('#sch-month').inputValue(),'2026-01');
  await shortcut(9,'schedule');
  await q('[data-workspace-close="p-stock"]:visible').click();
  assert.deepEqual(await order(),['schedule','transactions','production']);
  assert.match(await tab('production').innerText(),/Alt\s*\+\s*3/);
  await shortcut(3,'production');
  await open('stock');
  assert.deepEqual(await order(),['schedule','transactions','production','stock']);
  await page.setViewportSize({width:1024,height:768});
  for(const name of ['labelproducts','traders','prices','pangwanbi','costcalc','import'])await open(name);
  assert.equal((await order()).length,10);
  await shortcut(9,'costcalc');
  await dragTab('import','costcalc','costcalc');
  await shortcut(9,'import');
  await dragTab('import','costcalc','import');
  await shortcut(9,'costcalc');
  await q('[data-workspace-close="p-costcalc"]').click();
  await active('import');
  await shortcut(1,'schedule');
  await q('#workspace-tabs-toggle').click();
  await q('#workspace-tabs-menu [data-workspace-jump="p-transactions"]').click();
  await active('transactions');
  assert.equal(await q('#t-note').inputValue(),'미저장 메모');
  assert(await q('#workspace-tabs-menu').isHidden());
  await open('production-schedule');
  await q('#ps-anchor-date').fill('2026-01-05');
  await q('#ps-product').fill('작성 중인 일정');
  await open('workorders');
  await q('#wo-title').fill('가상 작업');
  await q('#wo-list-search').fill('가상 검색');
  await tab('prices').click();
  await q('#price-sort-product').locator('..').click();
  assert.equal(await q('#price-sort-product').textContent(),'▼');
  await tab('production-schedule').click();
  assert.equal(await q('#ps-product').inputValue(),'작성 중인 일정');
  assert.equal(await q('#ps-anchor-date').inputValue(),'2026-01-05');
  await tab('workorders').click();
  assert.equal(await q('#wo-title').inputValue(),'가상 작업');
  assert.equal(await q('#wo-list-search').inputValue(),'가상 검색');
  await page.emulateMedia({media:'print'});
  assert(await q('#workspace-tabs').isHidden());
  await page.emulateMedia({media:'screen'});

  // Revoked access must also apply to tabs opened before the role changed.
  await page.evaluate(async()=>{qa.menus=['schedule','production'];await DBMTAuth.initializeSession(true)});
  assert.deepEqual(await order(),['schedule','production']);
  assert.equal(await page.evaluate(()=>showPage('p-stock',document.getElementById('nav-stock'))),false);
  await shortcut(2,'production');
  await page.evaluate(()=>DBMTAuth.changeLoginUser());
  assert(await q('body.erp-auth-locked').count());
  assert.deepEqual(await order(),[]);
  assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
}

module.exports={loadErp};
if(require.main===module)(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.setDefaultTimeout(4000);
    await loadErp(page);
    await exercise(page);
    assert.deepEqual(errors,[]);
    console.log('PASS: ERP workspace tabs, drag ordering, shortcuts, drafts, searches and permissions');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
