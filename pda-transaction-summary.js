/* Display-only aggregation. Original box transactions remain the stock ledger. */
(function(global){
  'use strict';
  const fields=['date','type','traderId','trader','product','labelProductId','packunit','lot','origin','storage','brand','factoryNo','grade','note','_productionCostStatus'];
  const transferFields=fields.filter(field=>field!=='labelProductId');
  const number=value=>Number.isFinite(Number(value))?Number(value):0;
  function identity(row){
    if(row._pdaRequestId&&row._pdaLabelId)return ['product',row._pdaRequestId];
    if(row._pdaRawRequestId&&row._pdaRawPackageId)return ['raw',row._pdaRawRequestId];
    return null;
  }
  function isOutboundBox(row){return row.type==='출고'&&Boolean(identity(row));}
  function isRawReceipt(row){return row.type==='입고'&&Boolean(row._pdaRawRequestId)&&row._pdaAction==='receive';}
  function isTransfer(row){return row.type==='재고이동'&&row._pdaAction==='transfer';}
  function productionDate(row){return String(row.proddate||row.stockProddate||row.mfgdate||'').trim();}
  function transferKey(row,locationForRow){
    const production=productionDate(row);
    const site=global.DBMTStockLocations?.key||((value)=>String(value||'').trim());
    const from=site(row.fromLocation||locationForRow(row)),to=site(row.toLocation);
    if(!row.date||!row.product||!String(row.lot||'').trim()||!production||!from||!to)return null;
    // Separate scans and stock rows of the same lot can share a display line.
    // Package and ledger identities remain on the original rows for drill-down.
    const productId=row.labelProductId||row.productId||row.productCode||'';
    return JSON.stringify(['transfer',row._pdaRawRequestId?'raw':'product',from,to,production,
      String(productId),number(row.price),String(row.stockNote||'').trim(),
      ...transferFields.map(field=>String(row[field]??'').trim())]);
  }
  function boxCount(row){return row.boxCount==null||row.boxCount===''?(Array.isArray(row._pdaRawBoxes)?row._pdaRawBoxes.length:1):number(row.boxCount);}
  function countBoxes(rows){return rows.reduce((total,row)=>total+(isOutboundBox(row)||isRawReceipt(row)||isTransfer(row)?boxCount(row):0),0);}
  function stockIdentity(row){
    // Pending labels have a temporary source per box, not real inventory rows yet.
    if(row._pdaRequestId&&(row._pdaProvisional||row._productionCostStatus==='pending'||String(row.stockRowId||'').startsWith('stock_pending_')))return ['pending'];
    if(row.stockRowId)return ['row',String(row.stockRowId)];
    return ['legacy',String(row.sourceStockKey||''),String(row.stockProddate||row.proddate||''),number(row.stockUnitPrice)];
  }
  function sourceNote(row){
    let value=String(row.stockNote||'').trim();
    [row.samsung?.vendorName||row.samsungVendorName,row.samsung?.spec||row.samsungSpec].forEach(part=>{
      part=String(part||'').trim();if(part&&!value.includes(part))value=[value,part].filter(Boolean).join(' / ');
    });
    return value;
  }
  function note(row){
    const text=row._pdaReceiptSummary?row._pdaReceiptNote:[...new Set([row.note,row._pdaStockNote??row.stockNote].map(value=>String(value||'').trim()).filter(Boolean))].join(' / ');
    return row._receiptExpiry ? global.DBMTReceiptExpiry.note(text,row._receiptExpiry) : text;
  }
  function group(rows,locationForRow=row=>row.stockLocation||'가공장',sourceRows=rows){
    const groups=new Map(),result=[];
    const expiry=global.DBMTReceiptExpiry;
    const dates=expiry?.byLot(sourceRows);
    function display(row){
      const date=dates && row.type==='입고' && expiry.dateFor(dates,row.lot);
      return date ? {...row,_receiptExpiry:date} : row;
    }
    const notes=new Map();
    for(const row of sourceRows){
      if(!row.stockRowId||!['입고','생산입고'].includes(row.type))continue;
      const value=sourceNote(row);
      if(row.type==='생산입고'||value)notes.set(String(row.stockRowId),value);
    }
    for(const row of rows){
      const receipt=isRawReceipt(row),transfer=isTransfer(row);
      if(!receipt&&!transfer&&!isOutboundBox(row)){result.push(row);continue;}
      let key;
      if(transfer)key=transferKey(row,locationForRow);
      else if(receipt)key=JSON.stringify(['raw-receipt',row.date||'',row.traderId||'',row.trader||'',row.labelProductId||row.productId||'',row.product||'',row.lot||'',number(row.price)]);
      else key=JSON.stringify([...identity(row),stockIdentity(row),...fields.map(field=>String(row[field]??'')),locationForRow(row),number(row.price)]);
      if(!key){result.push(row);continue;}
      let summary=groups.get(key);
      if(!summary){
        summary={...row,id:'pda-summary:'+row.id,weight:0,boxCount:0,amount:0,_pdaSummaryRows:[],
          _pdaStockNote:transfer?row.stockNote:notes.has(String(row.stockRowId))?notes.get(String(row.stockRowId)):sourceNote(row)};
        if(receipt){summary._pdaReceiptSummary=true;delete summary._pdaRawBoxes;}
        if(transfer){delete summary._pdaRawBoxes;delete summary._pdaLabelId;delete summary._pdaCode;}
        groups.set(key,summary);result.push(summary);
      }
      summary._pdaSummaryRows.push(row);
      summary.weight=(Math.round(summary.weight*100)+Math.round(number(row.weight)*100))/100;
      summary.boxCount+=boxCount(row);
      // Sum the saved per-box amounts; rounding the combined weight can differ.
      summary.amount+=number(row.amount);
    }
    return result.map(row=>{
      if(isTransfer(row)&&row._pdaSummaryRows?.length===1)return row._pdaSummaryRows[0];
      if(row._pdaReceiptSummary){
        if(row._pdaSummaryRows.length===1)return display(row._pdaSummaryRows[0]);
        // Mixed display metadata must not imply all receipts came from the first source.
        for(const field of ['origin','storage','brand','factoryNo','grade','packunit','stockLocation']){
          row[field]=[...new Set(row._pdaSummaryRows.map(item=>String(item[field]||'').trim()).filter(Boolean))].join(' / ');
        }
        row._pdaReceiptNote=[...new Set(row._pdaSummaryRows.map(item=>{
          const text=note({...item,_pdaStockNote:notes.has(String(item.stockRowId))?notes.get(String(item.stockRowId)):sourceNote(item)});
          return dates && expiry.dateFor(dates,item.lot) ? expiry.withoutExpiry(text) : text;
        }).filter(Boolean))].join(' / ');
        return display(row);
      }
      return row._pdaSummaryRows?.length===1
        ? (row._pdaStockNote?{...row._pdaSummaryRows[0],_pdaStockNote:row._pdaStockNote}:row._pdaSummaryRows[0]):display(row);
    });
  }
  global.DBMTPdaTransactionSummary={group,isOutboundBox,isRawReceipt,isTransfer,productionDate,boxCount,countBoxes,note};
})(window);
