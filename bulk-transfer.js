/* ERP 거래내역 > 재고이동 일괄 입력 */
(function(){
  'use strict';
  const maxRows = 500;
  const el = id=>document.getElementById('bulk-transfer-'+id);
  const rows = ()=>Array.from(el('tbody').rows);
  const hasMovableWeight = weight=>Number(weight)>=0.01-0.000001;
  const pending = ()=>window.DBMTBulkTransferSave?.pending() || null;
  let activeFrom = '';
  let busy = false;
  let owner;
  let generation = 0;
  let cachedLedgerOptions;
  let cachedMoveInventory;

  function setStatus(message, isError=false){
    const status = el('status');
    status.textContent = message;
    status.hidden = !message;
    status.dataset.error = String(isError);
  }

  function syncControls(){
    const previous = pending();
    el('fields').disabled = busy || Boolean(previous);
    el('save-btn').disabled = busy;
    el('save-btn').textContent = busy ? '서버 확인 중…' : (previous ? '이전 이동 저장 확인' : '재고이동 일괄 저장');
  }

  function readDraft(){
    return {
      date:el('date').value, fromLocation:el('from').value, toLocation:el('to').value,
      rows:rows().map(row=>({
        key:row._transferStock?.key || '', stock:row._transferStock || null,
        search:row.querySelector('.bulk-transfer-stock').value.trim(),
        weight:row.querySelector('.bulk-transfer-weight').value,
        boxCount:row.querySelector('.bulk-transfer-boxes').value,
        note:row.querySelector('.bulk-transfer-note').value.trim()
      }))
    };
  }

  function updateTotal(){
    const selected = readDraft().rows.filter(row=>row.key);
    let cents = 0, boxes = 0, unknown = 0;
    for(const row of selected){
      cents += Math.round((Number(row.weight)||0)*100);
      if(row.boxCount==='') unknown++;
      else boxes += Number(row.boxCount)||0;
    }
    const counts = [];
    if(!unknown || unknown < selected.length) counts.push(boxes.toLocaleString()+'박스');
    if(unknown) counts.push('박스수 미기록 '+unknown+'건');
    el('total').textContent = selected.length+'건 · '+(cents/100).toFixed(2)+' KG · '+counts.join(' · ');
  }

  function addRows(count){
    const body = el('tbody');
    if(body.rows.length+count>maxRows){
      setStatus('한 번에 500행까지 입력할 수 있습니다.', true);
      return;
    }
    for(let i=0;i<count;i++){
      const row = body.insertRow();
      row.innerHTML = `<td><div class="bulk-transfer-picker">
        <input class="bulk-transfer-stock" data-picker-context="bulk-transfer" placeholder="재고 품목 검색" aria-label="재고 품목" autocomplete="off">
        <button type="button" class="btn btn-sm btn-secondary bulk-transfer-search">검색</button></div><div class="bulk-transfer-stock-meta"></div></td>
        <td class="bulk-transfer-lot">-</td><td class="bulk-transfer-balance">-</td>
        <td><input type="number" min="0" step="1" class="bulk-transfer-boxes" aria-label="이동 박스수" placeholder="미기록"></td>
        <td><input type="number" min="0.01" step="0.01" class="bulk-transfer-weight" aria-label="이동 중량(KG)" placeholder="0.00"></td>
        <td><input class="bulk-transfer-note" aria-label="이동 비고" maxlength="500" placeholder="선택 입력"></td>
        <td><button type="button" class="btn btn-danger btn-sm bulk-transfer-remove" aria-label="행 제거">제거</button></td>`;
    }
  }

  function resetRows(){
    el('tbody').replaceChildren();
    addRows(5);
    updateTotal();
  }

  function hasEntries(){
    return readDraft().rows.some(row=>row.key || row.search || row.weight || row.boxCount || row.note);
  }

  function clear(){
    if(!hasEntries() || confirm('입력한 재고이동 항목을 모두 비울까요?')){
      resetRows();
      setStatus('');
    }
  }

  function setRoute(from, to){
    const locations = getKnownStockLocations();
    if(!locations.includes(from)) from = STOCK_LOCATION_DEFAULT;
    el('from').innerHTML = stockLocationOptionsHtml(from,false,'',locations);
    activeFrom = el('from').value;
    const destinations = locations.filter(location=>location!==activeFrom);
    const destination = destinations.includes(to) ? to : destinations[0];
    el('to').innerHTML = stockLocationOptionsHtml(destination,false,'',destinations);
  }

  function changeFrom(){
    const from = el('from').value;
    if(activeFrom===from) return;
    if(hasEntries() && !confirm('출발 지점을 바꾸면 입력한 이동 항목이 비워집니다. 변경할까요?')){
      el('from').value = activeFrom;
      return;
    }
    resetRows();
    setRoute(from,el('to').value);
    setStatus('');
  }

  function ledgerOptions(keepKey=''){
    const map = getStockMap();
    if(cachedLedgerOptions?.map===map && cachedLedgerOptions.keepKey===keepKey) return cachedLedgerOptions.options;
    const options = Object.entries(map)
      .filter(([key,stock])=>stock.product && (hasMovableWeight(stock.stock) ||
        (keepKey instanceof Set ? keepKey.has(key) : key===keepKey)))
      .map(([key,stock])=>({
        ...stock, key,
        sourceStockKey:bulkOutboundKeyFromValues(stock.product,stock.lot,stock.origin,stock.packunit,
          stock.proddate,stock.price,stock.stockLocation,stock.stockRowId,stock.stockArrivalDate),
        transferSourceLedgerKey:key
      }))
      .sort((a,b)=>String(a.product).localeCompare(String(b.product),'ko') ||
        String(a.lot||'').localeCompare(String(b.lot||''),'ko') ||
        String(a.origin||'').localeCompare(String(b.origin||''),'ko') ||
        String(a.stockLocation||'').localeCompare(String(b.stockLocation||''),'ko') ||
        String(a.proddate||'').localeCompare(String(b.proddate||'')) || (a.price||0)-(b.price||0));
    cachedLedgerOptions = {map,keepKey,options};
    return options;
  }

  function isBatchMove(t){
    return t?.type==='재고이동' && Boolean(t.transferBatchId);
  }

  function moveInventory(){
    const date=stockLedgerDateKey(el('date').value);
    const currentMap=getStockMap();
    if(cachedMoveInventory?.date===date && cachedMoveInventory.currentMap===currentMap) return cachedMoveInventory;
    const result={date,currentMap,stocks:new Map(),error:''};
    try{
      if(!date) throw Error('이동일자를 입력해주세요.');
      // Opening balances have no historical date. They remain usable for today's
      // transfers while future postings still belong to their own business dates.
      const datedMap=EXCEL_STOCK.length && date===localDateString()
        ? DBMTStockLedger.calculate(userTransactions.filter(txn=>stockLedgerDateKey(txn.date)<=date),
            {openingStock:EXCEL_STOCK,products:labelProducts})
        : getStockMap(date);
      const receiptDates=new Map();
      for(const txn of userTransactions){
        if((txn.type!=='입고' && txn.type!=='생산입고') || txn._pdaProvisional===true) continue;
        const receiptKey=txn.stockRowId || DBMTStockLedger.receiptKey(txn);
        const receiptDate=stockLedgerDateKey(txn.date);
        if(receiptDate && (!receiptDates.has(receiptKey) || receiptDate<receiptDates.get(receiptKey))) receiptDates.set(receiptKey,receiptDate);
      }
      // A selected receipt may have been depleted by another transaction since
      // the picker opened. Keep its exact source for the pre-save recheck.
      const selectedKeys=new Set(rows().map(row=>row._transferStock?.key).filter(Boolean));
      for(const stock of ledgerOptions(selectedKeys)){
        const dated=datedMap[stock.key];
        result.stocks.set(stock.key,{...stock,currentWeight:stock.stock,currentBoxes:stock.stockBoxes,
          existsOnDate:Boolean(dated),stock:dated?.stock ?? 0,stockBoxes:dated ? dated.stockBoxes : 0,
          transferReceiptDate:stock.stockArrivalDate || receiptDates.get(stock.stockRowId || stock.key) || stock.inboundDate || ''});
      }
    }catch(error){
      result.error=error.message;
    }
    cachedMoveInventory=result;
    return result;
  }

  function receiptDatesLabel(stock){
    return [stock.transferReceiptDate && '입고일 '+stock.transferReceiptDate,
      stock.proddate && '생산일 '+stock.proddate].filter(Boolean).join(' · ');
  }

  function stockOptions(input){
    const current = input.closest('tr');
    const selected = new Set(rows().filter(row=>row!==current).map(row=>row._transferStock?.key).filter(Boolean));
    const from = el('from').value;
    const inventory=moveInventory();
    if(inventory.error) setStatus(inventory.error,true);
    return Array.from(inventory.stocks.values()).filter(stock=>hasMovableWeight(stock.stock) && hasMovableWeight(stock.currentWeight) && normalizeStockLocation(stock.stockLocation)===from &&
      isStockProductSelectable(stock) && !selected.has(stock.key));
  }

  function showBalance(row,stock){
    const cell=row.querySelector('.bulk-transfer-balance');
    cell.textContent=Number(stock.stock).toFixed(2)+' KG · '+stockPickerBoxLabel(stock);
    if(Math.abs(stock.currentWeight-stock.stock)>0.000001 || stock.currentBoxes!==stock.stockBoxes){
      const current=document.createElement('div');
      current.textContent='현재 '+Number(stock.currentWeight).toFixed(2)+' KG · '+stockPickerBoxLabel({stockBoxes:stock.currentBoxes});
      cell.append(current);
    }
  }

  function sourceIssue(stock,boxes,date){
    const details=[stock.product,stock.lot && 'LOT '+stock.lot,receiptDatesLabel(stock)].filter(Boolean).join(' · ');
    if(!stock.existsOnDate) return details+' · '+date+' 이동일 재고는 0.00 KG입니다. 입고일과 이동일을 확인해주세요.';
    if(boxes!=null && stock.stockBoxes!=null && boxes>stock.stockBoxes) return details+' · '+date+' 이동일 재고는 '+stock.stockBoxes+'박스입니다. 이동 박스수를 확인해주세요.';
    if(boxes!=null && stock.currentBoxes!=null && boxes>stock.currentBoxes) return details+' · 현재 재고는 '+stock.currentBoxes+'박스입니다. 이동 박스수를 확인해주세요.';
    return '';
  }

  function changeDate(){
    const inventory=moveInventory();
    let message=inventory.error;
    rows().forEach((row,index)=>{
      if(!row._transferStock) return;
      const stock=inventory.stocks.get(row._transferStock.key);
      if(!stock){
        row.querySelector('.bulk-transfer-balance').textContent='-';
        message ||= (index+1)+'번째 행 · 출발 지점의 현재 재고를 다시 확인해주세요.';
        return;
      }
      showBalance(row,stock);
      const issue=sourceIssue(stock,parseOptionalBoxCount(row.querySelector('.bulk-transfer-boxes').value),inventory.date);
      if(issue && !message) message=(index+1)+'번째 행 · '+issue;
    });
    setStatus(message,Boolean(message));
  }

  function selectStock(input, stock){
    const row = input.closest('tr');
    row._transferStock = stock;
    input.dataset.stockKey = stock.key;
    input.value = stock.product;
    const brand = txnStockPickerProductMeta(stock).brand;
    row.querySelector('.bulk-transfer-stock-meta').textContent = [brand,stock.origin,stock.packunit,receiptDatesLabel(stock),stock.stockNote].filter(Boolean).join(' · ');
    row.querySelector('.bulk-transfer-lot').textContent = stock.lot || '-';
    showBalance(row,stock);
    row.querySelector('.bulk-transfer-boxes').value = stock.stockBoxes!=null && stock.currentBoxes!=null ? Math.max(0,Math.min(stock.stockBoxes,stock.currentBoxes)) : '';
    row.querySelector('.bulk-transfer-weight').value = Math.min(stock.stock,stock.currentWeight).toFixed(2);
    updateTotal();
    setStatus('');
  }

  function clearSelection(row){
    row._transferStock = null;
    delete row.querySelector('.bulk-transfer-stock').dataset.stockKey;
    row.querySelector('.bulk-transfer-stock-meta').textContent = '';
    row.querySelector('.bulk-transfer-lot').textContent = '-';
    row.querySelector('.bulk-transfer-balance').textContent = '-';
    row.querySelector('.bulk-transfer-boxes').value = '';
    row.querySelector('.bulk-transfer-weight').value = '';
  }

  function init(){
    const previous = pending();
    if(!el('tbody').rows.length) resetRows();
    if(!el('date').value) el('date').value = localDateString();
    if(previous) el('date').value = previous.date;
    setRoute(previous?.fromLocation || activeFrom || STOCK_LOCATION_DEFAULT,
      previous?.toLocation || el('to').value || STOCK_LOCATION_SECONDARY);
    if(previous) setStatus('이전 재고이동 '+previous.count+'건의 저장 결과를 확인해주세요.');
    syncControls();
  }

  function sessionChanged(){
    const card = el('card');
    if(!card) return;
    const auth = window.DBMTAuth;
    const current = auth?.auditIdentity?.().userId || auth?.getSessionToken?.() || '';
    card.hidden = Boolean(auth && !auth.can('transactions','create'));
    const mode = document.querySelector('[data-txn-mode="transfer"]');
    if(mode){
      mode.hidden = card.hidden;
      if(mode.hidden && mode.getAttribute('aria-pressed')==='true') selectTxnEntryMode('single');
    }
    if(owner!==undefined && owner!==current){
      generation++;
      busy = false;
      activeFrom = '';
      el('tbody').replaceChildren();
      el('date').value = '';
      el('from').replaceChildren();
      el('to').replaceChildren();
      setStatus('');
      if(typeof txnStockPickerTargetInput!=='undefined' && txnStockPickerTargetInput?.dataset?.pickerContext==='bulk-transfer') closeTxnStockPicker(false);
    }
    owner = current;
    if(!card.hidden && el('body').style.display!=='none') init();
  }

  function validate(draft){
    const {date,fromLocation,toLocation} = draft;
    if(!date || el('date').validity.badInput) throw Error('이동일자를 입력해주세요.');
    if(!fromLocation || !toLocation || fromLocation===toLocation) throw Error('서로 다른 출발 지점과 도착 지점을 선택해주세요.');
    const inventory=moveInventory();
    if(inventory.error) throw Error(inventory.error);
    const selected = new Set(), items = [];
    for(const [index,row] of draft.rows.entries()){
      const prefix = (index+1)+'번째 행 · ';
      const currentRow = el('tbody').rows[index];
      if(currentRow.querySelector('.bulk-transfer-weight').validity.badInput) throw Error(prefix+'이동 중량을 숫자로 입력해주세요.');
      if(currentRow.querySelector('.bulk-transfer-boxes').validity.badInput) throw Error(prefix+'박스수는 0 이상의 정수로 입력해주세요.');
      if(!row.key && !row.search && !row.weight && !row.boxCount && !row.note) continue;
      const stock = inventory.stocks.get(row.key);
      if(!stock || !isStockProductSelectable(stock) || normalizeStockLocation(stock.stockLocation)!==fromLocation) throw Error(prefix+'출발 지점의 현재 재고를 검색해 선택해주세요.');
      const identityFields = ['product','lot','origin','packunit','labelProductId','brand','grade','factoryNo','proddate','price'];
      if(identityFields.some(field=>stock[field]!==row.stock[field])) throw Error(prefix+'선택한 재고 정보가 변경되었습니다. 재고를 다시 선택해주세요.');
      if(selected.has(row.key)) throw Error(prefix+'이미 선택한 재고입니다.');
      const weight = Number(row.weight), boxCount = parseOptionalBoxCount(row.boxCount);
      if(!Number.isFinite(weight) || weight<=0 || Math.abs(weight*100-Math.round(weight*100))>0.000001) throw Error(prefix+'이동 중량은 0보다 크게, 소수 둘째 자리까지 입력해주세요.');
      if(Number.isNaN(boxCount)) throw Error(prefix+'박스수는 0 이상의 정수로 입력해주세요.');
      const issue=sourceIssue(stock,boxCount,date);
      if(issue) throw Error(prefix+issue);
      if(row.note.length>500) throw Error(prefix+'비고는 500자까지 입력해주세요.');
      selected.add(row.key);
      items.push({stock,weight,boxCount,note:row.note});
    }
    if(!items.length) throw Error('이동할 재고를 한 건 이상 선택해주세요.');
    if(items.length>maxRows) throw Error('한 번에 500행까지 저장할 수 있습니다.');
    return {date,fromLocation,toLocation,rows:items};
  }

  async function save(){
    if(busy) return;
    const session = generation;
    const previous = pending();
    try{
      let draft;
      if(!previous){
        if(await globalThis.DBMTInventorySync?.beforeSave('transfer')===false || session!==generation || busy)return;
        draft = validate(readDraft());
        const route = DBMTStockLocations.label(draft.fromLocation)+' → '+DBMTStockLocations.label(draft.toLocation);
        const overdrawn=draft.rows.filter(({stock,weight})=>weight>Math.min(stock.stock,stock.currentWeight)+0.000001);
        const warning=overdrawn.length ? '\n중량을 초과한 '+overdrawn.length+'건은 출발 지점 재고가 마이너스로 반영됩니다.' : '';
        if(!confirm(route+' 재고이동 '+draft.rows.length+'건을 일괄 저장할까요?'+warning)) return;
      }
      busy = true;
      syncControls();
      setStatus('서버에서 재고이동을 확인하고 있습니다.');
      if(previous){
        const attempt = DBMTBulkTransferSave.retry();
        if(!attempt) throw Error('이전 요청 상태가 변경되었습니다. 거래목록에서 재고이동 내역을 확인해주세요.');
        await attempt;
      }else{
        await persistBulkInventoryTransfer(draft);
      }
      if(generation!==session) return;
      resetRows();
      setStatus('재고이동 '+(previous?.count || draft.rows.length)+'건을 저장했습니다.');
    }catch(error){
      if(generation!==session) return;
      const message = error?.message || '재고이동을 저장하지 못했습니다.';
      setStatus(message+(pending() ? ' ‘이전 이동 저장 확인’을 눌러 결과를 확인해주세요.' : ''),true);
    }finally{
      if(generation===session){
        busy = false;
        syncControls();
      }
    }
  }

  const body = el('tbody');
  el('date')?.addEventListener('change',changeDate);
  body?.addEventListener('click',event=>{
    const target = event.target.closest('button');
    if(!target) return;
    const row = target.closest('tr');
    if(target.classList.contains('bulk-transfer-remove')){
      row.remove();
      if(!body.rows.length) addRows(1);
      updateTotal();
    }else if(target.classList.contains('bulk-transfer-search')){
      const input = row.querySelector('.bulk-transfer-stock');
      openTxnStockPicker(input.dataset.stockKey ? '' : input.value,input);
    }
  });
  body?.addEventListener('input',event=>{
    if(event.target.matches('.bulk-transfer-stock')) clearSelection(event.target.closest('tr'));
    if(!event.target.matches('.bulk-transfer-note')) updateTotal();
    setStatus('');
  });
  body?.addEventListener('keydown',event=>{
    if(!event.target.matches('.bulk-transfer-stock')) return;
    if(event.key==='Enter' || event.key==='F4' || (event.altKey && event.key==='ArrowDown')){
      event.preventDefault();
      openTxnStockPicker(event.target.dataset.stockKey ? '' : event.target.value,event.target);
    }
  });

  function refreshBalances(){
    if(!busy && !pending() && rows().some(row=>row._transferStock))changeDate();
  }
  window.DBMTBulkTransfer = {init,sessionChanged,ledgerOptions,isBatchMove,stockOptions,selectStock,readDraft,addRows,clear,changeFrom,refreshBalances};
  window.saveBulkTransfer = save;
})();
