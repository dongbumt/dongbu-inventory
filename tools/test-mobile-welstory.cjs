const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
 try{
  const context=await browser.newContext({viewport:{width:320,height:760},timezoneId:'Asia/Seoul'});
  const page=await context.newPage(),errs=[],calls=[];
  page.on('pageerror',e=>errs.push(e.message));
  await context.addInitScript(()=>{if(location.origin==='http://mobile.test')localStorage.setItem('dbmt_mobile_admin_session_token','test-mobile');});
  let deny=false,hold=null,release=null,expired=false;
  const name='가상 <img> 호주산 부채살 20mm 큐브';
  const snapshot={observedAt:'2026-12-19T00:21:00Z',checkedAt:'2026-12-19T00:31:00Z',hasExcel:true,totalKg:18,
   summary:[{name,allocations:'테스트센터 1',qty:2,unit:'KG',pack:'2K × 1',kg:2},
    {name,allocations:'테스트센터 1',qty:4,unit:'BOX',pack:'4K × 4박스',kg:16}],
   additions:[{name,qty:1,unit:'BOX',center:'테스트센터',store:'테스트점'}]};
  await context.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.origin==='http://mobile.test'){
    const file=path.join(root,u.pathname);
    return fs.existsSync(file)&&fs.statSync(file).isFile()?route.fulfill({path:file}):route.fulfill({status:404,body:''});
   }
   const headers={'access-control-allow-origin':'*','access-control-allow-headers':'apikey,authorization,content-type','access-control-allow-methods':'POST,OPTIONS'};
   if(req.method()==='OPTIONS')return route.fulfill({status:204,headers,body:''});
   const name=u.pathname.split('/').pop(),p=req.postDataJSON();calls.push({name,p});
   let data;
   if(name==='dbmt_mobile_admin_login')data={ok:true,token:'test-mobile'};
   else if(name==='dbmt_mobile_admin_section'&&p.p_section==='session')data={account:{id:'qa',displayName:'QA'},serverTime:'2026-12-19T00:31:00Z',expiresAt:'2027-03-19T00:31:00Z'};
   else if(name==='dbmt_mobile_admin_section'&&p.p_section==='schedule')data={section:'schedule',data:[]};
   else if(name==='dbmt_mobile_admin_driver_week')data={attendance:[]};
   else if(name==='dbmt_mobile_admin_logout')data=true;
   else{
    assert.equal(p.p_token,'test-mobile','Welstory must reuse the mobile PIN session');
    if(expired)data={ok:false,code:'session_expired'};
    else if(deny)data={ok:false,code:'permission_denied'};
    else if(name==='dbmt_mobile_admin_welstory_stock'){
     data={ok:true,specs:[{id:'s',trader:'샘플거래처',material:'우부채살',cutting_spec:'2.3cm',sales_products:[{id:'p',name:'냉동 우부채살'}]},
       {id:'retired',trader:'단종거래처',is_active:false,material:'우부채살',sales_products:[{id:'p',name:'냉동 우부채살'}]}],
      products:[{id:'p',name:'냉동 우부채살'}],ledger:[{id:'r',type:'입고',date:'2026-12-18',product:'냉동 우부채살',labelProductId:'p',weight:12,lot:'QA-001',stockRowId:'stock-1'}]};
    }else if(name==='dbmt_mobile_admin_welstory_dispatch'){
     if(hold)await new Promise(resolve=>release=resolve);
     data=p.p_ship_date==='2026-12-20'?{ok:true,snapshot,...(p.p_excel?{excel:'UEsDBA==',filename:'출고표.xlsx'}:{})}:{ok:true,snapshot:null};
    }else throw Error('Unexpected RPC '+name);
   }
   await route.fulfill({headers,contentType:'application/json',body:JSON.stringify(data)}).catch(()=>{});
  });
  await page.goto('http://mobile.test/mobile-admin.html');
  await page.locator('[data-view=welstory-stock]').click();
  assert.equal(await page.locator('.menu button').count(),10);
  const stock=page.locator('#view-welstory-stock'),dispatch=page.locator('#view-welstory-dispatch');
  await stock.getByText('12kg',{exact:true}).first().waitFor();
  assert.equal(await stock.locator('[data-wm=list] > .row').count(),1);
  assert.doesNotMatch(await stock.innerText(),/단종거래처/);
  deny=true;await stock.getByRole('button',{name:'재고 새로고침'}).click();
  await stock.getByRole('status').getByText(/조회 권한/).waitFor();
  assert.equal(await stock.locator('[data-wm=list] .row').count(),0);
  deny=false;await stock.getByRole('button',{name:'재고 새로고침'}).click();
  await stock.getByText('12kg',{exact:true}).first().waitFor();
  await stock.getByText('이력번호별 재고').click();
  await stock.getByText('LOT QA-001').waitFor();
  const search=stock.getByRole('searchbox');
  await search.fill('없는 재고');await stock.getByText('조건에 맞는 재고가 없습니다.').waitFor();
  await page.locator('[data-view=welstory-dispatch]').click();
  await dispatch.getByText('이 날짜에 확인된 출고요청서가 아직 없습니다.').waitFor();
  const date=dispatch.getByLabel('출고일');
  await date.fill('2026-12-20');await date.dispatchEvent('change');
  const list=dispatch.locator('[data-wm=list]'),history=dispatch.locator('[data-wm=history]');
  await history.getByRole('heading',{name:'추가 발주 내역'}).waitFor();
  assert.equal(await history.locator('.wm-history-head span').textContent(),'1건');
  assert.match(await history.innerText(),/이미 포함/);
  assert.equal(await history.locator('.row-value').textContent(),'추가 1 박스');
  assert.equal(await history.locator('.row-title').textContent(),name);
  assert.deepEqual(await list.locator('.row-value').allTextContents(),['2 kg','4 박스']);
  assert.equal(await list.locator('.wm-included').count(),1);
  assert.equal(await list.locator('.row').last().locator('.wm-included').textContent(),'추가 포함');
  assert.equal(await dispatch.locator('img').count(),0);
  assert.match(await dispatch.getByRole('status').innerText(),/총중량 18kg/);
  const pending=page.waitForEvent('download');await dispatch.getByRole('button',{name:'엑셀 다운로드'}).click();
  assert.equal((await pending).suggestedFilename(),'출고표.xlsx');
  for(const w of [320,390,479,480,760]){
   await page.setViewportSize({width:w,height:844});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   const field=await date.boundingBox();
   const searchButton=await dispatch.getByRole('button',{name:'조회',exact:true}).boundingBox();
   const excel=await dispatch.getByRole('button',{name:'엑셀 다운로드'}).boundingBox();
   assert.equal(searchButton.y,field.y,'date and lookup must line up at '+w);
   assert.equal(searchButton.height,field.height);
   assert.ok(searchButton.x>=field.x+field.width);
   if(w<480){
    assert.ok(excel.y>=field.y+field.height);
    assert.ok(excel.x<=field.x && excel.x+excel.width===searchButton.x+searchButton.width);
   }else{
    assert.equal(excel.y,field.y);
    assert.ok(excel.x>=searchButton.x+searchButton.width);
   }
   assert.ok((await history.boundingBox()).y>=(await list.boundingBox()).y+(await list.boundingBox()).height);
  }
  const reload=()=>dispatch.getByRole('button',{name:'조회',exact:true}).click();
  snapshot.morning={rounds:[{slot:0},{slot:1,checkedAt:snapshot.checkedAt}],
   events:['added','changed','removed'].map(kind=>({slot:1,kind,name,unit:'BOX',
    before:kind==='added'?0:1,after:kind==='removed'?0:2}))};
  await reload();
  await history.getByRole('heading',{name:'회차별 변경 이력'}).waitFor();
  assert.equal(await list.locator('.wm-included').count(),0);
  assert.equal(await history.locator('.wm-history-head span').textContent(),'3건');
  await history.locator('summary').click();
  assert.deepEqual(await history.locator('.row-value').allTextContents(),['추가','변경','제외']);
  delete snapshot.morning;snapshot.additions=[];
  await reload();
  await list.getByText('4 박스',{exact:true}).waitFor();
  assert.equal(await history.innerHTML(),'');
  assert.equal(await history.isVisible(),false);
  for(const action of ['조회','엑셀 다운로드']){
   expired=true;
   await dispatch.getByRole('button',{name:action,exact:true}).click();
   await page.locator('#login-view').waitFor();
   assert.match(await page.locator('#login-message').innerText(),/다시 로그인/);
   assert.equal(await page.evaluate(()=>localStorage.getItem('dbmt_mobile_admin_session_token')),null);
   assert.equal(await list.locator('.row').count(),0);
   expired=false;
   await page.locator('#login-id').fill('qauser');await page.locator('#login-pin').fill('1234');
   await page.locator('#login-btn').click();
   await list.getByText('4 박스',{exact:true}).waitFor();
  }
  hold=true;await dispatch.getByRole('button',{name:'조회',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#view-welstory-dispatch [data-wm=message]').textContent==='불러오는 중…');
  await page.getByRole('button',{name:'로그아웃'}).click();
  release?.();
  await page.locator('#login-view').waitFor();
  assert.equal(await dispatch.locator('[data-wm=list] .row').count(),0);
  assert.equal(await page.evaluate(()=>localStorage.getItem('dbmt_mobile_admin_session_token')),null);
  assert.deepEqual(errs,[]);
  console.log('Mobile Welstory: 10 menus, existing signed-in path, deny/allow, shared stock model, dispatch date, XLSX, alignment at 320–760px, logout PASS');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
