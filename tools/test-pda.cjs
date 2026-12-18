// Isolated browser fixtures: all remote requests intercepted; no hardware or business writes.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),vm=require('node:vm');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..'),artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-pda-'));
new vm.Script(fs.readFileSync(path.join(repo,'pda.js'),'utf8'));
const server=http.createServer((req,res)=>{
  const file=path.resolve(repo,new URL(req.url,'http://local').pathname.slice(1)||'pda.html');
  if(!file.startsWith(repo+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));
});
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const testUrl=process.env.DBMT_PDA_TEST_URL||`http://127.0.0.1:${server.address().port}/pda.html`;
  const testBase=new URL('.',testUrl);
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',args:['--mute-audio']});
  try{
    const context=await browser.newContext({viewport:{width:320,height:533},isMobile:true,hasTouch:true});
    const user={id:'qa-user',displayName:'테스트',loginId:'qa'};
    const fixture={labelId:'qa-label',code:'DB2610131200-ABC120',product:'돈등심(치즈돈까스용 10mm 슬라이스)',weight:5,lot:'L12610134894005',origin:'국내산',storage:'냉동',packunit:'5KG',mfgdate:'2026-10-13',expdate:'2027-10-12',registered:false,state:'in_stock',revision:0,location:'가공장',stockRowId:'qa-opening-source'};
    let current={...fixture},commits=[],lookups=[],failAfterSave=false,canSave=true,canView=true,lookupDelay=0,commitDelay=0,denyCommit=false,expireCommit=false;
    const saved=new Map(),requests=new Map(),errors=[];
    const result=body=>({ok:true,requestId:body.p_request_id,count:body.p_items.length,weight:5*body.p_items.length,received:body.p_mode==='inbound'&&current.state!=='shipped'?body.p_items.length:0,returned:body.p_mode==='inbound'&&current.state==='shipped'?body.p_items.length:0,shipped:body.p_mode==='outbound'?body.p_items.length:0,negativeStock:body.p_mode==='outbound'?[{product:fixture.product,lot:fixture.lot,weight:-3}]:[],items:body.p_items.map(item=>({...fixture,transactionId:'qa-tx-'+body.p_request_id+'-'+item.barcode,code:item.barcode,action:body.p_mode==='outbound'?'ship':current.state==='shipped'?'return':'receive'})),savedAt:new Date().toISOString()});
    await context.route('https://**/*',async route=>{
      const url=new URL(route.request().url());
      if(route.request().method()==='GET'){
        if(url.origin===testBase.origin&&url.pathname.startsWith(testBase.pathname))return route.continue();
        return route.abort();
      }
      const name=new URL(route.request().url()).pathname.split('/').pop(),body=route.request().postDataJSON();
      let data;
      if(name==='dbmt_erp_login'||name==='dbmt_erp_session')data={ok:true,token:'qa-token',user};
      else if(name==='dbmt_erp_logout')data=true;
      else if(name==='dbmt_pda_bootstrap'||name==='dbmt_pda_raw_bootstrap'){
        if(!canView){await route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({code:'42501',message:'PDA 입출고 조회·등록 권한을 확인해주세요.'})});return;}
        data={ok:true,locations:['가공장','물류창고','물류창고(동부축산)'],partners:[{id:'qa-partner',name:'테스트 매출처',tradeType:'매출'}],canSave};
      }
      else if(name==='dbmt_pda_lookup'){
        lookups.push(body.p_code);if(lookupDelay)await new Promise(resolve=>setTimeout(resolve,lookupDelay));
        if(body.p_code==='LOOKUP-NETWORK-ERROR'){await route.abort();return;}
        if(body.p_code==='LOT-ONLY'){await route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({code:'P0001',message:'제품 고유바코드를 읽어주세요.'})});return;}
        data={ok:true,item:{...current,...(body.p_code.endsWith('1')?{labelId:'qa-label-2',code:'DB2610131200-ABC121'}:{})}};
      }else if(name==='dbmt_pda_commit'){
        commits.push(body);
        if(commitDelay)await new Promise(resolve=>setTimeout(resolve,commitDelay));
        if(expireCommit){await route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({code:'28000',message:'로그인이 만료되었습니다.'})});return;}
        if(denyCommit){await route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({code:'P0001',message:'다른 작업자가 처리한 라벨입니다.'})});return;}
        if(!saved.has(body.p_request_id)){saved.set(body.p_request_id,result(body));requests.set(body.p_request_id,{mode:body.p_mode,location:body.p_location,note:body.p_note});current={...current,registered:true,state:body.p_mode==='outbound'?'shipped':'in_stock',revision:current.revision+1,location:body.p_location};}
        if(failAfterSave){failAfterSave=false;await route.abort();return;}
        data=saved.get(body.p_request_id);
      }else if(name==='dbmt_pda_transfer'){
        commits.push(body);
        const from=body.p_from_location,to=body.p_to_location;
        if(!saved.has(body.p_request_id)){
          assert.deepEqual(body.p_items,[{barcode:current.code,revision:current.revision}]);
          assert.equal(from,current.location);
          assert.notEqual(from,to);
          assert.equal(current.state,'in_stock');
          assert(!current.productionPending);
          current={...current,registered:true,location:to,revision:current.revision+1};
          requests.set(body.p_request_id,{mode:'transfer',location:from,toLocation:to,note:body.p_note});
          saved.set(body.p_request_id,{ok:true,requestId:body.p_request_id,count:1,weight:current.weight,fromLocation:from,toLocation:to,
            items:[{...current,action:'transfer',transactionId:'qa-transfer-'+body.p_request_id}],savedAt:new Date().toISOString()});
        }
        if(failAfterSave){failAfterSave=false;await route.abort();return;}
        data=saved.get(body.p_request_id);
      }else if(name==='dbmt_pda_history'||name==='dbmt_pda_mixed_history')data={ok:true,rows:[...saved.values()].map(r=>({id:r.requestId,created_at:r.savedAt,request:requests.get(r.requestId),result:r}))};
      else throw Error('Unexpected remote request: '+name);
      await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
    });
    const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());
    await page.goto(testUrl);
    const instrumentSound=()=>page.evaluate(()=>{window.__scanSounds=[];DBMTPdaSound.play=kind=>__scanSounds.push(kind);});
    const sounds=()=>page.evaluate(()=>__scanSounds);
    await instrumentSound();
    assert(await page.locator('#workspace').isHidden());
    await page.locator('#login-id').fill('qa');await page.locator('#login-password').fill('0000');await page.locator('#login-submit').click();await page.locator('#workspace').waitFor({state:'visible'});
    const scan=async(code='9826101312000623598584')=>{await page.locator('#barcode').fill(code);await page.locator('#barcode').press('Enter');await page.waitForFunction(()=>!document.getElementById('save-detail').textContent.includes('조회 중'));};
    await scan();assert.equal(await page.locator('#items li').count(),1);assert.equal(commits.length,0,'Scanning must not save');assert.match(await page.locator('#items').textContent(),/생산입고 확인/);
    assert.deepEqual(await sounds(),['success'],'Ding-dong only after the item is accepted');
    await scan();assert.equal(await page.locator('#items li').count(),1);assert.match(await page.locator('#status').textContent(),/이미 목록/);
    await scan('LOT-ONLY');assert.match(await page.locator('#status').textContent(),/제품 고유바코드/);assert.equal(commits.length,0);
    assert.deepEqual(await sounds(),['success','error','error'],'Duplicate and wrong barcode must sound the error pattern');
    await scan('');assert.equal((await sounds()).at(-1),'error');assert.match(await page.locator('#status').textContent(),/제품 고유바코드를 읽어/);
    await scan('LOOKUP-NETWORK-ERROR');assert.equal((await sounds()).at(-1),'error');assert.equal(await page.locator('#items li').count(),1);
    await page.locator('.scan-remove').click();assert.equal(await page.locator('#items li').count(),0);
    for(const [patch,message] of [[{registered:true},'이미 입고 확인'],[{location:'물류창고'},'현재 재고 지점']]){
      current={...fixture,...patch};await scan();assert.equal((await sounds()).at(-1),'error');assert.match(await page.locator('#status').textContent(),new RegExp(message));assert.equal(await page.locator('#items li').count(),0);
    }
    current={...fixture};
    lookupDelay=100;await page.locator('#barcode').fill('A0');await page.locator('#barcode').press('Enter');await page.locator('#barcode').fill('A1');await page.locator('#barcode').press('Enter');await page.waitForFunction(()=>document.getElementById('item-count').textContent==='2');lookupDelay=0;
    assert.deepEqual((await sounds()).slice(-2),['success','success'],'Each queued lookup reports its own accepted result');
    assert.equal(commits.length,0);await page.locator('#clear-items').click();await scan();
    commitDelay=100;await page.evaluate(()=>{const button=document.getElementById('save');button.click();button.dispatchEvent(new Event('click'));});
    assert(await page.locator('#confirm-dialog').isHidden());await page.waitForFunction(()=>document.getElementById('status').textContent.startsWith('저장 완료'));commitDelay=0;
    assert.equal(commits.length,1);assert.equal(saved.size,1);assert.equal(await page.locator('#items li').count(),0);
    await page.locator('[name=mode][value=outbound]').click();
    await page.waitForURL(/pda-raw.html.*mode=outbound/);await page.locator('#workspace').waitFor();await instrumentSound();
    const partnerSearch=page.locator('#partner-search'),partner=page.locator('#partner');
    await partnerSearch.fill('ㄱㄴㄷ');assert.equal(await partner.locator('option[value="qa-partner"]').count(),0);
    await partnerSearch.fill('ㅁㅊㅊ');assert.equal(await partner.locator('option[value="qa-partner"]').count(),1);
    await partnerSearch.fill('매출처');assert.equal(await partner.locator('option[value="qa-partner"]').count(),1);
    await partner.selectOption('qa-partner');await partnerSearch.fill('ㄱㄴㄷ');assert.equal(await partner.inputValue(),'qa-partner');
    await partnerSearch.fill('');await scan();
    await page.screenshot({path:path.join(artifacts,'pm351-outbound.png'),fullPage:true});
    failAfterSave=true;await page.locator('#save').click();await page.locator('#confirm-save').click();await page.waitForFunction(()=>document.getElementById('save').textContent==='같은 요청 재시도');
    assert(await page.locator('#barcode').isDisabled());assert(await page.locator('#clear-items').isDisabled());const requestId=commits.at(-1).p_request_id;
    await page.reload();await instrumentSound();await page.locator('#workspace').waitFor({state:'visible'});assert.equal(await page.locator('#save').textContent(),'같은 요청 재시도');
    expireCommit=true;await page.locator('#save').click();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('로그인이 만료'));
    assert.equal(await page.locator('#save').textContent(),'같은 요청 재시도');assert(await page.locator('#barcode').isDisabled());expireCommit=false;
    await page.locator('#save').click();await page.waitForFunction(()=>document.getElementById('status').textContent.startsWith('저장 완료'));
    assert.equal(commits.at(-1).p_request_id,requestId);assert.equal(saved.size,2,'Lost response/reload/retry must not duplicate the saved batch');
    assert.match(await page.locator('#status').textContent(),/마이너스 재고.*\n.*-3\.00/s);assert.equal(await page.locator('#status').getAttribute('class'),'warning');
    await page.locator('[name=mode][value=inbound]').check();await page.locator('#receipt-kind a').click();await page.waitForURL(/\/pda.html/);await page.locator('#workspace').waitFor();await instrumentSound();await page.locator('#location').selectOption('물류창고');await scan();assert.match(await page.locator('#items').textContent(),/반입/);
    await page.locator('#save').click();assert(await page.locator('#confirm-dialog').isHidden());await page.waitForFunction(()=>document.getElementById('status').textContent.startsWith('저장 완료'));assert.equal(saved.size,3);
    await scan();assert.equal(await page.locator('#items li').count(),0);assert.match(await page.locator('#status').textContent(),/이미 입고 확인/);
    current={...fixture};await page.locator('#settings-summary').click();await page.locator('#location').selectOption('가공장');await scan();denyCommit=true;
    await page.locator('#save').click();assert(await page.locator('#confirm-dialog').isHidden());await page.waitForFunction(()=>document.getElementById('status').textContent.startsWith('저장되지'));
    assert(await page.locator('#barcode').isEnabled());assert.equal(await page.locator('#items li').count(),1);assert.equal(await page.locator('#save').textContent(),'입고 확인');denyCommit=false;
    await page.locator('#clear-items').click();await page.locator('#manual-entry').check();assert.equal(await page.locator('#barcode').getAttribute('inputmode'),'text');
    await page.locator('#history-open').click();await page.locator('#history-list details').nth(2).waitFor();assert.equal(await page.locator('#history-list details').count(),3);await page.locator('#history-close').click();
    await context.setOffline(true);assert(await page.locator('#save').isDisabled());const lookupCount=lookups.length;await scan();assert.equal((await sounds()).at(-1),'error');assert.equal(lookups.length,lookupCount,'Offline scan must fail without a server request');await context.setOffline(false);
    await scan();
    for(const viewport of [{width:320,height:533},{width:480,height:800},{width:390,height:844},{width:1280,height:900}]){
      await page.setViewportSize(viewport);await page.screenshot({path:path.join(artifacts,`${viewport.width}x${viewport.height}.png`),fullPage:true});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No horizontal overflow');
      const bounds=await page.locator('#save').boundingBox();assert(bounds.x>=0&&bounds.x+bounds.width<=viewport.width&&bounds.y+bounds.height<=viewport.height);
      const item=await page.locator('#items li').first().boundingBox(),footer=await page.locator('#save-bar').boundingBox();
      assert(item.y+item.height<=footer.y,'First scanned item must be visible above the save bar');
      assert(await page.locator('.brand img').evaluate(img=>img.complete&&img.naturalWidth>0));
    }
    await page.locator('#clear-items').click();await page.locator('[name=mode][value=outbound]').click();
    await page.waitForURL(/pda-raw.html.*mode=outbound/);await page.locator('#workspace').waitFor();await instrumentSound();
    await partner.selectOption('qa-partner');
    current={...fixture,productionPending:true,productionCost:null,costStatus:'pending'};await scan();
    assert.match(await page.locator('#items').textContent(),/가출고 · 원가 미확정/);await page.locator('#save').click();
    assert.match(await page.locator('#confirm-items').textContent(),/가출고 · 원가 미확정/);
    await page.locator('#confirm-dialog').screenshot({path:path.join(artifacts,'provisional-confirm.png')});
    await page.locator('#confirm-cancel').click();await page.locator('#clear-items').click();current={...fixture};
    await scan();failAfterSave=true;await page.locator('#save').click();await page.locator('#confirm-save').click();await page.waitForFunction(()=>document.getElementById('save').textContent==='같은 요청 재시도');
    const cancelledRequest=commits.at(-1).p_request_id,cancelledResult=saved.get(cancelledRequest),savedCount=saved.size;
    cancelledResult.cancelledTransactionIds=[cancelledResult.items[0].transactionId];current={...fixture,registered:true,revision:current.revision+1};
    await page.locator('#save').click();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('출고가 취소된 요청'));
    assert.equal(saved.size,savedCount);assert.equal(await page.locator('#items li').count(),0);assert.equal(await page.locator('#save').textContent(),'출고 확인');
    await page.locator('#history-open').click();await page.waitForFunction(()=>document.getElementById('history-list').textContent.includes('출고 취소 1개'));assert.match(await page.locator('#history-list li').last().textContent(),/출고 취소/);
    await page.locator('#history-dialog').screenshot({path:path.join(artifacts,'cancelled-history.png')});await page.locator('#history-close').click();current={...fixture};

    const transferMode=page.locator('[name=mode][value=transfer]'),direction=page.locator('#transfer-direction');
    const openSettings=async()=>{if(!await page.locator('#settings-panel').evaluate(panel=>panel.open))await page.locator('#settings-summary').click();};
    const transferCount=()=>commits.filter(body=>body.p_from_location).length;
    await page.setViewportSize({width:320,height:533});
    await transferMode.check();await openSettings();await direction.selectOption('가공장|물류창고');
    assert(await page.locator('#partner-fields').isHidden());
    assert(await page.locator('#location-field').isHidden());
    assert.deepEqual(new Set(await direction.locator('option').allTextContents()),new Set([
      '가공장 → 물류창고(한국푸드)','가공장 → 물류창고(동부축산)',
      '물류창고(한국푸드) → 가공장','물류창고(한국푸드) → 물류창고(동부축산)',
      '물류창고(동부축산) → 가공장','물류창고(동부축산) → 물류창고(한국푸드)'
    ]));
    await page.screenshot({path:path.join(artifacts,'product-transfer-settings-320.png'),fullPage:true});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Transfer settings must fit 320px');
    for(const patch of [{location:'물류창고'},{state:'shipped',registered:true},{productionPending:true,productionCost:null,costStatus:'pending'}]){
      current={...fixture,...patch};await scan();
      assert.equal(await page.locator('#items li').count(),0,'Only completed stock at the departure site may be staged');
      assert.equal(await page.locator('#status').getAttribute('class'),'error');
    }
    assert.equal(transferCount(),0);
    current={...fixture};
    const firstMoveDate=await page.locator('#work-date').inputValue();
    await page.locator('#note').fill('제품 이동 QA');await scan();
    assert.equal(await page.locator('#items li').count(),1,'A completed unregistered product barcode can be moved');
    assert.match(await page.locator('#items').textContent(),/재고이동/);
    assert(await direction.isDisabled(),'A queued scan must remain tied to the selected origin');
    current={...fixture,location:'물류창고',registered:true,revision:1};
    await page.locator('#refresh-items').click();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('현재 재고 지점'));
    await page.locator('#save').click();assert(await page.locator('#confirm-dialog').isHidden());assert.equal(transferCount(),0);
    current={...fixture};await page.locator('#refresh-items').click();
    await page.waitForFunction(()=>document.getElementById('status').textContent.includes('현재 처리 상태를 다시 조회'));
    await context.setOffline(true);assert(await page.locator('#save').isDisabled());
    await page.evaluate(()=>document.getElementById('save').dispatchEvent(new Event('click')));
    assert.equal(transferCount(),0,'The offline transfer draft must not send a write');
    assert.equal(await page.locator('#items li').count(),1);await context.setOffline(false);
    await page.locator('#save').click();
    assert.match(await page.locator('#confirm-title').textContent(),/재고이동/);
    assert.match(await page.locator('#confirm-summary').textContent(),/가공장 → 물류창고\(한국푸드\)/);
    assert.match(await page.locator('#confirm-items').textContent(),new RegExp(fixture.code));
    await page.locator('#confirm-dialog').screenshot({path:path.join(artifacts,'product-transfer-confirm-320.png')});
    const transferDialogBounds=await page.locator('#confirm-dialog').boundingBox();
    assert(transferDialogBounds.x>=0&&transferDialogBounds.x+transferDialogBounds.width<=320);
    failAfterSave=true;const beforeTransfer=saved.size;await page.locator('#confirm-save').click();
    await page.waitForFunction(()=>document.getElementById('save').textContent==='같은 요청 재시도');
    const firstMove=commits.at(-1);
    assert.deepEqual(firstMove,{p_token:'qa-token',p_request_id:firstMove.p_request_id,p_from_location:'가공장',p_to_location:'물류창고',
      p_date:firstMoveDate,p_items:[{barcode:fixture.code,revision:0}],p_note:'제품 이동 QA'});
    assert.match(firstMove.p_request_id,/^[0-9a-f-]{36}$/);
    await page.reload();await instrumentSound();await page.locator('#workspace').waitFor({state:'visible'});
    assert.equal(await direction.inputValue(),'가공장|물류창고');assert(await direction.isDisabled());
    assert.equal(await page.locator('#save').textContent(),'같은 요청 재시도');
    assert.equal(await page.locator('#items li').count(),1);
    await page.locator('#save').click();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('재고이동 완료'));
    assert.deepEqual(commits.at(-1),firstMove,'Reload must keep the original route, request ID, and item revision');
    assert.equal(saved.size,beforeTransfer+1,'Lost response and retry must create one transfer');
    assert.match(await page.locator('#status').textContent(),/가공장 → 물류창고\(한국푸드\)/);
    await scan();assert.match(await page.locator('#status').textContent(),/현재 재고 지점.*물류창고/);assert.equal(await page.locator('#items li').count(),0);
    await openSettings();await direction.selectOption('물류창고|가공장');await scan();
    assert.equal(await page.locator('#items li').count(),1,'The same barcode can move from its new site');
    await page.locator('#save').click();
    assert.match(await page.locator('#confirm-summary').textContent(),/물류창고\(한국푸드\) → 가공장/);
    await page.locator('#confirm-save').click();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('재고이동 완료'));
    const secondMove=commits.at(-1);
    assert.notEqual(secondMove.p_request_id,firstMove.p_request_id);
    assert.deepEqual([secondMove.p_from_location,secondMove.p_to_location,secondMove.p_items],['물류창고','가공장',[{barcode:fixture.code,revision:1}]]);
    assert.equal(saved.size,beforeTransfer+2);assert.equal(transferCount(),3);
    await scan();assert.match(await page.locator('#status').textContent(),/현재 재고 지점.*가공장/);assert.equal(await page.locator('#items li').count(),0);
    await page.locator('#history-open').click();await page.locator('#history-list details').last().waitFor();
    for(const expectedRoute of ['가공장 → 물류창고(한국푸드)','물류창고(한국푸드) → 가공장']){
      const entry=page.locator('#history-list details').filter({hasText:expectedRoute});
      assert.equal(await entry.count(),1);
      assert.match(await entry.locator('summary').textContent(),/재고이동/);
      assert.match(await entry.locator('li').textContent(),new RegExp(fixture.code));
    }
    await page.locator('#history-close').click();
    const dongbu='물류창고(동부축산)';
    for(const [from,to] of [['가공장',dongbu],[dongbu,'물류창고'],['물류창고',dongbu],[dongbu,'가공장']]){
      await openSettings();await direction.selectOption(from+'|'+to);await scan();
      const retry=from==='물류창고'&&to===dongbu;
      failAfterSave=retry;
      await page.locator('#save').click();await page.locator('#confirm-save').click();
      if(retry){
        await page.waitForFunction(()=>document.getElementById('save').textContent==='같은 요청 재시도');
        await page.reload();await page.locator('#workspace').waitFor({state:'visible'});
        assert.equal(await direction.inputValue(),from+'|'+to);
        await page.locator('#save').click();
      }
      await page.waitForFunction(()=>document.getElementById('items').children.length===0);
      const request=commits.at(-1);
      if(retry)assert.deepEqual(request,commits.at(-2));
      assert.deepEqual([request.p_from_location,request.p_to_location,current.location],[from,to,to]);
    }
    console.log('PASS: six product PDA transfer routes, original barcode/revision, branch and production guards, offline draft, idempotent retry and 320px layout');

    await page.locator('#logout').click();canSave=false;await page.locator('#login-id').fill('qa');await page.locator('#login-password').fill('0000');await page.locator('#login-submit').click();await page.locator('#workspace').waitFor({state:'visible'});
    assert.match(await page.locator('#status').textContent(),/PDA 입출고 등록 권한/);
    await transferMode.check();await openSettings();await direction.selectOption('가공장|물류창고');
    await scan();assert(await page.locator('#save').isDisabled());
    assert.equal(await page.locator('#items li').count(),1,'Read-only users may inspect a transferable product barcode');
    const readonlyCount=commits.length;await page.evaluate(()=>document.getElementById('save').dispatchEvent(new Event('click')));assert.equal(commits.length,readonlyCount,'Readonly direct submission must not write');
    await page.locator('#logout').click();canView=false;await page.locator('#login-id').fill('qa');await page.locator('#login-password').fill('0000');await page.locator('#login-submit').click();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('조회·등록 권한'));
    assert(await page.locator('#workspace').isHidden(),'Direct URL/login must not show the PDA workspace without view permission');
    assert.deepEqual(errors,[]);
    console.log('PASS: one-click receipt/return without a dialog, double-submit guard, retained outbound confirmation, success/error scan sounds, keyboard queue, LOT/duplicate rejection, no write while scanning, retry after reload, stale-state error, readonly/offline guards, history and responsive 320/480/390/1280px');
    console.log('Artifacts: '+artifacts);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;});
