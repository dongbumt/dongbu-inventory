// Exercise the actual session permission lookup and reporting UI with no outbound requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..');
const html=fs.readFileSync(path.join(repo,'index.html'),'utf8');
const panel=html.match(/<details[^>]*id="trace-mtrace-report"[^>]*>[\s\S]*?id="mtrace-report-history"[\s\S]*?<\/details>\s*<\/details>/)?.[0];
assert(panel,'missing domestic trace report panel');

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page=await browser.newPage({serviceWorkers:'block'}),errors=[];
    page.setDefaultTimeout(5000);
    page.on('pageerror',err=>errors.push(err.message));
    await page.route('**/*',route=>route.request().url()==='https://erp.test/' ?
      route.fulfill({contentType:'text/html; charset=utf-8',body:'<input id="trace-preview-from" value="2026-12-01"><input id="trace-preview-to" value="2026-12-01">'+panel}) : route.abort());
    await page.goto('https://erp.test/');
    await page.evaluate(()=>{
      sessionStorage.setItem('dbmt_erp_user_session_token','qa');
      window.grant={menuCode:'trace_integration',canView:true,canApiSend:false};
      window.transactions=[{id:'qa1',nationalPartCode:'QA',nationalPartName:'시험 부위'}];
      window.sbRpc=async name=>{
        if(name==='dbmt_erp_session')return {ok:true,user:{id:'qa'},permissions:[{...grant}]};
        if(name==='dbmt_erp_trace_preview')return {ok:true,rows:[{transactionId:'qa1',date:'2026-12-01',
          provider:'domestic_pig',transactionType:'생산입고',product:'시험 품목',weight:10}]};
        throw Error(name);
      };
      window.confirmations=0;window.confirm=()=>{confirmations++;return false;};
      window.sbFunctionRequest=async(name,{action})=>{
        if(name!=='mtrace-report'||action!=='status')throw Error('Unexpected action: '+action);
        return {ready:true,mode:'T',history:[]};
      };
    });
    for(const file of ['trace-mtrace-report.js','m02-auth.js'])await page.addScriptTag({path:path.join(repo,file)});
    await page.waitForFunction(()=>DBMTAuth.isPersonal());
    await page.locator('#trace-mtrace-report summary').first().click();
    await page.getByText('테스트 전송 연결',{exact:true}).waitFor();
    await page.locator('[data-mtrace-kind="packaging"]').click();
    const form=page.locator('#mtrace-report-form'),send=form.locator('button[type="submit"]');
    await page.locator('#mtrace-report-select-all').click();
    assert(await send.isDisabled(),'view-only users cannot send selected items');
    await form.evaluate(node=>node.requestSubmit());
    assert.equal(await page.evaluate(()=>confirmations),0,'the submit handler independently checks permission');
    await page.evaluate(()=>{grant.canApiSend=true;return DBMTAuth.initializeSession(true);});
    await page.locator('#mtrace-report-select-none').click();
    assert(await send.isDisabled(),'selection is still required');
    await page.locator('#mtrace-report-select-all').click();
    assert(await send.isEnabled(),'API send permission enables the selected report');
    await send.click();
    assert.equal(await page.evaluate(()=>confirmations),1,'authorized submission reaches the confirmation prompt');
    assert.deepEqual(errors,[]);
    console.log('PASS: domestic trace report view-only guard and API send permission, cancelled before dispatch.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
