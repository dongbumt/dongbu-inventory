(function(){
  'use strict';
  let choices=[],defaultLot='',editing='',legacy=null,changed=false,updating=false;
  const el=id=>document.getElementById(id);
  const key=DBMTLabelLots.key;
  const draft=()=>({sourceInputs:workOrderSourceRows().filter(row=>row._sourceStock).map(row=>({sourceStock:row._sourceStock,inputWeight:Number(row.querySelector('.wo-input-weight')?.value)||0}))});
  const blend=window.DBMTWorkOrderBlend;
  // Keep the legacy porkSlaughterhouses key for the LOT → name map. PDA material
  // changes already invalidate this field when the selected output lots change.
  const houseFields=new Map();
  const tracePattern=/^[0-9A-Z]{12,30}$/;
  let restoring=false,restoredNames=null;

  function houseNames(){
    return Object.fromEntries([...houseFields].map(([lot,field])=>[lot,field.input.value.trim()]));
  }
  function createHouseField(traceNo,stocks,savedName,species){
    const row=document.createElement('div');
    row.className='wo-pork-field';
    row.innerHTML='<label><span></span><input maxlength="100" placeholder="도축장명 확인 또는 입력"></label>'+
      '<button type="button" class="btn btn-secondary btn-sm">조회</button><datalist></datalist><small role="status"></small>';
    row.querySelector('span').textContent='도축장 · '+traceNo;
    const input=row.querySelector('input'),button=row.querySelector('button'),status=row.querySelector('small'),list=row.querySelector('datalist');
    list.id='wo-pork-options-'+traceNo;
    input.setAttribute('list',list.id);
    input.value=savedName||'';
    const field={row,input,species,request:null};
    function showNames(names){
      list.replaceChildren();
      if(!names.length){
        status.textContent='조회된 도축장명이 없습니다. 원물 라벨이나 입고 서류를 확인해 입력해주세요.';
        return;
      }
      input.value=names[0];
      if(names.length>1)for(const name of names)list.append(new Option(name,name));
      status.textContent=names.length>1?
        `첫 번째 도축장을 입력했습니다. 조회 순서 · ${names.join(' / ')}`:'조회된 도축장명을 입력했습니다.';
      refreshWorkOrderPreview();
    }
    async function lookup(){
      const sessionToken=typeof DBMTAuth==='object'?DBMTAuth.getSessionToken():'';
      if(!sessionToken){
        status.textContent='조회할 수 없습니다. 원물 라벨이나 입고 서류에서 도축장명을 확인해 입력해주세요.';
        return;
      }
      const request={};
      field.request=request;
      const current=()=>field.request===request&&houseFields.get(traceNo)===field&&DBMTAuth.getSessionToken()===sessionToken;
      button.disabled=true;
      status.textContent='도축장 조회 중…';
      try{
        const result=await sbFunctionRequest('livestock-trace-lookup',{sessionToken,traceNo,speciesHint:species,
          purpose:'work-order-slaughterhouse',permissionAction:el('wo-edit-id')?.value?'update':'create'});
        if(!current())return;
        if(blend.normalizeTraceNo(result.traceNo)!==traceNo)throw new Error('조회된 이력번호가 다릅니다.');
        showNames(blend.normalizeSlaughterhouses(result.slaughterHouses));
      }catch(error){
        if(current())status.textContent='도축장 조회 실패 · '+error.message+' · 원물 서류 확인 후 입력해주세요.';
      }finally{
        if(field.request===request){field.request=null;button.disabled=false;}
      }
    }
    input.addEventListener('input',()=>{
      field.request=null;
      button.disabled=false;
      status.textContent=input.value.trim()?'입력한 도축장명이 라벨에 표시됩니다.':'원물 서류를 확인하고 도축장명을 입력해주세요.';
      refreshWorkOrderPreview();
    });
    button.addEventListener('click',lookup);
    houseFields.set(traceNo,field);
    if(!tracePattern.test(traceNo)){
      input.disabled=button.disabled=true;
      status.textContent='투입 원료의 '+(species==='pig'?'돼지':'소')+' 이력번호를 확인해주세요. 영문과 숫자로 12~30자리여야 합니다.';
    }else if(!savedName){
      const receipts=typeof userTransactions!=='undefined'?userTransactions:typeof transactions!=='undefined'?transactions:[];
      const recorded=stocks.map(stock=>blend.findSavedSlaughterhouses(stock,receipts,species));
      if(recorded.length&&recorded.every(names=>names.length))showNames(blend.normalizeSlaughterhouses(recorded.flat()));
      else void lookup();
    }
    return field;
  }
  function syncHouseFields(){
    const wrap=el('wo-pork-slaughterhouses');
    if(!wrap||!blend?.traceLabelSpecies)return;
    const product=el('wo-product').value,origin=el('wo-origin').value;
    const primary=blend.traceLabelSpecies(product,origin);
    el('wo-grade-field').hidden=!!(primary||blend.recipe(product));
    const species=primary||workOrderExtraProductIds().map(id=>
      blend.traceLabelSpecies(labelProducts.find(product=>String(product.id)===id)?.name,origin)).find(Boolean);
    const lots=species?[...new Set(choices.map(blend.normalizeTraceNo))]:[];
    for(const [lot,field] of houseFields)if(!lots.includes(lot)){
      field.row.remove();houseFields.delete(lot);
    }
    lots.forEach((lot,index)=>{
      const stocks=workOrderSourceRows().map(row=>row._sourceStock).filter(stock=>stock&&blend.normalizeTraceNo(stock.lot)===lot);
      const ids=JSON.stringify(stocks.flatMap(stock=>stock._workOrderStockRows||[stock]).map(stock=>stock.stockRowId||stock.key).sort());
      let field=houseFields.get(lot);
      if(!field||field.ids!==ids||field.species!==species){
        field?.row.remove();
        field=createHouseField(lot,stocks,restoredNames?.[lot],species);
        field.ids=ids;
      }
      if(wrap.children[index]!==field.row)wrap.insertBefore(field.row,wrap.children[index]||null);
    });
    restoredNames=null;
  }
  function resetState(row){
    houseFields.clear();el('wo-pork-slaughterhouses')?.replaceChildren();
    restoredNames=row?.porkSlaughterhouses;
    editing=String(row?.id||'');legacy=row&&row.outputLotSelectionVersion!==1?row:null;changed=false;
    choices=row?DBMTLabelLots.options(row).map(r=>r.lot):[];
    defaultLot=row?DBMTLabelLots.defaultLot(row):'';
  }
  function refresh(){
    if(updating||restoring||!el('wo-output-lots'))return;
    updating=true;
    try{
      const id=el('wo-edit-id')?.value||'';
      if(id!==editing)resetState(workOrders.find(row=>String(row.id)===id));
      const candidates=DBMTLabelLots.candidates(draft());
      if(!legacy||changed){
        choices=choices.filter(lot=>candidates.some(row=>key(row.lot)===key(lot)));
        if(!choices.length&&candidates.length)choices=[candidates[0].lot];
        if(!choices.some(lot=>key(lot)===key(defaultLot)))defaultLot=choices[0]||'';
      }
      const available=candidates.slice();
      if(legacy&&!changed&&choices[0]&&!available.some(row=>key(row.lot)===key(choices[0])))available.unshift({lot:choices[0],inputWeight:null,legacy:true});
      el('wo-lot').value=defaultLot;
      el('wo-output-lot-count').textContent=`${choices.length} / 최대 3개`;
      el('wo-output-lots').innerHTML=choices.map((lot,index)=>{
        const candidate=available.find(row=>key(row.lot)===key(lot));
        return `<div class="wo-output-lot-row"><span>${index+1}</span><select data-wo-output-index="${index}" aria-label="출력 이력번호 ${index+1}">${available.map(row=>`<option value="${htmlEscape(row.lot)}" ${key(row.lot)===key(lot)?'selected':choices.some((value,i)=>i!==index&&key(value)===key(row.lot))?'disabled':''}>${htmlEscape(row.lot)}${row.legacy?' (기존 번호 유지)':''}</option>`).join('')}</select><span class="wo-output-lot-kg">${candidate?.inputWeight==null?'-':Number(candidate.inputWeight).toLocaleString('ko-KR')}</span><label><input type="radio" name="wo-default-output-lot" data-wo-output-default="${index}" ${key(lot)===key(defaultLot)?'checked':''} aria-label="${htmlEscape(lot)} 기본 출력 이력"></label><button type="button" class="btn btn-secondary btn-sm" data-wo-output-remove="${index}" ${choices.length<=1?'disabled':''} aria-label="출력 이력번호 삭제">×</button></div>`;
      }).join('');
      el('wo-output-lot-add').disabled=workOrderSaving||choices.length>=3||!candidates.some(row=>!choices.some(lot=>key(lot)===key(row.lot)));
      syncHouseFields();
    }finally{updating=false;}
  }
  function changedSelection(){
    changed=true;
    const candidates=DBMTLabelLots.candidates(draft());
    choices=choices.filter(lot=>candidates.some(row=>key(row.lot)===key(lot)));
    refresh();refreshWorkOrderPreview();
  }
  el('wo-output-lots')?.addEventListener('change',event=>{
    if(event.target.matches('[data-wo-output-index]')){
      const i=Number(event.target.dataset.woOutputIndex),before=choices[i];choices[i]=event.target.value;
      if(key(defaultLot)===key(before))defaultLot=event.target.value;
      changedSelection();
    }
    if(event.target.matches('[data-wo-output-default]')){defaultLot=choices[Number(event.target.dataset.woOutputDefault)];changedSelection();}
  });
  el('wo-output-lots')?.addEventListener('click',event=>{
    const button=event.target.closest('[data-wo-output-remove]');if(!button)return;
    choices.splice(Number(button.dataset.woOutputRemove),1);changedSelection();
  });
  el('wo-output-lot-add')?.addEventListener('click',()=>{
    const next=DBMTLabelLots.candidates(draft()).find(row=>!choices.some(lot=>key(lot)===key(row.lot)));
    if(next&&choices.length<3){choices.push(next.lot);changedSelection();}
  });
  const originalPreview=window.refreshWorkOrderPreview;
  window.refreshWorkOrderPreview=function(){refresh();return originalPreview.apply(this,arguments);};
  const originalTotal=window.updateWorkOrderInputTotal;
  window.updateWorkOrderInputTotal=function(){const result=originalTotal.apply(this,arguments);refresh();return result;};
  const originalReset=window.resetWorkOrderForm;
  window.resetWorkOrderForm=function(){if(workOrderSaving&&!arguments[0])return;resetState(null);return originalReset.apply(this,arguments);};
  const originalEdit=window.editWorkOrder;
  window.editWorkOrder=function(id){
    let result;
    restoring=true;
    try{result=originalEdit.apply(this,arguments);}finally{restoring=false;}
    const row=workOrders.find(r=>String(r.id)===String(id));
    if(row&&String(el('wo-edit-id')?.value)===String(id)){resetState(row);refresh();originalPreview();}
    return result;
  };
  const originalCollect=window.collectWorkOrderForm;
  window.collectWorkOrderForm=function(){
    refresh();const row=originalCollect.apply(this,arguments);if(!row)return null;
    if(row.pdaWaiting){row.lot='';return row;}
    if(houseFields.size){
      for(const [lot,{input,request,species}] of houseFields){
        if(!tracePattern.test(lot)){
          alert('출력에 사용할 '+(species==='pig'?'돼지':'소')+' 이력번호를 확인해주세요. 영문과 숫자로 12~30자리여야 합니다.');return null;
        }
        if(request){alert(lot+' 도축장 조회가 끝나면 저장해주세요.');return null;}
        if(input.value.trim().length>100||blend.normalizeSlaughterhouses(input.value).length!==1){
          alert(lot+' 이력번호에 해당하는 도축장 한 곳을 확인해 입력해주세요.');input.focus();return null;
        }
      }
      row.porkSlaughterhouses=houseNames();
    }
    if(legacy&&!changed)return row;
    if(!choices.length){alert('제품 라벨에 사용할 이력번호를 하나 이상 선택해주세요.');return null;}
    row.outputLotSelectionVersion=1;row.outputLots=choices.slice();row.defaultOutputLot=defaultLot;row.lot=defaultLot;
    try{DBMTLabelLots.options(row);}catch(error){alert(error.message);return null;}
    return row;
  };
  const previewCollect=window.collectWorkOrderFormForPreview;
  window.collectWorkOrderFormForPreview=function(){
    const row=previewCollect.apply(this,arguments);
    if(row)row.lot=workOrderSourceRows().find(source=>source._sourceStock)?._sourceStock?.lot||'';
    if(row&&houseFields.size){
      if(blend.traceLabelSpecies(row.product,row.origin)==='cattle'&&defaultLot)row.lot=defaultLot;
      row.porkSlaughterhouses=houseNames();
    }
    return row;
  };
  window.DBMTWorkOrderOutputLots={refresh};
  refresh();
})();
