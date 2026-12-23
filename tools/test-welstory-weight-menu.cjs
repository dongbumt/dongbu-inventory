// Test the actual ERP shell and bundled UI. All sessions and mail requests are simulated.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const {loadErp}=require('./test-workspace-tabs.cjs');
const root=path.resolve(__dirname,'..');
const web=process.env.DBMT_WEIGHT_WEB_BASE;
async function test(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1440,height:1050}});
    await context.routeWebSocket('**/*',ws=>ws.close());
    const page=await context.newPage(),errors=[],bodies=[],assets=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(web?45000:8000);
    const stamp=Date.now();
    let blockBundle=true;
    await loadErp(page,async(route,url)=>{
      const name=url.pathname.slice(1)||'index.html',file=path.resolve(root,name);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!(/\.(html|css|js|png|svg|ico|webp|jpe?g|woff2?|ttf)$/i.test(name)))return route.abort();
      assets.push(name);
      if(blockBundle && name==='welstory-weight-ui.js')return route.abort();
      if(!web)return route.fulfill({path:file});
      const target=new URL(name,web);
      if(!target.href.startsWith(web))return route.abort();
      target.searchParams.set('qa',stamp);
      const response=await context.request.get(target.href,{maxRedirects:0});
      assert.equal(response.status(),200,'Static file '+name);
      return route.fulfill({body:await response.body(),contentType:response.headers()['content-type']});
    });
    const panel=page.locator('#p-welstory-weight'),nav=page.locator('#nav-welstory-weight');
    const save=panel.getByRole('button',{name:'초안 저장',exact:true});
    const verify=panel.getByRole('button',{name:'발송 연결 확인',exact:true});
    const date=panel.getByLabel('공통 입고일',{exact:true});
    const loadOrders=panel.getByRole('button',{name:'출고요청서 불러오기',exact:true});
    const login=(id,permissions)=>page.evaluate(async({id,permissions})=>{
      sessionStorage.setItem('dbmt_erp_user_session_token',id);
      if(!qa.basis)qa.basis=sbRpc;
      window.sbRpc=async(name,args)=>name==='dbmt_erp_session'?{
        ok:true,user:{id,displayName:'가상 사용자'},
        permissions:[{menuCode:'schedule',canView:true},{menuCode:'welstory_weight',...permissions},
          ...(id==='sender'?[{menuCode:'welstory_management',canView:true}]:[])]
      }:qa.basis(name,args);
      await DBMTAuth.initializeSession(true);
    },{id,permissions});
    const enter=id=>page.evaluate(id=>showPage('p-'+id),id);
    let unauthorized=false;
    await page.route('**/functions/v1/welstory-weight',async route=>{
      const request=route.request(),body=request.postDataJSON();
      assert.equal(request.method(),'POST');
      assert(request.headers().apikey);
      assert(['list','verify','dispatch'].includes(body.action));
      bodies.push(body);
      if(unauthorized)return route.fulfill({status:403,json:{error:'조회 권한이 없습니다.'}});
      if(body.action==='verify')return route.fulfill({json:{verified:true}});
      if(body.action==='dispatch'){
        const master={id:require('node:crypto').randomUUID(),version:1,active:1,centerCode:'E100',
          siteCode:'003',siteName:'모의사업장',itemCode:'009',itemName:'모의품목',
          recipientName:'가상담당',recipient:'test@example.invalid'};
        return route.fulfill({json:{shipDate:body.shipDate,checkedAt:new Date().toISOString(),
          lineCount:1,masters:[master],rows:[{masterId:master.id,masterVersion:1,date:'2026-12-25',
          ordered:12.5,source:'12.5 KG',previous:null}],issues:[]}});
      }
      return route.fulfill({json:{masters:[],history:[],drafts:[],hasMore:false,
        mail:{configured:true,sender:body.p_token+'@example.test',introduction:'가상 발신사'}}});
    });
    assert.equal(await enter('welstory-weight'),false);
    assert(await nav.isHidden());
    const read={canView:true},edit={...read,canCreate:true,canUpdate:true},full={...edit,canApiSend:true,canDelete:true};
    await login('read',read);
    assert(!assets.includes('welstory-weight-ui.js'));
    assert(!bodies.length);
    await page.locator('[data-nav-group="welstory"] .nav-group-title').click();
    assert(await nav.isVisible());
    assert(await page.locator('#nav-welstory-dispatch').isHidden());
    await nav.click();
    blockBundle=false;
    await panel.getByRole('button',{name:'다시 불러오기'}).click();
    await panel.getByText(/read@example\.test/).first().waitFor();
    assert(await save.isDisabled() && await verify.isDisabled() && await date.isDisabled());
    assert.deepEqual(bodies,[{p_token:'read',action:'list',page:0}]);
    await login('writer',edit);
    await panel.getByText(/writer@example\.test/).first().waitFor();
    assert(await save.isEnabled() && await verify.isDisabled());
    assert(await loadOrders.isHidden());
    await date.fill('2026-12-30');
    await enter('schedule');
    await enter('welstory-weight');
    assert.equal(await date.inputValue(),'2026-12-30');
    assert.equal(bodies.length,2,'tab resume must preserve unsaved input');
    await login('sender',full);
    await panel.getByText(/sender@example\.test/).first().waitFor();
    assert(await verify.isEnabled());
    assert(!bodies.some(b=>b.action==='dispatch'));
    const dialog=panel.getByRole('dialog',{name:'출고요청서 불러오기'});
    const fetched=page.waitForResponse(r=>r.url().endsWith('/functions/v1/welstory-weight'));
    await loadOrders.click();
    await fetched;
    assert.deepEqual(bodies.at(-1),{p_token:'sender',action:'dispatch',shipDate:await dialog.getByLabel('출고일',{exact:true}).inputValue()});
    await dialog.getByRole('button',{name:'선택한 1건 불러오기'}).click();
    await dialog.waitFor({state:'hidden'});
    const loaded=await panel.locator('.weight-batch-table tbody').innerText();
    for(const value of ['용인','모의사업장','모의품목','12.50'])assert(loaded.includes(value),value);
    await panel.getByLabel('1번 품목 실중량').fill('12.35');
    assert((await panel.locator('.weight-preview').innerText()).includes('차감 0.15 KG'));
    await verify.click();
    await panel.getByText(/계정 인증을 확인했습니다/).waitFor();
    assert.deepEqual(bodies.at(-1),{p_token:'sender',action:'verify'});
    unauthorized=true;
    await verify.click();
    await panel.getByText(/로그인 상태를 확인/).waitFor();
    assert.equal(await panel.getByText(/sender@example\.test/).count(),0);
    unauthorized=false;
    await panel.getByRole('button',{name:'다시 불러오기'}).click();
    await panel.getByText(/sender@example\.test/).first().waitFor();
    // Ignore the abort deliberately. Even a late, successful old response
    // must never overwrite the next user's recipients or history.
    await page.evaluate(()=>{
      const original=window.fetch;
      window.fetch=(url,options)=>{
        if(!String(url).endsWith('/functions/v1/welstory-weight'))return original(url,options);
        window.fetch=original;
        return new Promise(resolve=>{
          qa.finishLate=()=>resolve(Response.json({history:[],drafts:[],masters:[],hasMore:false,
            mail:{configured:true,sender:'stale@example.test'}}));
        });
      };
    });
    await login('late',full);
    await page.waitForFunction(()=>typeof qa.finishLate==='function');
    await login('next',read);
    await panel.getByText(/next@example\.test/).first().waitFor();
    await page.evaluate(()=>{qa.finishLate();return new Promise(requestAnimationFrame);});
    assert(await panel.getByText(/next@example\.test/).first().isVisible());
    assert.equal(await panel.getByText(/stale@example\.test/).count(),0);
    await login('sender',{});
    assert(await nav.isHidden());
    assert.equal(await panel.locator(':scope > *').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS: '+(web?'published':'local')+' ERP menu, role isolation, dispatch import and adjustment preview, lazy/retry, view/edit/API-send, tab draft retention, server denial and account cleanup.');
  }finally{await browser.close();}
}
test().catch(e=>{console.error(e);process.exitCode=1;});
