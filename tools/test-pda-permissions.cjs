// Real ERP permission form and auth module; all sessions/role saves are fictional.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),os=require('node:os');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..'),artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-pda-permissions-'));
const index=fs.readFileSync(path.join(repo,'index.html'),'utf8');
const panel=index.slice(index.indexOf('<div class="tab-panel" id="p-access-control">'),index.indexOf('<div class="tab-panel" id="p-labelproducts">'));
const authAsset=index.match(/src="(m02-auth\.js\?[^"]+)"/)[1];
const accessCss=index.match(/href="(styles\/m02-access-control\.css\?[^"]+)"/)[1];
const nav=['nav-schedule','nav-distribution-products','nav-transactions','nav-stock','nav-pda','nav-access-control'].map(id=>index.match(new RegExp(`<div\\b[^>]*\\bid="${id}"[^>]*>[\\s\\S]*?</div>`))[0]).join('\n');
const welstoryNav=index.match(/<div class="nav-group" data-nav-group="welstory">[\s\S]*?\n  <\/div>/)[0];
const groupHelpers=index.slice(index.indexOf('function setNavGroupOpen('),index.indexOf('async function showPage('));
assert(panel&&nav.includes('PDA 입출고'));
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://local');
  if(url.pathname==='/fixture.html'){
    const asset=process.env.DBMT_ACCESS_TEST_BASE||`http://127.0.0.1:${server.address().port}/`;
    res.setHeader('Content-Type','text/html');res.end(`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="${asset}styles/main.css"><link rel="stylesheet" href="${asset}${accessCss}"><header><button id="m02-user-button"></button><span id="m02-auth-mode-label"></span></header><nav><div class="nav-group">${nav}</div>${welstoryNav}</nav><main class="main"><div class="tab-panel active" id="p-schedule">일정</div><div class="tab-panel" id="p-transactions">거래</div><div class="tab-panel" id="p-stock">재고</div><div class="tab-panel" id="p-distribution-products">동부축산유통</div><div class="tab-panel" id="p-welstory-management">거래처,품목 재고</div><div class="tab-panel" id="p-welstory-deliveries">삼성 납품내역</div>${panel}</main><script>${groupHelpers}</script><script src="${asset}${authAsset}"></script>`);return;
  }
  const file=path.resolve(repo,url.pathname.slice(1));
  if(!file.startsWith(repo+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',path.extname(file)==='.css'?'text/css':'text/javascript');res.end(fs.readFileSync(file));
});
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[];
    await context.route('**/*',route=>route.request().method()==='GET'?route.continue():route.abort());
    await context.addInitScript(()=>{
      sessionStorage.setItem('dbmt_erp_user_session_token','qa-token');
      const catalog=[['transactions','거래내역'],['stock','재고현황'],['pda','PDA 입출고'],['distribution_products','동부축산유통 품목관리'],
        ['welstory_management','삼성웰스토리'],['welstory_weight','삼성웰스토리 실중량조정'],['access_control','사용자·권한'],['cold_storage_request','냉동창고 요청'],
        ['document_check','서류체크'],['trace_integration','이력연계'],['driver_attendance','배송기사근태'],
        ['mobile_admin','모바일 관리자'],['import','엑셀 가져오기']].map(([menuCode,menuName])=>({menuCode,menuName}));
      const fields=['canView','canCreate','canUpdate','canDelete','canClose','canApiSend','canAdmin'];
      const permissions=(roleId,value)=>catalog.map(menu=>({roleId,menuCode:menu.menuCode,...Object.fromEntries(fields.map(field=>[field,value]))}));
      window.__admin={users:[],catalog,roles:[{id:'admin-role',code:'system_admin',name:'시스템 관리자',active:true,systemRole:true,protectedRole:true,revision:1},{id:'warehouse-role',code:'warehouse',name:'창고 담당',active:true,revision:1}],permissions:[...permissions('admin-role',true),...permissions('warehouse-role',false)]};
      Object.assign(__admin.permissions.find(p=>p.roleId==='warehouse-role'&&p.menuCode==='stock'),
        {canClose:true,canApiSend:true,canAdmin:true});
      window.__session={ok:true,user:{id:'qa-admin',loginId:'qa',displayName:'테스트 관리자'},permissions:permissions('admin-role',true)};
      window.__saves=[];window.__opened=[];
      window.open=(...args)=>{window.__opened.push(args);return null;};window.toast=()=>{};window.startAuthenticatedErp=async()=>{};
      window.showPage=(id,button)=>{document.querySelectorAll('.tab-panel').forEach(panel=>panel.classList.remove('active'));document.getElementById(id).classList.add('active');activateNavGroup(button);};
      window.sbRpc=async(name,params)=>{
        if(name==='dbmt_erp_session')return structuredClone(window.__session);
        if(name==='dbmt_erp_admin_get')return structuredClone(window.__admin);
        if(name==='dbmt_erp_admin_save_role'){
          window.__saves.push(params);const role=window.__admin.roles.find(role=>role.id===params.p_id);
          role.revision++;window.__admin.permissions=window.__admin.permissions.filter(row=>row.roleId!==role.id).concat(params.p_permissions.map(row=>({...row,roleId:role.id})));
          return {ok:true,id:role.id,revision:role.revision};
        }
        throw Error('Unexpected RPC: '+name);
      };
    });
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/fixture.html`);
    await page.waitForFunction(()=>window.DBMTAuth?.isPersonal());
    await page.locator('#nav-access-control').click();await page.evaluate(()=>DBMTAuth.refreshAdmin());
    await page.locator('[data-role-id="warehouse-role"]').click();
    const grid=page.locator('.m02-permission-table');
    assert.deepEqual(await grid.locator('th').allTextContents(),['메뉴','조회','등록','수정','삭제','API전송','관리']);
    assert.equal(await grid.locator('[data-action="close"],[data-all-action="close"]').count(),0);
    const special={apiSend:['welstory_weight','cold_storage_request','document_check','trace_integration'],
      admin:['access_control','driver_attendance','mobile_admin','import']};
    for(const [action,menus] of Object.entries(special)){
      const enabled=grid.locator(`[data-action="${action}"]:enabled`);
      assert.deepEqual(await enabled.evaluateAll(boxes=>boxes.map(b=>b.closest('tr').dataset.menuCode)),menus);
      assert.equal(await grid.locator(`[data-action="${action}"]:disabled:checked`).count(),0);
    }
    const distribution=page.locator('tr[data-menu-code="distribution_products"]');
    for(const action of ['view','create','update','delete'])assert(await distribution.locator(`[data-action="${action}"]`).isEnabled());
    for(const action of ['apiSend','admin'])assert(await distribution.locator(`[data-action="${action}"]`).isDisabled());
    await distribution.locator('[data-action="view"]').check();await distribution.locator('[data-action="update"]').check();
    const welstory=page.locator('tr[data-menu-code="welstory_management"]');
    for(const action of ['view','update'])assert(await welstory.locator(`[data-action="${action}"]`).isEnabled());
    for(const action of ['create','delete','apiSend','admin'])assert(await welstory.locator(`[data-action="${action}"]`).isDisabled());
    const adjustment=page.locator('tr[data-menu-code="welstory_weight"]');
    for(const action of ['view','create','update','delete','apiSend'])assert(await adjustment.locator(`[data-action="${action}"]`).isEnabled());
    assert(await adjustment.locator('[data-action="admin"]').isDisabled());
    const pda=page.locator('tr[data-menu-code="pda"]');
    assert.match(await pda.textContent(),/PDA 입출고/);
    for(const action of ['view','create'])assert(await pda.locator(`[data-action="${action}"]`).isEnabled());
    for(const action of ['update','delete','apiSend','admin']){
      assert(await pda.locator(`[data-action="${action}"]`).isDisabled());
      await page.locator(`[data-all-action="${action}"]`).check();
      assert(!(await pda.locator(`[data-action="${action}"]`).isChecked()),'Bulk selection must not enable unsupported PDA actions');
    }
    await pda.locator('[data-action="view"]').check();await pda.locator('[data-action="create"]').check();
    await page.getByRole('button',{name:'역할 저장',exact:true}).click();
    await page.waitForFunction(()=>__saves.length===1&&document.getElementById('m02-role-revision').value==='2');
    const first=await page.evaluate(()=>__saves[0].p_permissions);
    for(const row of first){
      const legacy=row.menuCode==='stock';
      assert.equal(row.canClose,legacy);
      assert.equal(row.canApiSend,legacy||special.apiSend.includes(row.menuCode));
      assert.equal(row.canAdmin,legacy||special.admin.includes(row.menuCode));
    }
    for(const action of Object.keys(special)){
      const all=grid.locator(`[data-all-action="${action}"]`);
      assert(await all.isChecked(),'only applicable rows count towards select all');
      await all.uncheck();
    }
    const saved=await page.evaluate(()=>__saves[0].p_permissions.find(row=>row.menuCode==='pda'));
    const savedDistribution=await page.evaluate(()=>__saves[0].p_permissions.find(row=>row.menuCode==='distribution_products'));
    assert(savedDistribution.canView&&savedDistribution.canUpdate);assert(!savedDistribution.canClose&&!savedDistribution.canApiSend&&!savedDistribution.canAdmin);
    assert(saved.canView&&saved.canCreate);for(const field of ['canUpdate','canDelete','canClose','canApiSend','canAdmin'])assert.equal(saved[field],false);
    assert(await pda.locator('[data-action="create"]').isChecked(),'Save/reload must retain PDA assignment');
    await pda.locator('[data-action="create"]').uncheck();await page.getByRole('button',{name:'역할 저장',exact:true}).click();
    await page.waitForFunction(()=>__saves.length===2&&document.getElementById('m02-role-revision').value==='3');
    const second=await page.evaluate(()=>__saves[1].p_permissions);
    for(const row of second)for(const key of ['canClose','canApiSend','canAdmin']){
      assert.equal(row[key],row.menuCode==='stock','clearing visible permissions keeps inactive values');
    }
    await page.locator('#p-access-control').screenshot({path:path.join(artifacts,'pda-permission-row.png')});
    await page.locator('[data-role-id="admin-role"]').click();assert(await pda.locator('[data-action="view"]').isDisabled());
    assert.equal(await grid.locator('input:enabled').count(),0,'system role stays locked');
    await page.evaluate(()=>DBMTAuth.newRole());
    assert.equal(await grid.locator('input:checked').count(),0,'new roles do not inherit previous grants');
    const switchPermissions=async permissions=>page.evaluate(async permissions=>{__session.permissions=permissions;await DBMTAuth.initializeSession(true);},permissions);
    await switchPermissions([{menuCode:'transactions',canView:true,canCreate:true},{menuCode:'stock',canView:true}]);
    assert(await page.locator('#nav-pda').isHidden(),'Old office grants must not bypass PDA rights');
    await switchPermissions([{menuCode:'pda',canView:true,canCreate:true}]);
    assert(await page.locator('#nav-pda').isVisible());assert(await page.locator('#nav-transactions').isHidden());assert(await page.locator('#nav-stock').isHidden());
    assert.equal(await page.locator('.tab-panel.active').count(),0,'PDA-only role must not see an unauthorized office page');
    assert.equal(await page.evaluate(()=>__opened.length),0,'Logging in must not auto-open the standalone PDA');
    await page.locator('#nav-pda').click();
    assert.match((await page.evaluate(()=>__opened[0]))[0],/^pda\.html\?v=[0-9a-z]+$/i);
    await switchPermissions([{menuCode:'pda',canView:false,canCreate:true}]);assert(await page.locator('#nav-pda').isHidden());
    await switchPermissions([{menuCode:'label_products',canView:true}]);assert(await page.locator('#nav-distribution-products').isHidden(),'MT catalog rights cannot grant the distribution menu');
    await switchPermissions([{menuCode:'distribution_products',canView:true}]);assert(await page.locator('#nav-distribution-products').isVisible());assert.equal(await page.locator('.tab-panel.active').getAttribute('id'),'p-distribution-products');
    await switchPermissions([{menuCode:'transactions',canView:true}]);assert.equal(await page.locator('.tab-panel.active').getAttribute('id'),'p-transactions','Returning from a PDA-only session must restore an allowed office page');
    assert(await page.locator('#nav-welstory-management').isHidden());
    const welstoryGroup=page.locator('[data-nav-group="welstory"]');
    assert(await welstoryGroup.isHidden());
    assert.equal(await page.evaluate(()=>DBMTAuth.canOpenPage('p-welstory-deliveries')),false);
    await switchPermissions([{menuCode:'welstory_management',canView:true}]);
    assert(await page.locator('#nav-welstory-weight').isHidden());
    assert.equal(await page.evaluate(()=>DBMTAuth.canOpenPage('p-welstory-weight')),false);
    assert(await page.locator('#nav-welstory-management').isVisible());
    assert.equal(await page.locator('.tab-panel.active').getAttribute('id'),'p-welstory-management');
    assert.match(await welstoryGroup.locator('#nav-welstory-management').innerText(), /거래처,품목 재고/);
    assert.equal(await page.evaluate(()=>DBMTAuth.canOpenPage('p-welstory-deliveries')),true);
    await welstoryGroup.locator('#nav-welstory-deliveries').click();
    assert.equal(await page.locator('.tab-panel.active').getAttribute('id'),'p-welstory-deliveries');
    assert(await page.locator('#nav-transactions').isHidden());
    assert.deepEqual(errors,[]);
    console.log('PASS: actual permission form, PDA view/create save roundtrip, unsupported/bulk/system-role controls, independent navigation, no auto-popup or unauthorized office page');
    console.log('Artifacts: '+artifacts);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;server.close();});
