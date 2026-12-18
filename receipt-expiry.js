// Derive the earliest use-by date per LOT without editing receipts or box scans.
(function(root){
  'use strict';
  const expiryText=/(^|\s*[/,;]\s*|\s+)소비\s*기한\s*[:：]?\s*(\d{4}[-./]\d{1,2}[-./]\d{1,2})(?!\d)/g;
  const lotKey=lot=>String(lot??'').trim().toUpperCase();
  const dateFor=(dates,lot)=>dates.get(lotKey(lot))||'';
  function iso(value){
    if(!value)return '';
    const parts=/^([1-9]\d{3})[-./](\d{1,2})[-./](\d{1,2})$/.exec(String(value).trim());
    if(!parts)return '';
    const [,year,month,day]=parts;
    const date=new Date(Date.UTC(+year,+month-1,+day));
    return date.getUTCMonth()===+month-1 && date.getUTCDate()===+day ? date.toISOString().slice(0,10) : '';
  }

  function withoutExpiry(value){
    const text=String(value||'').trim();
    if(!text.includes('소비'))return text;
    const rest=text.replace(expiryText,(match,prefix,day)=>iso(day)?'':match);
    return rest===text ? text : rest.replace(/^\s*[/,;]\s*/,'').trim();
  }
  function note(value,date){
    if(!date)return value||'';
    return [withoutExpiry(value),'소비기한: '+date].filter(Boolean).join(' / ');
  }

  // The PDA stores both GS1 15 (best before) and 17 (use by) in expdate.
  // Read the AI from the original scan, not a substring of the serial number.
  const scanned=new WeakMap();
  function barcodeKind(row,box){
    const source=box||row;
    const code=box?.barcode||row._pdaCode;
    if(!code)return '';
    const cached=scanned.get(source);
    if(cached?.code===code)return cached.kind;
    let kind='';
    try{
      const items=root.parseBarcode(code).parsedCodeItems;
      if(items.some(item=>item.ai==='17'))kind='소비기한';
      else if(items.some(item=>item.ai==='15'))kind='품질유지기한';
    }catch{ /* Legacy or non-GS1 scans have no confirmed date type. */ }
    scanned.set(source,{code,kind});
    return kind;
  }
  function barcodeLabel(row,box){
    const day=box?.expdate||row.expdate;
    return day?[barcodeKind(row,box),day].filter(Boolean).join(' '):'-';
  }

  function byLot(rows,asOfDate=''){
    const dates=new Map();
    for(const row of rows){
      if(row.type!=='입고'||row._pdaProvisional||row.deleted_at||row.deletedAt)continue;
      if(asOfDate){
        const received=iso(String(row.date||'').trim().split(/[T ]/)[0]);
        if(!received||received>asOfDate)continue;
      }
      const key=lotKey(row.lot);
      if(!key || /^(?:-+|미기록|미입력|없음|N\/A)$/.test(key))continue;
      let earliest='';
      for(const match of String(row.note||'').matchAll(expiryText)){
        const manual=iso(match[2]);
        if(manual && (!earliest || manual<earliest))earliest=manual;
      }
      // A corrected note replaces the original lookup for this receipt.
      if(!earliest)earliest=iso(row.meatwatchExpiryDate);
      const boxes=Array.isArray(row._pdaRawBoxes) && row._pdaRawBoxes.length ? row._pdaRawBoxes : [null];
      const scannedDay=iso(row.expdate);
      if(scannedDay || boxes.some(box=>box?.expdate)){
        for(const box of boxes){
          const day=box?.expdate ? iso(box.expdate) : scannedDay;
          if(!day || (earliest && day>=earliest))continue;
          if((row._pdaRawRequestId||row._pdaCode||box?.barcode) && barcodeKind(row,box)!=='소비기한')continue;
          earliest=day;
        }
      }
      if(earliest && (!dates.has(key)||earliest<dates.get(key)))dates.set(key,earliest);
    }
    return dates;
  }
  root.DBMTReceiptExpiry={byLot,dateFor,note,withoutExpiry,barcodeLabel};
})(window);
