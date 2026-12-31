// Use the real ERP shell with local assets and a synthetic ledger. Never send business data.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {loadErp}=require('./test-workspace-tabs.cjs');

async function setup(page){
  await loadErp(page);
  await page.evaluate(async()=>{
    localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
    const rpc=window.sbRpc;
    const source={id:'in',type:'입고',date:'2026-12-01',product:'가상 품목',origin:'국내산',lot:'QA-123',
      stockLocation:'가공장',price:1200,weight:12,boxCount:2,amount:14400,trader:'기존 매입처',note:'보존',_isUser:true};
    qa.rows=[source,{...source,id:'out',type:'출고',trader:'기존 매출처',traderId:'old',businessPartnerId:'old',
        price:0,weight:5,boxCount:1,amount:0},
      {...source,id:'prod',type:'생산입고',_prodId:'prod1',trader:'자체 생산'}];
    qa.revision=10;
    qa.writes=[];
    qa.messages=[];
    window.alert=window.toast=msg=>qa.messages.push(msg);
    window.sbRpc=async(name,args,options)=>{
      if(name==='dbmt_erp_check_inventory'||name==='dbmt_erp_check_inventory_changes'){
        return {ok:true,revision:String(qa.revision),unchanged:args.p_revision===String(qa.revision),
          transactions:structuredClone(qa.rows),prod:[]};
      }
      if(name==='dbmt_erp_save_transactions_checked'||name==='dbmt_erp_save_transactions'){
        qa.writes.push(structuredClone(args));
        if(qa.fail||('p_revision' in args && args.p_revision!==String(qa.revision))){
          return {ok:false,code:'inventory_changed',message:'가상 저장 실패'};
        }
        const corrected=structuredClone(args.p_rows);
        for(const row of corrected){
          if(row._pdaRequestId||row._pdaRawRequestId)row.traderId=traderInfoMap[row.trader].id;
          if(row._pdaRawRequestId&&row.type==='출고')row.businessPartnerId=row.traderId;
          if(row._pdaRawRequestId&&row.type==='입고')row._pdaRawEditRevision++;
        }
        qa.rows=qa.rows.map(row=>corrected.find(r=>r.id===row.id)||row);
        qa.revision++;
        return {ok:true,updatedRawReceipts:corrected.filter(row=>row._pdaRawRequestId&&row.type==='입고'),
          updatedPdaShipments:corrected.filter(row=>row._pdaRequestId||(row._pdaRawRequestId&&row.type==='출고'))};
      }
      if(name==='dbmt_erp_append_change_logs')return {ok:true};
      return rpc(name,args,options);
    };
    traderInfoMap={
      '기존 매입처':{tradeType:'매입'},'기존 매출처':{id:'old',tradeType:'매출'},
      '신규 매입처':{tradeType:'매입'},'신규 매출처':{id:'new',tradeType:'매출'},
      '신규 공통':{id:'both',tradeType:'매입/매출'},'신규 중지':{tradeType:'매입/매출',active:false},
      '신규 별칭':{tradeType:'매입/매출',alias:true}
    };
    DBMTInventorySync.start();
    await DBMTInventorySync.check();
    await showPage('p-transactions');
    await runTransactionAllSearch();
  });
  return page.evaluate(()=>structuredClone(qa.rows));
}

async function exercise(page){
  const [receipt,shipment,production]=await setup(page);
  const cell=name=>page.locator('#t-body .txn-col-trader').filter({hasText:name});
  const button=name=>cell(name).locator('button:enabled');
  const search=page.locator('#txn-trader-editor input[type=search]');
  const results=page.locator('#txn-trader-editor [role=option]');
  const writes=()=>page.evaluate(()=>qa.writes);
  const rows=()=>page.evaluate(()=>userTransactions);
  async function find(name,query){
    await button(name).click();
    await search.fill(query);
  }
  async function checkOptions(allowed){
    const texts=await results.allTextContents();
    assert.equal(texts.length,allowed.length);
    for(const name of allowed)assert(texts.some(t=>t.includes(name)),name);
  }
  async function checkWrite(index,expected){
    await page.waitForFunction(n=>qa.writes.length>=n && !transactionWritePending,index+1);
    const changes=await writes();
    assert.equal(changes.length,index+1);
    assert.deepEqual(changes[index].p_rows,[expected]);
    assert.deepEqual(changes[index].p_delete_ids,[]);
  }
  assert.equal(await button(production.trader).count(),0);
  await find(receipt.trader,'신규');
  await checkOptions(['신규 매입처','신규 공통']);
  await search.press('Escape');
  await search.waitFor({state:'hidden'});
  assert.deepEqual(await writes(),[]);

  const checked=page.locator('#t-body input[value="out"]');
  await checked.check();
  await page.locator('#txn-bulk-date').fill('2026-12-03');
  await find(receipt.trader,'신규');
  await results.filter({hasText:'신규 매입처'}).click();
  receipt.trader='신규 매입처';
  await checkWrite(0,receipt);
  await button(receipt.trader).waitFor();
  assert(await checked.isChecked());
  assert.equal(await page.locator('#txn-bulk-date').inputValue(),'2026-12-03');
  await checked.uncheck();
  await find(shipment.trader,'신규');
  await checkOptions(['신규 매출처','신규 공통']);
  await search.fill('없는 업체');
  await search.press('Enter');
  assert.equal((await writes()).length,1);
  await search.fill('신규 매출처');
  await search.press('Enter');
  Object.assign(shipment,{trader:'신규 매출처',traderId:'new',businessPartnerId:'new'});
  await checkWrite(1,shipment);
  await button(shipment.trader).waitFor();
  assert.deepEqual(await rows(),[receipt,shipment,production],'Only trader may change, including for zero-price sales');

  await page.evaluate(()=>{qa.fail=true;});
  await find(shipment.trader,'신규 공통');
  await results.click();
  await checkWrite(2,{...shipment,trader:'신규 공통',traderId:'both',businessPartnerId:'both'});
  assert.deepEqual(await rows(),[receipt,shipment,production],'A rejected change retains the previous trader');
  await page.keyboard.press('Escape');

  const pda=await page.evaluate(async()=>{
    qa.fail=false;
    const boxes=[1,2].flatMap(n=>[
      {...qa.rows[0],id:'in'+n,trader:'PDA 매입',traderId:'old',boxCount:1,_pdaRawEditRevision:1,
        _pdaRawRequestId:'receipt'+n,_pdaAction:'receive',_pdaRawBoxes:[{barcode:'raw'+n,weight:12}]},
      {...qa.rows[1],id:'out'+n,trader:'PDA 매출',traderId:'old',_pdaRequestId:'batch',_pdaAction:'ship',
        _pdaLabelId:'label'+n,_pdaCode:'code'+n}
    ]);
    qa.rows.push(...boxes);
    qa.revision++;
    await DBMTInventorySync.check();
    renderTransactions();
    return boxes;
  });
  for(const [index,type] of ['입고','출고'].entries()){
    await find(index?'PDA 매출':'PDA 매입','신규 공통');
    assert.match(await page.locator('#txn-trader-editor').innerText(),/2박스 전체/);
    await results.click();
    await page.waitForFunction(n=>qa.writes.length>=n && !transactionWritePending,index+4);
    const expected=pda.filter(r=>r.type===type).map(r=>({...r,trader:'신규 공통'}));
    const sort=(a,b)=>a.id.localeCompare(b.id);
    assert.deepEqual((await writes())[index+3].p_rows.sort(sort),expected.sort(sort),'Send original box IDs and fields');
    const actual=(await rows()).filter(r=>expected.some(e=>e.id===r.id)).sort(sort);
    assert.deepEqual(actual,expected.map(r=>({...r,traderId:'both',...(index?{}:{_pdaRawEditRevision:2})})),
      'Use server-corrected partner IDs and revisions for all boxes in this group');
  }
  await find(shipment.trader,'신규 공통');
  await page.evaluate(()=>{
    qa.rows.find(row=>row.id==='out').note='다른 사용자가 변경한 비고';
    qa.revision++;
  });
  await results.click();
  await page.waitForFunction(()=>qa.messages.some(message=>message.includes('거래내역이 변경되었습니다')));
  assert.equal((await writes()).length,5,'No overwrites after concurrent changes');
  assert.equal((await rows()).find(row=>row.id==='out').note,'다른 사용자가 변경한 비고');
  const raw=await page.evaluate(async()=>{
    const boxes=[15.98,11.25,9.31].map((weight,i)=>({
      id:'raw-'+i,type:'출고',date:'2026-12-01',product:'가상 원료육',origin:'호주산',lot:'QA-LOT',
      trader:i?'원료육 묶음':'원료육 단일',traderId:'old',businessPartnerId:'old',weight,boxCount:1,price:5000,amount:Math.round(weight*5000),
      stockUnitPrice:4500,stockRowId:i?'stock-b':'stock-a',stockLocation:'가공장',note:'보존',_isUser:true,
      _pdaRawRequestId:'scan-qa',_pdaRawPackageId:'raw-pack-'+i,_pdaAction:'ship',_pdaCode:'barcode-'+i,
      _barcodeCalculatedWeight:weight
    }));
    qa.rows.push(...boxes);
    qa.revision++;
    await DBMTInventorySync.check();
    renderTransactions();
    return boxes;
  });
  await find('원료육 단일','신규');
  await checkOptions(['신규 매출처','신규 공통']);
  raw[0]._serverAudit=await page.evaluate(()=>{
    qa.revision++;
    return qa.rows.find(r=>r.id==='raw-0')._serverAudit={savedAt:'after-note-edit'};
  });
  await results.filter({hasText:'신규 공통'}).click();
  await checkWrite(5,{...raw[0],trader:'신규 공통'});
  const rawRows=list=>list.filter(row=>row._pdaRawRequestId==='scan-qa').sort((a,b)=>a.id.localeCompare(b.id));
  raw[0]={...raw[0],trader:'신규 공통',traderId:'both',businessPartnerId:'both'};
  assert.deepEqual(rawRows(await rows()),raw,'Only the selected raw shipment changes');
  await find('원료육 묶음','신규 매출처');
  assert.match(await page.locator('#txn-trader-editor').innerText(),/2박스 전체/);
  await search.press('Enter');
  await page.waitForFunction(()=>qa.writes.length===7&&!transactionWritePending);
  const grouped=(await writes())[6];
  assert(grouped.p_revision && !grouped.p_delete_ids.length);
  assert.deepEqual(rawRows(grouped.p_rows),raw.slice(1).map(row=>({...row,trader:'신규 매출처'})));
  const expectedRaw=raw.map((row,i)=>i?{...row,trader:'신규 매출처',traderId:'new',businessPartnerId:'new'}:row);
  assert.deepEqual(rawRows(await rows()),expectedRaw,'Retain every raw barcode, stock source, weight, price, amount and cost');
  assert.deepEqual(rawRows(await page.evaluate(()=>transactions)),expectedRaw,'In-memory ledger uses returned trader IDs');
  assert.equal(await page.evaluate(()=>localStorage.getItem('dbmt_user_transactions')),null,'Server-managed rows are not cached on disk');
  const group=page.locator('#t-body tr').filter({hasText:'가상 원료육'}).filter({hasText:'신규 매출처'});
  await group.locator('.txn-col-trader button').click();
  await search.fill('신규 공통');
  await page.evaluate(()=>{
    qa.messages=[];
    qa.rows.find(r=>r.id==='raw-1').note='다른 박스 수정';
    qa.revision++;
  });
  await search.press('Enter');
  await page.waitForFunction(()=>qa.messages.some(message=>message.includes('거래내역이 변경되었습니다')));
  assert.equal((await writes()).length,7,'A changed box prevents overwriting the entire group');
  await page.evaluate(()=>{
    const sale=userTransactions.find(row=>row.id==='out');
    userTransactions.push(
      {...sale,id:'raw',trader:'박스 정보 누락',_pdaRawRequestId:'raw-scan',_pdaAction:'ship'},
      {...sale,id:'returned',trader:'제품 반입',type:'입고',_pdaRequestId:'return',_pdaLabelId:'returned',_pdaAction:'return'},
      {...sale,id:'move',trader:'내부 이동',type:'재고이동'}
    );
    transactions=[...userTransactions];
    renderTransactions();
  });
  for(const name of ['박스 정보 누락','제품 반입','내부 이동']){
    assert.equal(await cell(name).count(),1);
    assert.equal(await button(name).count(),0);
  }
  await page.evaluate(async()=>{
    const previous=window.sbRpc;
    window.sbRpc=async(name,...args)=>{
      const result=await previous(name,...args);
      if(name==='dbmt_erp_session')result.permissions.find(p=>p.menuCode==='transactions').canUpdate=false;
      return result;
    };
    await DBMTAuth.initializeSession(true);
    renderTransactions();
  });
  assert.equal(await page.evaluate(()=>DBMTAuth.can('transactions','update')),false);
  await cell(shipment.trader).first().waitFor();
  assert.equal(await cell(shipment.trader).count(),3,'Manual and both raw shipments are still visible');
  assert.equal(await page.locator('#t-body .txn-col-trader button:visible:enabled').count(),0,'Read-only users cannot change traders');
  assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1400,height:920},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    await page.routeWebSocket('**/*',ws=>ws.close());
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(6000);
    try{
      await exercise(page);
      assert.deepEqual(errors,[]);
      console.log('PASS: inline trader search, click and keyboard saves, single and grouped PDA raw shipments, preserved values, cancellation, conflict and permissions');
    }catch(error){
      console.error(errors,await page.evaluate(()=>qa.messages));
      throw error;
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
