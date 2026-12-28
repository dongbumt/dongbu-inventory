/* Independent office labels. Never writes work orders, print logs or stock. */
(function(global){
  'use strict';
  const el=id=>document.getElementById('lbl-'+id);
  const state={initialized:false,barcode:'',token:'',timer:null,previewKey:'',printing:false,manufacturerKind:'default',slaughterhouseRequest:null,lookupTimer:null};
  const distributionProfile={manufacturer:'(주)동부축산유통',licenseno:'2014-0209300',phone:'032-579-3920',address:'인천광역시 서해구 가좌로96번길 11'};
  const fields=['origin','grade','mfgdate','expdate','weight','itemno','lot','ingredients','temptype','licenseno','prodtype','packaging','manufacturer','phone','address'];
  const value=id=>el(id)?.value.trim()||'';
  function isDistributionCatalog(){return manufacturerKind()==='dongbu_distribution';}
  function catalogProducts(){return isDistributionCatalog()?(global.DBMTDistributionProducts?.catalogProducts()||[]):(labelProducts||[]);}
  function selectedProduct(){
    const id=value('product-id');
    return catalogProducts().find(row=>String(row.id)===id&&row.isActive!==false)||null;
  }
  function syncUseSpec(row){
    const field=el('use-spec'),specs=row?DBMTLabelProducts.useSpecs(row):[];
    const productKey=row?JSON.stringify([isDistributionCatalog(),String(row.id)]):'';
    const optionsKey=JSON.stringify(specs);
    if(field.dataset.productKey!==productKey||field.dataset.optionsKey!==optionsKey){
      // An explicit empty choice belongs to this product, even after a catalog refresh.
      const previous=field.dataset.productKey===productKey&&field.options.length?field.value:null;
      field.dataset.productKey=productKey;
      field.dataset.optionsKey=optionsKey;
      field.replaceChildren(...specs.map(spec=>new Option(spec,spec)));
      if(specs.length){
        field.add(new Option('표시 안 함',''));
        field.value=previous===null?specs[0]:specs.includes(previous)?previous:'';
      }
      el('use-spec-field').hidden=!specs.length;
    }
    return specs.includes(field.value)?field.value:'';
  }
  function permitted(action='view'){
    return Boolean(global.DBMTAuth?.isPersonal()&&DBMTAuth.can('label',action));
  }
  function lotSpecies(row=selectedProduct(),origin=value('origin')){
    if(!row||isDistributionCatalog())return '';
    return global.DBMTWorkOrderBlend?.traceLabelSpecies(row.name,origin)||'';
  }
  function usesFatLot(row=selectedProduct()){
    return !!(row&&!isDistributionCatalog()&&global.DBMTWorkOrderBlend?.recipe(row.name));
  }
  function slaughterhouseSpecies(row=selectedProduct()){
    return usesFatLot(row)?'cattle':lotSpecies(row);
  }
  function slaughterhouseTraceNo(species){
    if(!species)return '';
    const traceNo=global.DBMTWorkOrderBlend.normalizeTraceNo(value(usesFatLot()?'fat-lot':'lot'));
    return /^[0-9A-Z]{12,30}$/.test(traceNo)?traceNo:'';
  }
  function cancelLookup(){
    clearTimeout(state.lookupTimer);
    state.lookupTimer=null;
    state.slaughterhouseRequest=null;
  }
  function clearSlaughterhouse(){
    cancelLookup();
    el('slaughterhouse').value='';
    el('slaughterhouse-status').textContent='';
  }
  function clearTraceDraft(){
    el('fat-lot').value='';
    clearSlaughterhouse();
  }
  function syncTraceFields(species=slaughterhouseSpecies()){
    state.lotSpecies=lotSpecies();
    el('grade-field').hidden=!!species;
    el('fat-lot-field').hidden=!usesFatLot();
    el('slaughterhouse-field').hidden=!species;
    el('slaughterhouse-field').classList.toggle('manual-label-full',usesFatLot());
    el('slaughterhouse-lookup').disabled=!permitted('create')||!slaughterhouseTraceNo(species)||Boolean(state.slaughterhouseRequest);
    el('slaughterhouse-lookup').textContent=state.slaughterhouseRequest?'조회 중…':'조회';
  }
  function scheduleLotLookup(){
    clearSlaughterhouse();
    const species=lotSpecies();
    if(!species||!permitted('create'))return;
    if(!slaughterhouseTraceNo(species)){
      el('slaughterhouse-status').textContent='이력번호를 입력하면 도축장을 자동 조회합니다.';
      return;
    }
    state.lookupTimer=setTimeout(lookupSlaughterhouse,350);
  }
  async function lookupSlaughterhouse(){
    clearTimeout(state.lookupTimer);
    state.lookupTimer=null;
    const species=slaughterhouseSpecies(),traceNo=slaughterhouseTraceNo(species),sessionToken=global.DBMTAuth.getSessionToken();
    if(!permitted('create')||!sessionToken||!traceNo||state.slaughterhouseRequest)return;
    const request={};
    state.slaughterhouseRequest=request;
    const current=()=>state.slaughterhouseRequest===request&&sessionToken===DBMTAuth.getSessionToken()&&
      species===slaughterhouseSpecies()&&traceNo===slaughterhouseTraceNo(species);
    const status=el('slaughterhouse-status');
    status.textContent=(usesFatLot()?'한우지방':species==='pig'?'돼지':'소')+' 도축장을 조회하고 있습니다.';
    syncTraceFields(species);
    try{
      const result=await sbFunctionRequest('livestock-trace-lookup',{
        sessionToken,traceNo,speciesHint:species,permissionAction:'create',purpose:'manual-label-slaughterhouse'
      });
      if(!current())return;
      if(result?.traceNo&&global.DBMTWorkOrderBlend.normalizeTraceNo(result.traceNo)!==traceNo)throw Error('조회된 이력번호가 다릅니다.');
      const names=global.DBMTWorkOrderBlend.normalizeSlaughterhouses(result?.slaughterHouses);
      if(names.length){
        el('slaughterhouse').value=names[0];
        status.textContent=names.length>1?
          `조회된 ${names.length}곳 중 첫 번째 도축장을 선택했습니다. 필요하면 수정하세요. (${names.join(' / ')})`:
          '조회한 도축장명이 라벨에 표시됩니다.';
      }else{
        status.textContent='조회된 도축장이 없습니다. 원물 서류를 확인해 입력해주세요.';
      }
    }catch(error){
      if(current())status.textContent=`조회 실패 · ${error.message||error} · 원물 서류를 확인해 입력해주세요.`;
    }finally{
      if(state.slaughterhouseRequest===request){
        state.slaughterhouseRequest=null;
        updatePreview();
      }
    }
  }
  function randomBarcode(){
    const bytes=new Uint8Array(4);global.crypto.getRandomValues(bytes);
    return 'ML'+Date.now().toString(36).toUpperCase()+Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('').toUpperCase();
  }
  function clear(){
    clearTimeout(state.timer);state.initialized=false;state.barcode='';state.previewKey='';state.manufacturerKind='default';
    document.getElementById('manual-label-form').reset();el('product-id').value='';el('product').value='';
    syncUseSpec(null);
    clearTraceDraft();syncTraceFields('');
    el('product-meta').textContent='품목관리에서 등록한 제품을 선택하세요.';
    el('preview-frame').removeAttribute('srcdoc');
    el('preview-frame').hidden=true;el('preview-empty').hidden=false;
    el('preview-empty').textContent='제품을 선택하면 라벨이 표시됩니다.';
  }
  function applyPermissions(){
    const token=global.DBMTAuth?.getSessionToken()||'';
    if(token!==state.token){clear();state.token=token;}
    const print=document.getElementById('manual-label-print');
    if(print){
      print.disabled=state.printing||!permitted('create');
      print.textContent=state.printing?'출력 중…':'라벨 출력';
      print.setAttribute('aria-busy',String(state.printing));
    }
    syncTraceFields();
  }
  function init(){
    applyPermissions();
    if(!permitted())return;
    if(!state.initialized){
      state.initialized=true;state.barcode=randomBarcode();
      el('mfgdate').value=localDateString();el('weight').value='1';
      const size=localStorage.getItem('dbmt_label_size');el('size').value=size==='10x10'?'10x10':'7x10';
      for(const key of ['licenseno','prodtype','packaging','manufacturer','phone','address'])el(key).value=LBL_DEFAULTS[key]||'';
      setExpiry();
    }
    updatePreview();
  }
  function reset(){clear();init();}
  async function openPicker(){
    if(!permitted())return;
    const kind=manufacturerKind(),session=global.DBMTAuth.getSessionToken();
    if(isDistributionCatalog()){
      try{
        if(!global.DBMTDistributionProducts)throw Error('동부축산유통 품목 기능을 불러오지 못했습니다. 새로고침해주세요.');
        if(!await DBMTDistributionProducts.refresh())return;
      }catch(error){toast(error.message);return;}
    }
    if(kind!==manufacturerKind()||session!==global.DBMTAuth.getSessionToken()||!permitted())return;
    openTxnProductPicker('',el('product'));
  }
  function pickerKey(event){
    if(event.key==='Enter'||event.key==='F4'||(event.altKey&&event.key==='ArrowDown')){event.preventDefault();openPicker();}
  }
  function selectProduct(id){
    if(!permitted())return;
    const row=catalogProducts().find(item=>String(item.id)===String(id)&&item.isActive!==false);if(!row)return;
    if(!state.initialized)init();
    const changed=value('product-id')!==String(row.id)||lotSpecies()!==lotSpecies(row,row.origin||'');
    if(changed)clearTraceDraft();
    el('product-id').value=String(row.id);el('product').value=row.name||'';
    for(const key of ['origin','grade'])el(key).value=row[key]||'';
    el('itemno').value=row.itemno||'';
    el('temptype').value=row.storage==='냉장'?'냉장':'냉동';
    el('ingredients').value=DBMTLabelProducts.ingredients(row,inferLabelMeatType(row.name,'')+' 100%');
    el('product-meta').textContent=[row.productCode,row.brand&&'브랜드 '+row.brand,row.packunit&&'포장 '+row.packunit].filter(Boolean).join(' · ')||'등록 품목';
    if(changed&&lotSpecies(row))scheduleLotLookup();
    setExpiry();updatePreview();
  }
  function setExpiry(){
    const date=value('mfgdate');if(!date)return;
    const row=selectedProduct(),d=new Date(date+'T12:00:00');if(!Number.isFinite(d.getTime()))return;
    const days=Number(row?.shelfdays)||getDefaultShelfDays(row?.kind||'제품',value('temptype'));
    d.setDate(d.getDate()+days-1);el('expdate').value=localDateString(d);
  }
  function collect(){
    syncManufacturerChoice();
    const row=selectedProduct();
    const useSpec=syncUseSpec(row);
    const species=slaughterhouseSpecies(row);
    syncTraceFields(species);
    if(!row||value('product')!==String(row.name||''))return null;
    const data=Object.fromEntries(fields.map(key=>[key,value(key)]));
    const distribution=manufacturerKind()==='dongbu_distribution';
    return {...data,...(species?{slaughterhouseName:value('slaughterhouse')}:{}),
      itemno:distribution&&isMasterItemNo(data.itemno)?'':data.itemno,showHaccp:!distribution,
      product:row.name,useSpec,mfgdate:fmtLblDate(data.mfgdate),expdate:fmtLblDate(data.expdate),
      weight:DBMTLabelWeight.valid(data.weight)?Number(data.weight).toFixed(2):'',lotText:data.lot,
      productBarcode:state.barcode,crossFacilityNotice:labelCrossFacilityNoticeFromText(row.name,data.ingredients)};
  }
  function documentHtml(data,sizeKey){
    return DBMTLabelPrint.createDocument({labelsHtml:`<div class="lbl-label">${buildLabelBody(data)}</div>`,sizeKey,autoPrint:false});
  }
  function defaultManufacturer(){return String(LBL_DEFAULTS.manufacturer||'주식회사 동부엠티').trim();}
  function manufacturerKind(){
    const name=value('manufacturer'),compact=name.replace(/\s/g,'').replace(/^주식회사/,'(주)');
    return ['동부축산유통','(주)동부축산유통'].includes(compact)?'dongbu_distribution':name===defaultManufacturer()?'default':'custom';
  }
  function isMasterItemNo(number){
    const key=String(number||'').replace(/[\s-]/g,'').toUpperCase();
    return Boolean(key&&(labelProducts||[]).some(row=>String(row.itemno||'').replace(/[\s-]/g,'').toUpperCase()===key));
  }
  function syncManufacturerChoice(){
    const choice=el('manufacturer-choice'),kind=manufacturerKind();
    if(kind!==state.manufacturerKind){
      if((kind==='dongbu_distribution')!==(state.manufacturerKind==='dongbu_distribution')){
        for(const key of ['product-id','product','itemno','origin','grade','ingredients'])el(key).value='';
        clearTraceDraft();
        el('product-meta').textContent=kind==='dongbu_distribution'?'동부축산유통 품목관리에서 등록한 제품을 선택하세요.':'품목관리에서 등록한 제품을 선택하세요.';
      }
      if(kind!=='custom'){
        const profile=kind==='dongbu_distribution'?distributionProfile:LBL_DEFAULTS;
        for(const key of ['licenseno','phone','address'])el(key).value=profile[key]||'';
        el('itemno').value=kind==='dongbu_distribution'?'':selectedProduct()?.itemno||'';
      }
      state.manufacturerKind=kind;
    }
    choice.options[0].textContent=defaultManufacturer().replace(/주식회사\s*동부엠티/g,'주식회사 동부엠티');
    choice.value=kind;
    const distribution=kind==='dongbu_distribution';
    el('itemno').readOnly=distribution;
    if(distribution)el('itemno').value=selectedProduct()?.itemno||'';
    el('itemno').placeholder=distribution?'등록 품목 선택 시 자동 입력':'품목보고번호';
    el('itemno-hint').hidden=!distribution;
    el('itemno-hint').textContent='동부축산유통 품목관리에서 등록한 품목보고번호를 사용합니다.';
  }
  function selectManufacturer(){
    const choice=value('manufacturer-choice');
    el('manufacturer').value=choice==='default'?defaultManufacturer():choice==='dongbu_distribution'?distributionProfile.manufacturer:'';
    if(choice==='custom'){
      el('manufacturer').closest('details').open=true;
      el('manufacturer').focus();
    }
  }
  function updatePreview(){
    clearTimeout(state.timer);
    if(!state.initialized||!permitted())return;
    const data=collect(),frame=el('preview-frame'),sizeKey=value('size')||'7x10';
    el('preview-size-text').textContent=`(${sizeKey==='10x10'?'10×10':'7×10'}cm · 임의 바코드)`;
    if(!data||!data.manufacturer){
      state.previewKey='';
      el('preview-empty').hidden=false;frame.hidden=true;
      el('preview-empty').textContent=data?'제조판매원을 입력하면 라벨이 표시됩니다.':value('product-id')?'선택한 품목을 사용할 수 없습니다. 등록 품목을 다시 선택하세요.':'제품을 선택하면 라벨이 표시됩니다.';
      return;
    }
    el('preview-empty').hidden=true;frame.hidden=false;
    const width=(sizeKey==='10x10'?100:70)*96/25.4,height=100*96/25.4;
    const scale=Math.min(1.75,Math.max(0.4,(el('preview-stage').clientWidth-24)/width));
    const key=JSON.stringify([data,sizeKey,scale]);if(key===state.previewKey)return;state.previewKey=key;
    frame.style.width=Math.ceil(width*scale)+'px';frame.style.height=Math.ceil(height*scale)+'px';
    const screen=`<style>@media screen{html,body{width:${width}px!important;height:${height}px!important;padding:0!important;margin:0!important;background:#fff!important;overflow:hidden!important}body{zoom:${scale}}.print-tools{display:none!important}.lbl-label{margin:0 0 0 2mm!important}#label-print-pages{padding:0!important;margin:0!important}}</style>`;
    frame.srcdoc=documentHtml(data,sizeKey).replace('</head>',screen+'</head>');
  }
  async function print(){
    if(state.printing)return;
    if(!permitted('create')){toast('라벨을 출력할 권한이 없습니다.');return;}
    const data=collect();
    if(!data){alert('품목관리에 등록된 제품을 선택해주세요.');return;}
    if(!data.manufacturer){alert('제조판매원을 입력해주세요.');el('manufacturer').closest('details').open=true;el('manufacturer').focus();return;}
    const species=slaughterhouseSpecies();
    if(species){
      const fat=usesFatLot();
      if(!slaughterhouseTraceNo(species)){alert((fat?'한우지방':species==='pig'?'돼지':'소')+' 이력번호를 확인해주세요.');el(fat?'fat-lot':'lot').focus();return;}
      if(state.lookupTimer||state.slaughterhouseRequest){alert('도축장 조회가 끝나면 출력해주세요.');return;}
      if(!data.slaughterhouseName){alert('도축장명을 조회하거나 원물 서류를 확인해 입력해주세요.');el('slaughterhouse').focus();return;}
      if(!fat&&(data.slaughterhouseName.length>100||global.DBMTWorkOrderBlend.normalizeSlaughterhouses(data.slaughterhouseName).length!==1)){
        alert('해당 이력번호의 도축장 한 곳을 확인해 입력해주세요.');el('slaughterhouse').focus();return;
      }
    }
    if(manufacturerKind()==='dongbu_distribution'&&isMasterItemNo(value('itemno'))){alert('동부엠티에 등록된 품목보고번호는 동부축산유통 라벨에 사용할 수 없습니다. 동부축산유통 품목관리에서 번호를 수정해주세요.');el('itemno').focus();return;}
    if(!DBMTLabelWeight.valid(value('weight'))){alert('중량을 0보다 큰 값으로 소수 둘째 자리까지 입력해주세요.');el('weight').focus();return;}
    if(!el('mfgdate').checkValidity()||!value('mfgdate')||!el('expdate').checkValidity()||!value('expdate')||value('expdate')<value('mfgdate')){alert('제조일과 소비기한을 확인해주세요.');return;}
    const copies=Number(value('print-count'));
    if(!Number.isInteger(copies)||copies<1||copies>500){alert('출력 매수는 1~500장으로 입력해주세요.');el('print-count').focus();return;}
    state.printing=true;applyPermissions();
    try{return await printLabelData(data,value('size')||'7x10',copies);}
    finally{state.printing=false;applyPermissions();}
  }
  el('slaughterhouse-lookup').addEventListener('click',lookupSlaughterhouse);
  document.getElementById('manual-label-form').addEventListener('input',event=>{
    if((event.target===el('lot')&&lotSpecies())||(event.target===el('origin')&&state.lotSpecies!==lotSpecies())){
      scheduleLotLookup();
      syncTraceFields();
    }else if(event.target===el('fat-lot')){
      clearSlaughterhouse();
      syncTraceFields();
    }else if(event.target===el('slaughterhouse')){
      cancelLookup();
      el('slaughterhouse-status').textContent='';
      syncTraceFields();
    }
    clearTimeout(state.timer);state.timer=setTimeout(updatePreview,80);
  });
  document.getElementById('manual-label-form').addEventListener('change',event=>{
    if(event.target===el('manufacturer-choice'))selectManufacturer();
    if(event.target===el('mfgdate'))setExpiry();
    if(event.target===el('size'))localStorage.setItem('dbmt_label_size',value('size'));
    updatePreview();
  });
  document.addEventListener('dbmt-company-master-changed',()=>{if(state.initialized)updatePreview();});
  document.addEventListener('dbmt-product-catalog-changed',()=>{if(state.initialized&&!isDistributionCatalog())updatePreview();});
  document.addEventListener('dbmt-distribution-products-changed',()=>{if(state.initialized&&isDistributionCatalog())updatePreview();});
  let resizeTimer;global.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(document.getElementById('p-label').classList.contains('active'))updatePreview();},100);});
  global.DBMTManualLabel={init,reset,openPicker,pickerKey,selectProduct,updatePreview,print,applyPermissions,catalogProducts,isDistributionCatalog};
})(window);
