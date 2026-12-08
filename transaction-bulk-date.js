(function(global){
  'use strict';

  // Keep the dates shown when the list was rendered for the server's conflict check.
  const visible = new Map();
  const limit = 500;
  let saving = false;

  function canEdit(){
    return typeof DBMTAuth === 'object' && DBMTAuth.isPersonal()
      && DBMTAuth.can('transactions','view') && DBMTAuth.can('transactions','update');
  }

  function checkedRows(){
    return Array.from(document.querySelectorAll('#t-body .txn-date-select-row:checked'), input=>visible.get(input.value)).filter(Boolean);
  }

  function updateControls(count){
    const all = document.getElementById('txn-date-select-all');
    const date = document.getElementById('txn-bulk-date');
    const available = visible.size > 0;
    document.getElementById('txn-bulk-date-toolbar').hidden = !available;
    document.getElementById('t-table').classList.toggle('txn-date-selectable',available);
    all.hidden = !available;
    all.disabled = saving;
    all.checked = available && count === visible.size;
    all.indeterminate = count > 0 && count < visible.size;
    document.getElementById('txn-bulk-date-count').textContent = String(count) + '건 선택' + (count > limit ? ' (한 번에 500건까지)' : '');
    date.disabled = saving || !count;
    document.getElementById('txn-bulk-date-save').disabled = saving || !count || count > limit || !date.value || !date.validity.valid;
  }

  function render(rows){
    visible.clear();
    if(canEdit()){
      for(const row of rows){
        if(isBulkDateEditableTransaction(row)){
          visible.set(String(row.id),{id:String(row.id),date:row.date});
        }
      }
    }
    document.getElementById('txn-bulk-date').value = '';
    updateControls(0);
  }

  function checkbox(row){
    if(!visible.has(String(row.id))) return '';
    const description = htmlEscape([row.date,row.trader,row.product,'거래 선택'].filter(Boolean).join(' '));
    return `<input type="checkbox" class="txn-date-select-row" value="${htmlEscape(row.id)}" aria-label="${description}" onchange="DBMTTransactionDateSelection.changed()">`;
  }

  function changed(){
    updateControls(checkedRows().length);
  }

  function selectAll(checked){
    if(saving) return;
    for(const input of document.querySelectorAll('#t-body .txn-date-select-row')) input.checked = checked;
    updateControls(checked ? visible.size : 0);
  }

  function clear(){
    selectAll(false);
    document.getElementById('txn-bulk-date').value = '';
  }

  async function submit(){
    if(saving || !canEdit()) return;
    const rows = checkedRows();
    const input = document.getElementById('txn-bulk-date');
    const date = input.value;
    if(!rows.length || rows.length > limit || !date || !input.validity.valid) return;
    const changedCount = rows.filter(row=>row.date !== date).length;
    if(!changedCount){toast('선택한 거래의 날짜가 모두 같습니다.');return;}
    if(inventoryRefreshPromise || transactionWritePending || rows.some(row=>String(_editTxnId) === row.id || transactionPricePendingIds.has(row.id))){
      toast('진행 중인 조회나 거래 수정을 마친 뒤 날짜를 변경해주세요.');
      return;
    }
    if(!confirm(`선택한 ${rows.length}건 중 ${changedCount}건의 거래일을 ${date}로 변경할까요?`)) return;
    const table = document.getElementById('t-table');
    const token = DBMTAuth.getSessionToken();
    saving = true;
    table.inert = true;
    updateControls(rows.length);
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

  global.DBMTTransactionDateSelection = {render,checkbox,changed,selectAll,clear,submit};
})(window);
