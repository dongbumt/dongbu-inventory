// All RPCs are fictional; never send a scan or a business write to production.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),os=require('node:os'),vm=require('node:vm');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..'),artifacts=fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-pda-raw-'));
new vm.Script(fs.readFileSync(path.join(repo,'pda-raw.js'),'utf8'));
const server=http.createServer((req,res)=>{
  const file=path.resolve(repo,new URL(req.url,'http://local').pathname.slice(1)||'pda-raw.html');
  if(!file.startsWith(repo+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.md':'text/plain'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));
});
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=process.env.DBMT_RAW_TEST_URL||`http://127.0.0.1:${server.address().port}/pda-raw.html`,base=new URL('.',url);
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',args:['--mute-audio']});
  try{
    const context=await browser.newContext({viewport:{width:480,height:800},isMobile:true,hasTouch:true,timezoneId:'Asia/Seoul'}),page=await context.newPage();
    const user={id:'qa-raw-user',displayName:'원료육 테스트'},product={id:'qa-raw-product',name:'삼겹살(원료육)',origin:'독일산',storage:'냉동',brand:'테스트 브랜드',factoryNo:'DE123',kind:'원료육'};
    const cases=[
      {id:'qa-gs1',code:'01040199194722001126031231020017261052476119',rule:'GS1 3102',ruleKey:'gs1',weight:17.26,conversion:1,barcodeLot:'52476119',requiresReview:false},
      {id:'qa-sm',code:'07662300206004601597009456',rule:'SM 26|17|4|2|1.00000000|3',ruleKey:'26|17|4|2|1.00000000|3',weight:15.97,conversion:1,requiresReview:true},
      {id:'qa-lb',code:'019001933617340432010007741125092421256481',rule:'GS1 3201',ruleKey:'gs1',weight:35.11,conversion:.45359237,requiresReview:true},
      {id:'qa-lb-photo',code:'0190045310554488320100049211260618219217003319',rule:'GS1 3201',ruleKey:'gs1',weight:22.32,conversion:.45359237,requiresReview:true},
      {id:'qa-lb-next',code:'0190045310554488320100049211260618219217003320',rule:'GS1 3201',ruleKey:'gs1',weight:22.32,conversion:.45359237,requiresReview:true},
      {id:'qa-domestic-076076',code:'07607600224004601707009477',rule:'SM 26|17|4|2|1.00000000|1',ruleKey:'26|17|4|2|1.00000000|1',weight:17.07,conversion:1,requiresReview:true}
    ];
    const smKey='sm2:v1:mt:130:qa';for(const item of cases.filter(item=>item.ruleKey!=='gs1')){item.ruleKey=smKey;item.rule='SM [130] 탑미트 / 동부엠티';}
    const registered=new Map(),saved=new Map(),calls=[],commits=[],lookups=[],errors=[],blocked=[];
    const warehouseSource={id:'qa-warehouse',date:'2026-10-20',lot:'QA-WAREHOUSE',proddate:'2026-10-10',price:4400};
    const factorySource={id:'qa-factory',date:'2026-10-21',lot:'QA-FACTORY',proddate:'2026-10-11',price:4500};
    const warehouseScan={...cases[0],id:'qa-warehouse-new',code:cases[0].code.slice(0,-1)+'7'};
    const warehouseTracked={...cases[0],id:'qa-warehouse-tracked',code:cases[0].code.slice(0,-1)+'8'};
    const warehouseOnly={...cases[0],id:'qa-warehouse-only',code:cases[0].code.slice(0,-1)+'5'};
    const factoryScan={...cases[0],id:'qa-factory-new',code:cases[0].code.slice(0,-1)+'4'};
    const factoryTracked={...cases[0],id:'qa-factory-tracked',code:cases[0].code.slice(0,-1)+'6'};
    cases.push(warehouseScan,warehouseTracked,warehouseOnly,factoryScan,factoryTracked);
    for(const [item,location,source] of [[warehouseTracked,'물류창고',warehouseSource],[warehouseOnly,'물류창고',warehouseSource],[factoryTracked,'가공장',factorySource]]){
      registered.set(item.id,{registered:true,state:'in_stock',revision:1,location,stockRowId:source.id,
        product:product.name,productId:product.id,lot:source.lot,weight:item.weight,origin:product.origin});
    }
    const branches=['물류창고','가공장','물류창고(동부축산)'];
    const inventory=new Map([[warehouseSource.id,{'물류창고':65.5,'가공장':0,'물류창고(동부축산)':0}],[factorySource.id,{'물류창고':0,'가공장':50,'물류창고(동부축산)':0}]]);
    const transferSources=[],transfers=[];
    const balances=source=>['물류창고','가공장'].map(location=>inventory.get(source.id)[location]);
    let canSave=true,loseResponse=false,denyCommit=false,lookupDelay=0,commitDelay=0;
    page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());
    await context.route('**/*',async route=>{
      const request=route.request(),target=new URL(request.url());
      if(request.method()==='GET'){
        if(target.origin===base.origin&&target.pathname.startsWith(base.pathname))return route.continue();
        blocked.push(target.href);return route.abort();
      }
      if(target.origin!=='https://hdwjwtmbsxfjrlvicgnn.supabase.co'){blocked.push(target.href);return route.abort();}
      const headers={'access-control-allow-origin':'*','access-control-allow-headers':'apikey,authorization,content-type','access-control-allow-methods':'POST,OPTIONS'};
      if(request.method()==='OPTIONS')return route.fulfill({status:204,headers,body:''});
      const name=target.pathname.split('/').at(-1),body=request.postDataJSON();calls.push(name);let data;
      const fail=message=>route.fulfill({status:400,headers,contentType:'application/json',body:JSON.stringify({code:'P0001',message})});
      if(name==='dbmt_erp_login'||name==='dbmt_erp_session')data={ok:true,token:'qa-token',user};
      else if(name==='dbmt_erp_logout')data={ok:true};
      else if(name==='dbmt_pda_raw_bootstrap')data={ok:true,canSave,locations:['가공장','물류창고','물류창고(동부축산)'],products:[product],partners:[{id:'qa-partner',name:'테스트 거래처',tradeType:'매입/매출'},{id:'sales-only',name:'매출 전용',tradeType:'매출'}],rules:[{key:cases[1].ruleKey,label:'사진 검증 국내산',length:26}]};
      else if(name==='dbmt_pda_raw_sources')data={ok:true,rows:[{id:'qa-existing',date:'2026-10-20',lot:'QA-EXISTING',available:100}]};
      else if(name==='dbmt_pda_raw_transfer_sources'){
        transferSources.push(body);
        const from=body.p_from_location??'물류창고';
        assert(branches.includes(from));
        const rows=[warehouseSource,factorySource].flatMap(source=>{
          const available=inventory.get(source.id)[from];
          if(available<=0)return [];
          const linked=[...registered.values()].filter(box=>box.stockRowId===source.id&&box.location===from&&box.state==='in_stock');
          const linkedWeight=Math.round(linked.reduce((sum,box)=>sum+box.weight,0)*100)/100;
          return [{...source,available,unlinkedWeight:Math.round((available-linkedWeight)*100)/100,linkedWeight,linkedBoxes:linked.length}];
        });
        data={ok:true,rows:body.p_product_id===product.id?rows:[]};
      }
      else if(name==='dbmt_pda_raw_resolve'){
        lookups.push(body);if(lookupDelay)await new Promise(resolve=>setTimeout(resolve,lookupDelay));
        const source=cases.find(item=>item.code===body.p_code);if(!source)return fail('검증된 원료육 박스 바코드가 아닙니다.');
        const candidate=(mid,weight,enabled=true)=>({key:mid===130?smKey:`sm2:v1:mt:${mid}:qa`,source:body.p_source,manuId:mid,name:mid===130?'탑미트':'농협안심',shortName:'형식',length:26,start:mid===266?0:17,digits:4,decimals:2,factor:1,rounding:mid===76?1:3,min:.01,max:200,weight,smWeight:weight,enabled,reason:enabled?null:'원본 시작위치 확인 필요'});
        if(source.ruleKey!=='gs1'&&!body.p_rule&&!registered.has(source.id))data={ok:true,needsRule:true,code:source.code,candidates:[candidate(76,Math.round(source.weight*10)/10),candidate(130,source.weight),candidate(266,null,false)]};
        else data={ok:true,item:{...source,calculatedWeight:source.weight,registered:false,revision:0,...registered.get(source.id)}};
      }else if(name==='dbmt_pda_raw_commit'){
        commits.push(body);if(denyCommit)return fail('다른 작업자가 처리했습니다. 스캔 목록을 다시 조회해주세요.');
        if(commitDelay)await new Promise(resolve=>setTimeout(resolve,commitDelay));
        if(body.p_mode==='inbound'&&!String(body.p_lot||'').trim())return fail('별도 이력번호를 입력해주세요.');
        if(!saved.has(body.p_request_id)){
          const result={ok:true,requestId:body.p_request_id,count:body.p_items.length,weight:body.p_items.reduce((sum,item)=>sum+item.labelWeight,0),items:body.p_items.map(scan=>{
            let source=cases.find(item=>item.code===scan.barcode);
            if(!source&&scan.rule==='manual:v1'){
              source={id:'qa-manual-'+scan.barcode,code:scan.barcode,ruleKey:'manual:v1',rule:'바코드 훼손 수기입고',weight:scan.labelWeight,
                calculatedWeight:scan.labelWeight,manualWeight:scan.manualWeight,manualUnit:scan.manualUnit};cases.push(source);
            }
            const pack=registered.get(source.id);
            const lot=body.p_mode==='outbound'?pack.lot:body.p_lot.trim();
            registered.set(source.id,{registered:true,revision:(pack?.revision||0)+1,state:body.p_mode==='outbound'?'shipped':'in_stock',location:body.p_location,product:product.name,productId:product.id,lot,weight:scan.labelWeight,origin:product.origin});
            return {id:source.id,product:product.name,lot,weight:scan.labelWeight,transactionId:'qa_tx_'+body.p_request_id+'_'+source.id,action:body.p_mode==='outbound'?'ship':body.p_source_id?'bind':'receive',
              ...(source.ruleKey==='manual:v1'?{entryKind:'manual',barcode:source.code,manualWeight:source.manualWeight,manualUnit:source.manualUnit}:{})};
          }),negativeStock:body.p_mode==='outbound'?[{product:product.name,lot:registered.get(cases.find(item=>item.code===body.p_items[0].barcode).id)?.lot,weight:-1.4}]:[],savedAt:new Date().toISOString()};saved.set(body.p_request_id,{body,result});
        }
        if(loseResponse){loseResponse=false;return route.abort();}data=saved.get(body.p_request_id).result;
      }else if(name==='dbmt_pda_raw_transfer'){
        transfers.push(body);
        const previous=saved.get(body.p_request_id);
        if(previous){
          assert.deepEqual(body,previous.transferBody,'Retry reuses the original transfer');
          data={...previous.result,alreadySaved:true};
        }else{
          const stockSource=[warehouseSource,factorySource].find(row=>row.id===body.p_source_id);
          assert(stockSource,'Only the selected ERP stock source can move');
          assert.equal(body.p_product_id,product.id);
          assert.equal(body.p_lot,stockSource.lot);
          const from=body.p_from_location??'물류창고',to=body.p_to_location??'가공장';
          assert(branches.includes(from)&&branches.includes(to)&&from!==to);
          const quantities=inventory.get(stockSource.id);
          const weight=Math.round(body.p_items.reduce((sum,scan)=>sum+scan.labelWeight,0)*100)/100;
          if(weight>quantities[from])return fail(`${from} 재고가 부족합니다.`);
          const items=body.p_items.map(scan=>{
            let source=cases.find(item=>item.code===scan.barcode);
            if(!source&&scan.rule==='manual:v1'){
              source={id:'qa-transfer-'+scan.barcode,code:scan.barcode,ruleKey:'manual:v1',rule:'수기입고',weight:scan.labelWeight,
                calculatedWeight:scan.labelWeight,manualWeight:scan.manualWeight,manualUnit:scan.manualUnit};
              cases.push(source);
            }
            assert(source,'Only staged fictional boxes may be transferred');
            const existing=registered.get(source.id);
            if(existing){assert.equal(existing.location,from);assert.equal(existing.stockRowId,stockSource.id);}
            registered.set(source.id,{registered:true,state:'in_stock',revision:(existing?.revision||0)+1,location:to,
              stockRowId:stockSource.id,product:product.name,productId:product.id,lot:stockSource.lot,
              weight:scan.labelWeight,origin:product.origin});
            return {id:source.id,product:product.name,lot:stockSource.lot,weight:scan.labelWeight,action:'transfer',
              newlyLinked:!existing,transactionId:'qa_move_'+body.p_request_id,barcode:source.code,
              ...(scan.rule==='manual:v1'?{entryKind:'manual',manualWeight:scan.manualWeight,manualUnit:scan.manualUnit}:{})};
          });
          quantities[from]=Math.round((quantities[from]-weight)*100)/100;
          quantities[to]=Math.round((quantities[to]+weight)*100)/100;
          data={ok:true,requestId:body.p_request_id,count:items.length,weight,items,fromLocation:from,toLocation:to,savedAt:new Date().toISOString()};
          saved.set(body.p_request_id,{body:{...body,p_mode:'transfer',p_location:from,toLocation:to},transferBody:body,result:data});
        }
        if(loseResponse){loseResponse=false;return route.abort();}
      }else if(name==='dbmt_pda_raw_history'||name==='dbmt_pda_mixed_history')data={ok:true,rows:[...saved].map(([id,value])=>({id,created_at:value.result.savedAt,request:{mode:value.body.p_mode,date:value.body.p_date,location:value.body.p_location,toLocation:value.body.toLocation,sourceId:value.body.p_source_id},result:value.result}))};
      else{blocked.push(name);return route.abort();}
      return route.fulfill({headers,contentType:'application/json',body:JSON.stringify(data)});
    });
    await page.goto(url);assert(await page.locator('#workspace').isHidden());
    await page.locator('#login-id').fill('qa');await page.locator('#login-password').fill('0123');await page.locator('#login-submit').click();await page.locator('#workspace').waitFor({state:'visible'});
    const productSearch=page.locator('#product-search'),productSelect=page.locator('#product');
    const partnerSearch=page.locator('#partner-search'),partner=page.locator('#partner');
    await partnerSearch.fill('ㅁㅊㅈㅇ');assert.equal(await partner.locator('option[value="sales-only"]').count(),0,'Only purchase partners for raw receipt');
    await partnerSearch.fill('ㄱㄹㅊ');assert.equal(await partner.locator('option[value="qa-partner"]').count(),1);
    await partner.selectOption('qa-partner');await partnerSearch.fill('');assert.equal(await partner.inputValue(),'qa-partner');
    await productSearch.fill('ㄱㄴㄷ');assert.equal(await productSelect.locator('option[value="qa-raw-product"]').count(),0);
    await productSearch.fill('ㅅㄱㅅ');assert.equal(await productSelect.locator('option[value="qa-raw-product"]').count(),1);
    await productSearch.fill('DE123');await productSelect.selectOption(product.id);
    await productSearch.fill('ㄱㄴㄷ');assert.equal(await productSelect.inputValue(),product.id);
    await productSearch.fill('DE123');await page.locator('#unit-price').fill('5000');
    await page.locator('#barcode').fill('0104');await page.locator('#barcode').press('Control+]');assert.equal(await page.locator('#barcode').inputValue(),'0104|');
    const scan=async code=>{await page.locator('#barcode').fill(code);await page.locator('#barcode').press('Enter');};
    const choose=async()=>{
      await page.locator('#rule-dialog').waitFor({state:'visible'});
      assert.equal(await page.locator('#rule-candidates input:checked').count(),0,'Never automatically choose even one matching candidate');
      assert(await page.locator('#rule-choose').isDisabled());assert(await page.locator('#rule-candidates input[disabled]').count());
      const before=commits.length;await page.locator('#rule-search').fill('130');assert.equal(await page.locator('#rule-candidates input').count(),1);
      assert.equal(await page.locator('#rule-candidates input:checked').count(),0);
      await page.locator('#rule-candidates input').check();assert(await page.locator('#rule-choose').isDisabled());
      await page.locator('#rule-checked').check();await page.locator('#rule-choose').click();assert.equal(commits.length,before,'Rule selection is not an inventory save');
    };
    const idle=()=>page.waitForFunction(()=>!document.getElementById('save-detail').textContent.includes('조회 중'));
    const confirm=async()=>{
      const inbound=await page.locator('[name="mode"][value="inbound"]').isChecked();await page.locator('#save').click();
      if(inbound){assert(await page.locator('#confirm-dialog').isHidden(),'Inbound must save without a second confirmation');return;}
      assert(await page.locator('#confirm-dialog').isVisible());assert(await page.locator('#confirm-save').isDisabled());await page.locator('#confirm-checked').check();await page.locator('#confirm-save').click();
    };
    await scan(cases[0].code);await idle();assert.equal(await page.locator('#items li').count(),0,'Manufacturer GS1 LOT must not become a domestic traceability number');
    assert.match(await page.locator('#status').innerText(),/별도로 이력번호/);assert.equal(await page.locator('#lot').inputValue(),'');assert(await page.locator('#save').isDisabled());assert.equal(commits.length,0);
    await page.locator('#lot').fill('   ');await scan(cases[1].code);await idle();assert.equal(await page.locator('#items li').count(),0,'Domestic weight barcodes also require a separate traceability number');
    assert.equal(await page.locator('dialog[open]').count(),0);assert.match(await page.locator('#status').innerText(),/별도로 이력번호/);
    const traceability='801091101169';await page.locator('#lot').fill(traceability);await page.locator('#lot').press('Enter');assert(await page.locator('#barcode').evaluate(el=>el===document.activeElement));
    await scan(cases[0].code);await idle();assert.equal(await page.locator('#items li').count(),1);assert.match(await page.locator('#items').innerText(),/17\.26 KG/);assert.equal(commits.length,0);
    assert.match(await page.locator('#items').innerText(),new RegExp('이력번호 '+traceability));assert(!(await page.locator('#items .scan-meta').innerText()).includes(cases[0].barcodeLot));
    assert(await page.locator('#product').isDisabled(),'Freeze receiving identity while boxes are queued');
    await scan(cases[0].code);await idle();assert.match(await page.locator('#status').innerText(),/이미 목록/);assert.equal(await page.locator('#items li').count(),1);
    await scan('L12610134894005');await idle();assert.match(await page.locator('#status').innerText(),/검증된/);
    loseResponse=true;await confirm();await page.waitForFunction(()=>document.getElementById('save').textContent==='같은 요청 재시도');assert.equal(commits.length,1);
    const requestId=commits[0].p_request_id;
    assert.equal(commits[0].p_lot,traceability,'Only the separately scanned number is committed');
    assert.equal(await page.locator('#logout').isDisabled(),false,'An uncertain request must not prevent reauthentication');
    await page.reload();await page.locator('#workspace').waitFor({state:'visible'});assert.equal(await page.locator('#items li').count(),1);assert.equal(await page.locator('#save').innerText(),'같은 요청 재시도');
    await page.locator('#save').click();await page.waitForFunction(()=>document.getElementById('items').children.length===0);assert.equal(commits.length,2);assert.equal(commits[1].p_request_id,requestId);
    await page.locator('[name="mode"][value="outbound"]').check();
    await partnerSearch.fill('ㅁㅊㅈㅇ');assert.equal(await partner.locator('option[value="sales-only"]').count(),1,'Sales partners are searchable for raw shipments');
    assert.equal(await partner.inputValue(),'qa-partner','Filtering retains the selected partner');
    await partnerSearch.fill('');await partner.selectOption('qa-partner');await scan(cases[0].code);await idle();
    assert.match(await page.locator('#items').innerText(),new RegExp('이력번호 '+traceability),'Outbound retrieves the saved domestic traceability number');
    denyCommit=true;await confirm();await page.waitForFunction(()=>document.getElementById('status').textContent.includes('다른 작업자'));assert.equal(await page.locator('#items li').count(),1);assert.equal(await page.locator('#save').innerText(),'출고 확인');
    denyCommit=false;await confirm();await page.waitForFunction(()=>document.getElementById('items').children.length===0);
    assert.match(await page.locator('#status').textContent(),/마이너스 재고.*\n.*-1\.40/s);assert.equal(await page.locator('#status').getAttribute('class'),'warning');
    await scan(cases[0].code);await idle();assert.match(await page.locator('#status').innerText(),/이미 출고/);
    const shipped=registered.get(cases[0].id),beforeUsedScan=commits.length;
    registered.set(cases[0].id,{...shipped,state:'used',revision:shipped.revision+1});
    await scan(cases[0].code);await idle();assert.match(await page.locator('#items').innerText(),/생산 사용 자동연결.*출고 허용/s);assert.equal(await page.locator('#items li').count(),1);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:path.join(artifacts,'used-box-outbound.png'),fullPage:true});
    await page.getByRole('button',{name:'목록에서 제외',exact:true}).click();
    if(!(await page.locator('#settings-panel').evaluate(el=>el.open)))await page.locator('#settings-summary').click();
    await page.locator('[name="mode"][value="inbound"]').check();await scan(cases[0].code);await idle();assert.match(await page.locator('#status').innerText(),/중복 입고/);
    assert.equal(await page.locator('#items li').count(),0);assert.equal(commits.length,beforeUsedScan,'A used box can be queued for shipment but never sent while scanning or received twice');registered.set(cases[0].id,shipped);
    await page.locator('[name="mode"][value="inbound"]').check();await page.locator('#receive-kind').selectOption('bind');
    await page.waitForFunction(()=>document.getElementById('source').options.length===2);await page.locator('#source').selectOption('qa-existing');assert.equal(await page.locator('#lot').inputValue(),'QA-EXISTING');
    await scan(cases[1].code);await choose();await idle();assert.equal(await page.locator('#items li').count(),1);
    assert.equal(await page.locator('dialog[open]').count(),0,'SM rules must not interrupt scanning');
    await confirm();await page.waitForFunction(()=>document.getElementById('items').children.length===0);
    assert.equal(commits.at(-1).p_source_id,'qa-existing');assert.equal(commits.at(-1).p_items[0].labelWeight,15.97);
    await page.locator('#receive-kind').selectOption('new');await page.locator('#partner').selectOption('qa-partner');
    const beforeLb=commits.length;lookupDelay=80;
    for(const item of cases.slice(2,5)){await scan(item.code);assert.equal(await page.locator('dialog[open]').count(),0,'Pound boxes, including the reported photo, must scan continuously');}
    await idle();lookupDelay=0;assert.equal(await page.locator('#items li').count(),3);assert.equal(commits.length,beforeLb);
    assert.match(await page.locator('#total').innerText(),/3박스 · 79\.75 KG/);assert(await page.locator('#barcode').evaluate(el=>el===document.activeElement));
    assert.deepEqual(await page.locator('#items .scan-code').allTextContents(),cases.slice(2,5).map(item=>item.code),'Original scans remain visible before the save button is pressed');
    const workDate=await page.locator('#work-date').inputValue();await page.evaluate(()=>document.getElementById('work-date').value='');
    await page.locator('#save').click();assert.equal(commits.length,beforeLb);assert.match(await page.locator('#status').textContent(),/작업일/);
    await page.evaluate(value=>document.getElementById('work-date').value=value,workDate);
    for(const width of [320,390,480,1280]){
      await page.setViewportSize({width,height:800});assert.equal(await page.locator('dialog[open]').count(),0);
      const button=await page.locator('#save').boundingBox();assert(button.x>=0&&button.x+button.width<=width&&button.y+button.height<=800);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await page.screenshot({path:path.join(artifacts,`direct-receipt-${width}.png`),fullPage:true});
    }
    await page.setViewportSize({width:480,height:800});loseResponse=true;commitDelay=100;
    await page.evaluate(()=>{const button=document.getElementById('save');button.click();button.dispatchEvent(new Event('click'));});
    await page.waitForFunction(()=>document.getElementById('save').textContent==='같은 요청 재시도');const lbRequest=commits.at(-1);
    commitDelay=0;assert.equal(commits.length,beforeLb+1,'Two taps during a save must send only one request');
    await page.reload();await page.locator('#workspace').waitFor({state:'visible'});assert.match(await page.locator('#items').innerText(),/35\.11 KG/);
    assert.equal(await page.locator('dialog[open]').count(),0);await page.locator('#save').click();
    await page.waitForFunction(()=>document.getElementById('items').children.length===0);
    assert.equal(commits.at(-1).p_request_id,lbRequest.p_request_id);assert.deepEqual(commits.at(-1).p_items,lbRequest.p_items,'Original calculated weights must survive lost responses and retries unchanged');
    assert.equal(commits.at(-1).p_items.length,3);assert.equal(commits.at(-1).p_items[0].labelWeight,35.11);assert(commits.at(-1).p_items.every(item=>item.checked===true));
    await page.locator('[name="mode"][value="outbound"]').check();await page.locator('#partner').selectOption('qa-partner');await scan(cases[2].code);await idle();
    assert.equal(await page.locator('dialog[open]').count(),0);assert.match(await page.locator('#items').innerText(),/35\.11 KG/);
    await page.locator('#save').click();assert.equal(await page.locator('#confirm-items input').count(),0,'Outbound uses saved label weight, never editable or recalculated');
    await page.locator('#confirm-checked').check();await page.locator('#confirm-save').click();await page.waitForFunction(()=>document.getElementById('items').children.length===0);assert.equal(commits.at(-1).p_items[0].labelWeight,35.11);
    await page.locator('#history-open').click();await page.waitForFunction(()=>document.querySelectorAll('#history-list .history-row').length===5);await page.locator('#history-close').click();
    await page.locator('[name="mode"][value="inbound"]').check();await page.locator('#partner').selectOption('qa-partner');
    await page.locator('#lot').fill('L12610261938001');await scan(cases[5].code);await choose();await idle();
    assert.equal(await page.locator('dialog[open]').count(),0);assert.match(await page.locator('#items').innerText(),/17\.07 KG/);assert.match(await page.locator('#items').innerText(),/L12610261938001/);
    await confirm();await page.waitForFunction(()=>document.getElementById('items').children.length===0);
    assert.equal(commits.at(-1).p_items[0].rule,cases[5].ruleKey);assert.equal(commits.at(-1).p_items[0].labelWeight,17.07);assert.equal(commits.at(-1).p_lot,'L12610261938001');
    const extra={...cases[1],id:'qa-extra',code:'07662300206004601597009457'};cases.push(extra);
    await scan(extra.code);await choose();await idle();assert.equal(await page.locator('#items li').count(),1);assert.equal(await page.locator('dialog[open]').count(),0);
    const beforeStorageError=commits.length;
    await page.evaluate(()=>{window.__originalStorageSet=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('dbmt_pda_raw_pending_batch_'))throw Error('QA storage disabled');return __originalStorageSet.call(this,key,value);};});
    await page.locator('#save').click();assert.match(await page.locator('#status').textContent(),/임시 저장/);assert.equal(commits.length,beforeStorageError);assert.equal(await page.locator('#items li').count(),1);
    await page.evaluate(()=>{Storage.prototype.setItem=__originalStorageSet;delete window.__originalStorageSet;});
    await page.locator('#clear-items').click();lookupDelay=80;await scan(extra.code);assert(await page.locator('#save').isDisabled());await idle();lookupDelay=0;
    assert.equal(await page.locator('dialog[open]').count(),0);await page.locator('#clear-items').click();
    await context.setOffline(true);assert(await page.locator('#save').isDisabled());await context.setOffline(false);
    const tenderloin={...cases[1],id:'qa-tenderloin',code:'07607000109004601114007239',weight:11.14},nextTenderloin={...cases[1],id:'qa-tenderloin-next',code:'07607000109004601114007240',weight:11.14};cases.push(tenderloin,nextTenderloin);
    await scan(tenderloin.code);await page.locator('#rule-dialog').waitFor({state:'visible'});
    await page.locator('#rule-source').selectOption('전체');await page.waitForFunction(()=>document.querySelector('#rule-candidates small')?.textContent.includes('전체'));
    for(const width of [320,390,480,1280]){
      await page.setViewportSize({width,height:800});const box=await page.locator('#rule-dialog').boundingBox();assert(box.x>=0&&box.x+box.width<=width);
      assert.equal(await page.locator('#rule-dialog').evaluate(el=>el.scrollWidth>el.clientWidth),false,'Candidate dialog must fit small PDA screens');
      await page.locator('#rule-dialog').screenshot({path:path.join(artifacts,`sm-formats-${width}.png`)});
    }
    await page.setViewportSize({width:480,height:800});await choose();await idle();assert.match(await page.locator('#items').innerText(),/11\.14 KG/);
    await scan(nextTenderloin.code);await idle();assert.equal(await page.locator('dialog[open]').count(),0,'One selected family must scan subsequent boxes continuously');assert.equal(await page.locator('#items li').count(),2);
    await page.locator('#clear-items').click();await page.locator('#settings-panel').evaluate(el=>el.open=true);
    await page.locator('#rule-reset').click();await scan(tenderloin.code);await page.locator('#rule-dialog').waitFor({state:'visible'});
    assert.equal(await page.locator('#rule-candidates input:checked').count(),0);await page.keyboard.press('Escape');await idle();assert.equal(await page.locator('#items li').count(),0,'Canceling a format selection must not add a box or save anything');
    await scan(extra.code);await choose();await idle();loseResponse=true;await confirm();
    await page.waitForFunction(()=>document.getElementById('save').textContent==='같은 요청 재시도');
    const cancelledResult=saved.get(commits.at(-1).p_request_id).result;
    cancelledResult.cancelledTransactionIds=[cancelledResult.items[0].transactionId];registered.delete(extra.id);
    await page.locator('#save').click();await page.waitForFunction(()=>document.getElementById('items').children.length===0);
    assert.match(await page.locator('#status').innerText(),/ERP에서.*입고가 삭제/,'An old retry must not announce a cancelled receipt as successful');
    await page.locator('#history-open').click();await page.waitForFunction(()=>document.getElementById('history-list').textContent.includes('입고 삭제 내역 있음'));
    assert.match(await page.locator('#history-list').textContent(),/삭제됨/);await page.locator('#history-close').click();
    await page.locator('#settings-panel').evaluate(el=>el.open=true);await page.locator('#lot').fill('QA-MIXED');await page.locator('#partner').selectOption('qa-partner');
    const beforeManual=commits.length;
    await page.locator('#damaged-open').click();assert.equal(await page.locator('[name="manual-unit"]:checked').inputValue(),'KG');
    assert.equal(await page.locator('#damaged-dialog textarea').count(),0,'No reason field or extra required acknowledgement');
    await page.locator('#damaged-weight').fill('1.005');assert.equal(await page.locator('#damaged-kg').innerText(),'1.01 KG');
    await page.locator('#damaged-add').click();assert.equal(await page.locator('#items li').count(),1);assert.equal(commits.length,beforeManual,'Manual add is not an inventory write');
    await page.locator('#damaged-open').click();await page.locator('[name="manual-unit"][value="LB"]').check();await page.locator('#damaged-weight').fill('49.2');
    assert.equal(await page.locator('#damaged-kg').innerText(),'22.32 KG');
    await page.locator('#damaged-weight').fill('1');assert.equal(await page.locator('#damaged-kg').innerText(),'0.45 KG');
    await page.locator('#damaged-weight').fill('1.01');assert.equal(await page.locator('#damaged-kg').innerText(),'0.46 KG');
    await page.locator('#damaged-weight').fill('49.2');
    for(const width of [320,390,480,1280]){
      await page.setViewportSize({width,height:800});const box=await page.locator('#damaged-dialog').boundingBox();assert(box.x>=0&&box.x+box.width<=width);
      assert.equal(await page.locator('#damaged-dialog').evaluate(el=>el.scrollWidth>el.clientWidth),false);
      await page.locator('#damaged-dialog').screenshot({path:path.join(artifacts,`manual-pound-${width}.png`)});
    }
    await page.locator('#damaged-weight').fill('0.001');await page.locator('#damaged-add').click();assert.match(await page.locator('#damaged-error').innerText(),/0 초과/);
    await page.locator('#damaged-weight').fill('49.2');await page.locator('#damaged-add').click();assert.equal(await page.locator('#items li').count(),2);
    const mixed={...cases[0],id:'qa-mixed-scan',code:cases[0].code+'0'};cases.push(mixed);await scan(mixed.code);await idle();
    assert.equal(await page.locator('#items li').count(),3);assert.match(await page.locator('#total').innerText(),/3박스 · 40\.59 KG/);
    assert(await page.locator('#manual-labels-open').isHidden(),'Never print uncommitted internal labels');
    loseResponse=true;await confirm();await page.waitForFunction(()=>document.getElementById('save').textContent==='같은 요청 재시도');
    assert(await page.locator('#damaged-open').isDisabled());const manualRequest=commits.at(-1);
    assert.match(manualRequest.p_items[0].barcode,/^DR1\d{26}$/);assert.notEqual(manualRequest.p_items[0].barcode,manualRequest.p_items[1].barcode);
    assert.equal(manualRequest.p_items[1].manualWeight,49.2);assert.equal(manualRequest.p_items[1].manualUnit,'LB');assert.equal(manualRequest.p_items[1].labelWeight,22.32);
    assert(!('manualUnit' in manualRequest.p_items[2]),'Normal scans retain the original payload');
    await page.reload();await page.locator('#workspace').waitFor({state:'visible'});assert.match(await page.locator('#items').innerText(),/49\.2 lb/);
    await page.locator('#save').click();await page.waitForFunction(()=>document.getElementById('items').children.length===0);
    assert.equal(commits.length,beforeManual+2);assert.deepEqual(commits.at(-1).p_items,manualRequest.p_items);
    await page.locator('#manual-labels-open').click();assert.equal(await page.locator('#manual-label-list svg').count(),2);
    assert(await page.locator('#manual-label-list svg rect').count()>20,'Actual Code128 bars must render');
    for(const width of [320,390,480,1280]){
      await page.setViewportSize({width,height:800});assert.equal(await page.locator('#manual-labels-dialog').evaluate(el=>el.scrollWidth>el.clientWidth),false);
      await page.locator('#manual-labels-dialog').screenshot({path:path.join(artifacts,`manual-labels-${width}.png`)});
    }
    await context.addInitScript(()=>window.print=()=>window.__printed=true);
    const popupPromise=context.waitForEvent('page');await page.locator('#manual-labels-print').click();const popup=await popupPromise;
    await popup.waitForFunction(()=>window.__printed===true);assert.equal(await popup.locator('svg').count(),2);
    await popup.emulateMedia({media:'print'});await popup.pdf({path:path.join(artifacts,'manual-labels.pdf'),preferCSSPageSize:true});await popup.close();
    assert.equal(commits.length,beforeManual+2,'Printing must not create stock or new identifiers');
    await page.locator('#manual-labels-close').click();await page.locator('#history-open').click();
    await page.getByRole('button',{name:'수기입고 바코드',exact:true}).last().waitFor({state:'attached'});
    const historyEntry=page.locator('#history-list details').filter({has:page.locator('[data-manual-history]')}).last();await historyEntry.locator('summary').click();
    await historyEntry.getByRole('button',{name:'수기입고 바코드',exact:true}).click();assert.equal(await page.locator('#manual-label-list svg').first().getAttribute('data-code'),manualRequest.p_items[0].barcode);
    await page.locator('#manual-labels-close').click();await page.locator('#history-close').click();
    await page.locator('[name="mode"][value="outbound"]').check();assert(await page.locator('#damaged-open').isHidden());
    await page.locator('#partner').selectOption('qa-partner');await scan(manualRequest.p_items[1].barcode);await idle();assert.match(await page.locator('#items').innerText(),/22\.32 KG/);
    await confirm();await page.waitForFunction(()=>document.getElementById('items').children.length===0);assert.equal(commits.at(-1).p_mode,'outbound');
    assert(!('manualUnit' in commits.at(-1).p_items[0]),'Outbound uses the registered weight, never another manual receipt');
    console.log('PASS: mixed manual/scanned one-click receipt, KG/LB exact rounding, no reason entry, pending reload/retry, committed label printing/history, internal barcode outbound and PDA/mobile/desktop layout');

    const beforeTransfer=commits.length;
    const transferMode=page.locator('[name="mode"][value="transfer"]');
    const transferDirection=page.locator('#transfer-direction');
    await page.setViewportSize({width:480,height:800});
    await transferMode.check();
    assert.equal(await transferDirection.inputValue(),'물류창고|가공장','Keep the original movement direction as the default');
    assert.match(await page.locator('#settings-panel').innerText(),/물류창고[\s\S]*가공장/);
    assert(await partner.isHidden(),'Internal movement needs no sale or purchase partner');
    await scan(warehouseScan.code);await idle();
    assert.equal(await page.locator('#items li').count(),0,'Movement requires a selected ERP stock source');
    await page.locator('#bind-toggle').click();
    await productSearch.fill('DE123');await productSelect.selectOption(product.id);
    const sourceSelect=page.locator('#source');
    const warehouseOption=sourceSelect.locator('option[value="qa-warehouse"]');
    await warehouseOption.waitFor({state:'attached'});
    assert.equal(transferSources.at(-1).p_product_id,product.id);
    assert.equal(transferSources.at(-1).p_from_location,'물류창고');
    assert.equal(await sourceSelect.locator('option[value="qa-factory"]').count(),0,'Factory-only stock stays out of the warehouse source list');
    assert.match(await warehouseOption.textContent(),/QA-WAREHOUSE.*65\.50/);
    await sourceSelect.selectOption(warehouseSource.id);
    assert.equal(await page.locator('#lot').inputValue(),warehouseSource.lot);
    assert(!(await page.locator('#lot').isEditable()),'The selected stock LOT cannot be overridden');
    await page.locator('#damaged-open').click();
    await page.locator('#damaged-weight').fill('52');await page.locator('#damaged-add').click();
    assert.match(await page.locator('#damaged-error').innerText(),/미연결 재고/);
    await page.locator('#damaged-close').click();
    await scan(mixed.code);await idle();
    assert.equal(await page.locator('#items li').count(),0,'A registered factory box cannot move out of the warehouse');
    const warehouseBarcode=registered.get(warehouseTracked.id);
    registered.set(warehouseTracked.id,{...warehouseBarcode,stockRowId:'qa-other-warehouse-source'});
    await scan(warehouseTracked.code);await idle();
    assert.equal(await page.locator('#items li').count(),0,'A warehouse box linked to another receipt cannot be reassigned');
    registered.set(warehouseTracked.id,warehouseBarcode);
    await scan(warehouseTracked.code);await idle();
    await scan(warehouseScan.code);await idle();
    assert.equal(await page.locator('#items li').count(),2);
    assert.match(await page.locator('#items').innerText(),/이력번호 QA-WAREHOUSE/);
    assert(await sourceSelect.isDisabled(),'Lock movement source while boxes are queued');
    assert(await transferDirection.isDisabled(),'Queued boxes stay in their selected direction');
    await scan(warehouseScan.code);await idle();
    assert.equal(await page.locator('#items li').count(),2,'Ignore a duplicate scanned box');
    await page.locator('#damaged-open').click();
    await page.locator('#damaged-weight').fill('40');await page.locator('#damaged-add').click();
    assert.match(await page.locator('#damaged-error').innerText(),/물류창고\(한국푸드\) 현재 재고/);
    await page.locator('#damaged-weight').fill('9.75');
    await page.locator('#damaged-add').click();
    assert.match(await page.locator('#total').innerText(),/3박스 · 44\.27 KG/);
    assert.equal(transfers.length,0,'Scans and manual box staging do not write inventory');
    assert.equal(commits.length,beforeTransfer,'Movement never creates an extra inbound or outbound journal');
    await page.locator('#save').click();
    assert(await page.locator('#confirm-dialog').isVisible());
    assert.match(await page.locator('#confirm-summary').innerText(),/물류창고[\s\S]*가공장/);
    assert(await page.locator('#confirm-save').isDisabled());
    for(const width of [320,390,480,1280]){
      await page.setViewportSize({width,height:800});
      const box=await page.locator('#confirm-dialog').boundingBox();
      assert(box.x>=0&&box.x+box.width<=width,`Movement confirmation must fit at ${width}px`);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await page.locator('#confirm-dialog').screenshot({path:path.join(artifacts,`warehouse-transfer-${width}.png`)});
    }
    await page.setViewportSize({width:480,height:800});
    await page.locator('#confirm-cancel').click();assert.equal(transfers.length,0);
    await page.locator('#note').fill('물류창고에서 가공장으로 이동');
    loseResponse=true;await confirm();
    await page.waitForFunction(()=>document.getElementById('save').textContent==='같은 요청 재시도');
    assert.equal(transfers.length,1);
    const movement=transfers[0];
    assert.deepEqual(Object.keys(movement).sort(),['p_token','p_request_id','p_date','p_items','p_product_id','p_lot','p_source_id','p_note','p_from_location','p_to_location'].sort());
    assert.deepEqual([movement.p_from_location,movement.p_to_location],['물류창고','가공장']);
    assert.equal(movement.p_source_id,warehouseSource.id);
    assert.equal(movement.p_lot,warehouseSource.lot);
    assert.equal(movement.p_note,'물류창고에서 가공장으로 이동');
    assert.deepEqual(movement.p_items.map(({revision,labelWeight})=>[revision,labelWeight]),[[1,17.26],[0,17.26],[0,9.75]]);
    assert.match(movement.p_items[2].barcode,/^DR1\d{26}$/);
    assert.equal(movement.p_items[2].manualUnit,'KG');
    const rawLookup=lookups.findLast(query=>query.p_code===warehouseScan.code);
    assert.deepEqual([rawLookup.p_mode,rawLookup.p_product_id,rawLookup.p_trader_id],['inbound',product.id,null]);
    await page.reload();await page.locator('#workspace').waitFor({state:'visible'});
    assert(await transferMode.isChecked(),'Pending movement restores the transfer mode');
    assert.equal(await transferDirection.inputValue(),'물류창고|가공장');
    assert.match(await page.locator('#total').innerText(),/3박스 · 44\.27 KG/);
    await page.locator('#save').click();
    await page.waitForFunction(()=>document.getElementById('items').children.length===0);
    assert.deepEqual(transfers,[movement,movement],'Lost response retries exactly once with the same movement UUID and payload');
    assert.deepEqual(balances(warehouseSource),[21.23,44.27],'Retry does not move the same stock a second time');
    await page.waitForFunction(()=>document.querySelector('#source option[value="qa-warehouse"]')?.textContent.includes('21.23'));
    assert.equal(commits.length,beforeTransfer);
    await page.locator('#manual-labels-open').click();
    assert.deepEqual(await page.locator('#manual-label-list svg').evaluateAll(nodes=>nodes.map(node=>node.dataset.code)),[movement.p_items[2].barcode]);
    await page.locator('#manual-labels-close').click();
    await page.locator('#history-open').click();
    const historyMove=page.locator('#history-list details').filter({hasText:/재고이동|재고 이동/}).last();
    await historyMove.waitFor({state:'visible'});
    assert.match(await historyMove.locator('summary').innerText(),/3박스.*44\.27/);
    await historyMove.locator('summary').click();
    assert.match(await historyMove.innerText(),/물류창고[\s\S]*가공장/);
    await page.locator('#history-close').click();
    await page.locator('[name="mode"][value="outbound"]').check();
    await page.locator('#location').selectOption('가공장');
    await scan(warehouseScan.code);await idle();
    assert.match(await page.locator('#items').innerText(),/QA-WAREHOUSE.*17\.26|17\.26[\s\S]*QA-WAREHOUSE/);
    await page.locator('#clear-items').click();
    console.log('PASS: warehouse manual receipt selected in PDA, exact tracked/new/manual scans, movement-only RPC, idempotent reload/retry, destination scan and history, 320/390/480/1280px');

    await transferMode.check();
    await page.locator('#bind-toggle').click();
    await warehouseOption.waitFor({state:'attached'});
    await sourceSelect.selectOption(warehouseSource.id);
    await transferDirection.selectOption('가공장|물류창고');
    const factoryOption=sourceSelect.locator('option[value="qa-factory"]');
    await factoryOption.waitFor({state:'attached'});
    assert.equal(transferSources.at(-1).p_from_location,'가공장');
    assert.match(await warehouseOption.textContent(),/QA-WAREHOUSE.*44\.27/,'A previous destination is an eligible new source');
    assert.match(await factoryOption.textContent(),/QA-FACTORY.*50\.00/);
    assert.equal(await sourceSelect.inputValue(),'','A direction change requires reselecting the source at that branch');
    assert.equal(await page.locator('#lot').inputValue(),'');
    await page.setViewportSize({width:320,height:800});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'The direction selector fits on a narrow PDA');
    await page.locator('#settings-panel').screenshot({path:path.join(artifacts,'reverse-transfer-settings-320.png')});
    await sourceSelect.selectOption(factorySource.id);
    assert.equal(await page.locator('#lot').inputValue(),factorySource.lot);
    await scan(warehouseOnly.code);await idle();
    assert.equal(await page.locator('#items li').count(),0,'A box still at the warehouse cannot move out of the factory');
    assert.match(await page.locator('#status').innerText(),/현재 재고 지점은 물류창고/);
    await scan(warehouseTracked.code);await idle();
    assert.equal(await page.locator('#items li').count(),0,'Another receipt at the factory cannot be moved under the selected source');
    await scan(factoryTracked.code);await idle();await scan(factoryScan.code);await idle();
    assert.match(await page.locator('#total').innerText(),/2박스 · 34\.52 KG/);
    assert(await transferDirection.isDisabled());
    assert.equal(transfers.length,2,'Reverse box staging does not update the inventory');
    await page.locator('#save').click();await page.locator('#confirm-dialog').waitFor({state:'visible'});
    assert.match(await page.locator('#confirm-summary').innerText(),/가공장[\s\S]*물류창고/);
    const reverseBox=await page.locator('#confirm-dialog').boundingBox();
    assert(reverseBox.x>=0&&reverseBox.x+reverseBox.width<=320);
    await page.locator('#confirm-dialog').screenshot({path:path.join(artifacts,'reverse-transfer-confirm-320.png')});
    loseResponse=true;
    await page.locator('#confirm-checked').check();await page.locator('#confirm-save').click();
    await page.waitForFunction(()=>document.getElementById('save').textContent==='같은 요청 재시도');
    const reverse=transfers.at(-1);
    assert.notEqual(reverse.p_request_id,movement.p_request_id);
    assert.deepEqual([reverse.p_source_id,reverse.p_lot,reverse.p_from_location,reverse.p_to_location],[factorySource.id,factorySource.lot,'가공장','물류창고']);
    assert.deepEqual(reverse.p_items.map(({revision,labelWeight})=>[revision,labelWeight]),[[1,17.26],[0,17.26]]);
    await page.reload();await page.locator('#workspace').waitFor({state:'visible'});
    assert(await transferMode.isChecked());
    assert.equal(await transferDirection.inputValue(),'가공장|물류창고','Refresh restores the unsettled direction');
    assert(await transferDirection.isDisabled(),'Pending retry cannot change the direction');
    await page.locator('#save').click();
    await page.waitForFunction(()=>document.getElementById('items').children.length===0);
    assert.deepEqual(transfers.slice(-2),[reverse,reverse]);
    assert.deepEqual(balances(factorySource),[34.52,15.48]);
    assert.deepEqual(balances(warehouseSource),[21.23,44.27]);
    assert.equal(registered.get(factoryScan.id).location,'물류창고');
    await factoryOption.waitFor({state:'attached'});
    assert.match(await factoryOption.textContent(),/15\.48/);
    await sourceSelect.selectOption(warehouseSource.id);
    await scan(warehouseScan.code);await idle();await confirm();
    await page.waitForFunction(()=>document.getElementById('items').children.length===0);
    assert.deepEqual(balances(warehouseSource),[38.49,27.01],'Moving a box back changes the balances of its original receipt only');
    assert.equal(registered.get(warehouseScan.id).location,'물류창고');
    assert.equal(commits.length,beforeTransfer,'Both directions use the internal movement journal only');
    await page.locator('#history-open').click();
    const reverseHistory=page.locator('#history-list details').filter({has:page.locator('summary',{hasText:/재고이동.*2박스.*34\.52/})});
    await reverseHistory.waitFor({state:'visible'});
    await reverseHistory.locator('summary').click();
    assert.match(await reverseHistory.innerText(),/가공장[\s\S]*물류창고/);
    await page.locator('#history-close').click();
    const dongbu='물류창고(동부축산)';
    for(const [from,to] of [['물류창고',dongbu],[dongbu,'가공장'],['가공장',dongbu],[dongbu,'물류창고']]){
      await transferDirection.selectOption(from+'|'+to);await sourceSelect.selectOption(factorySource.id);
      assert.equal(transferSources.at(-1).p_from_location,from);
      await scan(factoryScan.code);await idle();await confirm();
      await page.waitForFunction(()=>document.getElementById('items').children.length===0);
      const request=transfers.at(-1);
      assert.deepEqual([request.p_from_location,request.p_to_location,registered.get(factoryScan.id).location],[from,to,to]);
    }
    assert.equal(inventory.get(factorySource.id)[dongbu],0);
    assert.deepEqual(balances(factorySource),[34.52,15.48]);
    await page.locator('[name="mode"][value="outbound"]').check();
    await page.locator('#location').selectOption('물류창고');
    await scan(factoryScan.code);await idle();
    assert.match(await page.locator('#items').innerText(),/17\.26[\s\S]*QA-FACTORY|QA-FACTORY[\s\S]*17\.26/);
    await page.locator('#clear-items').click();
    console.log('PASS: reverse direction scoped source/box validation, same UUID/direction after reload, move a box back by original source, warehouse rescan/history and narrow layout');

    const legacyBody={p_request_id:'10000000-0000-4000-8000-000000000001',p_date:movement.p_date,
      p_items:[movement.p_items[0]],p_product_id:product.id,p_lot:warehouseSource.lot,p_source_id:warehouseSource.id,p_note:'구버전 재시도 테스트'};
    const legacyResult={ok:true,requestId:legacyBody.p_request_id,count:1,weight:17.26,
      items:[saved.get(movement.p_request_id).result.items[0]],savedAt:new Date().toISOString()};
    const legacyRequest={...legacyBody,p_token:movement.p_token};
    saved.set(legacyBody.p_request_id,{body:{...legacyBody,p_mode:'transfer',p_location:'물류창고',toLocation:'가공장'},transferBody:legacyRequest,result:legacyResult});
    await page.evaluate(draft=>sessionStorage.setItem('dbmt_pda_raw_pending_batch_'+draft.userId,JSON.stringify(draft)),{
      userId:user.id,body:{...legacyBody,p_mode:'transfer'},source:warehouseSource,
      items:[{...warehouseTracked,product:product.name,labelWeight:17.26,lot:warehouseSource.lot}]
    });
    await page.reload();await page.locator('#workspace').waitFor({state:'visible'});
    assert(await transferMode.isChecked());
    assert.equal(await transferDirection.inputValue(),'물류창고|가공장','An old pending request restores the original fixed direction');
    await page.locator('#save').click();
    await page.waitForFunction(()=>document.getElementById('items').children.length===0);
    assert.deepEqual(transfers.at(-1),legacyRequest,'Resend the exact old request shape without injecting direction fields');
    assert.deepEqual(balances(warehouseSource),[38.49,27.01]);

    canSave=false;await page.reload();await page.locator('#workspace').waitFor({state:'visible'});assert.match(await page.locator('#status').innerText(),/조회만/);
    await page.locator('[name="mode"][value="inbound"]').check();
    assert(await page.locator('#damaged-open').isDisabled());
    await page.locator('#product').selectOption(product.id);await page.locator('#lot').fill('QA-READONLY');await scan(extra.code);await choose();
    await idle();assert.equal(await page.locator('dialog[open]').count(),0);assert(await page.locator('#save').isDisabled());
    const beforeReadonlySave=commits.length;await page.evaluate(()=>document.getElementById('save').dispatchEvent(new Event('click')));assert.equal(commits.length,beforeReadonlySave);
    for(const width of [320,390,480,1280]){
      await page.setViewportSize({width,height:800});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`No overflow at ${width}px`);
      await page.screenshot({path:path.join(artifacts,`raw-${width}.png`),fullPage:true});
    }
    const productPdaUrl=new URL(await page.locator('.pda-kind-mini a').first().getAttribute('href'),url);
    assert.match(productPdaUrl.pathname,/\/pda\.html$/);
    const stored=await page.evaluate(()=>({...sessionStorage}));assert.deepEqual(Object.keys(stored),['dbmt_pda_session_token'],'Never persist a draft or business data outside pending retries');
    await page.locator('#logout').click();assert(await page.locator('#workspace').isHidden());
    assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);assert(calls.every(name=>name.startsWith('dbmt_pda_raw_')||name==='dbmt_pda_mixed_history'||['dbmt_erp_login','dbmt_erp_session','dbmt_erp_logout'].includes(name)),'Raw screen never calls product commit');
    console.log('PASS: one-click GS1/SM/LB/new/bound receipt without a dialog, original calculated weights, double-submit/storage failure guards, retained outbound confirmation, separate traceability, no writes while scanning, duplicate/stale guards, lost-response reload/retry, readonly/offline, cancellation history and 320/390/480/1280px');
    console.log('Artifacts: '+artifacts);
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(error=>{console.error(error);process.exitCode=1;server.close();});
