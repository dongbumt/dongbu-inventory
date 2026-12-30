// Real shell and synthetic RPC responses only. Database calculations are tested separately.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {loadErp}=require('./test-workspace-tabs.cjs');

async function exercise(page){
  await loadErp(page);
  await page.evaluate(async()=>{
    localStorage.setItem(SUPABASE_ENABLED_KEY,'1');
    const rpc=window.sbRpc;
    const receipt={id:'in',type:'입고',date:'2026-12-01',product:'가상원료',lot:'LOT1',origin:'국내산',
      weight:10,price:0,amount:0,boxCount:1,stockLocation:'가공장',stockRowId:'in',trader:'테스트',_isUser:true};
    const output={...receipt,id:'produced',type:'생산입고',product:'가상제품',weight:8,stockRowId:'out',_prodId:'journal'};
    const sale={...receipt,id:'sale',type:'출고',product:output.product,weight:3,price:16000,amount:48000,stockRowId:'out',stockUnitPrice:0};
    qa.rows=[receipt,output,sale];qa.rev=1;qa.writes=[];qa.orders=0;qa.messages=[];
    window.alert=window.toast=msg=>qa.messages.push(msg);
    qa.prod=[{id:'journal',date:receipt.date,job_no:1,inputs:[{...receipt,qty:10}],outputs:[{...output,qty:8}]}];
    window.sbRpc=async(name,args,opts)=>{
      if(name==='dbmt_erp_check_inventory'||name==='dbmt_erp_check_inventory_changes'){
        if(qa.failRead){qa.failRead=false;throw Error('테스트 조회 지연');}
        return {ok:true,revision:String(qa.rev),unchanged:args.p_revision===String(qa.rev),
          transactions:structuredClone(qa.rows),prod:qa.menus.includes('production')?structuredClone(qa.prod):null};
      }
      if(name==='dbmt_erp_get_work_orders'){
        qa.orders++;
        return {ok:true,revision:String(qa.rev),versions:{test:'v'+qa.rev},
          rows:[{id:'test',title:'테스트',sourceStock:{price:receipt.price}}]};
      }
      if(name==='dbmt_work_pick'&&args.p_action==='stock')return {ok:true,rows:[]};
      if(name==='dbmt_erp_save_transactions_checked'){
        qa.writes.push(structuredClone(args));
        if(args.p_revision!==String(qa.rev))throw Error('invalid revision');
        const [row]=args.p_rows;
        receipt.price=row.price;receipt.amount=row.amount;
        const cost=Math.round(row.amount/8);
        output.price=cost;output.amount=cost*8;sale.stockUnitPrice=cost;
        qa.prod[0].outputs[0].price=cost;
        qa.rev++;
        qa.failRead=qa.delayRefresh;
        return {ok:true,costRecalculated:qa.unlinked?{unlinked:1,sources:0}:{sources:1,productions:1,shipments:1,orders:1}};
      }
      if(name==='dbmt_erp_append_change_logs')return {ok:true};
      return rpc(name,args,opts);
    };
    DBMTInventorySync.start();
    await DBMTInventorySync.check();
    await showPage('p-transactions');
    await runTransactionAllSearch();
    document.getElementById('wo-title').value='작업지시 초안';
    document.getElementById('stock-search').value='가상제품';
    renderStock();
  });
  const price=page.locator('#t-body tr').filter({hasText:'가상원료'}).locator('.txn-list-price-input');
  async function change(value,key,n){
    if(value)await price.fill(value);
    await price.press(key);
    await page.waitForFunction(size=>qa.writes.length>=size && !transactionPricePendingIds.size,n);
    return page.evaluate(()=>({
      writes:qa.writes.map(w=>w.p_rows),message:qa.messages.at(-1),reads:qa.orders,
      order:workOrders[0]?.sourceStock?.price,draft:document.getElementById('wo-title').value,
      receipt:userTransactions.find(r=>r.id==='in'),sale:userTransactions.find(r=>r.id==='sale'),
      output:userProdEntries[0].outputs[0].price,stock:document.getElementById('stock-body').textContent
    }));
  }
  const first=await change('4000','Tab',1);
  assert.equal(first.writes.length,1);
  assert.equal(first.writes[0][0]._recalculateReceiptCost,undefined);
  assert.match(first.message,/매입단가 저장 완료.*작업지시 1건.*생산일보 1건.*출고 원가 1건/);
  assert.equal(first.reads,1);
  assert.equal(first.order,4000);
  assert.equal(first.output,5000);
  assert.equal(first.sale.stockUnitPrice,5000);
  assert.equal(first.sale.amount,48000);
  assert.match(first.stock,/5,000/);
  assert.equal(first.draft,'작업지시 초안');
  const repeated=await change(null,'Enter',2);
  assert.equal(repeated.writes[1][0]._recalculateReceiptCost,true);
  assert.equal(repeated.receipt._recalculateReceiptCost,undefined);
  const edited=await change('4800','Enter',3);
  assert.equal(edited.writes.length,3,'Only one write when Enter also fires change');
  assert.equal(edited.output,6000);
  assert.equal(edited.sale.stockUnitPrice,6000);
  assert.equal(edited.order,4800);
  await page.evaluate(()=>{qa.unlinked=true;});
  const unlinked=await change(null,'Enter',4);
  assert.equal(unlinked.reads,3);
  assert.match(unlinked.message,/원본 번호 없는 입고 1건은 원가 자동 연결 제외/);
  await page.evaluate(()=>{qa.delayRefresh=true;qa.unlinked=false;});
  const slow=await change('4900','Tab',5);
  assert.equal(slow.receipt.price,4900,'Do not roll back a committed save when refresh fails');
  assert.match(slow.message,/저장 완료.*새로고침/);
  await page.evaluate(async()=>{
    qa.delayRefresh=false;
    await DBMTInventorySync.check();
    qa.rows[0].note='다른 사용자 수정';
    qa.rev++;
  });
  await price.fill('5000');
  await price.press('Enter');
  await page.waitForFunction(()=>qa.messages.some(msg=>msg.includes('입고 내역이 변경되었습니다')));
  assert.equal(await page.evaluate(()=>qa.writes.length),5,'Must not overwrite concurrent receipt changes');
  const before=await page.evaluate(async()=>{
    qa.menus=qa.menus.filter(name=>!['workorders','production','stock'].includes(name));
    await DBMTAuth.initializeSession(true);
    return qa.orders;
  });
  const restricted=await change('5100','Tab',6);
  assert.equal(restricted.reads,before,'No order reads without work order permissions');
  assert.doesNotMatch(restricted.message,/작업지시|생산일보/);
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
      console.log('PASS: receipt unit price, Enter re-sync, inventory, journal, work orders, cost of sales, delayed sync and stale edits');
    }catch(error){
      console.error(errors,await page.evaluate(()=>[qa.messages,qa.unexpected]));
      throw error;
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
