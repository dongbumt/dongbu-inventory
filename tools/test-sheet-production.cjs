// Exercise the real production/work order controls. Both saves stop at a
// simulated failed latest-stock check, with no login, server or disk writes.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..'),html=fs.readFileSync(path.join(repo,'index.html'),'utf8');
const source=name=>{
  const match=html.match(new RegExp('(?:async )?function '+name+'\\([^]*?\\n\\}'));
  assert(match,name);
  return match[0];
};
const functions=[
  'parseAppNumber','parseOptionalBoxCount','boxCountDisplay','totalRecordedBoxes','htmlEscape','jsArg',
  'addProdInputRow','addProdOutputRow','updateProdOutputOriginField','getCommonProdInputOrigin',
  'handleProdInputStockPickerKeydown','updateLabelProductionNotice','getProdJobNo','getProdJobType',
  'openEditProdEntry','renderProduction','productionDisplayInputs','productionLegacySamsung',
  'productionStockNote','productionStockNoteHtml','getProdEntryNote','setProdInputStockIdentityReadOnly',
  'saveProdEntry','addWorkOrderSourceRow','workOrderSourceRows','updateWorkOrderInputTotal','saveWorkOrder'
];

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1366,height:768}}),errors=[];
    page.setDefaultTimeout(4000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>route.abort());
    await page.setContent('<!doctype html><html lang="ko"><body><main class="main"></main></body></html>');
    await page.evaluate(markup=>{
      const t=document.createElement('template');
      t.innerHTML=markup;
      for(const id of ['p-production','p-workorders'])
        document.querySelector('main').append(t.content.querySelector('#'+id));
      document.querySelector('#p-production').classList.add('active');
    },html);
    for(const name of ['main','work-order-output-lots','sheet-entry','sheet-production'])
      await page.addStyleTag({path:path.join(repo,'styles',name+'.css')});
    await page.addScriptTag({path:path.join(repo,'stock-ledger.js')});
    await page.addScriptTag({path:path.join(repo,'welstory-notes.js')});
    await page.addScriptTag({content:[
      ...functions.map(source),
      'let prodInputRowCount=0,prodOutputRowCount=0,productionWritePending=false,workOrderSaving=false,_editProdId=null;',
      'const productionListQueryActive=true,subMaterialUsages=[],STOCK_LOCATION_DEFAULT="가공장";',
      'const normalizeOriginName=x=>x,makeAppId=()=>"new-output";',
      'const showPage=()=>{},toast=()=>{},getProdInputStockLabel=s=>s.product,updateWorkOrderBlendTargets=()=>{};',
      'const userProdEntries=[],getFilteredProductionEntries=()=>({entries:userProdEntries});',
      'const openProdInputStockPicker=id=>window.picker=id;'
    ].join('\n')});
    await page.evaluate(()=>{
      window.qa={consent:true,checks:[]};
      window.confirm=()=>qa.consent;
      window.DBMTInventorySync={beforeSave:async menu=>{qa.checks.push(menu);return false;},watchEdit:()=>{}};
      window.DBMTAuth={isPersonal:()=>true,can:()=>true};
      const raw={product:'가상 원료육',stockRowId:'input-1',lot:'012301',qty:15,boxCount:2,price:7000,amount:105000};
      const output={...raw,product:'가상 생산품',stockRowId:'finished-1',productId:'qa',qty:10,welstorySpecId:'delivery',note:'납품용'};
      userProdEntries.push({id:'entry-1',date:'2026/11/17',_isUser:true,job_no:'5',inputs:[raw],
        outputs:[output,{...output,stockRowId:'finished-2',qty:4,boxCount:1}]});
      addProdInputRow();addProdOutputRow();renderProduction();
      addWorkOrderSourceRow();addWorkOrderSourceRow();
      workOrderSourceRows().forEach((row,i)=>{
        row.querySelector('.wo-stock-key').value='key-'+i;
        row._sourceStock={stockRowId:'original-'+i};
      });
    });
    for(const name of ['sheet-entry','sheet-production'])
      await page.addScriptTag({path:path.join(repo,name+'.js')});
    const q=s=>page.locator(s);
    const toggle=(panel,mode)=>q('#p-'+panel+' [data-sheet-mode="'+mode+'"]').click();
    const paste=async (target,value)=>{
      await target.focus();
      await target.evaluate((el,value)=>{
        const dt=new DataTransfer();
        dt.setData('text/plain',value);
        el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,cancelable:true,bubbles:true}));
      },value);
    };
    const active=()=>page.evaluate(()=>document.activeElement.id);
    async function checkProductionLayout(){
      // The fixture has no app header or workspace tabs. Reserve their 100px.
      const first=await q('#prod-body tr').first().boundingBox();
      assert(first && first.y+first.height<=page.viewportSize().height-100,'First production row must fit below the editor');
      // This fixture omits the sidebar, so 1124px gives the same space as the 1280px ERP.
      for(const width of [1440,1124,900,390]){
        await page.setViewportSize({width,height:844});
        const card=q('#p-production .card').first();
        assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth),'Keep scrolling inside the sheet at '+width);
        assert(await card.getByRole('button',{name:'투입 품목 1 삭제'}).isVisible());
        const filters=q('#p-production .production-list-filters');
        const boxes=await filters.locator('input,button').evaluateAll(controls=>controls.map(el=>el.getBoundingClientRect().toJSON()));
        assert.equal(boxes.length,13);
        assert(boxes.every((box,i)=>box.width>0 && box.top===boxes[0].top && (!i || box.left>=boxes[i-1].right)),
          'Date, keyword and output controls must share one row at '+width);
        if(width>=1124)assert(await filters.evaluate(el=>el.scrollWidth<=el.clientWidth),'Desktop filters must all fit');
        else assert(await filters.evaluate(el=>el.scrollWidth>el.clientWidth && getComputedStyle(el).overflowX==='auto'),
          'Narrow screens must allow scrolling to CSV export');
      }
      await page.setViewportSize({width:1366,height:768});
    }
    const qty=q('#prod-in-qty-1');
    await checkProductionLayout();
    await qty.fill('8');
    assert.equal(await q('.sheet-prod-totals').count(),0);
    await toggle('production','excel');
    await checkProductionLayout();
    assert.equal(await qty.inputValue(),'8');
    await page.evaluate(()=>addProdInputRow());
    await paste(q('#prod-in-box-count-1'),'0\t8\t7,000\r\n\t12\t6100');
    assert.equal(await q('#prod-in-box-count-1').inputValue(),'0');
    assert.equal(await q('#prod-in-box-count-2').inputValue(),'');
    assert.equal(await q('#prod-in-price-1').inputValue(),'7000');
    assert.equal(await q('#prod-in-qty-2').inputValue(),'12');
    await qty.press('Enter');
    assert.equal(await active(),'prod-in-qty-2');
    await q('#prod-in-sel-1').press('Enter');
    assert.equal(await page.evaluate(()=>picker),1);
    await q('#prod-out-qty-1').fill('19');
    assert.match(await q('.sheet-prod-totals').innerText(),/로스 1\.00 kg \(5\.0%\)/);
    await paste(qty,'9\n0');
    assert.equal(await qty.inputValue(),'8','invalid ranges do not partly overwrite');
    await toggle('production','legacy');
    assert.equal(await q('.sheet-prod-totals').count(),0);
    assert.equal(await q('#prod-in-qty-2').inputValue(),'12');
    await toggle('production','excel');
    const history=q('#prod-body tr').nth(1).locator('.prod-list-quantity').last();
    await page.evaluate(()=>qa.consent=false);
    await history.dblclick();
    assert.equal(await qty.inputValue(),'8','canceling edit leaves drafts in place');
    await page.evaluate(()=>qa.consent=true);
    await history.dblclick();
    assert.equal(await active(),'prod-out-qty-2');
    assert.equal(await q('#p-production .card-title').first().innerText(),'생산일보 수정');
    await paste(q('#prod-in-lot-1'),'other\t4\t5');
    assert.equal(await q('#prod-in-lot-1').inputValue(),'012301');
    assert.equal(await q('#prod-in-stock-row-id-1').inputValue(),'input-1');
    await paste(q('#prod-out-price-1'),'3000\t새 비고');
    assert.equal(await q('#prod-out-price-1').inputValue(),'7000');
    assert.equal(await q('#prod-out-note-1').inputValue(),'납품용');
    await qty.press('Control+s');
    await page.evaluate(()=>{
      document.querySelector('#p-production').classList.remove('active');
      document.querySelector('#p-workorders').classList.add('active');
    });
    await toggle('workorders','excel');
    const first=q('.wo-input-box-count').first();
    await paste(first,'2\t25.25\n1\t10.75');
    assert.match(await q('#wo-input-total').innerText(),/36\.00 KG.*3 박스/);
    await page.evaluate(()=>document.querySelector('#wo-pda-sources').disabled=true);
    await first.evaluate(el=>{
      const dt=new DataTransfer();dt.setData('text/plain','7\t9');
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
    });
    assert.equal(await first.inputValue(),'2');
    await page.evaluate(()=>document.querySelector('#wo-pda-sources').disabled=false);
    await first.press('Control+s');
    assert.deepEqual(await page.evaluate(()=>qa.checks),['production','workorders']);
    await toggle('workorders','legacy');
    assert.equal(await first.inputValue(),'2');
    assert.deepEqual(await page.evaluate(()=>workOrderSourceRows().map(r=>r._sourceStock.stockRowId)),['original-0','original-1']);
    assert.deepEqual(errors,[]);
    console.log('PASS: production, confirmed history editing, work orders, stock identities, memo links, PDA locks and latest-stock save guards');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
