// All HTTP traffic is intercepted. Never post test picks or send a real print job.
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const root=path.resolve(__dirname,'..');
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:320,height:540},isMobile:true,hasTouch:true});
    const errors=[],saved=[],jobs=[],user={id:'qa-pick',displayName:'테스트'};
    const order={id:'wo-1',title:'테스트 작업',product:'돈등심(작업)',date:'2026-12-17',kg:0,version:'v1',waiting:true};
    const info={product:'미국산 돈등심',lot:'903002402008',origin:'미국산',storage:'냉동',brand:'테스트 브랜드',proddate:'2026-12-01'};
    const code='0190045310554488320100049211260618219217003319',alias='WR1234567890123456';
    const batch={batch:'batch',count:1,kg:15,name:'테스트',mine:true,orderId:null,dt:'2026-12-17'};
    const other={unit:'r:1',info,alias,opened:'2026-12-17',remaining:5};
    page.setDefaultTimeout(4500);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',d=>d.accept());
    await page.context().route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.hostname==='localhost'){
        const file=path.resolve(root,url.pathname.slice(1));
        if(file.startsWith(root+path.sep)&&fs.existsSync(file))return route.fulfill({path:file});
        return route.fulfill({status:404});
      }
      if(!url.pathname.startsWith('/rest/v1/rpc/'))return route.abort();
      const fn=url.pathname.split('/').at(-1),{p_action:a,p_data:d}=req.postDataJSON();
      const reply=json=>route.fulfill({json:{ok:true,...json}});
      if(fn==='dbmt_erp_session'||fn==='dbmt_erp_login')return reply({user,token:'test-session'});
      if(fn==='dbmt_work_pick_print'){
        jobs.push(a);const job={id:'print',...other,kg:5};
        return reply(a==='list'?{jobs:[job]}:job);
      }
      if(a==='list')return reply({canScan:true,canEdit:true,orders:[order],batches:[batch],open:[other]});
      if(a==='detail')return reply({items:[{info,kg:batch.kg,code}]});
      if(a==='lookup')return reply({item:{unit:'r:1',info,available:d.code===alias?5:20,code,revision:'1'}});
      if(a==='search')return reply({items:[{...info,kg:20,code}]});
      if(a==='submit'){
        saved.push(d);if(saved.length===1)return route.abort();
        return reply({count:1,kg:d.items[0].kg});
      }
      if(a==='attach'){batch.orderId=d.orderId;order.picked=true;order.kg=batch.kg;return reply({});}
      return reply({});
    });
    const fill=(id,v)=>page.fill('#'+id,v),enter=id=>page.press('#'+id,'Enter');
    const wait=s=>page.locator('#status').filter({hasText:s}).waitFor();
    await page.goto('http://localhost/pda-work.html');
    await fill('login-id','qa');await fill('password','0000');await enter('password');
    await page.click('#history-open');await page.click('#history-list summary');
    await page.locator('#history-list small').filter({hasText:code}).waitFor();
    await page.click('#history-close');await page.locator('#qr:focus').waitFor();
    await fill('qr','WO:wo-1');await enter('qr');
    await fill('scan',code);await enter('scan');await wait('20.00');
    await fill('scan',code);await enter('scan');await wait('이미 스캔');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
    await page.click('[data-action=part]');await page.click('label:has([value=left]) span');
    await fill('weight','5');await page.check('#print');await page.click('#apply');
    assert.match(await page.innerText('#total'),/15.00/);
    await page.click('#save');await wait('결과 미확인');await page.reload();
    await wait('복구');await page.click('#save');await wait('예약 완료');
    assert.deepEqual(saved[0],saved[1]);assert.equal(saved[0].items[0].print,true);
    assert.equal(saved[0].items[0].kg,15);assert.equal(saved[0].orderId,'wo-1');
    await page.click('[data-action=attach]');await wait('반영');
    await page.click('[data-action=use]');await wait('5.00');
    await page.click('#history-open');await page.click('#history-list summary');
    await page.click('#history-list details details summary');
    await page.locator('#history-list small').filter({hasText:code}).waitFor();
    await page.click('#history-close');await page.locator('#scan:focus').waitFor();
    assert.match(await page.innerText('#total'),/1박스 · 5.00 KG/);
    await page.click('[data-action=remove]');
    await page.click('#back');await page.click('#draft');await fill('name','다음날 작업');
    await page.click('#manual');await fill('query','돈등심');await enter('query');await page.click('[data-action=match]');
    await wait('20.00');await page.click('[data-action=part]');await fill('weight','7.25');await page.click('#apply');
    await page.click('#save');await wait('미지정 저장');
    assert.equal(saved.at(-1).orderId,null);assert.equal(saved.at(-1).items[0].kg,7.25);assert.equal(saved.at(-1).items[0].print,false);
    await page.setViewportSize({width:1280,height:900});
    await page.addScriptTag({url:'/vendor/qrcode-generator/qrcode.js'});
    await page.addScriptTag({url:'/work-order-picks.js'});
    await page.evaluate(order=>{
      window.workOrders=[order];window.htmlEscape=x=>x;window.getSupabasePassword=()=>'test-session';
      DBMTWorkPicks.open(order.id);
    },order);
    const frame=page.frameLocator('iframe[title="PDA 투입 내역"]');
    await frame.locator('#linked [data-action=detach]').waitFor();
    assert(await frame.locator('#operations').isHidden());
    assert(await frame.locator('.pda-header').isHidden());
    assert(await frame.locator('#scan').isHidden());
    const popup=page.waitForEvent('popup');
    await page.evaluate(()=>DBMTWorkPicks.qr('wo-1'));
    const ticket=await popup;await ticket.waitForFunction(()=>document.querySelector('img')?.naturalWidth>100);
    await ticket.close();
    await page.goto('http://localhost/label-print.html');
    await page.evaluate(()=>{state.pin='0000';const open=window.open.bind(window);window.open=(...args)=>{
      const w=open(...args);w.print=()=>{window.barCount=w.document.querySelectorAll('svg rect').length;};return w;
    };});
    await page.click('#work-pick-print');await page.locator('dialog[open]').getByText('출력',{exact:true}).click();
    await page.waitForFunction(()=>window.barCount>30);
    assert(jobs.includes('done'));assert.deepEqual(errors,[]);
    console.log('PASS: QR, duplicate, partial kg/remaining, idempotent recovery, draft, attach, manual search, optional residual barcode');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
