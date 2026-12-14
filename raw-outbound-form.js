/* Stock selection for manual ERP shipments of PDA-managed raw materials. */
(function(){
  'use strict';
  const confirmed = new Set();

  function sourceId(stock){return String(stock?.stockRowId || '');}
  function isRaw(stock){return !!(stock?.erpRawSource || stock?._workOrderStockRows || confirmed.has(sourceId(stock)));}

  function totalBoxes(stocks){
    return stocks.every(stock=>Number.isSafeInteger(stock.stockBoxes))
      ? stocks.reduce((sum,stock)=>sum+stock.stockBoxes,0) : null;
  }

  function shipmentOptions(positive,transactions,map){
    const received = new Set(transactions.filter(t=>t.type==='입고' && t._pdaRawRequestId && t._pdaAction==='receive').map(sourceId));
    const datedSources=new Set(Object.values(map).filter(s=>s.stockArrivalDate&&s.stockRowId).map(bulkOutboundSourceKey));
    const markSource=s=>({...s,erpRawSource:received.has(sourceId(s))||isRaw(s),arrivalPartitioned:datedSources.has(bulkOutboundSourceKey(s))});
    const rows = positive.map(markSource);
    for(const [key,s] of Object.entries(map)){
      if(s.stock>0.01 || !sourceId(s) || (!received.has(sourceId(s)) && !confirmed.has(sourceId(s)))) continue;
      rows.push(markSource({...s,key,erpRawSource:true}));
    }
    return DBMTWorkOrderStockGroups.group(rows,transactions).map(group=>
      group._workOrderStockRows ? {...group,erpRawSource:true,stockBoxes:totalBoxes(group._workOrderStockRows)} : group
    ).filter(s=>!isRaw(s) || (s._workOrderStockRows || [s]).some(row=>
      Math.abs(row.stock)>0.004 || (Number.isInteger(row.stockBoxes) && row.stockBoxes!==0)));
  }

  function withBookBalances(stock, balances){
    if(!balances) return stock;
    const sources = (stock._workOrderStockRows || [stock]).map(s=>{
      const balance = balances.get(bulkOutboundSourceKey(s));
      if(!balance?.isPdaRaw){
        if(isRaw(s)) throw new Error('원료육 원본 재고가 변경되었습니다. 목록을 갱신한 뒤 다시 선택해주세요.');
        return s;
      }
      if(!Number.isFinite(balance.bookWeight) || (balance.bookBoxes!==null && !Number.isSafeInteger(balance.bookBoxes)))
        throw new Error('원료육 장부 재고를 확인하지 못했습니다. 다시 조회해주세요.');
      confirmed.add(sourceId(s));
      // Server balances cover all dates and arrivals at this site.
      if(s.arrivalPartitioned || balance.keepDatedStock) return {...s,erpRawSource:true};
      return {...s,erpRawSource:true,stock:balance.bookWeight,stockBoxes:balance.bookBoxes};
    });
    if(!stock._workOrderStockRows) return sources[0];
    return {...stock,erpRawSource:true,_workOrderStockRows:sources,
      stock:sources.reduce((sum,s)=>sum+Math.round(s.stock*100),0)/100,stockBoxes:totalBoxes(sources)};
  }

  function saved(scope){
    if(scope==='single'){
      clearTransactionForm({resetType:true});
      showTransactionSaveStatus('출고를 저장했습니다.');
    }else clearBulkOutbound();
    renderTransactions();updateProductList();updateOutProductList();
    toast('출고 저장 완료');
  }

  async function recover(scope){
    if(!window.DBMTRawOutboundSave?.pending(scope)) return false;
    if(!confirm('이전 출고 요청의 저장 결과를 다시 확인할까요?')) return true;
    try{
      const retry=DBMTRawOutboundSave.retry(scope);
      if(!retry)throw new Error('이전 요청 상태가 변경되었습니다. 거래목록에서 출고 내역을 확인해주세요.');
      await retry;
      saved(scope);
    }catch(error){toast(error.message || '이전 요청의 저장 결과를 확인해주세요.');}
    return true;
  }

  window.DBMTRawOutboundForm = {shipmentOptions,isRaw,withBookBalances,recover,saved};
})();
