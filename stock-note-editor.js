/* Inventory notes belong to the receipt, including all of its transferred balances. */
(function(root){
  'use strict';
  const el=id=>document.getElementById(id);
  let draft=null;

  function sourceRows(row){
    const members=DBMTStockReceiptView.members(row);
    const tracked=new Set(members.map(s=>String(s.stockRowId||'')).filter(Boolean));
    const legacy=new Set((row.legacyReceiptIds || [row.legacyReceiptId]).filter(Boolean).map(String));
    const sources=[];
    for(const t of userTransactions){
      if(t._pdaProvisional || t.deleted_at || !['입고','생산입고'].includes(t.type))continue;
      const id=String(t.id||''),stockRowId=String(t.stockRowId||'');
      if(!id || !(stockRowId ? tracked.has(stockRowId) : legacy.has(id)))continue;
      sources.push({id,stockRowId,stockNote:String(t.stockNote||''),_stockNoteEdited:t._stockNoteEdited===true});
    }
    if(sources.length!==tracked.size+legacy.size || new Set(sources.map(s=>s.stockRowId||s.id)).size!==sources.length)return [];
    return sources;
  }

  function open(index){
    if(!stockPersonalCan('view') || !stockCanAdjustCurrent()){toast('재고 비고는 현재 재고에서 수정할 수 있습니다.');return;}
    const row=stockQuerySnapshot?.rows[index];
    if(!row || stockSearchDirty || stockQuerySnapshot.filters.asOfDate){toast('현재 재고를 다시 조회해주세요.');return;}
    const sources=sourceRows(row);
    if(!sources.length){toast('원본 입고 내역을 확인할 수 없습니다. 재고를 새로고침해주세요.');return;}
    const dialog=el('stock-note-modal');
    if(dialog.open || el('stock-note-controls').disabled)return;
    const token=DBMTAuth.getSessionToken();
    const note=String(row.stockNote||'');
    draft={sources,token,note};
    dialog.noteIsCurrent=()=>activePageId()==='p-stock' && stockQuerySnapshot?.rows[index]===row &&
      !stockSearchDirty && stockPersonalCan('view') && stockCanAdjustCurrent() && DBMTAuth.getSessionToken()===token;
    dialog.oncancel=event=>{if(el('stock-note-controls').disabled)event.preventDefault();};
    dialog.onclose=()=>{
      if(dialog.open)return;
      draft=null;
      el('stock-note-value').value='';
      dialog.noteIsCurrent=null;
    };
    el('stock-note-context').textContent=[row.product, row.lot && '이력번호 '+row.lot,
      DBMTStockLocations.label(row.stockLocation),DBMTStockReceiptView.displayDate(row)].filter(Boolean).join(' · ');
    el('stock-note-scope').textContent=(sources.length>1 ? '묶음에 포함된 입고 '+sources.length+'건과' : '선택한 입고 건과')+
      ' 해당 입고에서 다른 지점으로 이동한 재고에 함께 적용됩니다.';
    el('stock-note-error').textContent='';
    const input=el('stock-note-value');
    input.value=note;
    dialog.showModal();
    input.select();
  }

  async function save(){
    const dialog=el('stock-note-modal'),controls=el('stock-note-controls');
    if(!dialog.open || controls.disabled || !draft)return;
    if(!dialog.noteIsCurrent()){
      dialog.close();toast('재고 조회 상태가 변경됐습니다. 다시 조회해주세요.');return;
    }
    const error=el('stock-note-error');
    const {sources,token,note}=draft;
    const next=el('stock-note-value').value.trim();
    if(next===note){dialog.close();return;}
    if(next.length>160){error.textContent='재고 비고는 160자 이내로 입력해주세요.';return;}
    if(transactionWritePending || productionWritePending || inventoryRefreshPromise || labelProductionRefreshPromise){
      error.textContent='진행 중인 저장이나 조회가 끝나면 다시 저장해주세요.';return;
    }
    if(_editTxnId || _editProdId){
      error.textContent='수정 중인 거래내역이나 생산일보를 먼저 저장하거나 초기화해주세요.';return;
    }
    error.textContent='';
    controls.disabled=true;
    transactionWritePending++;
    try{
      const result=await sbRpc('dbmt_erp_save_stock_note',{p_token:token,p_sources:sources,p_note:next});
      if(DBMTAuth.getSessionToken()!==token)return;
      if(!result?.ok)throw new Error(result?.message||'재고 비고를 저장하지 못했습니다.');
      const changed=new Map((result.rows||[]).map(t=>[String(t.id),t]));
      if(changed.size!==sources.length || sources.some(s=>{
        const t=changed.get(s.id);
        return !t || String(t.stockRowId||'')!==s.stockRowId || String(t.stockNote||'')!==next;
      }))throw new Error('저장 결과를 확인할 수 없습니다. 재고를 새로고침해주세요.');
      userTransactions=userTransactions.map(t=>changed.get(String(t.id))||t);
      transactions=[...EXCEL_TRANSACTIONS,...userTransactions];
      markLocalCoreChanged();
      safeLocalStorageSet('dbmt_user_transactions',JSON.stringify(userTransactions),true);
      dialog.close();
      if(activePageId()==='p-stock')renderStock();
      toast('재고 비고를 저장했습니다.');
    }catch(err){
      if(dialog.open && DBMTAuth.getSessionToken()===token)error.textContent=String(err?.message||err);
    }finally{
      transactionWritePending--;
      controls.disabled=false;
    }
  }
  root.DBMTStockNoteEditor={open,save};
})(window);
