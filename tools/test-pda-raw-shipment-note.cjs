// Exercise the real ERP shell with a fictional login and an isolated, revisioned ledger.
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const {chromium}=require('playwright');
const {loadErp}=require('./test-workspace-tabs.cjs');
const root=path.resolve(__dirname,'..');
const web=process.env.DBMT_PDA_WEB_BASE;
const sample={id:'raw-out-1',type:'출고',product:'가상 삼겹살',origin:'독일',date:'2026-12-29',proddate:'2026-06-11',
  lot:'QA-LOT',weight:14.76,boxCount:1,price:6700,amount:98892,note:'',stockRowId:'qa-raw-stock',
  stockUnitPrice:5700,stockProddate:'2026-06-11',stockLocation:'가공장',trader:'시험 센터',traderId:'partner-1',
  labelProductId:'qa-product',_pdaAction:'ship',_pdaRawRequestId:'qa-ship',_pdaRawPackageId:'package-1',
  _pdaCode:'qa-barcode-1',_barcodeCalculatedWeight:14.76,_isUser:true,_serverAudit:{savedAt:'original'}};
const other={...sample,id:'raw-out-2',weight:10.23,amount:68541,_pdaRawPackageId:'package-2',
  _pdaCode:'qa-barcode-2',_barcodeCalculatedWeight:10.23};
const receipt={id:'source',type:'입고',product:sample.product,origin:sample.origin,date:'2026-12-15',
  lot:sample.lot,stockRowId:sample.stockRowId,weight:30,boxCount:2,price:5700,stockNote:'입고 전용 메모',_isUser:true};
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1500,height:900},serviceWorkers:'block'});
    page.setDefaultTimeout(web?45000:6500);
    await page.routeWebSocket('**/*',ws=>ws.close());
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()});
    const stamp=Date.now();
    await loadErp(page,web?async(route,url)=>{
      const name=url.pathname.slice(1)||'index.html',file=path.resolve(root,name);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!/\.(html|js|css|woff2?|ico|png|jpe?g|webp|svg)$/i.test(name))return route.abort();
      const target=new URL(name,web);
      if(!target.href.startsWith(web))return route.abort();
      target.searchParams.set('qa',stamp);
      const response=await page.request.get(target.href,{maxRedirects:0});
      assert.equal(response.status(),200,name);
      return route.fulfill({body:await response.body(),contentType:response.headers()['content-type']});
    }:undefined);
    await page.evaluate(async rows=>{
      const prior=window.sbRpc;
      Object.assign(qa,{rows,revision:2,writes:[]});
      window.sbRpc=async(name,args,opts)=>{
        if(['dbmt_erp_check_inventory','dbmt_erp_check_inventory_changes','dbmt_erp_get_inventory_snapshot','dbmt_erp_get_all'].includes(name)){
          const revision='qa-'+qa.revision;
          return {ok:true,revision,inventoryRevision:revision,unchanged:false,prod:[],transactions:structuredClone(qa.rows)};
        }
        if(name==='dbmt_erp_save_transactions_checked'){
          if(args.p_revision!=='qa-'+qa.revision||args.p_delete_ids.length)throw Error('Incorrect revision or deletion');
          qa.writes.push(structuredClone(args.p_rows));
          if(qa.refuse)return {ok:false,code:'inventory_changed',message:'QA changed'};
          qa.revision++;
          qa.rows=qa.rows.map(old=>{
            const next=args.p_rows.find(r=>r.id===old.id);
            return next?{...next,_serverAudit:{savedAt:String(qa.revision)}}:old;
          });
          return {ok:true,transactions:args.p_rows.length,updatedPdaShipments:[],updatedRawReceipts:[],updatedErpRawShipments:[]};
        }
        return prior(name,args,opts);
      };
      await showPage('p-transactions');
      document.getElementById('t-search-date').value=rows[0].date;
      await runTransactionExactDateSearch();
    },[sample,receipt]);
    const body=page.locator('#t-body'),edit=body.getByRole('button',{name:'수정',exact:true});
    const note=page.locator('#t-note'),save=page.locator('#t-add-btn');
    const commit=async value=>{
      await note.fill(value);
      await save.click();
      await page.waitForFunction(()=>_editTxnId===null);
    };
    const last=()=>page.evaluate(()=>qa.writes.at(-1));
    await edit.click();
    for(const id of ['t-weight','t-type','t-date','t-box-count','t-trader','t-lot','t-stock-search','t-proddate','t-stock-location'])
      assert(!(await page.locator('#'+id).isEditable()),id);
    assert(await note.isEditable()&&await page.locator('#t-price').isEditable());
    assert.equal(await note.inputValue(),'');
    await commit('가상 납품처');
    assert.deepEqual(await last(),[{...sample,note:'가상 납품처'}]);
    assert.match(await body.innerText(),/가상 납품처/);
    assert(await page.locator('#t-trader').isEditable());
    // A fresh audit stamp alone must not block an immediate second save.
    await edit.click();
    assert.equal(await note.inputValue(),'가상 납품처');
    await commit('');
    assert.equal((await last())[0].note,'');
    assert(!(await body.innerText()).includes('가상 납품처'));
    await page.evaluate(async row=>{qa.rows.push(row);qa.revision++;await runTransactionExactDateSearch()},other);
    assert.equal(await body.locator('tr').count(),1);
    assert.equal(await body.getByRole('button',{name:'삭제',exact:true}).count(),0);
    const originals=await page.evaluate(()=>qa.rows.filter(r=>r.type==='출고'));
    await edit.click();
    assert.equal(await page.locator('#t-box-count').inputValue(),'2');
    await commit('같은 비고');
    const ordered=rows=>[...rows].sort((a,b)=>a.id.localeCompare(b.id));
    assert.deepEqual(ordered(await last()),ordered(originals.map(r=>({...r,note:'같은 비고'}))));
    await page.evaluate(()=>runTransactionExactDateSearch());
    assert.match(await body.innerText(),/같은 비고/);
    await body.getByRole('button',{name:'박스별',exact:true}).click();
    await page.locator('#txn-pda-detail-body tr').first().getByRole('button',{name:'수정',exact:true}).click();
    await commit('한 박스 변경');
    assert.equal((await last()).length,1);
    assert.equal(await body.locator('tr').count(),2);
    assert.match(await body.innerText(),/같은 비고/);
    const changed=body.locator('tr').filter({hasText:'한 박스 변경'});
    await changed.getByRole('button',{name:'수정',exact:true}).click();
    const writes=await page.evaluate(()=>qa.writes.length);
    await page.evaluate(()=>{
      qa.rows.find(row=>row.note==='한 박스 변경').note='다른 사용자가 수정';
      qa.revision++;
    });
    await note.fill('덮어쓰기 금지');
    await save.click();
    await page.waitForFunction(()=>userTransactions.some(r=>r.note==='다른 사용자가 수정'));
    assert.equal(await page.evaluate(()=>qa.writes.length),writes);
    assert.equal(await note.inputValue(),'덮어쓰기 금지');
    await page.evaluate(()=>clearTransactionForm());
    await body.locator('tr').filter({hasText:'다른 사용자가 수정'}).getByRole('button',{name:'수정',exact:true}).click();
    await page.evaluate(()=>{qa.refuse=true});
    await note.fill('실패 후 유지');
    await save.click();
    await page.waitForFunction(n=>qa.writes.length===n+1 && !document.getElementById('t-add-btn').disabled,writes);
    assert.equal(await note.inputValue(),'실패 후 유지');
    assert(!(await body.innerText()).includes('실패 후 유지'));
    await page.evaluate(()=>{qa.refuse=false});
    await page.locator('#t-price').fill('6900');
    await commit('재시도');
    const [repriced]=await last();
    const before=originals.find(row=>row.id===repriced.id);
    assert.deepEqual({...repriced,_serverAudit:before._serverAudit},
      {...before,price:6900,amount:Math.round(6900*before.weight),note:'재시도'});
    assert.deepEqual(await page.evaluate(()=>qa.rows.find(row=>row.type==='입고')),receipt);
    assert.deepEqual(errors,[]);
    console.log('PASS:',web?'published':'local','PDA raw shipment note save/clear, grouped + individual edits, checked revisions, failed save, stock and barcode preservation');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
