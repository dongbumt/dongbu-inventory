/* Isolated DOM + mocked RPC. No production network or printer access. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),os=require('node:os');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const source=name=>{const m=html.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`));assert(m,name);return m[0];};
const block=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
for(const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))new vm.Script(m[1]);
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1500,height:1000}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<main></main>'}));
    await page.goto('http://fixture.invalid/');
    await page.evaluate(html=>{
      const t=document.createElement('template');t.innerHTML=html;
      for(const id of ['p-labelproducts','txn-product-picker-modal','txn-stock-picker-modal'])document.body.append(t.content.querySelector('#'+id));
      document.getElementById('p-labelproducts').classList.add('active');
      const area=document.createElement('div');area.innerHTML='<input id="prod-out-product-1"><input id="prod-out-product-id-1"><input id="prod-out-packunit-1"><div id="prod-out-product-results-1"></div><input id="t-product-managed"><input id="t-label-product-id"><input id="t-packunit"><select id="t-origin-managed"></select><select id="t-storage-managed"></select>';
      document.body.append(area);
    },html);
    await page.addStyleTag({content:fs.readFileSync(path.join(root,'styles/main.css'),'utf8')});
    await page.addScriptTag({content:fs.readFileSync(path.join(root,'label-product-selection.js'),'utf8')});
    await page.addScriptTag({content:`
      let labelProducts=[{id:'inactive',name:'중단 원료',isActive:false,kind:'원료육',meattype:'가금류',origin:'국내산',storage:'냉동',shelfdays:365},
        {id:'legacy',name:'기존 원료',kind:'원료육',meattype:'가금류',origin:'국내산',storage:'냉동',shelfdays:365},
        {id:'active',name:'사용 제품',isActive:true,kind:'제품',meattype:'가금류',origin:'국내산',storage:'냉동',packunit:'5KG',shelfdays:365}];
      let stocks=labelProducts.map((p,i)=>({key:p.id,labelProductId:p.id,product:p.name,stock:30+i,origin:p.origin,packunit:p.packunit||''}));
      let transactions=[{id:'old',product:'중단 원료',labelProductId:'inactive',weight:10}],userProdEntries=[{id:'old-prod',outputs:[{productId:'inactive',product:'중단 원료',qty:5}]}];
      const historical=JSON.stringify({transactions,userProdEntries,stocks});
      let labelProductSortKey='name',labelProductSortDir='asc',dataChangeLogs=[];
      window.requests=[];window.alerts=[];window.failSave=false;
      const toast=()=>{},alert=s=>alerts.push(s),STOCK_LOCATION_DEFAULT='가공장';
      const priceKey=v=>String(v??'').trim().toLowerCase(),samePriceText=(a,b)=>priceKey(a)===priceKey(b),sameOriginText=samePriceText;
      const normalizeOriginName=v=>v||'',normalizeLabelProductTaxType=v=>v||'면세',nationalPartNameForCode=code=>({P01:'설도',BF005:'우둔'})[code]||'';
      const usesNationalPartCode=()=>false,isNationalPartCodeForProduct=()=>true,getDefaultShelfDays=()=>365;
      const autoFillLabelProductShelfDays=()=>{},autoFillLabelProductShelfDaysIfBlank=()=>{},refreshLabelProductNationalPartSelect=()=>{},refreshLabelProductSelect=()=>{};
      const invalidateStockMap=()=>{},safeLocalStorageSet=()=>{},saveDataChangeLogsLocal=()=>{},resetDataChangeAppDataBaseline=()=>{},makeAppId=()=> 'new';
      const personalServerWriteToken=()=> 'qa',assertPersonalServerResult=r=>{if(!r.ok)throw Error('denied');};
      const DBMTAuth={getSessionToken:()=> 'qa'};
      const bulkOutboundStockOptions=()=>stocks,getTxnStockSearchOptions=()=>stocks;
      const getStockMap=()=>Object.fromEntries(stocks.map(s=>[s.key,s]));
      const sbRpc=async(name,args)=>{
        requests.push({name,args});
        if(failSave)throw Error('QA failure');
        const index=labelProducts.findIndex(p=>p.id===args.p_record.id);
        const product={...labelProducts[index],...args.p_record,productCode:args.p_record.productCode||'Q100099'};
        const products=[...labelProducts];
        if(index<0)products.push(product);else products[index]=product;
        return {ok:true,products,product};
      };
      ${['htmlEscape','labelProductSearchText','labelProductSortValue','labelProductSortMark','labelProductSortHeader','renderLabelProducts','sameLabelProduct','applyLabelProductServerResult','saveLabelProduct','editLabelProduct','copyLabelProduct','fillLabelProductForm','resetLabelProductForm','refreshTxnManagedProductControls','getManagedProductNames','getStockOptions','labelProductPackUnitText','findLabelProductForProduction','renderProdOutProductSuggestions','selectProdOutProduct','onBulkProductSearch','bulkProductWrap','bulkInboundProductInputValue','updateBulkInboundProductMeta'].map(source).join('\n')}
      ${source('revealTxnPickerRow')}
      ${block('let txnProductPickerKind =','function handleManagedProductInputKeydown(')}
      ${source('isStockProductSelectable')}
      let txnStockPickerTargetInput=null;
      ${['excludeSelectedProductionInputStock','excludeSelectedBulkOutboundStock','excludeSelectedWorkOrderStock','getTxnStockPickerOptions'].map(source).join('\n')}
      renderLabelProducts._migrated=true;refreshTxnManagedProductControls._migrated=true;
      renderLabelProducts();
    `});
    assert.deepEqual(errors,[]);
    const registration = page.locator('#lp-form-card');
    const registrationToggle = registration.locator('summary');
    assert.equal(await registration.evaluate(card=>card.open),false,'Registration starts collapsed');
    assert(await page.locator('#lp-list-wrap').isVisible());
    await registrationToggle.press('Enter');
    assert(await page.locator('#lp-name').isVisible());
    await page.locator('#lp-name').fill('등록 중인 제품');
    await registrationToggle.click();
    assert.equal(await registration.evaluate(card=>card.open),false);
    await registrationToggle.click();
    assert.equal(await page.locator('#lp-name').inputValue(),'등록 중인 제품');
    await page.evaluate(()=>resetLabelProductForm());
    await registrationToggle.click();
    assert.equal(await page.locator('#lp-is-active').inputValue(),'true');
    assert.equal(await page.locator('#lp-list-wrap tbody tr').count(),3);
    const shot=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'dbmt-product-status-')),'product-status.png');
    await page.locator('#p-labelproducts').screenshot({path:shot});console.log('Screenshot: '+shot);
    await page.selectOption('#lp-status-filter','false');
    assert.equal(await page.locator('#lp-list-wrap tbody tr').count(),1);
    assert.match(await page.locator('#lp-list-wrap').textContent(),/중단 원료/);
    await page.selectOption('#lp-status-filter','');
    await page.locator('#lp-list-wrap tbody tr').filter({hasText:'기존 원료'}).getByRole('button',{name:'수정',exact:true}).click();
    assert.equal(await registration.evaluate(card=>card.open),true,'Editing a listed product expands the form');
    assert.match(await registrationToggle.innerText(),/품목 수정/);
    assert.equal(await page.locator('#lp-is-active').inputValue(),'true','Legacy defaults active');
    assert.equal(await page.locator('#lp-ingredient-details').inputValue(),'','Legacy product has no additional ingredients');
    assert.equal(await page.locator('#lp-use-spec').inputValue(),'','Legacy product has no outer-label specification');
    await page.locator('#lp-use-spec').fill('국거리용\n'+'가'.repeat(41));
    await page.evaluate(()=>saveLabelProduct());
    assert.equal(await page.evaluate(()=>requests.length),0);
    assert.match(await page.evaluate(()=>alerts.at(-1)),/2번째 줄.*40자/);
    const useSpec='🥩'.repeat(40);
    const secondSpec='제육볶음용 · 3 mm 슬라이스';
    await page.locator('#lp-use-spec').fill(' '+useSpec+' \n\n'+secondSpec+'\n '+secondSpec+' ');
    await page.locator('#lp-ingredient-details').fill('전각(미국산) 85%, 우지방(국내산) 15%');
    await page.selectOption('#lp-is-active','false');
    await page.evaluate(()=>saveLabelProduct());
    assert.equal(await page.evaluate(()=>labelProducts[1].isActive),false);
    assert.equal(await page.evaluate(()=>requests[0].args.p_record.isActive),false);
    assert.equal(await page.evaluate(()=>requests[0].args.p_record.ingredientDetails),'전각(미국산) 85%, 우지방(국내산) 15%');
    assert.equal(await page.evaluate(()=>requests[0].args.p_record.useSpec),useSpec);
    assert.deepEqual(await page.evaluate(()=>requests[0].args.p_record.useSpecs),[useSpec,secondSpec]);
    assert.equal(await page.locator('#lp-use-spec').inputValue(),'');
    assert.equal(await page.locator('#lp-ingredient-details').inputValue(),'','Reset clears the new field');
    await page.evaluate(()=>editLabelProduct(1));
    assert.equal(await page.locator('#lp-is-active').inputValue(),'false','Survives server refresh/reopen');
    assert.equal(await page.locator('#lp-use-spec').inputValue(),useSpec+'\n'+secondSpec);
    await page.locator('#lp-use-spec').fill('');
    assert.equal(await page.locator('#lp-ingredient-details').inputValue(),'전각(미국산) 85%, 우지방(국내산) 15%');
    await page.selectOption('#lp-is-active','true');await page.evaluate(()=>{failSave=true;});
    await page.evaluate(()=>saveLabelProduct());
    assert.equal(await page.evaluate(()=>labelProducts[1].isActive),false,'Failed save never changes local master');
    await page.evaluate(()=>{failSave=false;});await page.evaluate(()=>saveLabelProduct());
    assert.equal(await page.evaluate(()=>labelProducts[1].isActive),true);
    assert.equal(await page.evaluate(()=>labelProducts[1].useSpec),'','Can clear a registered specification');
    assert.deepEqual(await page.evaluate(()=>labelProducts[1].useSpecs),[]);
    assert.equal(await page.evaluate(()=>JSON.stringify({transactions,userProdEntries,stocks})===historical),true);
    const choices=await page.evaluate(()=>{
      document.getElementById('txn-product-picker-modal').classList.remove('hidden');
      txnProductPickerKind='원료육';renderTxnProductPicker();
      renderProdOutProductSuggestions(1);
      return {master:txnProductPickerRows.map(p=>p.id),stocks:getTxnStockPickerOptions().map(p=>p.key),raw:getStockOptions().map(p=>p.key),names:getManagedProductNames()};
    });
    assert.deepEqual(choices.master,['legacy']);assert.deepEqual(choices.stocks,['legacy','active']);assert.deepEqual(choices.raw,['legacy','active']);
    assert(!choices.names.includes('중단 원료'));
    assert.doesNotMatch(await page.locator('#prod-out-product-results-1').textContent(),/중단 원료/);
    await page.evaluate(()=>selectProdOutProduct(1,2));
    assert.equal(await page.locator('#prod-out-product-id-1').inputValue(),'active','Filtering preserves original array index');
    assert.equal(await page.evaluate(()=>findLabelProductForProduction('중단 원료','','inactive').id),'inactive','Historical lookup keeps inactive master');
    await page.evaluate(()=>refreshTxnManagedProductControls('중단 원료','국내산','냉동','inactive'));
    assert.equal(await page.locator('#t-product-managed').inputValue(),'중단 원료');
    assert.equal(await page.locator('#t-origin-managed').inputValue(),'국내산');
    await page.evaluate(()=>{
      const wrap=document.createElement('div');wrap.className='bulk-in-product-wrap';
      wrap.innerHTML='<input id="qa-bulk"><input class="bulk-in-product-id"><div class="bulk-in-product-results"></div>';
      document.body.append(wrap);onBulkProductSearch(document.getElementById('qa-bulk'),false);
    });
    assert.doesNotMatch(await page.locator('.bulk-in-product-results').textContent(),/중단 원료/);
    assert.match(await page.locator('.bulk-in-product-results').textContent(),/기존 원료/);
    assert.deepEqual(await page.evaluate(()=>{
      labelProducts.push({id:'variant-off',name:'동명',origin:'국내산',brand:'A',isActive:false},{id:'variant-on',name:'동명',origin:'국내산',brand:'B'});
      return [isStockProductSelectable({product:'동명'}),isStockProductSelectable({product:'동명',brand:'A'}),isStockProductSelectable({product:'동명',brand:'B'}),isStockProductSelectable({product:'미등록 과거품목'}),isStockProductSelectable({product:'기존 원료',labelProductId:'inactive'}),isStockProductSelectable({product:'중단 원료'})];
    }),[true,false,true,true,false,false]);
    await page.evaluate(()=>{
      labelProducts.push(
        {id:'cut-name',name:'설도',origin:'국내산'},
        {id:'cut-code',name:'설깃',nationalPartCode:'설도',origin:'국내산'},
        {id:'cut-code-name',name:'설깃살',nationalPartCode:'P01',origin:'국내산'}
      );
      renderLabelProducts();
    });
    await page.locator('#lp-search').fill('설도');
    assert.equal(await page.locator('#lp-list-wrap tbody tr').count(),1,'National part code and its name are excluded from keyword search');
    assert.match(await page.locator('#lp-list-wrap tbody tr').textContent(),/설도/);
    await page.locator('#lp-search').fill('설깃');
    assert.equal(await page.locator('#lp-list-wrap tbody tr').count(),2,'Product name remains searchable');
    await page.locator('#lp-search').fill('P01');
    assert.equal(await page.locator('#lp-list-wrap tbody tr').count(),0,'National part code itself is excluded');

    await page.evaluate(()=>{
      labelProducts.push(
        {id:'raw-udun',name:'우둔',productCode:'Q100041',brand:'오코너',factoryNo:'F123',grade:'GF',origin:'호주산',storage:'냉동',packunit:'5KG',kind:'원료육'},
        {id:'raw-chilled-udun',name:'냉장우둔',origin:'국내산',storage:'냉장',kind:'원료육'},
        {id:'raw-cut-mapped',name:'홍두깨',nationalPartCode:'BF005',origin:'호주산',kind:'원료육'},
        {id:'raw-cut-literal',name:'홍두깨살',nationalPartCode:'우둔',origin:'호주산',kind:'원료육'},
        {id:'product-udun',name:'우둔(작업)',origin:'호주산',kind:'제품'},
        {id:'product-cut-mapped',name:'홍두깨(작업)',nationalPartCode:'BF005',origin:'호주산',kind:'제품'}
      );
      openTxnProductPicker('우둔');
    });
    const pickerIds=()=>page.evaluate(()=>txnProductPickerRows.map(p=>p.id));
    assert.deepEqual((await pickerIds()).sort(),['raw-chilled-udun','raw-udun'],'Inbound unified search excludes mapped and literal part codes');
    assert.doesNotMatch(await page.locator('#tpp-result-body').textContent(),/홍두깨/);
    for(const query of ['Q100041','오코너','F123','GF']){
      await page.locator('#tpp-search-all').fill(query);
      assert.deepEqual(await pickerIds(),['raw-udun'],`Keep normal item metadata searchable: ${query}`);
    }
    await page.locator('#tpp-search-all').fill('BF005');
    assert.deepEqual(await pickerIds(),[],'Do not search the national part code itself');
    await page.locator('#tpp-search-all').fill('우둔');
    await page.locator('#tpp-search-brand').selectOption('오코너');
    assert.deepEqual(await pickerIds(),['raw-udun'],'Brand filter still works');
    await page.locator('#tpp-kind-product').click();
    assert.deepEqual(await pickerIds(),['product-udun'],'Product tab also excludes part-code matches');
    await page.locator('#tpp-kind-raw').click();
    await page.locator('#tpp-search-name').fill('냉장');
    assert.deepEqual(await pickerIds(),['raw-chilled-udun'],'Independent product-name filter still works');
    await page.evaluate(()=>{
      closeTxnProductPicker(false);
      const input=document.getElementById('qa-bulk');input.value='우둔';onBulkProductSearch(input,true);
    });
    assert.match(await page.locator('.bulk-in-product-results').textContent(),/우둔/);
    assert.doesNotMatch(await page.locator('.bulk-in-product-results').textContent(),/홍두깨/,'Bulk inbound suggestions use the same exclusion');

    const copySource={id:'copy-source',productCode:'Q100098',name:'가상 품목',isActive:false,brand:'기존 브랜드',
      factoryNo:'QA-FACTORY',origin:'미국산',kind:'제품',taxType:'과세',meattype:'가금류',storage:'냉장',shelfdays:29,
      packunit:'3KG',itemno:'QA-REPORT',grade:'A',ingredientDetails:'가상 원재료 100%',useSpec:'찜용 · 3 cm 큐브',useSpecs:['찜용 · 3 cm 큐브','장조림용']};
    const requestsBeforeCopy=await page.evaluate(product=>{
      labelProducts.push(product);
      renderLabelProducts();
      return requests.length;
    },copySource);
    await page.locator('#lp-search').fill(copySource.productCode);
    const sourceRow=page.locator('#lp-list-wrap tbody tr');
    assert.equal(await sourceRow.count(),1);
    const buttons=sourceRow.getByRole('button');
    assert.deepEqual(await buttons.allTextContents(),['수정','복사','삭제']);
    const bounds=await buttons.evaluateAll(elements=>elements.map(element=>element.getBoundingClientRect().toJSON()));
    assert(bounds.every((button,index)=>button.y===bounds[0].y&&(!index||button.left>=bounds[index-1].right)),'Actions appear in order on the same line');
    await sourceRow.getByRole('button',{name:'수정',exact:true}).click();
    assert.equal(await page.locator('#lp-edit-id').inputValue(),copySource.id);
    assert.equal(await page.locator('#lp-product-code').inputValue(),copySource.productCode);
    assert.equal(await page.locator('#lp-use-spec').inputValue(),copySource.useSpecs.join('\n'));
    await registrationToggle.click();
    await sourceRow.getByRole('button',{name:'복사',exact:true}).click();
    assert.equal(await registration.evaluate(card=>card.open),true,'Copying opens the registration form');
    assert.match(await registrationToggle.innerText(),/품목 등록/);
    assert.doesNotMatch(await page.locator('#lp-save-btn').innerText(),/수정/);
    const copiedValues={'edit-id':'','product-code':'',name:copySource.name,'is-active':'false',brand:copySource.brand,
      'factory-no':copySource.factoryNo,origin:copySource.origin,kind:copySource.kind,'tax-type':copySource.taxType,
      meattype:copySource.meattype,storage:copySource.storage,shelfdays:String(copySource.shelfdays),packunit:copySource.packunit,
      itemno:copySource.itemno,grade:copySource.grade,'ingredient-details':copySource.ingredientDetails,'use-spec':copySource.useSpecs.join('\n')};
    for(const [field,value] of Object.entries(copiedValues))assert.equal(await page.locator('#lp-'+field).inputValue(),value,field);
    assert.equal(await page.evaluate(()=>requests.length),requestsBeforeCopy,'Copying only prepares a draft');
    await page.locator('#lp-save-btn').click();
    assert.match(await page.evaluate(()=>alerts.at(-1)),/이미 같은 품목이 등록/);
    assert.equal(await page.evaluate(()=>requests.length),requestsBeforeCopy,'An identical draft is blocked');
    await page.locator('#lp-brand').fill('신규 브랜드');
    await page.locator('#lp-save-btn').click();
    assert.equal(await page.evaluate(()=>requests.length),requestsBeforeCopy+1);
    const savedCopy=await page.evaluate(()=>requests.at(-1));
    assert.equal(savedCopy.name,'dbmt_erp_save_label_product');
    assert.equal(savedCopy.args.p_record.id,'new');
    assert.equal(savedCopy.args.p_record.productCode,'','The server assigns the new product code');
    assert.deepEqual(await page.evaluate(id=>labelProducts.find(p=>p.id===id),copySource.id),copySource);
    const newProduct=await page.evaluate(()=>labelProducts.find(p=>p.id==='new'));
    assert.equal(newProduct.productCode,'Q100099');
    assert.equal(newProduct.brand,'신규 브랜드');
    assert.equal(newProduct.isActive,copySource.isActive);
    assert.equal(newProduct.ingredientDetails,copySource.ingredientDetails);
    assert.equal(newProduct.useSpec,copySource.useSpec);
    assert.deepEqual(newProduct.useSpecs,copySource.useSpecs);
    const legacyIndex=await page.evaluate(()=>{
      labelProducts.push({id:'one-spec',name:'한 가지 규격',kind:'제품',meattype:'가금류',useSpec:'기존 규격'});
      return labelProducts.length-1;
    });
    await page.evaluate(i=>editLabelProduct(i),legacyIndex);
    assert.equal(await page.locator('#lp-use-spec').inputValue(),'기존 규격');
    await page.evaluate(i=>{labelProducts[i].useSpecs=['기존 규격','새 규격'];},legacyIndex);
    await page.locator('#lp-brand').fill('변경 브랜드');
    await page.evaluate(()=>saveLabelProduct());
    const untouched=await page.evaluate(()=>requests.at(-1).args.p_record);
    assert.equal('useSpecs' in untouched || 'useSpec' in untouched,false,'Unrelated edits preserve options saved by another operator');
    assert.deepEqual(await page.evaluate(i=>labelProducts[i].useSpecs,legacyIndex),['기존 규격','새 규격']);
    assert.deepEqual(errors,[]);
    console.log('PASS: copy action order, registration draft from filtered row, copied fields, duplicate guard, independent ID and code on save');
    console.log('PASS: product status UI/save/failure/reactivation, master/raw-stock choices, historical selection; inbound raw/product popup and bulk suggestions exclude literal/mapped part codes while item codes, names, brands, factory numbers, grades and filters remain searchable');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
