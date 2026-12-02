const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

const root=path.resolve(__dirname,'..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const quotation=fs.readFileSync(path.join(root,'quotation.js'),'utf8');

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1400,height:1000},timezoneId:'Asia/Seoul'});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('http://erp.test/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ko"><head><meta charset="utf-8"></head><body><main></main></body></html>'}));
    await page.goto('http://erp.test/');
    await page.evaluate(markup=>{
      const template=document.createElement('template');
      template.innerHTML=markup;
      const panel=template.content.querySelector('#p-quotation');
      panel.classList.add('active');
      document.querySelector('main').append(panel);
      localStorage.setItem('dbmt_quotations',JSON.stringify([{
        id:'legacy',customer:'기존 거래처',rows:[{id:'legacy-row',product:'기존 품목',price1:'100',price2:'777'}]
      },{
        id:'legacy-multiply',customer:'기존 배율 거래처',priceMultiplier:'1.5',
        rows:[{id:'legacy-multiply-row',product:'기존 배율 품목',price1:'100',price2:'150'}]
      }]));
      window.localDateString=()=> '2026-09-28';
      window.traderInfoMap={};
      window.htmlEscape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
      window.toast=message=>(window.qaToasts??=[]).push(message);
      window.confirm=()=>true;
      window.safeLocalStorageSet=(key,value)=>localStorage.setItem(key,value);
      window.recordDataChange=()=>{};
      window.resetDataChangeAppDataBaseline=()=>{};
      window.gsSaveAppDataKeys=()=>{};
      window.DBMTCompanyMaster={getSource:()=> 'server',getPrimaryProfile:()=>({legalName:'테스트 업체',representativeName:'담당자',registrationNo:'123',address:'주소',phoneFax:'전화'})};
      window.APP_DATA_REGISTRY={};
      window.APP_DATA_LABELS={};
      window.DATA_CHANGE_MENU_BY_APP_KEY={};
      window.DATA_CHANGE_MENU_ORDER=[];
    },html);
    await page.addStyleTag({content:fs.readFileSync(path.join(root,'styles/main.css'),'utf8')});
    await page.addScriptTag({content:quotation});
    await page.evaluate(()=>initQuotationPage());
    for(const width of [1400,360]){
      await page.setViewportSize({width,height:1000});
      const fit=await page.evaluate(()=>{
        const group=document.querySelector('.quote-price-formula').getBoundingClientRect();
        const select=document.getElementById('qt-price-operator').getBoundingClientRect();
        const input=document.getElementById('qt-price-multiplier').getBoundingClientRect();
        return {inputWidth:input.width,selectLeft:select.left,inputRight:input.right,groupLeft:group.left,groupRight:group.right};
      });
      assert(fit.inputWidth>=100 && fit.selectLeft>=fit.groupLeft-1 && fit.inputRight<=fit.groupRight+1,`Formula controls fit at ${width}px`);
    }
    await page.setViewportSize({width:1400,height:1000});

    const rows=page.locator('#qt-row-body tr[data-quote-row]');
    const field=(index,column)=>rows.nth(index).locator(`td:nth-child(${column}) input`);
    const centerPrices=page.locator('.quote-welstory-prices');
    const priceKeys=['base','yongin_osan_pyeongtaek','gimhae','gwangju','waegwan'];
    const readCenterPrices=async(index=0)=>Promise.all(priceKeys.map(async key=>
      (await centerPrices.nth(index).locator(`[data-quote-center-price="${key}"]`).innerText()).trim()));
    const previewToggle=page.locator('#qt-preview-toggle');
    const previewCanvas=page.locator('#qt-preview-canvas');
    const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('dbmt_quotations')));
    assert.equal(await page.locator('[data-quote-move]:disabled').count(),2,'A single row cannot move above or below itself');
    assert.equal(await previewToggle.getAttribute('aria-expanded'),'true');
    assert.equal(await previewCanvas.isVisible(),true);
    await previewToggle.press('Enter');
    assert.equal(await previewToggle.getAttribute('aria-expanded'),'false');
    assert.equal(await previewToggle.textContent(),'펼치기');
    assert.equal(await previewCanvas.isHidden(),true);
    await previewToggle.press('Space');
    assert.equal(await previewToggle.getAttribute('aria-expanded'),'true');
    assert.equal(await previewCanvas.isVisible(),true);
    assert.equal(await centerPrices.count(),0,'Standard quotations have no center-price strip');

    await page.evaluate(()=>loadQuotation('legacy'));
    assert.equal(await page.locator('#qt-price-operator').inputValue(),'*','Older quotations use multiplication');
    assert.equal(await page.locator('#qt-price-multiplier').inputValue(),'');
    assert.equal(await field(0,7).inputValue(),'777');
    assert.equal(await field(0,7).isEditable(),true,'Older quotations retain manual prices');
    await page.evaluate(()=>loadQuotation('legacy-multiply'));
    assert.equal(await page.locator('#qt-price-operator').inputValue(),'*','Existing multipliers remain multiplication');
    assert.equal(await field(0,7).inputValue(),'150');

    await page.evaluate(()=>newQuotation());
    await page.locator('#qt-customer').fill('첫 거래처');
    await field(0,2).fill('품목 A');
    await field(0,6).fill('101');
    await page.evaluate(()=>addQuotationRow());
    await field(1,2).fill('품목 B');
    await field(1,6).fill('200');
    await page.locator('#qt-price-multiplier').fill('1.5');
    assert.deepEqual([await field(0,7).inputValue(),await field(1,7).inputValue()],['152','300'],'Multiplier applies to every row and rounds to won');
    assert.equal(await field(0,7).isEditable(),false,'Calculated price cannot be overridden per row');
    await field(0,6).fill('125');
    assert.equal(await field(0,7).inputValue(),'188','Changing price 1 recalculates price 2');
    await page.locator('#qt-price-multiplier').fill('2');
    assert.deepEqual([await field(0,7).inputValue(),await field(1,7).inputValue()],['250','400']);
    await page.evaluate(()=>saveQuotation());
    let saved=await stored();
    assert.equal(saved[0].priceMultiplier,'2');
    assert.deepEqual(saved[0].rows.map(row=>row.price2),[250,400]);
    const firstId=saved[0].id;

    await page.evaluate(id=>duplicateQuotation(id),firstId);
    await page.locator('#qt-customer').fill('두 번째 거래처');
    await page.locator('#qt-price-operator').selectOption('/');
    await page.locator('#qt-price-multiplier').fill('1.25');
    assert.deepEqual([await field(0,7).inputValue(),await field(1,7).inputValue()],['100','160']);
    await page.locator('#qt-price-operator').selectOption('*');
    assert.deepEqual([await field(0,7).inputValue(),await field(1,7).inputValue()],['156','250'],'Switching operator recalculates every row');
    await page.locator('#qt-price-operator').selectOption('/');
    await page.evaluate(()=>saveQuotation());
    saved=await stored();
    assert.equal(saved[0].priceMultiplier,'1.25');
    assert.equal(saved[0].priceOperator,'/');
    assert.deepEqual(saved[0].rows.map(row=>row.price2),[100,160]);
    const secondId=saved[0].id;
    assert.equal(saved.find(record=>record.id===firstId).priceMultiplier,'2','Each quotation stores its own multiplier');
    assert.equal(saved.find(record=>record.id===firstId).priceOperator,'*','Other quotations retain their operator');

    await page.evaluate(id=>loadQuotation(id),firstId);
    assert.equal(await page.locator('#qt-price-operator').inputValue(),'*');
    assert.equal(await page.locator('#qt-price-multiplier').inputValue(),'2');
    assert.equal(await field(0,7).inputValue(),'250');
    await page.locator('#qt-price-multiplier').fill('');
    assert.equal(await field(0,7).isEditable(),true);
    await field(0,7).fill('999');
    await page.evaluate(()=>saveQuotation());
    saved=await stored();
    assert.equal(saved.find(record=>record.id===firstId).rows[0].price2,'999','Clearing multiplier restores manual entry');
    assert.equal(saved[0].priceMultiplier,'1.25','Other quotations remain unchanged');

    await page.evaluate(()=>newQuotation());
    await page.locator('#qt-customer').fill('세 번째 거래처');
    await field(0,2).fill('품목 C');
    await field(0,10).fill('1000');
    await page.locator('#qt-price-multiplier').fill('1.2');
    assert.equal(await field(0,7).inputValue(),'1200','Displayed suggested price 1 is used when price 1 is blank');
    await page.locator('#qt-price-operator').selectOption('/');
    assert.equal(await field(0,7).inputValue(),'833','Division uses the suggested price when price 1 is blank');
    await page.locator('#qt-price-operator').selectOption('*');
    await page.evaluate(()=>applyQuotationSuggested(document.querySelector('#qt-row-body tr[data-quote-row]').dataset.quoteRow));
    assert.equal(await field(0,6).inputValue(),'1000');
    assert.equal(await field(0,7).inputValue(),'1200');
    await page.locator('#qt-price-operator').selectOption('/');
    await page.locator('#qt-price-multiplier').fill('0');
    await page.evaluate(()=>saveQuotation());
    assert.equal((await stored()).length,4,'Division by zero is not saved');
    await page.locator('#qt-price-operator').selectOption('*');
    await page.locator('#qt-price-multiplier').fill('-1');
    await page.evaluate(()=>saveQuotation());
    assert.equal((await stored()).length,4,'Invalid multiplier is not saved');
    assert.match((await page.evaluate(()=>window.qaToasts)).at(-1),/계산값은 0보다 큰 숫자/);

    await page.evaluate(id=>loadQuotation(id),secondId);
    assert.equal(await page.locator('#qt-price-operator').inputValue(),'/');
    assert.deepEqual([await field(0,7).inputValue(),await field(1,7).inputValue()],['100','160'],'Saved division formula survives reload');
    await page.evaluate(id=>duplicateQuotation(id),secondId);
    assert.equal(await page.locator('#qt-price-operator').inputValue(),'/','Copy preserves the division formula');

    await page.evaluate(()=>loadQuotation('legacy'));
    assert.equal(await field(0,7).inputValue(),'777','Legacy price is still available after other quotations change');
    await page.evaluate(()=>{
      window.qaCanvasText=[];
      const original=CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText=function(text,...args){window.qaCanvasText.push(String(text));return original.call(this,text,...args);};
    });
    await page.locator('#qt-form-type').selectOption('samsung_welstory');
    assert.equal(await page.locator('#qt-customer').inputValue(),'기존 거래처','Choosing a form preserves the existing customer');
    assert.equal(await page.locator('#qt-editor-price-head-1').textContent(),'수수료 전 단가');
    assert(await page.locator('#qt-editor-price-head-2').isHidden());
    assert(await page.locator('#qt-price-multiplier').isHidden());
    assert(await field(0,7).isHidden());
    await field(0,6).fill('10000');
    assert.equal(await centerPrices.first().isVisible(),true);
    assert.deepEqual(await readCenterPrices(),['10,000 원','10,526 원','11,186 원','11,001 원','11,062 원']);
    await field(0,6).fill('');
    await field(0,10).fill('9500');
    assert.deepEqual(await readCenterPrices(),['9,500 원','10,000 원','10,626 원','10,451 원','10,509 원'],'Blank base uses the suggested price');
    await field(0,10).fill('');
    assert.deepEqual(await readCenterPrices(),['-','-','-','-','-'],'Blank cost inputs leave center amounts empty');
    await field(0,6).pressSequentially('10000');
    assert.equal(await field(0,6).inputValue(),'10000','Live center-price updates preserve the input being typed');
    assert.equal((await readCenterPrices())[1],'10,526 원');
    await page.evaluate(()=>{window.qaCanvasText=[];setQuotationPreviewType('external');});
    await page.waitForFunction(()=>window.qaCanvasText.includes('10,526'));
    let painted=await page.evaluate(()=>window.qaCanvasText);
    for(const value of ['10,526','11,186','11,001','11,062','용인·오산·평택센터','김해센터','광주센터','왜관센터'])assert(painted.includes(value),value);
    assert(!painted.includes('10,000'),'The commission-free base price is absent from the external document');
    assert(!painted.some(value=>value.includes('수수료 전')),'The base-price heading is absent from the external document');
    assert(!painted.includes('777'),'The legacy second price is not exposed in the Welstory form');
    await page.evaluate(()=>saveQuotation());
    saved=await stored();
    const welstoryId=saved.find(record=>record.id==='legacy').id;
    let welstory=saved.find(record=>record.id===welstoryId);
    assert.equal(welstory.formType,'samsung_welstory');
    assert.deepEqual(welstory.centerFees.map(center=>center.rate),[5,10.6,9.1,9.6]);
    assert.equal(welstory.rows[0].price1,'10000');
    assert.equal(welstory.rows[0].price2,'777','The second price is retained for switching back to the standard form');
    await page.evaluate(records=>APP_DATA_REGISTRY.quotationList.set(JSON.parse(JSON.stringify(records))),saved);
    await page.evaluate(id=>loadQuotation(id),welstoryId);
    assert.equal(await page.locator('#qt-form-type').inputValue(),'samsung_welstory','The form survives a server-style JSON reload');
    assert.deepEqual(await readCenterPrices(),['10,000 원','10,526 원','11,186 원','11,001 원','11,062 원']);
    await page.evaluate(({records,id})=>{
      const quote=records.find(record=>record.id===id);
      quote.centerFees.find(center=>center.key==='gimhae').rate=20;
      APP_DATA_REGISTRY.quotationList.set(records);
      loadQuotation(id);
    },{records:saved,id:welstoryId});
    assert.equal((await readCenterPrices())[2],'12,500 원','The editor honors a saved quotation’s center fee');
    await page.evaluate(({records,id})=>{APP_DATA_REGISTRY.quotationList.set(records);loadQuotation(id);},{records:saved,id:welstoryId});
    await page.evaluate(()=>{window.qaCanvasText=[];setQuotationPreviewType('internal');});
    painted=await page.evaluate(()=>window.qaCanvasText);
    assert(painted.some(value=>value.includes('수수료 전 10,000')),'Internal costing still shows the base price');
    await page.evaluate(id=>duplicateQuotation(id),welstoryId);
    assert.equal(await page.locator('#qt-form-type').inputValue(),'samsung_welstory','Copy retains the selected form');
    await previewToggle.click();
    assert.equal(await previewCanvas.isHidden(),true);
    await field(0,6).fill('20000');
    assert.deepEqual(await readCenterPrices(),['20,000 원','21,053 원','22,371 원','22,002 원','22,124 원']);
    const [collapsedExport]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'외부용 PNG',exact:true}).click()]);
    assert.match(collapsedExport.suggestedFilename(),/_견적서_외부용\.png$/,'PNG can be exported while the preview is collapsed');
    assert.equal(await previewCanvas.isHidden(),true);
    await page.evaluate(()=>{window.qaCanvasText=[];setQuotationPreviewType('external');});
    assert.deepEqual(await page.evaluate(()=>window.qaCanvasText),[],'Changing preview type while collapsed skips canvas painting');
    await previewToggle.click();
    assert.equal(await previewCanvas.isVisible(),true);
    assert.equal(await field(0,6).inputValue(),'20000','Toggling the preview preserves draft edits');
    await page.waitForFunction(()=>window.qaCanvasText.includes('21,053'));
    assert.equal((await stored()).find(record=>record.id===welstoryId).rows[0].price1,'10000','Copy edits do not alter the saved quotation');
    await page.locator('#qt-form-type').selectOption('standard');
    assert.equal(await field(0,7).inputValue(),'777');
    assert(await field(0,7).isVisible());
    assert.equal(await centerPrices.count(),0);
    await page.evaluate(()=>newQuotation());
    await page.locator('#qt-form-type').selectOption('samsung_welstory');
    assert.equal(await page.locator('#qt-customer').inputValue(),'삼성웰스토리','A new Welstory quotation fills the empty customer');
    for(let i=0;i<8;i++){
      if(i)await page.evaluate(()=>addQuotationRow());
      await field(i,2).fill(['목전지(작업)','냉장돈등심','삼겹살(작업)','우민찌(지방15%)','부채살(작업)','후지','한우차돌박이','삼겹양지'][i]);
      await field(i,3).fill('1등급');
      await field(i,4).fill('미국산');
      await field(i,6).fill(String(10000+i*1000));
      await rows.nth(i).locator('td:nth-child(8) input').fill('센터별 동일 스펙');
      await page.locator('.quote-spec-input').nth(i).fill('3mm 슬라이스 · 5KG 실링포장');
    }
    await page.evaluate(()=>{window.qaCanvasText=[];setQuotationPreviewType('external');});
    await page.waitForFunction(()=>window.qaCanvasText.includes('17,895'));
    for(const width of [1400,360]){
      await page.setViewportSize({width,height:1000});
      const bounds=await page.locator('#qt-form-type').boundingBox();
      assert(bounds.x>=0 && bounds.x+bounds.width<=width+1,`Form selection fits ${width}px`);
    }
    await page.setViewportSize({width:1400,height:1100});
    const artifacts=path.join(root,'output/playwright/quotation-welstory');
    fs.mkdirSync(artifacts,{recursive:true});
    await page.screenshot({path:path.join(artifacts,'editor.png'),fullPage:true});
    await page.locator('#qt-preview-canvas').screenshot({path:path.join(artifacts,'external-preview.png')});
    const [download]=await Promise.all([page.waitForEvent('download'),page.evaluate(()=>downloadQuotationImage('external'))]);
    await download.saveAs(path.join(artifacts,'external-quotation.png'));
    await page.evaluate(()=>{window.qaCanvasText=[];setQuotationPreviewType('internal');});
    await page.locator('#qt-preview-canvas').screenshot({path:path.join(artifacts,'internal-preview.png')});

    // Reordering must keep every price, spec and costing input with its stable row ID.
    await page.setViewportSize({width:1400,height:1700});
    const order=()=>rows.evaluateAll(nodes=>nodes.map(row=>row.dataset.quoteRow));
    const values=()=>rows.evaluateAll(nodes=>Object.fromEntries(nodes.map(row=>[row.dataset.quoteRow,{
      main:Array.from(row.querySelectorAll('input,select'),input=>input.value),
      spec:row.nextElementSibling.querySelector('input').value,
      costing:row.nextElementSibling.querySelector('.quote-calc-summary').textContent
    }])));
    const originalOrder=await order(),originalValues=await values();
    const rowById=id=>page.locator(`tr[data-quote-row="${id}"]`);
    await page.locator('.quote-editor-wrap').evaluate(node=>{node.scrollLeft=360;});
    await rowById(originalOrder[0]).locator('[data-quote-move="1"]').click();
    assert.deepEqual(await order(),[originalOrder[1],originalOrder[0],...originalOrder.slice(2)]);
    assert.equal(await page.locator('.quote-editor-wrap').evaluate(node=>node.scrollLeft),360,'Arrow controls preserve horizontal scroll');
    await rowById(originalOrder[0]).locator('[data-quote-move="-1"]').press('Enter');
    assert.deepEqual(await order(),originalOrder,'Keyboard movement follows the same row after re-render');
    assert.equal(await rowById(originalOrder[0]).locator('[data-quote-move="-1"]').isDisabled(),true);
    assert.equal(await rowById(originalOrder[7]).locator('[data-quote-move="1"]').isDisabled(),true);
    await page.locator('.quote-editor-wrap').evaluate(node=>{node.scrollLeft=0;});
    await rowById(originalOrder[0]).locator('[data-quote-drag]').dragTo(rowById(originalOrder[7]).locator('[data-quote-drag]'));
    let expectedOrder=[...originalOrder.slice(1,7),originalOrder[0],originalOrder[7]];
    assert.deepEqual(await order(),expectedOrder,'Dragging moves a whole item to before the target group');
    const detail=page.locator(`tr[data-quote-detail="${originalOrder[7]}"] td`).first();
    const detailBounds=await detail.boundingBox();
    await rowById(originalOrder[1]).locator('[data-quote-drag]').dragTo(detail,{targetPosition:{x:35,y:detailBounds.height-2}});
    expectedOrder=[...originalOrder.slice(2,7),originalOrder[0],originalOrder[7],originalOrder[1]];
    assert.deepEqual(await order(),expectedOrder,'Dropping below a spec line inserts after the whole target group');
    assert.deepEqual(await values(),originalValues,'All item values and internal calculations move together');
    assert.equal(await page.locator('.quote-dragging,.quote-drop-before,.quote-drop-after').count(),0,'Drop styling is cleared');
    assert.equal(await field(0,2).evaluate(input=>input.draggable),false,'Typing fields are not drag handles');
    await page.evaluate(()=>saveQuotation());
    const reordered=(await stored())[0],reorderedId=reordered.id;
    assert.deepEqual(reordered.rows.map(row=>row.id),expectedOrder,'Save retains the chosen order');
    await page.evaluate(records=>APP_DATA_REGISTRY.quotationList.set(JSON.parse(JSON.stringify(records))),await stored());
    await page.evaluate(id=>loadQuotation(id),reorderedId);
    assert.deepEqual(await order(),expectedOrder,'Order survives a server-style reload');
    assert.deepEqual(await values(),originalValues);
    await page.evaluate(id=>duplicateQuotation(id),reorderedId);
    assert.deepEqual(await rows.locator('td:nth-child(2) input').evaluateAll(inputs=>inputs.map(input=>input.value)),reordered.rows.map(row=>row.product),'Copy retains product order with fresh row IDs');
    await page.evaluate(id=>loadQuotation(id),reorderedId);
    const names=reordered.rows.map(row=>row.product);
    for(const form of ['samsung_welstory','standard']){
      await page.locator('#qt-form-type').selectOption(form);
      for(const preview of ['external','internal']){
        await page.evaluate(type=>{window.qaCanvasText=[];setQuotationPreviewType(type);},preview);
        await page.waitForFunction(expected=>window.qaCanvasText.includes(expected),names.at(-1));
        const paintedOrder=await page.evaluate(expected=>qaCanvasText.filter(value=>expected.includes(value)),names);
        assert.deepEqual(paintedOrder.slice(0,8),names,form+' '+preview+' renders the chosen order');
      }
    }
    await page.locator('#qt-price-multiplier').fill('1.05');
    await field(0,6).fill('20000');
    assert.equal(await field(0,7).inputValue(),'21000','Automatic prices still update the correct moved row');
    await page.screenshot({path:path.join(artifacts,'reordered-editor.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('PASS: keyboard preview collapse/reopen and PNG export while closed, live Welstory center prices and saved fees, row reorder, save/reload/copy and standard/Welstory output regressions.');
    console.log('Artifacts: '+artifacts);
  }finally{
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
