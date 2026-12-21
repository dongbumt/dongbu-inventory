// A displayed PDA receipt may span several ledger rows. Keep each package with its original receipt.
(function(global){
  'use strict';
  const byId=id=>document.getElementById('txn-pda-'+id);
  const dialog=byId('detail-dialog'), open=byId('split-open'), panel=byId('split-panel');
  if(!dialog || !open || !panel)return;
  const body=byId('detail-body'), save=byId('split-save'), status=byId('split-status');
  const selectedPrice=byId('split-selected-price'), remainingPrice=byId('split-remaining-price');
  const cents=value=>Math.round(Number(value)*100);
  const fingerprint=row=>global.DBMTInventorySync?.fingerprint?.(row) ?? JSON.stringify(row);
  const canEdit=()=>typeof DBMTAuth==='object' && DBMTAuth.can('transactions','view') && DBMTAuth.can('transactions','update');
  let sources=[], saving=false;

  function reset(){
    sources=[];
    panel.hidden=true;
    open.hidden=true;
    selectedPrice.value=remainingPrice.value='';
    byId('split-selected-summary').textContent=byId('split-remaining-summary').textContent='';
    status.textContent='';
  }
  dialog.addEventListener('close',()=>{if(!dialog.open)reset();});
  dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
  open.addEventListener('click',()=>{
    if(saving || !panel.hidden || open.hidden || !canEdit())return;
    dialog.dataset.detailMode='split';
    renderPdaTransactionDetails();
  });

  function packages(row){
    return Array.isArray(row._pdaRawBoxes) ? row._pdaRawBoxes :
      [{id:row._pdaRawPackageId,weight:row._pdaRawScannedWeight??row.weight}];
  }

  function render(rows,mode){
    reset();
    if(!canEdit() || DBMTPdaTransactionSummary.countBoxes(rows)<2)return;
    open.hidden=false;
    if(mode!=='split')return;
    panel.hidden=false;
    save.disabled=true;
    const head=byId('detail-head').rows[0];
    head.cells[2].textContent='현재 단가';
    head.cells[3].textContent='현재 금액';
    const column=document.createElement('th');
    column.textContent='선택';
    head.prepend(column);
    const seen=new Set();
    let i=0;
    sources=rows.map(row=>{
      const boxes=packages(row).map(box=>{
        const id=String(box.id||'');
        const check=document.createElement('input');
        check.type='checkbox';
        check.value=id;
        check.dataset.pdaSplitBox='';
        check.setAttribute('aria-label',`${i+1}번 박스 ${Number(box.weight).toFixed(2)}kg 선택`);
        body.rows[i++].insertCell(0).append(check);
        seen.add(id);
        return {check,id,weight:cents(box.weight)};
      });
      return {id:String(row.id),revision:Number(row._pdaRawEditRevision||0),weight:cents(row.weight),
        snapshot:fingerprint(row),boxes};
    });
    if(seen.has('') || seen.size!==i || rows.some(row=>packages(row).length!==DBMTPdaTransactionSummary.boxCount(row))){
      sources=[];
      status.textContent='박스 식별 정보가 부족합니다. 원본 입고 내역을 확인해주세요.';
      return;
    }
    if(Number(rows[0].price)>0)remainingPrice.value=rows[0].price;
    update();
  }

  function update(){
    if(!sources.length || saving)return;
    const selected={count:0,kg:0},remaining={count:0,kg:0};
    let corrected=false;
    const rows=sources.map(source=>{
      const picked=source.boxes.filter(box=>box.check.checked);
      const all=picked.length===source.boxes.length;
      const weight=all?source.weight:picked.reduce((sum,box)=>sum+box.weight,0);
      // A corrected ledger weight can only be assigned to the entire original receipt.
      if(!all && picked.length && source.boxes.reduce((sum,box)=>sum+box.weight,0)!==source.weight)corrected=true;
      selected.kg+=weight;
      remaining.kg+=source.weight-weight;
      selected.count+=picked.length;
      remaining.count+=source.boxes.length-picked.length;
      return {id:source.id,revision:source.revision,selected:picked.map(box=>box.id)};
    });
    const summary=part=>`${part.count}박스 · ${(part.kg/100).toFixed(2)} KG`;
    byId('split-selected-summary').textContent=summary(selected);
    byId('split-remaining-summary').textContent=summary(remaining);
    const a=selectedPrice.valueAsNumber,b=remainingPrice.valueAsNumber;
    const issue=!selected.count?'단가를 분리할 박스를 선택해주세요.'
      :!remaining.count?'나머지 그룹에 한 박스 이상 남겨주세요.'
      :corrected?'장부 중량이 정정된 입고는 원본 입고 단위로만 선택할 수 있습니다.'
      :!selectedPrice.validity.valid || !remainingPrice.validity.valid?'두 단가를 0~1,000,000,000원 범위로 입력해주세요.'
      :a===b?'서로 다른 두 단가를 입력해주세요.':'';
    status.textContent=issue;
    save.disabled=Boolean(issue);
    if(!issue)return {rows,a,b,selected:summary(selected),remaining:summary(remaining)};
  }

  function setSaving(value){
    saving=value;
    dialog.querySelectorAll('button,input').forEach(control=>{control.disabled=value;});
    save.textContent=value?'저장 중…':'단가 분리 저장';
  }

  async function submit(){
    if(!dialog.open || panel.hidden || saving || !canEdit())return;
    const plan=update();
    if(!plan)return;
    if(localStorage.getItem(SUPABASE_ENABLED_KEY)!=='1'){
      status.textContent='PDA 입고 단가 분리는 서버에 연결한 상태에서만 가능합니다.';
      return;
    }
    const priceText=price=>price.toLocaleString('ko-KR',{maximumFractionDigits:20});
    if(!confirm(`입고 단가를 두 그룹으로 분리할까요?\n선택 ${plan.selected} · ${priceText(plan.a)}원/kg\n나머지 ${plan.remaining} · ${priceText(plan.b)}원/kg`))return;
    const current=sources, ids=new Set(current.map(row=>row.id));
    setSaving(true);
    try{
      const token=personalServerWriteToken('transactions','update');
      const revision=await global.DBMTInventorySync?.beforeSave('pda-receipt-split');
      if(!dialog.open || current!==sources || !canEdit() || DBMTAuth.getSessionToken()!==token)return;
      if(!revision)throw new Error('최신 재고를 확인하지 못했습니다. 잠시 후 다시 저장해주세요.');
      if(transactionWritePending || productionWritePending || inventoryRefreshPromise ||
        (typeof _editTxnId!=='undefined' && ids.has(String(_editTxnId))) ||
        (typeof pdaRawReceiptEditRows!=='undefined' && pdaRawReceiptEditRows.some(row=>ids.has(String(row.id)))) ||
        current.some(row=>transactionPricePendingIds.has(row.id))){
        throw new Error('진행 중인 조회나 수정을 마친 뒤 다시 분리해주세요.');
      }
      const latest=new Map(userTransactions.map(row=>[String(row.id),row]));
      if(current.some(row=>!latest.has(row.id) || fingerprint(latest.get(row.id))!==row.snapshot)){
        throw new Error('입고 내역이 변경되었습니다. 거래 목록에서 다시 열어주세요.');
      }
      transactionWritePending++;
      ids.forEach(id=>transactionPricePendingIds.add(id));
      try{
        const result=assertPersonalServerResult(await sbRpc('dbmt_erp_split_pda_receipt_prices',{
          p_token:token,p_rows:plan.rows,p_selected_price:plan.a,p_remaining_price:plan.b,p_expected_revision:revision
        },{signal:AbortSignal.timeout(45000)}),'입고 단가를 분리하지 못했습니다.');
        if(DBMTAuth.getSessionToken()!==token)return;
        const saved=result.rows;
        if(!Array.isArray(saved) || saved.length<2 || !saved.every(row=>row?.id && DBMTPdaTransactionSummary.isRawReceipt(row)) ||
          new Set(saved.map(row=>row.id)).size!==saved.length ||
          DBMTPdaTransactionSummary.countBoxes(saved)!==current.reduce((sum,row)=>sum+row.boxes.length,0) ||
          saved.reduce((sum,row)=>sum+cents(row.weight),0)!==current.reduce((sum,row)=>sum+row.weight,0)){
          throw new Error('저장 결과를 확인할 수 없습니다. 거래 목록을 새로고침해주세요.');
        }
        const replaced=new Set([...ids,...saved.map(row=>String(row.id))]);
        userTransactions=[...userTransactions.filter(row=>!replaced.has(String(row.id))),...saved];
        transactions=[...EXCEL_TRANSACTIONS,...userTransactions];
        markLocalCoreChanged();
        safeLocalStorageSet('dbmt_user_transactions',JSON.stringify(userTransactions),true);
        closePdaTransactionDetails();
        renderTransactions();
        updateOutProductList();
        toast(`입고 단가 분리 완료 · 선택 ${plan.selected} / 나머지 ${plan.remaining}`);
      }finally{
        transactionWritePending--;
        ids.forEach(id=>transactionPricePendingIds.delete(id));
      }
    }catch(error){
      status.textContent=error?.name==='TimeoutError'?'응답 시간이 초과되었습니다. 다시 저장하기 전에 거래 목록을 새로고침해주세요.':String(error?.message||error);
    }finally{
      setSaving(false);
    }
  }

  body.addEventListener('change',event=>{if(event.target.matches('[data-pda-split-box]'))update();});
  panel.addEventListener('input',update);
  save.addEventListener('click',submit);
  global.DBMTPdaReceiptSplit={render};
})(window);
