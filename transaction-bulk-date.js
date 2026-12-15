(function(global){
  'use strict';

  // Retain the displayed rows while live sync may replace the underlying ledger.
  const visible = new Map();
  const limit = 500;
  let saving = false;
  const el = id=>document.getElementById(id);

  function can(action){
    return typeof DBMTAuth === 'object' && DBMTAuth.isPersonal()
      && DBMTAuth.can('transactions','view') && DBMTAuth.can('transactions',action);
  }

  function checkedRows(){
    return Array.from(document.querySelectorAll('#t-body .txn-date-select-row:checked'), input=>visible.get(input.value)).filter(Boolean);
  }

  function isReceipt(row){
    return !!(row?._isUser && row.stockRowId && global.DBMTPdaTransactionSummary?.isRawReceipt(row));
  }

  function sourceRows(row){
    return row._pdaReceiptSummary ? row._pdaSummaryRows : [row];
  }

  function editHint(rows){
    if(global.DBMTOutboundEdit?.active()) return '출고 일괄 입력에서 수정을 마치거나 취소해주세요.';
    if(rows.some(isReceipt)) return 'PDA 입고는 날짜만 일괄 수정할 수 있습니다. 이력번호는 행의 수정에서 변경하세요.';
    if(rows.some(row=>row.type!=='출고')) return '선택 수정은 출고만 가능합니다.';
    if(rows.some(row=>row.date!==rows[0].date)) return '같은 날짜의 출고만 함께 수정할 수 있습니다.';
    return '';
  }

  function updateControls(rows){
    const count = rows.length;
    const update = can('update');
    const busy = saving || !!global.DBMTOutboundEdit?.active();
    const total = rows.reduce((n,row)=>n+sourceRows(row).length,0);
    const disabled = busy || !count || total > limit;
    const all = document.getElementById('txn-date-select-all');
    const date = document.getElementById('txn-bulk-date');
    const available = visible.size > 0;
    document.getElementById('txn-bulk-date-toolbar').hidden = !available;
    document.getElementById('t-table').classList.toggle('txn-date-selectable',available);
    all.hidden = !available;
    all.disabled = saving;
    all.checked = available && count === visible.size;
    all.indeterminate = count > 0 && count < visible.size;
    document.getElementById('txn-bulk-date-count').textContent = String(count) + '건 선택'
      + (total!==count ? ' (원본 '+total+'건)' : '') + (total > limit ? ' (한 번에 500건까지)' : '');
    date.hidden = date.labels[0].hidden = el('txn-bulk-date-save').hidden = el('txn-bulk-edit').hidden = !update;
    date.disabled = !update || busy || !count;
    el('txn-bulk-date-save').disabled = !update || disabled || !date.value || !date.validity.valid;
    const hint = update ? editHint(rows) : '';
    el('txn-bulk-hint').textContent = hint;
    el('txn-bulk-edit').disabled = !update || disabled || !!hint;
    el('txn-bulk-delete').hidden = !can('delete');
    el('txn-bulk-delete').disabled = el('txn-bulk-delete').hidden || disabled || rows.some(isReceipt);
  }

  function render(rows){
    visible.clear();
    if(can('update') || can('delete')){
      for(const row of rows){
        if(isBulkDateEditableTransaction(row) || (can('update') && isReceipt(row) && sourceRows(row).every(isReceipt))){
          visible.set(String(row.id),row);
        }
      }
    }
    document.getElementById('txn-bulk-date').value = '';
    updateControls([]);
  }

  function checkbox(row){
    if(!visible.has(String(row.id))) return '';
    const description = htmlEscape([row.date,row.trader,row.product,'거래 선택'].filter(Boolean).join(' '));
    return `<input type="checkbox" class="txn-date-select-row" value="${htmlEscape(row.id)}" aria-label="${description}" onchange="DBMTTransactionDateSelection.changed()">`;
  }

  function changed(){
    updateControls(checkedRows());
  }

  function selectAll(checked){
    if(saving) return;
    for(const input of document.querySelectorAll('#t-body .txn-date-select-row')) input.checked = checked;
    updateControls(checked ? Array.from(visible.values()) : []);
  }

  function clear(){
    selectAll(false);
    document.getElementById('txn-bulk-date').value = '';
  }

  async function submit(){
    if(saving || !can('update') || global.DBMTOutboundEdit?.active()) return;
    const selected = checkedRows();
    const rows = selected.flatMap(sourceRows);
    const input = document.getElementById('txn-bulk-date');
    const date = input.value;
    if(!rows.length || rows.length > limit || !date || !input.validity.valid) return;
    const changedCount = rows.filter(row=>row.date !== date).length;
    if(!changedCount){toast('선택한 거래의 날짜가 모두 같습니다.');return;}
    if(inventoryRefreshPromise || transactionWritePending || selected.some(row=>String(_editTxnId)===String(row.id))
        || rows.some(row=>String(_editTxnId) === String(row.id) || transactionPricePendingIds.has(String(row.id)))){
      toast('진행 중인 조회나 거래 수정을 마친 뒤 날짜를 변경해주세요.');
      return;
    }
    const detail = rows.some(isReceipt) ? '\nPDA 입고는 연결된 박스와 재고의 입고일도 함께 변경됩니다.' : '';
    if(!confirm(`선택한 ${rows.length}건 중 ${changedCount}건의 거래일을 ${date}로 변경할까요?${detail}`)) return;
    const table = document.getElementById('t-table');
    const token = DBMTAuth.getSessionToken();
    saving = true;
    table.inert = true;
    updateControls(selected);
    try{
      const count = await saveBulkTransactionDate(rows,date);
      if(DBMTAuth.getSessionToken() !== token) return;
      renderTransactions();
      toast(`거래 ${count}건의 날짜를 ${date}로 변경했습니다.`);
    }catch(error){
      if(DBMTAuth.getSessionToken() === token) toast(String(error?.message || '거래일을 변경하지 못했습니다.'));
    }finally{
      saving = false;
      table.inert = false;
      changed();
    }
  }

  function validateSelection(rows,action){
    if(!can(action)) throw Error('해당 거래 작업 권한이 없습니다.');
    const ids = new Set(rows.map(row=>String(row.id)));
    if(!rows.length || rows.length>limit || ids.size!==rows.length || !rows.every(isBulkDateEditableTransaction)){
      throw Error('처리할 거래를 1~500건 선택해주세요.');
    }
    if(inventoryRefreshPromise || transactionWritePending || productionWritePending ||
       ids.has(String(_editTxnId)) || rows.some(row=>transactionPricePendingIds.has(String(row.id)))){
      throw Error('진행 중인 저장이나 거래 수정을 먼저 마쳐주세요.');
    }
    if(action==='update' && rows.some(row=>row.type!=='출고' || row.date!==rows[0].date)){
      throw Error('같은 날짜의 출고만 함께 수정할 수 있습니다.');
    }
    return ids;
  }

  function edit(){
    if(saving || !can('update')) return;
    const rows = checkedRows();
    try{
      validateSelection(rows,'update');
      if(editHint(rows)) throw Error(editHint(rows));
      const originals = structuredClone(rows);
      global.DBMTOutboundEdit.open(originals,buildUpdates=>writeSelection(originals,buildUpdates));
      changed();
    }catch(error){toast(error.message);}
  }

  // Check the displayed originals against the latest rows, then pass that exact
  // ledger revision to the single server transaction. Do not mutate rows early.
  async function writeSelection(originals,buildUpdates){
    const action = buildUpdates ? 'update' : 'delete';
    const ids = validateSelection(originals,action);
    const token = personalServerWriteToken('transactions',action);
    const revision = await global.DBMTInventorySync?.beforeSave('selection');
    if(!revision || localStorage.getItem(SUPABASE_ENABLED_KEY)!=='1' || token!==DBMTAuth.getSessionToken()){
      throw Error('최신 거래내역을 확인할 수 없습니다. 다시 시도해주세요.');
    }
    validateSelection(originals,action);
    const latest = new Map(userTransactions.map(row=>[String(row.id),row]));
    const fingerprint = global.DBMTInventorySync.fingerprint;
    if(originals.some(row=>fingerprint(latest.get(String(row.id)))!==fingerprint(row))){
      throw Error('선택한 거래가 다른 곳에서 변경되었거나 삭제됐습니다. 다시 조회 후 선택해주세요.');
    }
    const updates = buildUpdates ? buildUpdates() : [];
    if(buildUpdates && !updates.length) throw Error('변경된 출고 내용이 없습니다.');
    if(updates.some(row=>!ids.has(String(row.id)) || row.type!=='출고' || row.date!==originals[0].date)){
      throw Error('선택한 출고 내역을 다시 확인해주세요.');
    }
    const deletes = buildUpdates ? [] : [...ids];
    const options = {inventoryRevision:revision,action:buildUpdates?'수정':'삭제'};
    transactionWritePending++;
    ids.forEach(id=>transactionPricePendingIds.add(id));
    try{
      const result = await supabaseSaveTransactionRows(updates,deletes,options);
      if(token!==DBMTAuth.getSessionToken()) return;
      const saved = new Map([...updates,...(result.updatedErpRawShipments||[])].map(row=>[String(row.id),row]));
      userTransactions = buildUpdates
        ? userTransactions.map(row=>saved.get(String(row.id)) || row)
        : userTransactions.filter(row=>!ids.has(String(row.id)));
      transactions = [...EXCEL_TRANSACTIONS,...userTransactions];
      markLocalCoreChanged();
      safeLocalStorageSet('dbmt_user_transactions',JSON.stringify(userTransactions),true);
      recordTransactionChange(updates,deletes,buildUpdates?[]:originals,options);
      renderTransactions();
      updateProductList();
      updateOutProductList();
      return updates.length || deletes.length;
    }finally{
      ids.forEach(id=>transactionPricePendingIds.delete(id));
      transactionWritePending--;
    }
  }

  async function removeSelected(){
    if(saving || !can('delete') || global.DBMTOutboundEdit?.active()) return;
    const rows = structuredClone(checkedRows());
    try{validateSelection(rows,'delete');}catch(error){toast(error.message);return;}
    const counts = new Map();
    for(const row of rows) counts.set(row.type,(counts.get(row.type)||0)+1);
    const summary = [...counts].map(([type,n])=>type+' '+n+'건').join(', ');
    const dates = [...new Set(rows.map(row=>row.date))].sort();
    const period = dates.length===1 ? dates[0] : dates[0]+' ~ '+dates.at(-1);
    if(!confirm('선택한 거래 '+rows.length+'건을 삭제할까요?\n'+period+' · '+summary+'\n삭제한 거래는 재고와 거래금액에서 제외됩니다.')) return;
    saving = true;
    el('t-table').inert = true;
    updateControls(rows);
    try{
      const count = await writeSelection(rows);
      if(count) toast('선택한 거래 '+count+'건을 삭제했습니다.');
    }catch(error){toast(error.message || '거래 삭제에 실패했습니다.');}
    finally{
      saving = false;
      el('t-table').inert = false;
      changed();
    }
  }

  global.DBMTTransactionDateSelection = {render,checkbox,changed,selectAll,clear,submit,edit,removeSelected,isReceipt};
})(window);
