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
      route.fulfill({contentType:'text/html; charset=utf-8',body:'<input id="trace-preview-from" value="2026-11-01"><input id="trace-preview-to" value="2026-11-30">'+panel}) : route.abort());
    await page.goto('https://erp.test/');
    await page.evaluate(()=>{
      sessionStorage.setItem('dbmt_erp_user_session_token','qa');
      window.grant={menuCode:'trace_integration',canView:true,canApiSend:false};
      window.transactions=[{id:'qa1',nationalPartCode:'QA',nationalPartName:'시험 부위'}];
      window.reportQueries=[];
      window.sbRpc=async (name,args)=>{
        if(name==='dbmt_erp_session')return {ok:true,user:{id:'qa'},permissions:[{...grant}]};
        if(name==='dbmt_erp_trace_preview'){
          reportQueries.push([args.p_from,args.p_to]);
          return {ok:true,rows:[
            {transactionId:'qa1',date:'2026-12-01',provider:'domestic_pig',transactionType:'생산입고',product:'시험 품목',weight:10},
            {transactionId:'outside',date:'2026-11-30',provider:'domestic_pig',transactionType:'생산입고',product:'기간 밖 품목',weight:20}
          ]};
        }
        throw Error(name);
      };
      window.confirmations=[];window.confirm=message=>{confirmations.push(message);return false;};
      window.sbFunctionRequest=async(name,{action})=>{
        if(name!=='mtrace-report'||action!=='status')throw Error('Unexpected action: '+action);
        return {ready:true,mode:'T',history:[]};
      };
    });
    for(const file of ['trace-mtrace-report.js','m02-auth.js'])await page.addScriptTag({path:path.join(repo,file)});
    await page.waitForFunction(()=>DBMTAuth.isPersonal());
    await page.locator('#trace-mtrace-report summary').first().click();
    await page.getByText('테스트 전송 연결',{exact:true}).waitFor();
    const from=page.locator('#mtrace-report-from'),to=page.locator('#mtrace-report-to');
    await from.fill('2026-12-01');
    await to.fill('2026-12-05');
    await page.locator('[data-mtrace-kind="packaging"]').click();
    const form=page.locator('#mtrace-report-form'),send=form.locator('button[type="submit"]');
    await page.locator('#mtrace-report-select-all').click();
    assert(await send.isDisabled(),'view-only users cannot send selected items');
    await form.evaluate(node=>node.requestSubmit());
    assert.equal(await page.evaluate(()=>confirmations.length),0,'the submit handler independently checks permission');
    assert.deepEqual(await page.evaluate(()=>reportQueries),[['2026-12-01','2026-12-05']]);
    assert.equal(await page.getByText('기간 밖 품목',{exact:true}).count(),0);
    assert.equal(await page.locator('#mtrace-report-count').textContent(),'품목 1건 선택');
    await page.evaluate(()=>{grant.canApiSend=true;return DBMTAuth.initializeSession(true);});
    await page.locator('#mtrace-report-select-none').click();
    assert(await send.isDisabled(),'selection is still required');
    await page.locator('#mtrace-report-select-all').click();
    assert(await send.isEnabled(),'API send permission enables the selected report');
    await send.click();
    const confirmations=await page.evaluate(()=>window.confirmations);
    assert.equal(confirmations.length,1,'authorized submission reaches the confirmation prompt');
    assert.match(confirmations[0],/2026-12-01 ~ 2026-12-05/);
    await from.fill('2026-12-02');
    assert(await form.isHidden(),'changing the reporting period discards the prior selection');
    await page.locator('#mtrace-report-load').click();
    await page.getByText('2026-12-02 ~ 2026-12-05 · 포장실적 후보 0건',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('PASS: domestic trace report permission and independent reporting period, cancelled before dispatch.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
