/* Display-only PDA receipt totals. Original stock rows remain the targets of writes. */
(function(root){
  'use strict';
  const members=row=>row._inventoryStockRows||[row];
  const arrivalDate=row=>row.stockArrivalDate||row.inboundDate||row.originalInboundDate||row.factoryProductionDate||'';
  function displayDate(row){
    const arrival=arrivalDate(row);
    // Only factory receipts supply a production date. A lot can span several production runs.
    const produced=row.factoryProductionDate;
    return produced && produced!==arrival ? arrival+' ('+produced+')' : arrival;
  }
  const amount=row=>Number.isFinite(row._inventoryAmount)?row._inventoryAmount:
    Math.round((Number(row.stock)||0)*(Number(row.price)||0));
  const hasNegative=row=>members(row).some(source=>source.stock<-.005 || source.stockBoxes<0);
  const boxText=(value,missing='박스 미기록')=>value===null||value===undefined||value===''||!Number.isSafeInteger(Number(value))?
    missing:Number(value).toLocaleString('ko-KR');
  function groupRows(rows,transactions=[],asOfDate=''){
    const expiry=root.DBMTReceiptExpiry;
    const byLot=expiry?.byLot(transactions,asOfDate);
    // Only ignore the automatic date in the PDA receipt grouping key. Keep
    // distinct stock notes and the original receipt records used for edits.
    const receipts=byLot?.size ? transactions.map(t=>{
      if(t.type!=='입고'||t._pdaAction!=='receive'||!t._pdaRawRequestId||!t.note||!expiry.dateFor(byLot,t.lot))return t;
      const note=expiry.withoutExpiry(t.note);
      return note===t.note ? t : {...t,note};
    }) : transactions;
    return root.DBMTWorkOrderStockGroups.group(rows,receipts).map(row=>{
      if(byLot?.size && !row.factoryProductionDate && (row.source==='입고'||row.source==='재고이동')){
        const receiptExpiry=expiry.dateFor(byLot,row.lot);
        if(receiptExpiry)row={...row,receiptExpiry};
      }
      if(!row._workOrderStockRows)return row;
      const sources=row._workOrderStockRows;
      const summary={...row,inboundDate:sources[0].inboundDate||'',_inventoryStockRows:sources,
        _inventoryAmount:sources.reduce((sum,source)=>sum+amount(source),0)};
      for(const field of ['total_in','total_use','total_out','total_adjust','stock']){
        summary[field]=sources.reduce((sum,source)=>sum+Math.round((Number(source[field])||0)*100),0)/100;
      }
      // Signed box balances must stay visible, including production/PDA shortages.
      summary.stockBoxes=sources.some(source=>boxText(source.stockBoxes,'')==='')?null:
        sources.reduce((sum,source)=>sum+Number(source.stockBoxes),0);
      return summary;
    });
  }
  function filterRows(rows,filters={}){
    const ledger=globalThis.DBMTStockLedger;
    const query=String(filters.query||'').trim();
    const candidates=ledger.filterRows(rows,{...filters,status:'',query:''});
    return candidates.filter(row=>{
      const available=row.stock>.01||hasNegative(row);
      if(filters.status==='재고'&&!available)return false;
      if(filters.status==='소진'&&available)return false;
      return !query||displayDate(row).includes(query)||row.receiptExpiry?.includes(query)||ledger.filterRows(members(row),{query,status:''}).length>0;
    });
  }
  function summarize(rows){
    return {count:rows.length,totalWeight:rows.reduce((sum,row)=>sum+Math.round((Number(row.stock)||0)*100),0)/100,
      totalAmount:rows.reduce((sum,row)=>sum+amount(row),0)};
  }
  root.DBMTStockReceiptView={groupRows,members,arrivalDate,displayDate,filterRows,summarize,amount,hasNegative,boxText};
})(window);
