// Run against local files or a published revision. All business data and RPCs are fictional.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),published=process.argv[2];
const url=new URL(published?'https://dongbumt.github.io/dongbu-inventory/':'https://selection.test/');

async function serve(route){
  const req=route.request(),u=new URL(req.url());
  if(req.method()!=='GET'||u.origin!==url.origin||!u.pathname.startsWith(url.pathname))return route.abort();
  const name=u.pathname.slice(url.pathname.length)||'index.html';
  if(name==='m02-auth.js')return route.fulfill({contentType:'text/javascript',body:`
    window.rights=['view','update','delete'];
    window.DBMTAuth={isPersonal:()=>true,getSessionToken:()=>'qa',canOpenPage:()=>true,
      can:(menu,action='view')=>menu!=='transactions'||rights.includes(action),
      canAction:(menu,action)=>DBMTAuth.can(menu,action==='write'?'update':action),
      auditIdentity:()=>({userId:'qa',displayName:'QA'})};`});
  if(published)return route.continue();
  const file=path.resolve(root,name);
  return file.startsWith(root+path.sep)&&fs.existsSync(file)?route.fulfill({path:file}):route.abort();
}

async function initialize(page){
  await page.route('**/*',serve);
  await page.goto(url.href+'?qa='+(published||'local'));
  await page.evaluate(async()=>{
    document.body.classList.remove('erp-auth-locked');
    document.getElementById('m02-login-modal').classList.add('hidden');
    document.querySelectorAll('.tab-panel').forEach(p=>p.classList.toggle('active',p.id==='p-transactions'));
    localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
    window.DBMTProductCatalog=undefined;
    const source={type:'생산입고',id:'production',_prodId:'test-prod',stockRowId:'qa-source',product:'가상 등심(작업)',
      origin:'미국산',lot:'QA-1',stockLocation:'가공장',date:'2026-12-13',proddate:'2026-12-13',
      price:5000,weight:100,boxCount:10,amount:500000,_isUser:true};
    const shipment=(id,kg)=>({...source,id,type:'출고',_prodId:'',date:'2026-12-15',stockProddate:source.proddate,
      stockUnitPrice:source.price,price:7000,weight:kg,boxCount:kg/10,amount:kg*7000,trader:'업체'+id,note:'메모'+id});
    window.qa={revision:1,requests:[],unexpected:[],accept:true,confirmations:[],messages:[],rows:[
      source,shipment('a',40),shipment('b',30),{...shipment('c',30),date:'2026-12-14'},
      {...source,type:'입고',_prodId:'',date:'2026-12-15',stockRowId:'qa-independent',id:'receipt',lot:'QA-2'}
    ]};
    window.confirm=message=>{qa.confirmations.push(message);return qa.accept;};
    window.alert=window.toast=message=>qa.messages.push(message);
    window.sbRpc=async(name,args)=>{
      if(name==='dbmt_erp_check_inventory'){
        const revision=String(qa.revision),unchanged=args.p_revision===revision;
        return {ok:true,revision,unchanged,transactions:unchanged?null:structuredClone(qa.rows),
          prod:unchanged||!DBMTAuth.can('production','view')?null:[]};
      }
      if(name==='dbmt_erp_save_transactions_checked'){
        qa.requests.push(structuredClone(args));
        if(qa.hold)await new Promise(resolve=>{qa.release=resolve;});
        if(qa.fail||args.p_revision!==String(qa.revision))return {ok:false,code:'inventory_changed',message:'가상 재고 충돌'};
        qa.rows=qa.rows.filter(row=>!args.p_delete_ids.includes(row.id))
          .map(row=>structuredClone(args.p_rows.find(update=>update.id===row.id)||row));
        qa.revision++;
        return {ok:true};
      }
      if(name==='dbmt_erp_append_change_logs')return {ok:true};
      if(name==='dbmt_erp_get_manual_split_stock')return {ok:true,rows:[]};
      qa.unexpected.push(name);throw Error(name);
    };
    window.qaBalance=()=>Object.values(getStockMap()).filter(s=>s.stockRowId==='qa-source').map(s=>[s.stock,s.stockBoxes]);
    DBMTInventorySync.start();
    await DBMTInventorySync.check();
    initBulkOutbound();
    await runTransactionAllSearch();
  });
}

const checked=(page,id)=>page.locator('#t-body .txn-date-select-row[value="'+id+'"]');
const selected=page=>page.locator('#t-body .txn-date-select-row:checked');
const usable=async button=>await button.isVisible()&&await button.isEnabled();
async function select(page,...ids){
  await page.evaluate(()=>DBMTTransactionDateSelection.clear());
  for(const id of ids)await checked(page,id).check();
}
async function permissions(page,...verbs){
  await page.evaluate(verbs=>{window.rights=['view',...verbs];renderTransactions();},verbs);
}
async function externalChange(page,id){
  await page.evaluate(async id=>{
    qa.rows.find(r=>r.id===id).note+=' 변경';
    qa.revision++;
    await DBMTInventorySync.check();
  },id);
}
async function testDelete(page){
  const del=page.locator('#txn-bulk-delete');
  assert.equal(await checked(page,'production').count(),0);
  assert(!await usable(del));
  await page.evaluate(()=>DBMTTransactionDateSelection.removeSelected());
  assert.equal(await page.evaluate(()=>qa.requests.length),0);
  await permissions(page,'update');
  await select(page,'a');
  assert(!await usable(del));
  await page.evaluate(()=>DBMTTransactionDateSelection.removeSelected());
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Direct calls must also enforce delete permission');
  await permissions(page,'delete');
  await select(page,'receipt','a');
  assert(await usable(del));
  assert(!await usable(page.locator('#txn-bulk-edit')));
  assert(!await usable(page.locator('#txn-bulk-date-save')));
  await page.evaluate(()=>{qa.accept=false;});
  await del.click();
  assert.equal(await page.evaluate(()=>qa.confirmations.length),1);
  assert.equal(await selected(page).count(),2);
  assert.equal(await page.evaluate(()=>qa.requests.length),0);
  await page.evaluate(()=>{qa.accept=true;});
  await externalChange(page,'a');
  await del.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Never delete a remotely changed row from the old selection');
  await permissions(page,'delete');
  await select(page,'receipt','a');
  await page.evaluate(()=>{qa.fail=true;});
  await del.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),1);
  assert.equal(await page.evaluate(()=>userTransactions.length),5,'Conflict must not remove anything locally');
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[0,0]]);
  await page.evaluate(async()=>{qa.fail=false;qa.hold=true;await DBMTInventorySync.check();renderTransactions();});
  await select(page,'receipt','a');
  await del.click();
  await page.waitForFunction(()=>typeof qa.release==='function');
  assert(!await usable(del),'Prevent double submissions during a pending batch');
  await page.evaluate(()=>{void DBMTTransactionDateSelection.removeSelected();});
  await page.evaluate(()=>qa.release());
  await page.waitForFunction(()=>!transactionWritePending);
  const requests=await page.evaluate(()=>qa.requests);
  assert.equal(requests.length,2,'Each confirmed batch submits once');
  assert.deepEqual(requests[1].p_delete_ids.sort(),['a','receipt']);
  assert.deepEqual(requests[1].p_rows,[]);
  assert.equal(requests[1].p_revision,'2');
  assert.deepEqual(await page.evaluate(()=>userTransactions.map(t=>t.id).sort()),['b','c','production']);
  assert.deepEqual(await page.evaluate(()=>transactions.filter(t=>t._isUser).map(t=>t.id).sort()),['b','c','production']);
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[40,4]]);
  assert.equal(await selected(page).count(),0);
  assert.equal(await checked(page,'receipt').count(),0);
}

async function testEdit(page){
  const edit=page.locator('#txn-bulk-edit'),cancel=page.locator('#bulk-out-edit-cancel'),save=page.locator('#bulk-out-edit-save');
  const rows=page.locator('#bulk-outbound-tbody tr');
  await permissions(page,'update');
  for(const pair of [['a','c'],['a','receipt']]){
    await select(page,...pair);
    if(await usable(edit))await edit.click();
    assert(!await usable(save),'Do not silently change unrelated dates or types');
  }
  const draft=rows.first().locator('.bulk-out-trader');
  await draft.evaluate(input=>{input.value='미저장 신규 출고';});
  await page.locator('[data-txn-mode="inbound"]').click();
  const inbound=page.locator('#bulk-in-price-common');
  await inbound.fill('1234');
  await select(page,'a','b');
  await edit.click();
  assert(await inbound.isHidden());
  assert(await usable(save));
  assert(!await usable(page.locator('#bulk-out-save-btn')),'The create button must not submit a batch being edited');
  assert.equal(await rows.count(),2);
  assert.equal(await page.locator('#bulk-out-date').inputValue(),'2026-12-15');
  assert(await page.locator('#bulk-out-date').isDisabled());
  assert.equal(await rows.locator('.bulk-out-stock-input').count(),0);
  await cancel.click();
  assert(await inbound.isVisible());
  assert.equal(await inbound.inputValue(),'1234');
  assert.equal(await page.evaluate(()=>qa.requests.length),0);
  assert.equal(await draft.inputValue(),'미저장 신규 출고');
  await select(page,'a','b');
  await edit.click();
  await rows.first().locator('.bulk-out-price-input').fill('7777');
  await externalChange(page,'a');
  await save.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Concurrent edit must not be overwritten');
  if(await usable(cancel))await cancel.click();
  await page.evaluate(()=>renderTransactions());
  await select(page,'a','b');
  await edit.click();
  const firstIsA=await rows.first().locator('.bulk-out-trader').inputValue()==='업체a';
  const a=rows.nth(firstIsA?0:1),b=rows.nth(firstIsA?1:0);
  assert.equal(await a.locator('.bulk-out-edit-note').inputValue(),'메모a 변경');
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[0,0]]);
  await a.locator('.bulk-out-weight').fill('50');
  await a.locator('.bulk-out-box-count').fill('5');
  await save.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Combined box limits also apply');
  await a.locator('.bulk-out-box-count').fill('2');
  await a.locator('.bulk-out-trader').fill('변경 거래처');
  await b.locator('.bulk-out-price-input').fill('');
  await save.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'An empty price is not a free shipment');
  await b.locator('.bulk-out-price-input').fill('0');
  await b.locator('.bulk-out-edit-note').fill('변경 메모');
  await save.click();
  const requests=await page.evaluate(()=>qa.requests);
  assert.equal(requests.length,1);
  const sent=requests[0];
  assert.deepEqual(sent.p_delete_ids,[]);
  assert.equal(sent.p_revision,'2');
  assert.deepEqual(sent.p_rows.map(t=>t.id).sort(),['a','b']);
  assert(sent.p_rows.every(t=>t.stockRowId==='qa-source'));
  const updated=await page.evaluate(()=>userTransactions);
  assert.deepEqual(updated.map(t=>t.id).sort(),['a','b','c','production','receipt']);
  const first=updated.find(t=>t.id==='a'),second=updated.find(t=>t.id==='b');
  assert.deepEqual([first.weight,first.boxCount,first.trader,first.amount,first.note],[50,2,'변경 거래처',350000,'메모a 변경']);
  assert.deepEqual([second.price,second.amount,second.note],[0,0,'변경 메모']);
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[-10,2]],'Combined weight may exceed selected stock without changing the box balance');
  assert.equal(await draft.inputValue(),'미저장 신규 출고');
  await select(page,'a','b');
  await edit.click();
  const rowId=await rows.first().locator('.bulk-out-trader').inputValue()==='업체b'?'b':'a';
  await rows.first().locator('.bulk-out-edit-note').fill('비고만 수정');
  await save.click();
  assert.deepEqual(await page.evaluate(()=>qa.requests[1].p_rows.map(t=>t.id)),[rowId],'Only edited rows should be written');
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[-10,2]]);
}

async function testCommonTrader(page){
  await permissions(page,'update','delete');
  await select(page,'a','b');
  assert(await usable(page.locator('#txn-bulk-delete')));
  await page.locator('#txn-bulk-edit').click();
  const grid=page.locator('#bulk-outbound-tbody');
  const traders=()=>grid.locator('.bulk-out-trader').evaluateAll(inputs=>inputs.map(i=>i.value).sort());
  await page.locator('#bulk-out-trader-common').fill('공통거래처');
  await page.evaluate(()=>{qa.accept=false;});
  await page.locator('#bulk-out-apply-trader').click();
  assert.deepEqual(await traders(),['업체a','업체b']);
  await page.evaluate(()=>{qa.accept=true;});
  await page.locator('#bulk-out-apply-trader').click();
  assert.deepEqual(await traders(),['공통거래처','공통거래처']);
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Applying a common trader edits the draft only');
  await grid.locator('.bulk-out-box-count').first().fill('');
  await page.locator('#bulk-out-edit-save').click();
  await page.waitForFunction(()=>qa.requests.length===1 && !transactionWritePending);
  const saved=await page.evaluate(()=>qa.requests[0].p_rows);
  assert(saved.every(row=>row.trader==='공통거래처' && row.price===7000));
  assert.equal(saved.filter(row=>row.boxCount===null).length,1);
  const restored=saved.find(row=>row.boxCount===null).id==='a'?4:3;
  assert.deepEqual(await page.evaluate(()=>qaBalance()),[[0,restored]]);
}

async function seedPdaReceipts(page){
  const seed=require('./pda-raw-receipt-fixture.cjs');
  const receipts=[seed[0],seed[1],seed[5]].map((row,i)=>({...row,
    lot:i===2?'990000000002':'990000000001',note:'소비기한: 2028-06-10',meatwatchExpiryDate:'2028-06-10'
  }));
  await page.evaluate(async rows=>{
    const originalRpc=window.sbRpc;
    qa.rows.push(...rows);
    qa.revision++;
    window.sbRpc=async(name,args)=>{
      const batch=name==='dbmt_erp_update_transaction_dates';
      if(!batch && name!=='dbmt_erp_save_transactions_checked')return originalRpc(name,args);
      qa.requests.push(structuredClone(args));
      if(!batch && args.p_revision!==String(qa.revision))throw Error('Missing checked revision');
      if(qa.fail)return {ok:false,message:'가상 후속 거래가 있어 변경할 수 없습니다.'};
      const corrected=args.p_rows.map(data=>{
        const source=qa.rows.find(row=>row.id===data.id);
        if(!source)throw Error('Only original IDs can be saved');
        const row=batch?{...source,date:args.p_date}:structuredClone(data);
        if(source._pdaRawRequestId)row._pdaRawEditRevision=source._pdaRawEditRevision+1;
        return row;
      });
      qa.rows=qa.rows.map(row=>corrected.find(next=>next.id===row.id)||row);
      qa.revision++;
      return batch?{ok:true,transactions:corrected,updatedCount:corrected.length}:{ok:true,updatedRawReceipts:corrected};
    };
    await DBMTInventorySync.check();
    renderTransactions();
  },receipts);
  return receipts;
}

const pdaRow=(page,lot)=>page.locator('#t-body tr').filter({has:page.getByText(lot,{exact:true})});

async function testTransactionDocuments(page){
  await page.evaluate(()=>{
    DBMTAuth.can=(menu,action='view')=>menu==='transactions' && action==='view';
    Object.assign(qa.rows.find(row=>row.id==='a'),{origin:'국내산',lot:'L02610011234001'});
    qa.rows.find(row=>row.id==='receipt').lot='';
    qa.docs=[];
    window.sbFunctionRequest=async(endpoint,params)=>{
      qa.docs.push({endpoint,...params});
      if(params.traceNo==='990000000002')await new Promise(resolve=>{qa.releaseDocs=resolve;});
      return {ok:true,documents:endpoint==='livestock-trace-lookup'
        ? [{number:'CERT-1',date:'2026-12-10',slaughterHouse:'가상 도축장'},{number:'CERT-2'}]
        : [{number:'BL-'+params.traceNo,date:'2026-12-01'}]};
    };
  });
  const [group,,single]=await seedPdaReceipts(page);
  const lookup=lot=>pdaRow(page,lot).locator('.txn-col-manage .txn-documents-btn');
  const dialog=page.locator('#stock-documents-modal'),cells=dialog.locator('#stock-documents-body td');
  const close=()=>dialog.locator('#stock-documents-close').click();
  const missing=page.locator('#t-body tr:has(.txn-col-lot:text-is("-"))');
  assert.equal(await missing.count(),1);
  assert.equal(await missing.locator('.txn-documents-btn').count(),0);
  await lookup(group.lot).click();
  await dialog.getByText('BL-'+group.lot,{exact:true}).waitFor();
  assert.deepEqual(await cells.allTextContents(),['BL-'+group.lot,'2026-12-01']);
  await close();
  await lookup(single.lot).click();
  await page.waitForFunction(()=>!!qa.releaseDocs);
  await close();
  await lookup('L02610011234001').click();
  await dialog.getByText('CERT-1',{exact:true}).waitFor();
  await page.evaluate(()=>qa.releaseDocs());
  assert.match(await dialog.locator('#stock-documents-context').innerText(),/국내산.*L02610011234001/);
  assert.deepEqual(await cells.allTextContents(),['CERT-1','2026-12-10','가상 도축장']);
  await close();
  assert.deepEqual(await page.evaluate(()=>qa.docs),[group.lot,single.lot,'L02610011234001'].map((traceNo,i)=>({
    endpoint:i===2?'livestock-trace-lookup':'meatwatch-lookup',traceNo,purpose:'transaction-stock-documents',sessionToken:'qa'
  })));
  assert.equal(await page.evaluate(()=>qa.requests.length),0);
}

async function testPdaCorrections(page){
  const [first,second,single]=await seedPdaReceipts(page);
  for(const receipt of [single,first]){
    const row=pdaRow(page,receipt.lot),actions=row.locator('.txn-col-manage button');
    assert.equal(receipt.storage,'냉동');
    assert.equal((await row.locator('.txn-col-origin').innerText()).replace(/\s/g,''),'미국산가공장');
    assert.deepEqual(await actions.allInnerTexts(),['조회','수정','삭제','박스별'],'PDA receipt actions for LOT '+receipt.lot);
    assert(await actions.evaluateAll(buttons=>buttons.every(b=>b.offsetTop===buttons[0].offsetTop &&
      b.getBoundingClientRect().right<=b.closest('td').getBoundingClientRect().right+1)),'Keep all four controls on one line within the action cell');
  }
  const date=page.locator('#t-date'),lot=page.locator('#t-lot'),save=page.locator('#t-add-btn');
  const edit=row=>pdaRow(page,row.lot).getByRole('button',{name:'수정',exact:true}).click();
  const correctedLot='990000000003',correctedDate='2026-10-21';
  await edit(single);
  assert(await date.isEditable() && await lot.isEditable());
  await date.fill('');
  await save.click();
  await date.fill(correctedDate);
  await lot.fill('   ');
  await save.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Empty date or LOT must not write');
  await lot.fill(' '+correctedLot+' ');
  assert.equal(await page.locator('#t-box-count').inputValue(),'1');
  assert.equal(await page.locator('#t-note').inputValue(),single.note);
  await page.evaluate(()=>{qa.accept=false;});
  await save.click();
  const prompt=await page.evaluate(()=>qa.confirmations.at(-1));
  for(const text of [single.date,correctedDate,single.lot,correctedLot,'바코드'])assert(prompt.includes(text));
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Cancelling an identity correction leaves the original intact');
  await page.evaluate(()=>{qa.accept=true;});
  await save.click();
  await page.waitForFunction(()=>_editTxnId===null);
  assert.deepEqual(await page.evaluate(()=>qa.requests[0].p_rows),[{...single,date:correctedDate,lot:correctedLot}]);
  assert.match(await pdaRow(page,correctedLot).innerText(),/2026-10-21/);
  await edit(first);
  assert.equal(await page.locator('#t-box-count').inputValue(),String(first.boxCount+second.boxCount));
  const groupedLot='990000000004';
  await lot.fill(groupedLot);
  await save.click();
  await page.waitForFunction(()=>_editTxnId===null);
  const submitted=await page.evaluate(()=>qa.requests[1].p_rows);
  assert.deepEqual(submitted.sort((a,b)=>a.id.localeCompare(b.id)),[first,second].map(row=>({...row,lot:groupedLot})),
    'A LOT-only edit changes every original once and keeps package IDs, barcodes, kg, costs and dates');
  assert.equal(await pdaRow(page,first.lot).count(),0);
  await pdaRow(page,groupedLot).getByRole('button',{name:'박스별',exact:true}).click();
  assert.match(await page.locator('#txn-pda-detail-summary').innerText(),/990000000004/);
  assert.deepEqual((await page.locator('#txn-pda-detail-body tr td:first-child').allTextContents()).sort(),
    [first,second].flatMap(row=>row._pdaRawBoxes.map(box=>box.barcode)).sort());
  const stock=await page.evaluate(()=>Object.values(getStockMap()).filter(s=>s.stockRowId?.startsWith('qa-raw-source-')));
  for(const source of [first,second,single]){
    const entry=stock.find(s=>s.stockRowId===source.stockRowId);
    const merged=source!==single;
    assert.deepEqual([entry.lot,entry.inboundDate,entry.stock,entry.stockBoxes],
      [merged?groupedLot:correctedLot,merged?source.date:correctedDate,source.weight,source.boxCount]);
  }
  await page.getByRole('button',{name:'입고별',exact:true}).click();
  await page.locator('#txn-pda-detail-body tr').filter({hasText:first.proddate})
    .getByRole('button',{name:'수정',exact:true}).click();
  await date.fill(correctedDate);
  await save.click();
  await page.waitForFunction(()=>_editTxnId===null);
  assert.deepEqual(await page.evaluate(()=>qa.requests[2].p_rows),[
    {...first,date:correctedDate,lot:groupedLot,_pdaRawEditRevision:1}
  ],'A date edit via 입고별 must leave the other original receipt alone');
  assert.equal(await pdaRow(page,groupedLot).count(),2);
  await edit({lot:correctedLot});
  await lot.fill('990000000005');
  await externalChange(page,single.id);
  await save.click();
  assert.equal(await page.evaluate(()=>qa.requests.length),3,'A stale correction must not overwrite another user’s changes');
}

async function testPdaBulkDate(page){
  const receipts=await seedPdaReceipts(page);
  await permissions(page,'delete');
  assert.equal(await pdaRow(page,receipts[0].lot).locator('.txn-date-select-row').count(),0,
    'PDA date checkboxes require update permission');
  await permissions(page,'update','delete');
  await pdaRow(page,receipts[0].lot).locator('.txn-date-select-row').check();
  await pdaRow(page,receipts[2].lot).locator('.txn-date-select-row').check();
  await checked(page,'receipt').check();
  assert.equal(await selected(page).count(),3);
  for(const button of ['#txn-bulk-delete','#txn-bulk-edit'])assert(!await usable(page.locator(button)));
  await page.evaluate(()=>DBMTTransactionDateSelection.removeSelected());
  assert.equal(await page.evaluate(()=>qa.requests.length),0,'Selecting a PDA receipt must not allow mass deletion');
  const date='2026-10-22',save=page.locator('#txn-bulk-date-save');
  await page.locator('#txn-bulk-date').fill(date);
  await page.evaluate(()=>{qa.fail=true;});
  await save.click();
  await page.waitForFunction(()=>qa.requests.length===1 && !transactionWritePending);
  assert.deepEqual(await page.evaluate(()=>userTransactions.filter(row=>row._pdaRawRequestId)),receipts);
  assert.equal(await selected(page).count(),3);
  await page.evaluate(()=>{qa.fail=false;});
  await save.click();
  await page.waitForFunction(()=>qa.requests.length===2 && !transactionWritePending);
  const request=await page.evaluate(()=>qa.requests[1]);
  assert.equal(request.p_date,date);
  assert.deepEqual(request.p_rows.map(row=>row.id).sort(),[...receipts.map(row=>row.id),'receipt'].sort());
  for(const row of request.p_rows)if(row.id!=='receipt')assert.equal(row.revision,0);
  assert.equal(await selected(page).count(),0);
  assert.deepEqual(await page.evaluate(()=>userTransactions.filter(row=>row._pdaRawRequestId)),
    receipts.map(row=>({...row,date,_pdaRawEditRevision:1})));
  const before=await page.evaluate(()=>Object.values(DBMTStockLedger.calculate(userTransactions,{asOfDate:'2026-10-21'}))
    .filter(s=>s.stockRowId?.startsWith('qa-raw-source-')));
  assert.equal(before.length,0,'Moving the date must remove the old receipt from the earlier stock snapshot');
  assert.deepEqual(await page.evaluate(()=>userTransactions.filter(row=>row.type==='출고').map(row=>row.date)),
    ['2026-12-15','2026-12-15','2026-12-14'],'Unselected shipments must retain their original dates');
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    for(const test of [testDelete,testEdit,testCommonTrader,testPdaCorrections,testPdaBulkDate,testTransactionDocuments]){
      const page=await browser.newPage({viewport:{width:1400,height:960},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
      const errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      page.setDefaultTimeout(6000);
      await initialize(page);
      try{
        await test(page);
        assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
        assert.deepEqual(errors,[]);
        console.log('PASS:',test.name,published||'local');
      }catch(error){
        console.error(errors,await page.evaluate(()=>qa.messages));
        throw error;
      }
      await page.close();
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
