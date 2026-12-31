// Run the real menu and button permission checks against a fictional read-only session.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {loadErp}=require('./test-workspace-tabs.cjs');

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    page.setDefaultTimeout(5000);
    await page.routeWebSocket('**/*',ws=>ws.close());
    await page.clock.setFixedTime(new Date('2026-12-31T12:34:00+09:00'));
    await loadErp(page);
    await page.evaluate(async()=>{
      const rpc=window.sbRpc;
      qa.menus=['schedule','welstory_management'];
      qa.dates=[];
      window.sbRpc=async(name,args,...rest)=>{
        if(name==='dbmt_erp_get_welstory_dispatch'){
          qa.dates.push(args.p_ship_date);
          return {ok:true,snapshot:null};
        }
        const data=await rpc(name,args,...rest);
        if(name==='dbmt_erp_session') for(const permission of data.permissions){
          Object.assign(permission,{canCreate:false,canUpdate:false,canDelete:false});
        }
        return data;
      };
      await DBMTAuth.initializeSession(true);
      showPage('p-welstory-dispatch',document.getElementById('nav-welstory-dispatch'));
    });
    const panel=page.locator('#p-welstory-dispatch');
    await panel.locator('[data-wsr-offset="0"]').waitFor();
    assert.deepEqual(await panel.locator('button[data-wsr-offset]:visible').allTextContents(),['당일','+1일','+2일','+3일']);
    for(const [offset,date] of [[1,'2027-01-01'],[2,'2027-01-02'],[3,'2027-01-03'],[0,'2026-12-31']]){
      const button=panel.locator('[data-wsr-offset="'+offset+'"]');
      await button.click();
      assert.equal(await button.getAttribute('aria-pressed'),'true');
      assert.equal(await panel.locator('[data-wsr="date"]').inputValue(),date);
      assert.equal(await page.evaluate(()=>qa.dates.at(-1)),date);
    }
    assert.deepEqual(await page.evaluate(()=>['create','update','delete'].map(a=>DBMTAuth.can('welstory_management',a))),[false,false,false]);
    const denied=await page.evaluate(async()=>{
      qa.menus=['schedule'];
      await DBMTAuth.initializeSession(true);
      return showPage('p-welstory-dispatch',document.getElementById('nav-welstory-dispatch'));
    });
    assert.equal(denied,false);
    assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
    console.log('PASS: read-only dispatch quick dates across New Year, no write rights, no access after revocation');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
