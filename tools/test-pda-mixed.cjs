// Browser-only fixtures: intercept every request, including the remote RPCs.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const root=path.resolve(__dirname,'..'),artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-mixed-'));
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:320,height:533},isMobile:true,hasTouch:true});
    const writes=[],errors=[],history=[],partner={id:'partner',name:'테스트 거래처',tradeType:'매출'};
    const product='9826101312000623598584',db='DB2610131200-ABC120',raw='DR112345678901234567890123456',raw2='07607600224004601707009477';
    let lose=true,reject=false;
    page.setDefaultTimeout(4500);page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),name=url.pathname.split('/').pop();
      if(url.hostname==='localhost'){
        const file=path.resolve(root,url.pathname.slice(1));
        if(file.startsWith(root+path.sep)&&fs.existsSync(file))return route.fulfill({path:file});
        return route.fulfill({status:404});
      }
      const body=req.postDataJSON();
      const reply=json=>route.fulfill({json:{ok:true,...json}});
      if(name==='dbmt_erp_login'||name==='dbmt_erp_session')return reply({token:'test',user:{id:'qa',displayName:'테스트'}});
      if(['dbmt_pda_bootstrap','dbmt_pda_raw_bootstrap'].includes(name))
        return reply({canSave:true,locations:['가공장','물류창고','물류창고(동부축산)'],partners:[partner]});
      const row={registered:true,location:'가공장',state:'in_stock',revision:2,origin:'국내산',lot:'LOT1'};
      if(name==='dbmt_pda_lookup')return reply({item:{...row,code:db,labelId:'one',product:'돈사태(작업)',weight:5,productionPending:false}});
      if(name==='dbmt_pda_raw_resolve'){
        const code=body.p_code;
        if(![raw,raw2].includes(code))return route.fulfill({status:400,json:{code:'P0001',message:'미등록 박스'}});
        return reply({item:{...row,id:code,code,product:'돈등심',productId:'r1',stockRowId:code===raw?'src1':'src2',
          ruleKey:code===raw?'manual:v1':'sm2:v1:mt:130',weight:10.5,rule:'등록 박스'}});
      }
      if(name==='dbmt_pda_mixed_commit'){
        writes.push(body);
        if(reject)return route.fulfill({status:400,json:{code:'P0001',message:'현재 재고 지점이 다릅니다.'}});
        const result={requestId:body.p_request_id,count:body.p_items.length,weight:body.p_items.reduce((sum,i)=>sum+(i.labelWeight||5),0),
          items:body.p_items.map(i=>({kind:i.kind,product:i.kind==='raw'?'돈등심':'돈사태(작업)',weight:i.labelWeight||5,lot:row.lot})),
          fromLocation:body.p_location,toLocation:body.p_to_location};
        if(!history.some(r=>r.id===result.requestId))history.push({id:result.requestId,kind:'mixed',result,
          request:{mode:body.p_mode,location:body.p_location,toLocation:body.p_to_location,date:body.p_date}});
        if(lose){lose=false;return route.abort();}
        return reply(result);
      }
      if(name==='dbmt_work_pick')return reply({canScan:true,orders:[],batches:[],open:[]});
      if(name==='dbmt_pda_mixed_history')return reply({rows:history});
      errors.push(name);return route.abort();
    });
    const wait=msg=>page.locator('#status').filter({hasText:msg}).waitFor();
    const scan=async code=>{await page.fill('#barcode',code);await page.press('#barcode','Enter');
      await page.waitForFunction(()=>!document.getElementById('save-detail').textContent.includes('조회 중'));};
    const submit=async()=>{await page.click('#save');await page.check('#confirm-checked');await page.click('#confirm-save');};
    await page.goto('http://localhost/pda.html');await page.fill('#login-id','qa');await page.fill('#login-password','0000');await page.click('#login-submit');
    await page.locator('#receipt-kind').waitFor();
    await page.click('[value=outbound]');await page.waitForURL(/mode=outbound/);await page.selectOption('#partner','partner');
    assert(await page.isHidden('#receipt-kind'));assert(await page.isHidden('#inbound-fields'));
    await scan(product);await scan(raw);await scan(db);await wait('이미 목록');await scan(raw);await wait('이미 목록');
    assert.equal(await page.locator('#items li').count(),2);assert.match(await page.innerText('#total'),/15.50/);
    await page.click('#group-title');assert.equal(await page.locator('.pda-summary').count(),2);
    await page.screenshot({path:path.join(artifacts,'outbound.png'),fullPage:true});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await submit();await wait('같은 요청');await page.reload();await page.locator('#workspace').waitFor();await page.click('#save');await wait('저장 완료');
    assert.deepEqual(writes[0],writes[1]);assert.equal(history.length,1);
    assert.equal(writes[0].p_trader_id,'partner');assert.equal(writes[0].p_items[0].barcode,db);
    assert.deepEqual(writes[0].p_items.map(i=>i.kind),['product','raw']);
    await page.check('[value=transfer]');await page.selectOption('#transfer-direction','가공장|물류창고');
    assert(await page.isHidden('#partner-fields'));assert(await page.isHidden('#receipt-kind'));
    await scan(raw);await scan(product);await scan(raw2);assert.match(await page.innerText('#total'),/26.00/);
    reject=true;await submit();await wait('현재 재고');assert.equal(await page.locator('#items li').count(),3);
    reject=false;await submit();await wait('재고이동 완료');
    assert.deepEqual(writes.at(-1).p_items.map(i=>i.sourceId),['src1',undefined,'src2']);
    assert.equal(writes.at(-1).p_to_location,'물류창고');assert.equal(writes.at(-1).p_trader_id,null);
    await page.click('#history-open');await page.locator('#history-list details').nth(1).waitFor();await page.click('#history-close');
    await scan(raw2);await scan(raw);await submit();await wait('재고이동 완료');
    assert.deepEqual(writes.at(-1).p_items.map(i=>i.sourceId),['src2','src1']);
    await page.click('.pda-operations a');await page.waitForURL(/pda-work.html/);
    await page.locator('#operations').waitFor();
    const layout=()=>page.evaluate(()=>{
      const rect=el=>{
        const {x,y,width,height}=el.getBoundingClientRect();
        return [x,y,width,height];
      };
      const tabs=[...document.querySelectorAll('#operations :is(a,span)')];
      return {
        shell:[...document.querySelectorAll('.pda-header,.brand,.header-actions,.header-actions button,#operations')].map(rect),
        logo:document.querySelector('.brand img').naturalWidth,
        buttons:tabs.map(el=>[el.textContent,rect(el),getComputedStyle(el).fontSize]),
        active:tabs.findIndex(el=>el.matches('[aria-current],input:checked+span')),
        overflow:document.documentElement.scrollWidth>innerWidth
      };
    });
    for(const [width,height] of [[320,533],[390,844],[788,1020]]){
      await page.setViewportSize({width,height});
      let baseline;
      for(const [i,url] of ['pda.html','pda-raw.html?mode=outbound','pda-raw.html?mode=transfer','pda-work.html','pda-raw.html'].entries()){
        await page.goto('http://localhost/'+url);
        await page.locator(i===3?'#home':'#workspace').waitFor();
        const {active,overflow,...header}=await layout();
        assert.equal(active,i%4);assert(!overflow);assert(header.logo>0);
        baseline??=header;
        assert.deepEqual(header,baseline,'PDA header and tab layout: '+width+' '+url);
        await page.screenshot({path:path.join(artifacts,width+'-'+i+'.png')});
        if(i===3){
          await page.click('#draft');await page.locator('#scan:focus').waitFor();
          await page.screenshot({path:path.join(artifacts,width+'-scan.png')});
          assert.deepEqual(await layout(),{...baseline,active:3,overflow:false});
        }
      }
    }
    assert.deepEqual(errors,[]);
    console.log('PASS: 320px navigation, product + manual/SM raw shipment, duplicate, atomic retry, multi-source movement, rejection and history',artifacts);
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
