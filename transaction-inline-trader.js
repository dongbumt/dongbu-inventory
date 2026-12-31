// A list correction changes the party only. Do not run the entry form's price lookup.
(function(global){
  'use strict';
  const el=id=>document.getElementById(id);
  const changed='거래내역이 변경되었습니다. 목록을 다시 조회하고 선택해주세요.';
  let saving=false;

  function editable(row){
    if(!row?._isUser || !row.id || row._prodId || row._receiptUseRows || row._isProdOut || row._isProdUse) return false;
    if(row._pdaRawRequestId) return DBMTPdaTransactionSummary.isRawReceipt(row) ||
      (row.type==='출고' && row._pdaAction==='ship' && !!row._pdaRawPackageId);
    if(row._pdaRequestId) return row.type==='출고' && !!row._pdaLabelId;
    return ['입고','출고','사용','생산입고'].includes(row.type) && !row._pdaAction && !row._manualSplitLabels;
  }

  function button(row){
    if(!editable(row)) return '';
    const name=htmlEscape(row.trader || '거래처 선택');
    return `<button type="button" class="txn-trader-change" aria-haspopup="dialog" aria-expanded="false"
      title="거래처 변경 · 단가 유지" onclick="DBMTTransactionTrader.open(this,${jsArg(row.id)})">${name}</button>`;
  }

  // Display rows can carry calculated expiry dates and notes. Only send ledger originals.
  function originals(id){
    const source=String(id).startsWith('pda-summary:') ? findPdaTransactionSummary(id)?._pdaSummaryRows : [{id}];
    if(!source?.length) throw Error(changed);
    const byId=new Map(userTransactions.map(row=>[String(row.id),row]));
    const rows=source.map(item=>byId.get(String(item.id)));
    if(!rows.every(editable)) throw Error(changed);
    if(rows.length>500) throw Error('한 번에 원본 거래 500건까지 수정할 수 있습니다.');
    const editing=new Set([...pdaShipmentEditRows,...pdaRawReceiptEditRows].map(row=>String(row.id)));
    editing.add(String(_editTxnId));
    if(global.DBMTOutboundEdit?.active() || rows.some(row=>editing.has(String(row.id)) || transactionPricePendingIds.has(String(row.id)))){
      throw Error('진행 중인 거래 수정을 먼저 마쳐주세요.');
    }
    return rows;
  }

  function session(){
    return DBMTAuth.can('transactions','view') && DBMTAuth.can('transactions','update') && DBMTAuth.getSessionToken();
  }

  // A raw note/price save gets its server audit stamp on the next sync. Check
  // every business field and continue with the refreshed original, stamp included.
  function fingerprint(row){
    return DBMTInventorySync.fingerprint(row._pdaRawRequestId && row._pdaAction==='ship'
      ? {...row,_serverAudit:undefined} : row);
  }

  function open(button,id){
    const token=session();
    if(!token || saving) return;
    let rows;
    try{rows=originals(id);}catch(error){toast(error.message);return;}
    const first=rows[0];
    if(button.textContent!==(first.trader || '거래처 선택')){toast(changed);return;}
    const snapshots=new Map(rows.map(row=>[String(row.id),fingerprint(row)]));
    const candidates=getTxnTraderSearchRows(first.type);
    const boxes=DBMTPdaTransactionSummary.countBoxes(rows);
    const editor=document.createElement('div');
    editor.id='txn-trader-editor';
    editor.popover='auto';
    editor.setAttribute('role','dialog');
    editor.setAttribute('aria-label','거래처 변경');
    editor.innerHTML=`<strong>${boxes>1?boxes+'박스 전체 · ':''}거래처 선택 시 바로 저장</strong>
      <input type="search" autocomplete="off" aria-label="거래처 검색" placeholder="거래처 검색"
        role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="txn-trader-options">
      <div id="txn-trader-options" role="listbox" aria-label="거래처 검색 결과"></div>`;
    const input=editor.querySelector('input'),list=editor.lastElementChild;
    let results=[],active=-1;
    const key=value=>String(value).toLowerCase().replace(/\s+/g,'');
    function highlight(index){
      active=index;
      for(const [i,option] of Array.from(list.children).entries()){
        option.classList.toggle('active',i===index);
        option.setAttribute('aria-selected',String(i===index));
      }
      if(index<0) input.removeAttribute('aria-activedescendant');
      else {
        input.setAttribute('aria-activedescendant',list.children[index].id);
        list.children[index].scrollIntoView({block:'nearest'});
      }
    }
    function search(){
      const q=key(input.value);
      results=candidates.filter(row=>!q || key(txnTraderSearchText(row)).includes(q));
      const exact=q ? results.findIndex(row=>key(row.name)===q) : -1;
      if(exact>0) results.unshift(...results.splice(exact,1));
      list.innerHTML=results.slice(0,80).map((row,i)=>
        `<div id="txn-trader-option-${i}" role="option" class="txn-trader-option" data-index="${i}">
          <strong>${htmlEscape(row.name)}</strong><span>${htmlEscape(txnTraderOptionDetail(row.info))}</span></div>`
      ).join('') || '<div class="txn-trader-empty">검색 결과 없음</div>';
      list.scrollTop=0;
      highlight(exact>=0 || (q && results.length===1) ? 0 : -1);
      position();
    }
    function choose(index){
      const selected=results[index];
      if(!selected || saving || !editor.matches(':popover-open')) return;
      editor.hidePopover();
      if(selected.name===first.trader || token!==session()) return;
      void save({id,token,snapshots},selected);
    }
    input.oninput=search;
    input.onkeydown=event=>{
      if(event.isComposing || event.keyCode===229) return;
      if(event.key==='Enter'){
        event.preventDefault();
        choose(active);
      }else if(event.key==='Escape'){
        event.preventDefault();
        editor.hidePopover();
        button.focus({preventScroll:true});
      }else if(results.length && (event.key==='ArrowDown'||event.key==='ArrowUp')){
        event.preventDefault();
        const last=list.children.length-1;
        highlight(event.key==='ArrowDown'?Math.min(last,active+1):active<0?last:Math.max(0,active-1));
      }
    };
    list.onmousedown=event=>event.preventDefault();
    list.onclick=event=>{
      const option=event.target.closest('[role=option]');
      if(option) choose(Number(option.dataset.index));
    };

    // Keep the list out of the table's scroll clipping, including on its last row.
    const rect=button.getBoundingClientRect();
    function position(){
      const below=innerHeight-rect.bottom,above=rect.top;
      const up=below<310 && above>below;
      editor.style.maxHeight=Math.max(100,(up?above:below)-10)+'px';
      editor.style.left=Math.max(8,Math.min(rect.left,innerWidth-editor.offsetWidth-8))+'px';
      editor.style.top=(up?rect.top-editor.offsetHeight-3:rect.bottom+3)+'px';
    }
    button.after(editor);
    button.setAttribute('aria-expanded','true');
    editor.onAnchorScroll=()=>{
      const current=button.getBoundingClientRect();
      if(Math.abs(rect.top-current.top)>1 || Math.abs(rect.left-current.left)>1) editor.hidePopover();
    };
    editor.ontoggle=()=>{
      if(editor.matches(':popover-open')) return;
      button.setAttribute('aria-expanded','false');
      editor.remove();
    };
    editor.onfocusout=event=>{
      if(event.relatedTarget && !editor.contains(event.relatedTarget))editor.hidePopover();
    };
    editor.showPopover();
    search();
    input.focus({preventScroll:true});
  }

  document.addEventListener('scroll',event=>{
    const editor=el('txn-trader-editor');
    if(editor?.matches(':popover-open') && !editor.contains(event.target)) editor.onAnchorScroll();
  },true);

  function refreshList(){
    // A PDA receipt may now belong to another group. Never transfer its selection to a different set of boxes.
    const checked=new Set(Array.from(el('t-body').querySelectorAll('.txn-date-select-row:checked'),input=>input.value));
    const date=el('txn-bulk-date').value;
    renderTransactions();
    if(!checked.size) return;
    for(const input of el('t-body').querySelectorAll('.txn-date-select-row')){
      if(!input.value.startsWith('pda-summary:') && checked.has(input.value)) input.checked=true;
    }
    el('txn-bulk-date').value=date;
    global.DBMTTransactionDateSelection?.changed();
  }

  async function save({id,token,snapshots},selected){
    saving=true;
    const table=el('t-table');
    table.inert=true;
    try{
      const inventoryRevision=await DBMTInventorySync.beforeSave('inline-trader');
      if(token!==session() || inventoryRevision===false) return;
      if(!inventoryRevision || localStorage.getItem(SUPABASE_ENABLED_KEY)!=='1') throw Error('서버 연결을 확인하고 다시 시도해주세요.');
      const rows=originals(id);
      if(rows.length!==snapshots.size || rows.some(row=>snapshots.get(String(row.id))!==fingerprint(row))) throw Error(changed);
      const partner=getTxnTraderSearchRows(rows[0].type).find(row=>row.name===selected.name && row.info.id===selected.info.id);
      if(!partner) throw Error('거래처 정보를 다시 확인해주세요.');
      const updates=rows.map(row=>{
        const next={...row,trader:partner.name};
        // PDA corrections resolve the registered IDs on the server and require the original metadata.
        if(!row._pdaRequestId && !row._pdaRawRequestId){
          if('traderId' in row) next.traderId=partner.info.id || '';
          if('businessPartnerId' in row) next.businessPartnerId=partner.info.id || '';
        }
        return next;
      });
      const options={action:'수정',inventoryRevision};
      transactionWritePending++;
      snapshots.forEach((_,key)=>transactionPricePendingIds.add(key));
      try{
        const result=await supabaseSaveTransactionRows(updates,[],options);
        if(token!==session()) return;
        const saved=new Map([...updates,...(result.updatedRawReceipts||[]),...(result.updatedPdaShipments||[]),
          ...(result.updatedErpRawShipments||[])].map(row=>[String(row.id),row]));
        userTransactions=userTransactions.map(row=>saved.get(String(row.id)) || row);
        transactions=[...EXCEL_TRANSACTIONS,...userTransactions];
        markLocalCoreChanged();
        safeLocalStorageSet('dbmt_user_transactions',JSON.stringify(userTransactions),true);
        recordDataChange({menu:'거래내역',action:'수정',target:rows[0].product,refId:rows[0].id,
          summary:`${rows[0].type} ${rows.length}건 거래처 변경 · ${rows[0].trader || '미지정'} → ${partner.name}`});
      }finally{
        snapshots.forEach((_,key)=>transactionPricePendingIds.delete(key));
        transactionWritePending--;
      }
      refreshList();
      renderPdaTransactionDetails();
      toast('거래처 변경 완료 · '+partner.name+' · 단가와 금액 유지');
    }catch(error){
      if(token===session())toast(error.message || '거래처 변경에 실패했습니다.');
    }finally{
      saving=false;
      table.inert=false;
    }
  }

  global.DBMTTransactionTrader={button,open};
})(window);
