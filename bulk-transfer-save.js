/* Keep an unconfirmed transfer's UUID and payload across retries in this tab. */
(function(){
  'use strict';
  let sending = false;

  function storageKey(){
    const user = window.DBMTAuth?.auditIdentity?.()?.userId;
    return user ? 'dbmt_bulk_transfer_' + user : '';
  }

  function readRequest(key){
    return key ? JSON.parse(sessionStorage.getItem(key) || 'null') : null;
  }

  function pending(){
    const request = readRequest(storageKey());
    if(!request) return null;
    const {date,fromLocation,toLocation} = request.rows[0];
    return {date,fromLocation,toLocation,count:request.rows.length};
  }

  function makeRequest(draft){
    const id = crypto.randomUUID();
    const rows = draft.rows.map(({stock,weight,boxCount,note},index)=>{
      const price = Number(stock.price) || 0;
      return {
        id:'tx_move_' + id + '_' + (index+1), type:'재고이동', date:draft.date,
        stockLocation:draft.fromLocation, fromLocation:draft.fromLocation, toLocation:draft.toLocation,
        product:stock.product, lot:stock.lot || '', origin:stock.origin || '', packunit:stock.packunit || '',
        proddate:stock.proddate || '', stockProddate:stock.proddate || '',
        labelProductId:stock.labelProductId || '', productCode:stock.productCode || '',
        nationalPartCode:stock.nationalPartCode || '', nationalPartName:stock.nationalPartName || '',
        taxType:stock.taxType || '', brand:stock.brand || '', grade:stock.grade || '',
        factoryNo:stock.factoryNo || '', storage:stock.storage || '', trader:'',
        stockRowId:stock.stockRowId || '', stockNote:stock.stockNote || '',
        sourceStockKey:stock.sourceStockKey,
        transferSourceLedgerKey:stock.key, stockArrivalDate:stock.stockArrivalDate || '',
        stockTrackingVersion:stock.stockRowId ? '1' : '', weight, boxCount, note:note || '',
        stockUnitPrice:price, price, amount:Math.round(price * weight), _isUser:true
      };
    });
    return {id,rows};
  }

  async function verifySourceBalances(token,rows){
    const lots = new Set(rows.map(row=>row.lot.trim()));
    const snapshot = await sbRpc('dbmt_erp_get_transfer_lot_snapshot',{p_token:token,p_lots:[...lots]});
    assertPersonalServerResult(snapshot,'이동할 원본 재고를 조회하지 못했습니다.');
    if(!Array.isArray(snapshot.transactions) || !snapshot.legacyRevision) throw new Error('서버의 재고 조회 결과를 확인해주세요.');
    // Historical stock allocation is independent for each LOT. Include all matching
    // receipts and movements, including those without an explicit price or pack size.
    const history = snapshot.transactions;
    const moveDate = rows[0].date;
    const dates = new Set([moveDate]);
    for(const txn of history){
      const date = stockLedgerDateKey(txn.date);
      if(date > moveDate) dates.add(date);
    }
    for(const asOfDate of Array.from(dates).sort()){
      const map = DBMTStockLedger.calculate(history,{asOfDate});
      for(const [index,row] of rows.entries()){
        const stock = map[row.transferSourceLedgerKey];
        // A manual move debits all requested kg, even below zero. Never move
        // a missing source or overdraw known boxes on this or a later date.
        if(!stock || (row.boxCount !== null && stock.stockBoxes !== null && row.boxCount > stock.stockBoxes)){
          const balance = stock ? Number(stock.stock).toFixed(2)+' KG · '+stockPickerBoxLabel(stock) : '0 KG';
          const receipt=row.stockArrivalDate ? ' · 지점 입고일 '+row.stockArrivalDate : '';
          throw new Error((index+1)+'번째 항목 · '+row.product+' · LOT '+(row.lot || '미기록')+receipt+' · '+asOfDate+' 출발 지점 재고는 '+balance+'입니다. 이동일자와 출발 재고·박스수를 확인해주세요.');
        }
      }
    }
    return snapshot;
  }

  function validateReceipt(request,result){
    const expected = new Set(request.rows.map(row=>row.id));
    if(result?.ok !== true || result.transactions !== expected.size || !Array.isArray(result.rows)) return false;
    for(const row of result.rows){
      if(!row || !expected.delete(row.id)) return false;
    }
    // Previously saved rows may have since been edited or deleted in the ERP.
    return expected.size === 0 || result.alreadySaved === true;
  }

  function reconcile(request,result,source){
    const ids = new Set(request.rows.map(row=>row.id));
    // Reuse the selected LOTs that authorized this transfer unless another
    // local write has started or changed inventory since the snapshot was requested.
    const useSnapshot = source && !result.alreadySaved && source.revision===localCoreRevision
      && transactionWritePending===1 && !productionWritePending && !_editTxnId && !_editProdId;
    const base = useSnapshot ? userTransactions.filter(row=>!source.lots.has(String(row.lot || '').trim()))
      .concat(source.rows.map(row=>({...row,date:String(row.date || '').replaceAll('/','-')}))) : userTransactions;
    userTransactions = base.filter(row=>!ids.has(String(row.id))).concat(result.rows);
    transactions = [...EXCEL_TRANSACTIONS,...userTransactions];
    markLocalCoreChanged();
    safeLocalStorageSet('dbmt_user_transactions',JSON.stringify(userTransactions),true);
    if(!result.alreadySaved) recordTransactionChange(result.rows);
    renderTransactions();
    updateProductList();
    updateOutProductList();
  }

  async function send(key,token,request,retrying,source){
    if(sending) throw new Error('재고이동을 저장 중입니다.');
    sending = true;
    transactionWritePending++;
    try{
      const result = await sbRpc('dbmt_erp_save_stock_transfer_batch',{
        p_token:token,p_request_id:request.id,p_rows:request.rows,
        ...(request.legacyRevision ? {p_legacy_revision:request.legacyRevision} : {})
      });
      if(result?.ok === false){
        const denied = new Error(result.message || '재고이동을 저장할 수 없습니다.');
        denied.code = result.code;
        denied.rejected = true;
        throw denied;
      }
      if(!validateReceipt(request,result)) throw new Error('서버 저장 응답을 확인할 수 없습니다.');
      if(storageKey() !== key || DBMTAuth.getSessionToken() !== token) throw new Error('로그인 상태가 변경되었습니다.');
      reconcile(request,result,source);
      sessionStorage.removeItem(key);
      return result;
    }catch(error){
      // A server-reported validation error rolls back the whole request. Network
      // failures and malformed acknowledgments may follow a successful commit.
      const authError = ['permission_denied','session_expired','42501','28000'].includes(error.code)
        || [401,403].includes(error.status);
      const rejected = error.rejected || (error.status >= 400 && error.status < 500
        && error.status !== 408 && Boolean(error.code));
      if(rejected && !(retrying && authError)){
        sessionStorage.removeItem(key);
        throw error;
      }
      const unconfirmed = new Error('재고이동 저장 결과를 확인해주세요. 같은 요청으로 다시 확인합니다. ' + error.message);
      unconfirmed.uncertain = true;
      throw unconfirmed;
    }finally{
      transactionWritePending--;
      sending = false;
    }
  }

  async function persistBulkInventoryTransfer(draft){
    const token = personalServerWriteToken('transactions','create');
    const key = storageKey();
    if(!key) throw new Error('재고이동을 등록할 사용자 정보를 확인해주세요.');
    if(readRequest(key)) throw new Error('이전 재고이동 저장 결과를 먼저 확인해주세요.');
    const request = makeRequest(draft);
    const revision = inventoryRefreshBlocked() ? null : localCoreRevision;
    const snapshot = await verifySourceBalances(token,request.rows);
    request.legacyRevision = snapshot.legacyRevision;
    const source = {revision,rows:snapshot.transactions,lots:new Set(request.rows.map(row=>row.lot.trim()))};
    if(storageKey() !== key || DBMTAuth.getSessionToken() !== token) throw new Error('로그인 상태가 변경되었습니다.');
    if(sending || readRequest(key)) throw new Error('이전 재고이동 저장 결과를 먼저 확인해주세요.');
    sessionStorage.setItem(key,JSON.stringify(request));
    return send(key,token,request,false,source);
  }

  function retry(){
    const key = storageKey(), request = readRequest(key);
    if(!request) return null;
    return send(key,personalServerWriteToken('transactions','create'),request,true);
  }

  window.persistBulkInventoryTransfer = persistBulkInventoryTransfer;
  window.DBMTBulkTransferSave = {pending,retry};
})();
