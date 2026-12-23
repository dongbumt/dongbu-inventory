// Set DBMT_LABEL_WEB_BASE to the deployment directory to fetch static files only.
// The pages run on test origins with synthetic RPCs. Hardware printing is intercepted.
async function test(){
  const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const {chromium}=require('playwright'),{loadErp}=require('./test-workspace-tabs.cjs');
  const root=path.resolve(__dirname,'..'),url='https://label-merge.test',artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-merge-'));
  const web=process.env.DBMT_LABEL_WEB_BASE?.replace(/\/+$/,'');
  const remote=web?new URL(web+'/'):null;
  const staticFiles=new Map();
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const context=await browser.newContext({viewport:{width:1280,height:1024},serviceWorkers:'block'}),errors=[];
    await context.routeWebSocket('**/*',socket=>socket.close());
    const serveStatic=async(route,u)=>{
      const name=u.pathname.slice(1)||'index.html',file=path.resolve(root,name);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!(/\.(html|css|js|png|svg|ico|webp|jpe?g|woff2?|ttf)$/i.test(name)))return route.abort();
      if(!remote)return route.fulfill({path:file});
      const target=new URL(name,remote);
      if(target.origin!==remote.origin||!target.pathname.startsWith(remote.pathname))return route.abort();
      target.searchParams.set('qa',path.basename(artifacts));
      if(!staticFiles.has(name))staticFiles.set(name,context.request.get(target.href,{maxRedirects:0,timeout:25000}));
      const response=await staticFiles.get(name);
      assert.equal(response.status(),200,'Static file '+name);
      return route.fulfill({body:await response.body(),contentType:response.headers()['content-type']});
    };
    await context.addInitScript(()=>{
      window.__prints=[];
      window.print=()=>{
        if(parent===window)return;
        parent.__prints.push([...document.querySelectorAll('.print-label')].map(n=>({
          code:n.querySelector('[data-barcode-kind=product]')?.dataset.barcodeValue,text:n.textContent
        })));
        setTimeout(()=>dispatchEvent(new Event('afterprint')),0);
      };
    });
    const target={product:'가상 제품',lot:'QA-1234',origin:'국내산',useSpec:'제육',mfgdate:'2026-12-21',expdate:'2027-12-20',temptype:'냉동',ingredients:'돼지고기 100%'};
    const encode=code=>'98'+code.slice(2,12)+String(parseInt(code.split('-')[1],36)).padStart(10,'0');
    const packages=[3.20,4.50,2.30,7.25].map((weight,i)=>{
      const code='DB261221120'+i+'-ABC123';
      return {...target,code,printCode:encode(code),labelId:'qa-'+i,weight,revision:i,location:'가공장',mergeKey:i===3?'other':'same',state:'in_stock'};
    });
    const codes=packages.map(r=>r.printCode);
    const saved=new Map(),requests=[];
    let reject=false,lost=false,retire=false;
    function answer(name,body){
      if(name==='dbmt_label_print_get_data')return {appData:{workOrders:[],labelProducts:[],labelPrintLogs:[]},completions:[]};
      if(name==='dbmt_label_print_get_company_master')return {};
      if(name==='dbmt_work_pick_print'&&body.p_action==='list')return {jobs:[]};
      if(name==='dbmt_label_merge_search'){
        const rows=body.p_query?packages.filter(p=>p.printCode.endsWith(body.p_query)||p.code===body.p_query):[];
        return {ok:true,locations:['가공장','물류창고'],rows,count:rows.length};
      }
      if(name==='dbmt_label_weight_merge'){
        requests.push(body);
        if(!saved.has(body.p_request_id)){
          const inputs=body.p_items.map(item=>packages.find(p=>p.code===item.code));
          assert.deepEqual(body.p_items,inputs.map(({code,revision,weight,mergeKey})=>({code,revision,weight,mergeKey})));
          const weight=inputs.reduce((n,r)=>n+Math.round(r.weight*100),0)/100,code='DB2612231200-AAA'+(100+saved.size);
          const log={id:'child'+saved.size,code,product:target.product,labelWeight:weight,workOrderSnapshot:target,sizeKey:'7x10'};
          const result={ok:true,requestId:body.p_request_id,mergedCode:code,product:target.product,location:body.p_location,lot:target.lot,inputs,weight,labels:[log],
            transaction:{id:'tx'+saved.size,weight:0,boxCount:1-inputs.length,type:'재고조정'}};
          saved.set(body.p_request_id,{id:body.p_request_id,created_at:new Date().toISOString(),result,labels:[log]});
        }
        return saved.get(body.p_request_id).result;
      }
      if(name==='dbmt_label_merge_history'){
        const rows=body.p_request_id?[saved.get(body.p_request_id)]:[...saved.values()];
        return {ok:true,rows:retire?rows.map(r=>({...r,labels:[]})):rows};
      }
      throw Error('Unexpected RPC: '+name);
    }
    await context.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(req.method()==='GET'&&u.origin===url)return serveStatic(route,u);
      if(req.method()!=='POST'||!u.pathname.includes('/rest/v1/rpc/'))return route.abort();
      const fn=u.pathname.split('/').at(-1);
      if(fn==='dbmt_label_weight_merge'&&reject)return route.fulfill({status:400,json:{message:'다른 작업자가 처리한 라벨입니다.',code:'P0001'}});
      const json=answer(fn,req.postDataJSON());
      if(fn==='dbmt_label_weight_merge'&&lost){lost=false;return route.abort();}
      return route.fulfill({json});
    });
    const init=async()=>{
      const page=await context.newPage();
      page.setDefaultTimeout(remote?45000:6500);
      page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
      return page;
    };
    const page=await init(),q=selector=>page.locator(selector);
    const open=async p=>{await p.click('#label-merge-open');await p.waitForSelector('#lwm-query:enabled,#lwm-save:enabled');};
    const station=async()=>{
      await page.goto(url+'/label-print.html');
      assert(await q('#label-merge-open').isDisabled());
      await page.fill('#app-password','0000');await page.click('#connect-btn');
      await page.waitForFunction(()=>!state.loading);
      await open(page);
    };
    const scan=async (p,code)=>{await p.fill('#lwm-query',code);await p.press('#lwm-query','Enter');};
    const message=text=>q('#lwm-message').filter({hasText:text}).waitFor();
    await station();
    await scan(page,codes[0].slice(-6));await q('#lwm-rows [data-add]').first().waitFor();
    assert.equal(await q('#lwm-items li').count(),0);
    await q('#lwm-rows [data-add]').first().click();assert(await q('#lwm-save').isDisabled());
    assert(await q('#lwm-location').isDisabled());
    await scan(page,codes[0]);await message('이미 추가');
    await scan(page,codes[3]);await message('다릅니다');
    assert.equal(await q('#lwm-items li').count(),1);
    await page.evaluate(codes=>{
      const field=document.getElementById('lwm-query');
      for(const code of codes){
        field.value=code;
        field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
      }
    },[codes[1],packages[2].code]);
    await q('#lwm-items li').nth(2).waitFor();
    assert.match(await q('#lwm-total').innerText(),/10.00 KG.*3박스 → 1박스/);
    for(const width of [320,390,768,1280]){
      await page.setViewportSize({width,height:900});
      assert(await q('#lwm-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth));
      await q('#lwm-dialog').screenshot({path:path.join(artifacts,'merge-'+width+'.png')});
    }
    await q('#lwm-items [data-drop]').last().click();
    assert.match(await q('#lwm-total').innerText(),/7.70 KG/);
    await scan(page,codes[2]);await q('#lwm-items li').nth(2).waitFor();
    lost=true;await q('#lwm-save').click();await message('재시도');
    assert(await q('#lwm-query').isDisabled());
    await station();await q('#lwm-save').filter({hasText:'재시도'}).click();
    await q('#lwm-saved').waitFor();
    assert.equal(saved.size,1);assert.deepEqual(requests[0],requests[1]);
    assert.equal(requests[0].p_pin,'0000');assert.equal(requests[0].p_token,null);
    await q('#lwm-saved button').click();
    await page.waitForFunction(()=>__prints.length===1);
    const printed=await page.evaluate(()=>__prints[0]);
    assert.equal(printed.length,1);assert.equal(printed[0].code,encode([...saved.values()][0].labels[0].code));
    for(const v of [target.product,target.lot,target.useSpec,'10.00'])assert(printed[0].text.includes(v));
    await q('#lwm-history-button').click();await q('#lwm-history summary').click();
    for(const code of codes.slice(0,3))assert((await q('#lwm-history').innerText()).includes(code));
    await q('#lwm-history button').click();await page.waitForFunction(()=>__prints.length===2);
    retire=true;await q('#lwm-history button').click();await message('재고로 남아');
    assert.equal(await page.evaluate(()=>__prints.length),2);
    assert.equal(requests.length,2);
    retire=false;reject=true;
    await scan(page,codes[0]);await scan(page,codes[1]);await q('#lwm-save').click();await message('다른 작업자');
    assert(await q('#lwm-location').isEnabled());assert.equal(await q('#lwm-items li').count(),0);
    console.log('PASS: label station, suffix selection, queued scans, duplicate and incompatible labels, totals, retry, staleness, actual print and history');
    const office=await init();
    await loadErp(office,serveStatic);
    await office.exposeFunction('mergeRpc',answer);
    await office.evaluate(()=>{
      document.querySelectorAll('.tab-panel').forEach(p=>p.classList.toggle('active',p.id==='p-label'));
      const rpc=window.sbRpc,can=window.DBMTAuth.can;
      window.sbRpc=(name,body)=>name.indexOf('merge')>=0?mergeRpc(name,body):rpc(name,body);
      window.canMerge=false;
      window.DBMTAuth={...DBMTAuth,can:(menu,action)=>menu==='label'?action==='view'||canMerge:can(menu,action)};
      DBMTLabelWeightSplit.applyPermissions();
    });
    await open(office);
    await scan(office,codes[0]);await scan(office,codes[1]);
    await office.locator('#lwm-items li').nth(1).waitFor();
    assert(await office.isDisabled('#lwm-save'));
    await office.evaluate(()=>{canMerge=true;DBMTLabelWeightSplit.applyPermissions();});
    await office.click('#lwm-save');await office.waitForSelector('#lwm-saved');
    assert(requests.at(-1).p_token);assert.equal(requests.at(-1).p_pin,null);
    const tx=await office.evaluate(()=>userTransactions.filter(t=>t.id==='tx1'));
    assert.equal(tx.length,1);assert.equal(tx[0].weight,0);assert.equal(tx[0].boxCount,-1);
    await office.click('#lwm-saved button');await office.waitForFunction(()=>__prints.length===1);
    assert((await office.evaluate(()=>__prints[0][0].text)).includes('7.70'));
    await office.evaluate(()=>{DBMTAuth.getSessionToken=()=>'';DBMTLabelWeightSplit.applyPermissions();});
    assert(await office.isHidden('#lwm-dialog'));assert.equal(await office.innerText('#lwm-saved'),'');
    assert.deepEqual(errors,[]);
    if(remote)console.log('Verified '+staticFiles.size+' static files on '+remote.href+' with isolated test RPCs');
    console.log('PASS: ERP label permissions, one local 0kg box adjustment, label output and session change');
    console.log('Artifacts: '+artifacts);
  }finally{await browser.close();}
}
test().catch(error=>{console.error(error);process.exitCode=1;});
