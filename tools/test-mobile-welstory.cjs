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
  let deny=false,hold=null,release=null;
  const snapshot={observedAt:'2026-12-19T00:21:00Z',checkedAt:'2026-12-19T00:31:00Z',hasExcel:true,totalKg:4,
   summary:[{name:'가상 <img> 우부채살',allocations:'테스트센터 1',qty:1,unit:'BOX',pack:'4K × 1박스',kg:4}],
   additions:[{name:'가상 우부채살',qty:1,unit:'BOX',center:'테스트센터',store:'테스트점'}]};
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
   if(name==='dbmt_mobile_admin_snapshot')data={account:{displayName:'QA'},serverTime:'2026-12-19T00:31:00Z',transactions:[],prod:[],appData:{}};
   else if(name==='dbmt_mobile_admin_driver_week')data={attendance:[]};
   else if(name==='dbmt_mobile_admin_logout')data=true;
   else{
    assert.equal(p.p_token,'test-erp','Welstory must not use mobile PIN token');
    if(deny)data={ok:false,code:'permission_denied'};
    else if(name==='dbmt_erp_get_welstory_management'){
     data={ok:true,specs:[{id:'s',trader:'샘플거래처',material:'우부채살',cutting_spec:'2.3cm',sales_products:[{id:'p',name:'냉동 우부채살'}]}],
      products:[{id:'p',name:'냉동 우부채살'}],ledger:[{id:'r',type:'입고',date:'2026-12-18',product:'냉동 우부채살',labelProductId:'p',weight:12,lot:'QA-001',stockRowId:'stock-1'}]};
    }else if(name==='dbmt_erp_get_welstory_dispatch'){
     if(hold)await new Promise(resolve=>release=resolve);
     data=p.p_ship_date==='2026-12-20'?{ok:true,snapshot,...(p.p_excel?{excel:'UEsDBA==',filename:'출고표.xlsx'}:{})}:{ok:true,snapshot:null};
    }else throw Error('Unexpected RPC '+name);
   }
   await route.fulfill({headers,contentType:'application/json',body:JSON.stringify(data)}).catch(()=>{});
  });
  await page.goto('http://mobile.test/mobile-admin.html');
  await page.locator('[data-view=welstory-stock]').click();
  assert.equal(await page.locator('.menu button').count(),11);
  const stock=page.locator('#view-welstory-stock'),dispatch=page.locator('#view-welstory-dispatch');
  await stock.getByRole('link',{name:'개인 ERP 계정으로 로그인'}).waitFor();
  assert.match(await stock.getByRole('link').getAttribute('href'),/mobile-welstory=stock$/);
  assert.equal(calls.filter(c=>c.name.startsWith('dbmt_erp_')).length,0);
  await page.evaluate(()=>sessionStorage.setItem('dbmt_erp_user_session_token','test-erp'));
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
  await dispatch.getByText('가상 <img> 우부채살',{exact:true}).waitFor();
  assert.equal(await dispatch.locator('img').count(),0);
  assert.match(await dispatch.getByRole('status').innerText(),/총중량 4kg/);
  const pending=page.waitForEvent('download');await dispatch.getByRole('button',{name:'엑셀 다운로드'}).click();
  assert.equal((await pending).suggestedFilename(),'출고표.xlsx');
  for(const w of [320,390,760]){
   await page.setViewportSize({width:w,height:844});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  }
  hold=true;await dispatch.getByRole('button',{name:'조회',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#view-welstory-dispatch [data-wm=message]').textContent==='불러오는 중…');
  await page.getByRole('button',{name:'로그아웃'}).click();
  release?.();
  await page.locator('#login-view').waitFor();
  assert.equal(await dispatch.locator('[data-wm=list] .row').count(),0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('dbmt_erp_user_session_token')),null);
  assert.deepEqual(errs,[]);
  console.log('Mobile Welstory: 11 menus, existing signed-in path, deny/allow, shared stock model, dispatch date, XLSX, 320–760px, logout PASS');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
