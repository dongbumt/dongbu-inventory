/* Shared read-only stock ledger used by the ERP and mobile admin.
 * Keep allocation, valuation, row identities and optional box counts here.
 * Inputs are snapshots; calculations never modify transactions or products.
 */
(function(root){
'use strict';
const STOCK_LOCATION_DEFAULT = '가공장';
function normProdDate(v){
  if(!v) return '';
  const s = String(v).trim().replace(/\//g,'-');
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if(!m) return s;
  return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;
}

function priceKey(value){
  return String(value ?? '').trim().replace(/\s+/g, '').toLowerCase();
}

function priceProductKey(value){
  let text = String(value ?? '').trim();
  text = text.replace(/\s+\d+(?:\.\d+)?\s*(?:kg|KG|㎏)\s*$/i, '');
  text = text.replace(/\s*\[[^\]]*\]\s*$/, '');
  text = text.replace(/\s*\(작업\)\s*$/i, '');
  return priceKey(text);
}

function samePriceText(a, b){
  return priceKey(a) === priceKey(b);
}

function samePriceProductText(a, b){
  return priceProductKey(a) === priceProductKey(b);
}

function normalizeOriginName(value){
  const compact = String(value ?? '').trim().replace(/\s+/g, '');
  const table = {
    '미국':'미국산', '미국산':'미국산', 'usa':'미국산', 'us':'미국산',
    '호주':'호주산', '호주산':'호주산',
    '국내':'국내산', '국산':'국내산', '한국':'국내산', '국내산':'국내산',
    '덴마크산':'덴마크', '독일산':'독일', '스페인산':'스페인',
    '오스트리아산':'오스트리아', '칠레산':'칠레'
  };
  return table[compact.toLowerCase()] || table[compact] || compact;
}

function originKey(value){
  return priceKey(normalizeOriginName(value));
}

function sameOriginText(a, b){
  return originKey(a) === originKey(b);
}

function normalizeStockLocation(value){
  const name = String(value || '').trim();
  return (root.DBMTStockLocations?.key(name) ?? name) || STOCK_LOCATION_DEFAULT;
}

function stockLocationKey(value){
  return priceKey(normalizeStockLocation(value));
}

function getTxnStockLocation(t){
  return normalizeStockLocation(t?.stockLocation || t?.location || '');
}

function parseAppNumber(value){
  if(typeof value === 'number') return Number.isFinite(value) ? value : 0;
  return Number(String(value ?? '').replace(/,/g, '').trim()) || 0;
}

function stockPriceKey(value){
  const n = parseAppNumber(value);
  return n ? String(Math.round(n)) : '0';
}

function stockDateKey(value){
  const s = normProdDate(value || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : String(value || '').trim();
}

function stockMapKey(product, lot, price, origin='', packunit='', proddate='', stockLocation='', stockRowId=''){
  if(stockRowId) return ['row', encodeURIComponent(String(stockRowId)), stockLocationKey(stockLocation)].join('|');
  return [
    String(product||'').trim(),
    String(packunit||'').trim(),
    String(lot||'').trim(),
    originKey(origin||''),
    stockPriceKey(price),
    stockDateKey(proddate || ''),
    stockLocationKey(stockLocation)
  ].join('|');
}

function sameStockIdentity(row, product, lot, origin='', packunit='', stockPrice='', proddate='', stockLocation=''){
  const packText = String(packunit || '').trim();
  const priceText = parseAppNumber(stockPrice);
  const prodDateText = stockDateKey(proddate || '');
  const locationText = stockLocation ? stockLocationKey(stockLocation) : '';
  return (samePriceText(row.product, product) || samePriceProductText(row.product, product)) &&
    (!packText || samePriceText(row.packunit || '', packText)) &&
    String(row.lot||'').trim() === String(lot||'').trim() &&
    (!origin || sameOriginText(row.origin, origin)) &&
    (!priceText || stockPriceKey(row.price) === stockPriceKey(priceText)) &&
    (!prodDateText || stockDateKey(row.proddate || '') === prodDateText) &&
    (!locationText || stockLocationKey(row.stockLocation || '') === locationText);
}

function getTxnUnitPrice(t){
  const price = parseAppNumber(t?.price);
  // Transfer notes are descriptive. Even a zero-cost scan has a recorded price.
  if(t?.type==='재고이동' && t._pdaAction==='transfer') return price;
  if(price > 0) return price;
  const notePrice = String(t?.note||'').match(/(?:단가|입고단가)\s*[:：]?\s*([\d,]+)/);
  if(notePrice) return parseAppNumber(notePrice[1]);
  const weight = parseAppNumber(t?.weight);
  const amount = parseAppNumber(t?.amount);
  return weight > 0 && amount > 0 ? Math.round(amount / weight) : 0;
}

function getStockTxnProddate(t){
  const explicit = t?.stockProddate || t?.sourceProddate || t?.proddate || '';
  if(explicit) return stockDateKey(explicit);
  return String(t?.type || '') === '생산입고' ? stockDateKey(t?.date || '') : '';
}

function receiptKey(t){
  return stockMapKey(t.product,t.lot,getTxnUnitPrice(t),t.origin,t.packunit,getStockTxnProddate(t),getTxnStockLocation(t),t.stockRowId);
}

function arrivalKey(baseKey, date){
  return date ? baseKey+'|arrival|'+date : baseKey;
}

function selectedArrival(txn){
  if(typeof txn.stockArrivalDate==='string')return txn.stockArrivalDate;
  return /\|arrival\|(\d{4}-\d{2}-\d{2})$/.exec(txn.transferSourceLedgerKey || txn.sourceStockKey || '')?.[1];
}

// A saved picker key can point to a display group or another receipt. Only
// recover a legacy arrival suffix when it belongs to this row at this site.
function inputStockKey(stock, savedKey=stock.sourceStockKey){
  if(!stock.stockRowId)return savedKey || stock.key || '';
  const base=receiptKey(stock);
  const sourceStockKey=[savedKey,stock.key].find(key=>typeof key==='string' && key.startsWith(base+'|arrival|'));
  return arrivalKey(base,selectedArrival({stockArrivalDate:stock.stockArrivalDate,sourceStockKey}));
}

function packageIds(txn){
  if(txn._pdaLabelId)return ['label:'+txn._pdaLabelId];
  if(Array.isArray(txn._pdaRawBoxes) && txn._pdaRawBoxes.length){
    return txn._pdaRawBoxes.filter(box=>box?.id).map(box=>'raw:'+box.id);
  }
  return txn._pdaRawPackageId ? ['raw:'+txn._pdaRawPackageId] : [];
}

// A grouped raw move may collect boxes from several different arrival dates.
// Replay individual boxes only when their counts and weights reconcile exactly.
function packagePostings(entry){
  const t=entry.t;
  const boxes=t._pdaRawBoxes;
  if(!Array.isArray(boxes) || boxes.length<2 || !['재고이동','출고','사용'].includes(t.type))return [entry];
  if(boxes.length!==parseOptionalBoxCount(t.boxCount) || boxes.some(box=>!box?.id || !(parseAppNumber(box.weight)>0)))return [entry];
  if(new Set(boxes.map(box=>box.id)).size!==boxes.length)return [entry];
  const weight=boxes.reduce((sum,box)=>sum+parseAppNumber(box.weight),0);
  if(Math.abs(weight-parseAppNumber(t.weight))>0.000001)return [entry];
  const price=getTxnUnitPrice(t);
  return boxes.map(box=>({...entry,t:{...t,_pdaRawBoxes:undefined,_pdaRawPackageId:box.id,weight:parseAppNumber(box.weight),price,boxCount:1}}));
}

// Keep the historical receipt/price allocation intact. Within each source and
// location, attribute its postings to original stock and dated transfer receipts.
const allocationFields=['stock','total_in','total_use','total_out','total_adjust','total_in_amount',
  'inbound_weight','inbound_amount','produced_weight','produced_amount'];
function allocationOf(bucket={}){
  const result={stockBoxes:bucket.stockBoxes===null ? null : bucket.stockBoxes || 0};
  for(const field of allocationFields) result[field]=bucket[field] || 0;
  return result;
}

function allocateArrivals(groups, before, bucket, txn, day, selected){
  const destination=txn.type==='재고이동' && normalizeStockLocation(txn.toLocation)===bucket.stockLocation;
  let slices=groups.get(bucket);
  if(!slices){
    if(!destination || !day)return;
    slices=new Map();
    if(allocationFields.some(k=>before[k]) || before.stockBoxes)slices.set('',before);
    groups.set(bucket,slices);
  }
  const slice=date=>{
    if(!slices.has(date))slices.set(date,allocationOf());
    return slices.get(date);
  };
  const ordered=[...slices.keys()].sort((a,b)=>(a||bucket.originalInboundDate||bucket.inboundDate||'').localeCompare(b||bucket.originalInboundDate||bucket.inboundDate||'') || a.localeCompare(b));
  // A saved empty string explicitly selects the original receipt. Older
  // transactions have no selection and debit oldest available stock first.
  const receipt=txn.type==='입고'||txn.type==='생산입고';
  const target=destination ? day : receipt ? '' : selected;
  const active=ordered.filter(key=>Math.abs(slices.get(key).stock)>0.000001 || slices.get(key).stockBoxes>0);
  const defaultKey=target ?? active[0] ?? ordered[0] ?? '';
  const keys=target!==undefined ? [target] : active.length ? active : [defaultKey];
  const quantity=bucket.stock-before.stock;
  const postings=[];
  if(quantity>=0 || keys.length===1){
    postings.push([defaultKey,quantity]);
  }else{
    let remainder=-quantity;
    for(const key of keys){
      const used=Math.min(remainder,Math.max(0,slice(key).stock));
      if(used>0)postings.push([key,-used]);
      remainder-=used;
      if(remainder<=0)break;
    }
    if(remainder>0)postings.push([defaultKey,-remainder]);
  }
  for(const [key,amount] of postings){
    const part=slice(key);
    part.stock+=amount;
    for(const field of allocationFields.slice(1)){
      const delta=bucket[field]-before[field];
      if(delta)part[field]+=postings.length===1 ? delta : Math.sign(delta)*Math.abs(amount);
    }
  }

  // An unknown count on another arrival must not overwrite a known one.
  if(isWeightOnlyMovement(txn))return;
  if(txn.type==='박스기준'){
    const baseline=parseOptionalBoxCount(txn.boxCountAfter);
    if(Number.isSafeInteger(baseline)){
      if(keys.length===1)slice(defaultKey).stockBoxes=baseline;
      else{
        // A historical count applied to the whole location. Retain known boxes
        // where possible; individual counts cannot be inferred across unknown bins.
        let remaining=baseline;
        const unknown=[];
        for(const key of keys){
          const part=slice(key);
          if(part.stockBoxes===null){unknown.push(part);continue;}
          part.stockBoxes=Math.min(remaining,Math.max(0,part.stockBoxes));
          remaining-=part.stockBoxes;
        }
        if(unknown.length===1)unknown[0].stockBoxes=remaining;
        else if(!unknown.length)slice(defaultKey).stockBoxes+=remaining;
        else if(!remaining)unknown.forEach(part=>{part.stockBoxes=0;});
      }
    }
  }else{
    const count=labelMergeDelta(txn)||parseOptionalBoxCount(txn.boxCount);
    // Split only this aggregate's share of a posting. If the old allocation
    // crosses different receipt identities its per-source boxes can be unknown.
    const knownDelta=before.stockBoxes!==null && bucket.stockBoxes!==null;
    const observed=bucket.stockBoxes-before.stockBoxes;
    const direction=destination||receipt||txn.type==='재고조정'&&quantity>=0 ? 1 : -1;
    if(!knownDelta || observed!==0){
      if(!Number.isSafeInteger(count) || !knownDelta && selected===undefined && bucket.stockBoxes===null){
        for(const [key] of postings)slice(key).stockBoxes=null;
      }else{
        const delta=knownDelta ? observed : direction*count;
        if(delta>=0 || keys.length===1){
          const part=slice(defaultKey);
          if(part.stockBoxes!==null)part.stockBoxes+=delta;
        }else{
          let remaining=-delta;
          for(const key of keys){
            const part=slice(key);
            if(part.stockBoxes===null){remaining=0;break;}
            const take=Math.min(remaining,Math.max(0,part.stockBoxes));
            part.stockBoxes-=take;
            remaining-=take;
            if(!remaining)break;
          }
          if(remaining)slice(defaultKey).stockBoxes=null;
        }
      }
    }
  }
  const counts=[...slices.values()].map(part=>part.stockBoxes);
  bucket.stockBoxes=counts.includes(null) ? null : counts.reduce((a,b)=>a+b,0);
}

function stockLedgerDateKey(value){
  const date = normProdDate(String(value || '').trim().split(/[T ]/)[0]);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : '';
}

function parseOptionalBoxCount(value){
  if(value === null || value === undefined || String(value).trim() === '') return null;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : NaN;
}

// Only protected label mergers carry signed box counts. Other transactions
// still require a non-negative count and derive direction from the movement.
function labelMergeDelta(t){
  return t?.type==='재고조정' && Number(t.weight)===0 && t._labelWeightSplitId &&
    t._labelWeightSplitId===t._labelWeightMergeId && /^-[1-9][0-9]?$/.test(String(t.boxCount))
    ? Number(t.boxCount) : 0;
}

// 박스수가 없거나 0인 출고·재고조정은 중량만 바꾼다. 미기록 박스수는 그대로 둔다.
function isWeightOnlyMovement(txn){
  return (txn.type==='출고' || txn.type==='재고조정') && (parseOptionalBoxCount(txn.boxCount) ?? 0)===0;
}

function productionStockNote(row){
  let note = String(row?.note || row?.stockNote || '').trim();
  const legacy = productionLegacySamsung(row);
  [legacy?.vendorName, legacy?.spec].map(value=>String(value || '').trim()).filter(Boolean).forEach(value=>{
    if(!note.includes(value)) note = [note, value].filter(Boolean).join(' / ');
  });
  return note;
}

function productionLegacySamsung(row){
  if(row?.samsung && typeof row.samsung === 'object') return {...row.samsung};
  if(!row?.samsungVendorId && !row?.samsungProductRowId && !row?.samsungVendorName && !row?.samsungSpec) return null;
  return {
    vendorId:row.samsungVendorId || '', vendorName:row.samsungVendorName || '',
    productRowId:row.samsungProductRowId || '', productId:row.samsungProductId || '',
    productName:row.samsungProductName || '', spec:row.samsungSpec || ''
  };
}

function normalizeLabelProductTaxType(value){
  return String(value || '').trim() === '과세' ? '과세' : '면세';
}

function calculate(transactions, options={}){
  const userTransactions = transactions;
  const EXCEL_STOCK = options.openingStock || [];
  const labelProducts = options.products || [];
  const asOfDate = options.asOfDate || '';
  const cutoff = asOfDate ? stockLedgerDateKey(asOfDate) : '';
  if(asOfDate && !cutoff) throw new Error('올바른 재고 기준일을 선택해주세요.');
  if(cutoff && EXCEL_STOCK.length) throw new Error('기초재고의 기준일 정보가 없어 날짜별 재고를 계산할 수 없습니다.');
  const map={};
  const arrivalGroups=new Map();
  // Track the source receipts of each legacy balance separately from quantity
  // allocation. A move spanning unrelated sources has no single editable origin.
  const legacyOrigins=new Map();
  function trackLegacyOrigin(bucket,arrival,sources){
    if(!legacyOrigins.has(bucket))legacyOrigins.set(bucket,new Map());
    const origins=legacyOrigins.get(bucket);
    if(!origins.has(arrival))origins.set(arrival,new Set());
    const previous=origins.get(arrival);
    if(!previous || !sources){origins.set(arrival,null);return;}
    for(const source of sources)previous.add(source);
  }
  function legacyOrigin(bucket,arrival){
    const origins=legacyOrigins.get(bucket);
    if(!origins)return null;
    if(arrival!==undefined)return origins.get(arrival);
    if(origins.size===1)return origins.values().next().value;
    const distinct=new Set();
    for(const set of origins.values()){
      if(!set)return null;
      for(const item of set)distinct.add(item);
    }
    return distinct.size===1 ? distinct : null;
  }
  const touched=new Map();
  let arrivingAt='';
  const touch=bucket=>{
    if((arrivalGroups.has(bucket) || arrivingAt===bucket.stockLocation) && !touched.has(bucket))touched.set(bucket,allocationOf(bucket));
    return bucket;
  };
  const rawShipmentSites=new Set();
  const rawSiteKey=(id,location)=>JSON.stringify([id,stockLocationKey(location)]);
  // 박스수는 중량과 독립적인 장부다. 과거 미기록분을 0박스로 추정하지 않는다.
  const applyStockBoxes = (bucket, value, sign=1) => {
    const boxes = parseOptionalBoxCount(value);
    if(bucket.stockBoxes === null || boxes === null || Number.isNaN(boxes)){
      bucket.stockBoxes = null;
      return;
    }
    const next = bucket.stockBoxes + sign * boxes;
    bucket.stockBoxes = next >= 0 || rawShipmentSites.has(rawSiteKey(bucket.stockRowId,bucket.stockLocation)) ? next : null;
  };

  // EXCEL_STOCK 기준값 (빈 배열이면 건너뜀)
  EXCEL_STOCK.forEach(s=>{
    const price = parseAppNumber(s.price);
    const proddate = stockDateKey(s.proddate || s.producedDate || '');
    const stockLocation = normalizeStockLocation(s.stockLocation || s.location || '');
    const key=stockMapKey(s.product, s.lot, price, s.origin, s.packunit || '', proddate, stockLocation, s.stockRowId || '');
    map[key]={
      product:s.product, packunit:s.packunit || '', lot:String(s.lot||''), origin:s.origin, proddate, stockLocation,
      stockRowId:s.stockRowId || '', stockNote:s.stockNote || '',
      total_in:Number(s.total_in)||0, total_use:Number(s.total_use)||0, total_out:Number(s.total_out)||0,
      total_adjust:Number(s.total_adjust)||0,
      stock:Number(s.stock)||0, stockBoxes:parseOptionalBoxCount(s.boxCount),
      total_in_amount:0, price,
      inbound_weight:0, inbound_amount:0, produced_weight:0, produced_amount:0, source:''
    };
  });

  const ensureBucket = (product, lot, origin, price, packunit='', proddate='', stockLocation='', stockRowId='', initialBoxes=0) => {
    const stockProddate = stockDateKey(proddate || '');
    const loc = normalizeStockLocation(stockLocation);
    const key = stockMapKey(product, lot, price, origin, packunit, stockProddate, loc, stockRowId);
    if(!map[key]) map[key]={
      product, packunit:String(packunit||'').trim(), lot:String(lot||''), origin:normalizeOriginName(origin||''), stockLocation:loc,
      stockRowId:String(stockRowId || ''), stockNote:'',
      total_in:0, total_use:0, total_out:0, stock:0, stockBoxes:initialBoxes, proddate:stockProddate,
      total_adjust:0,
      total_in_amount:0, price:parseAppNumber(price),
      inbound_weight:0, inbound_amount:0, produced_weight:0, produced_amount:0, source:''
    };
    if(map[key].total_adjust === undefined) map[key].total_adjust = 0;
    if(map[key].total_in_amount === undefined) map[key].total_in_amount = 0;
    if(map[key].price === undefined) map[key].price = parseAppNumber(price);
    if(map[key].inbound_weight === undefined) map[key].inbound_weight = 0;
    if(map[key].inbound_amount === undefined) map[key].inbound_amount = 0;
    if(map[key].produced_weight === undefined) map[key].produced_weight = 0;
    if(map[key].produced_amount === undefined) map[key].produced_amount = 0;
    if(map[key].source === undefined) map[key].source = '';
    if(!map[key].origin && origin) map[key].origin = normalizeOriginName(origin);
    if(!map[key].proddate && stockProddate) map[key].proddate = stockProddate;
    if(!map[key].stockLocation) map[key].stockLocation = loc;
    return touch(map[key]);
  };

  const applyBucketProductMeta = (bucket, row) => {
    if(!bucket || !row) return bucket;
    const note = typeof productionStockNote === 'function' ? productionStockNote({stockNote:row.stockNote, samsung:row.samsung, samsungVendorName:row.samsungVendorName, samsungSpec:row.samsungSpec}) : String(row.stockNote || '');
    if(row.type === '생산입고' && row.stockRowId) bucket.stockNote = note;
    else if(note && !bucket.stockNote.split(' / ').includes(note)) bucket.stockNote = [...new Set([bucket.stockNote, note].filter(Boolean))].join(' / ');
    const labelProductId = row.labelProductId || row.productId || '';
    if(labelProductId && !bucket.labelProductId) bucket.labelProductId = labelProductId;
    if(row.productCode && !bucket.productCode) bucket.productCode = row.productCode;
    if(row.brand && !bucket.brand) bucket.brand = row.brand;
    if(row.factoryNo && !bucket.factoryNo) bucket.factoryNo = row.factoryNo;
    if(row.nationalPartCode && !bucket.nationalPartCode) bucket.nationalPartCode = row.nationalPartCode;
    if(row.nationalPartName && !bucket.nationalPartName) bucket.nationalPartName = row.nationalPartName;
    if(row.taxType && !bucket.taxType) bucket.taxType = normalizeLabelProductTaxType(row.taxType);
    if(row.grade && !bucket.grade) bucket.grade = row.grade;
    return bucket;
  };

  const txnDay=t=>cutoff?stockLedgerDateKey(t.date):normProdDate(t.date);
  const sourceDayKey=(t,date)=>JSON.stringify([Boolean(t.stockRowId),String(t.stockRowId || t.lot || ''),date]);
  const isReceipt=t=>t.type==='입고'||t.type==='생산입고';
  const isRawShipment=t=>t.type==='출고' && t.stockRowId && (t._erpRawOutbound===true || t.erpRawOutbound===true);
  const firstRawSaleDay=new Map();
  for(const row of userTransactions.filter(isRawShipment)){
    const date=txnDay(row);
    if(!firstRawSaleDay.has(row.stockRowId) || date<firstRawSaleDay.get(row.stockRowId)) firstRawSaleDay.set(row.stockRowId,date);
  }
  const transferDays=new Set(userTransactions.filter(t=>t.type==='재고이동'&&(t.transferBatchId || (t._pdaAction==='transfer'&&t.stockRowId)))
    .map(t=>sourceDayKey(t,txnDay(t))));
  const postedAt=t=>Date.parse(t._erpRawOutboundPostedAt || t.transferBatchSavedAt || t._serverAudit?.savedAt || t.audit?.savedAt || t.recordedAt)||0;
  const legacyFirstMove=new Map();
  for(const t of userTransactions){
    if(t.stockRowId || !t.transferBatchId || !t.transferSourceLedgerKey) continue;
    const key=JSON.stringify([t.transferSourceLedgerKey,txnDay(t)]);
    legacyFirstMove.set(key,Math.min(legacyFirstMove.get(key) ?? Infinity,postedAt(t)));
  }
  const stockTxns = userTransactions
    .map((t, idx)=>{
      const date=txnDay(t);
      const sourceDay=t.stockRowId&&date?sourceDayKey(t,date):null;
      const transferDay=(firstRawSaleDay.has(t.stockRowId) && date>=firstRawSaleDay.get(t.stockRowId)) ||
        (transferDays.size>0 && transferDays.has(sourceDay || sourceDayKey(t,date)));
      let postingOrder=transferDay ? postedAt(t) : 0;
      if(!sourceDay && transferDay && legacyFirstMove.size && isReceipt(t)){
        // Editing a receipt changes its audit time, but it still supplied
        // this exact bucket before the first transfer that consumed it.
        const key=receiptKey(t);
        const firstMove=legacyFirstMove.get(JSON.stringify([key,date]));
        if(firstMove!==undefined) postingOrder=Math.min(postingOrder,firstMove-1);
      }
      return {t,idx,date,sourceDay,transferDay,postingOrder};
    })
    .filter(x=>['입고','생산입고','출고','사용','재고조정','재고이동','박스기준'].includes(x.t.type))
    .filter(x=>!cutoff || (x.date && x.date <= cutoff))
    .sort((a,b)=>{
      const d=a.date.localeCompare(b.date);
      if(d)return d;
      if(a.transferDay!==b.transferDay)return a.transferDay?-1:1;
      // The server loads same-day rows by ID. For a transferred source, its
      // receipt and actual posting order determine the destination box balance.
      if(a.transferDay){
        return a.postingOrder-b.postingOrder||a.idx-b.idx;
      }
      if(Boolean(a.t._labelWeightSplitId)!==Boolean(b.t._labelWeightSplitId))return a.t._labelWeightSplitId?-1:1;
      if(a.t._labelWeightSplitId && Boolean(labelMergeDelta(a.t))!==Boolean(labelMergeDelta(b.t)))return labelMergeDelta(a.t)?1:-1;
      return a.idx-b.idx;
    });

  // Same-day transaction IDs don't express posting order. A receipt must establish
  // its exact stock source before its movements, even if the server returns it last.
  // Keep other sources in their positions and preserve movement order within a source.
  const receiptGroups=new Map();
  for(const entry of stockTxns){
    if(!entry.sourceDay || entry.t._pdaProvisional===true || !isReceipt(entry.t)) continue;
    if(!receiptGroups.has(entry.sourceDay)) receiptGroups.set(entry.sourceDay,{positions:[],receipts:[],movements:[]});
    receiptGroups.get(entry.sourceDay).receipts.push(entry);
  }
  stockTxns.forEach((entry,index)=>{
    if(entry.t._pdaProvisional===true) return;
    const group=receiptGroups.get(entry.sourceDay);
    if(!group) return;
    group.positions.push(index);
    if(!isReceipt(entry.t)) group.movements.push(entry);
  });
  for(const group of receiptGroups.values()){
    if(!group.movements.length) continue;
    const ordered=group.receipts.concat(group.movements);
    group.positions.forEach((position,index)=>{stockTxns[position]=ordered[index];});
  }

  // A physical count replaces the balance at the time it was recorded. Replaying
  // server ID order can otherwise put an earlier shipment after the count or
  // vice versa. Legacy receipts without row IDs also have to precede the
  // count on their exact stock key, even if they lack a posting timestamp.
  const countDays=new Set(stockTxns.filter(({t,transferDay})=>!transferDay && t.type==='박스기준').map(x=>x.date));
  if(countDays.size){
    const movements=new Map();
    stockTxns.forEach((entry,index)=>{
      const {t,date,transferDay}=entry;
      if(!countDays.has(date) || transferDay || t._pdaProvisional===true)return;
      const receipt=isReceipt(t);
      if(receipt && t.stockRowId)return; // already handled by receiptGroups
      const time=receipt ? 0 : postedAt(t);
      if(!receipt && !time && t.type!=='박스기준')return;
      const key=receipt ? receiptKey(t) : stockMapKey(t.product,t.lot,t.stockUnitPrice || getTxnUnitPrice(t),t.origin,t.packunit,
        getStockTxnProddate(t),getTxnStockLocation(t),t.stockRowId);
      const groupKey=JSON.stringify([date,key,selectedArrival(t) || '']);
      if(!movements.has(groupKey))movements.set(groupKey,[]);
      movements.get(groupKey).push({entry,index,time,receipt});
    });
    for(const group of movements.values()){
      if(group.length<2 || !group.some(({entry})=>entry.t.type==='박스기준'))continue;
      // No timestamp means the posting's relative order is all we know.
      const ordered=group.filter(row=>row.receipt).concat(group.filter(row=>!row.receipt));
      const timed=ordered.filter(row=>row.time).sort((a,b)=>a.time-b.time);
      let next=0;
      group.forEach(({index},i)=>{
        stockTxns[index]=(ordered[i].time ? timed[next++] : ordered[i]).entry;
      });
    }
  }

  const packagesAt=new Map();
  stockTxns.flatMap(packagePostings).forEach(({t,date})=>{
    if(t._pdaProvisional === true) return;
    const lot = String(t.lot||'');
    const product = String(t.product||'').trim();
    if(!product) return;
    const weight = parseAppNumber(t.weight);
    const unitPrice = getTxnUnitPrice(t);
    let packunit = String(t.packunit || '').trim();
    const stockProddate = getStockTxnProddate(t);
    const selectedStockPrice = parseAppNumber(t.stockUnitPrice || t.sourceStockPrice || t.stockPrice || 0);
    const stockLocation = getTxnStockLocation(t);
    // Untagged history stays in its original aggregate; never allocate it to new production rows.
    const stockRowId = String(t.stockRowId || '');
    const matchesRow = s => String(s.stockRowId || '') === stockRowId;
    const site=rawSiteKey(stockRowId,stockLocation);
    if(isRawShipment(t)) rawShipmentSites.add(site);
    touched.clear();
    arrivingAt=t.type==='재고이동' ? normalizeStockLocation(t.toLocation) : '';
    const day=stockLedgerDateKey(date);
    const from=t.type==='재고이동' ? normalizeStockLocation(t.fromLocation || stockLocation) : stockLocation;
    const ids=packageIds(t);
    const last=ids.map(id=>packagesAt.get(id)).filter(entry=>entry?.stockRowId===stockRowId && entry.location===from);
    const packageArrival=last.length && last.length===ids.length && last.every(entry=>entry.date===last[0].date) ? last[0].date : undefined;
    // A scanned box identifies the physical stock even if an older manual form
    // attached a broader source-row selection to the shipment instruction.
    const selection=packageArrival ?? selectedArrival(t);
    // A manual shipment or transfer can overdraw one selected receipt. Debit it
    // once, without splitting off the shortage or losing a known box count.
    const selectedManual=!t._pdaAction && !ids.length && Boolean(stockRowId || selection!==undefined || t.transferSourceLedgerKey);

    if(t.type==='박스기준'){
      const baselineKey = stockMapKey(product, lot, unitPrice, t.origin, packunit, stockProddate, stockLocation, stockRowId);
      const bucket = map[baselineKey];
      if(bucket){
        touch(bucket);
        const baseline = parseOptionalBoxCount(t.boxCountAfter);
        if(baseline !== null && !Number.isNaN(baseline)) bucket.stockBoxes = baseline;
      }
    } else if(t.type==='재고조정'){
      if(!packunit){
        const inferredPackunits = [...new Set(Object.values(map)
          .filter(s => sameStockIdentity(s, product, lot, t.origin, '', unitPrice, stockProddate, stockLocation))
          .map(s => String(s.packunit || '').trim())
          .filter(Boolean))];
        if(inferredPackunits.length === 1) packunit = inferredPackunits[0];
      }
      // If this correction alone creates the balance there is no prior count.
      const initialBoxes=parseOptionalBoxCount(t.boxCount)===null ? null : 0;
      const bucket = ensureBucket(product, lot, t.origin, unitPrice, packunit, stockProddate, stockLocation, stockRowId,initialBoxes);
      applyBucketProductMeta(bucket, t);
      bucket.total_adjust += weight;
      bucket.stock += weight;
      const mergeDelta=labelMergeDelta(t);
      if(mergeDelta){
        applyStockBoxes(bucket,-mergeDelta,-1);
      }else if(!isWeightOnlyMovement(t)){
        applyStockBoxes(bucket, t.boxCount, weight >= 0 ? 1 : -1);
      }
      if(!bucket.source) bucket.source = '재고조정';
    } else if(t.type==='입고' || t.type==='생산입고'){
      const bucket = ensureBucket(product, lot, t.origin, unitPrice, packunit, stockProddate, stockLocation, stockRowId);
      if(!stockRowId)trackLegacyOrigin(bucket,'',[t]);
      applyBucketProductMeta(bucket, t);
      bucket.total_in += weight;
      bucket.stock += weight;
      // Display metadata only: an inbound date never becomes part of stock identity.
      // Legacy aggregates retain the earliest known receipt date without splitting stock.
      if(t.type==='입고'){
        const receiptDate = stockLedgerDateKey(t.date);
        if(receiptDate && (!bucket.inboundDate || receiptDate < bucket.inboundDate)) bucket.inboundDate = receiptDate;
      }
      const receiptDay=stockLedgerDateKey(t.date);
      if(receiptDay && (!bucket.originalInboundDate || receiptDay<bucket.originalInboundDate))bucket.originalInboundDate=receiptDay;
      applyStockBoxes(bucket, t.boxCount);
      if(unitPrice > 0 && weight > 0){
        bucket.total_in_amount += unitPrice * weight;
        bucket.price = Math.round(bucket.total_in_amount / bucket.total_in);
        if(t.type==='입고'){
          bucket.inbound_weight += weight;
          bucket.inbound_amount += unitPrice * weight;
        } else {
          bucket.produced_weight += weight;
          bucket.produced_amount += unitPrice * weight;
        }
      }
      if(t.type==='생산입고'){
        bucket.source = '생산입고';
        if(!bucket.proddate) bucket.proddate = stockProddate || t.proddate || t.date || '';
        // Only a production receipt supplies the date shown in inventory.
        if(stockProddate) bucket.factoryProductionDate = stockProddate;
      } else if(!bucket.source) {
        bucket.source = '입고';
      }
    } else if(t.type==='재고이동'){
      const origin = normalizeOriginName(t.origin||'');
      const fromLocation = normalizeStockLocation(t.fromLocation || stockLocation);
      const toLocation = normalizeStockLocation(t.toLocation || '');
      const movePrice = selectedStockPrice || unitPrice;
      const pdaTransfer = t._pdaAction==='transfer'&&Boolean(stockRowId);
      const tolerance = pdaTransfer || t.transferBatchId ? 0.005 : 0.01;
      let remaining = weight;
      const movedBuckets = [];
      let exactSource = !stockRowId && t.transferSourceLedgerKey;
      const selected=selectedArrival(t);
      if(exactSource && selected && exactSource.endsWith('|arrival|'+selected)){
        exactSource=exactSource.slice(0,-('|arrival|'+selected).length);
      }
      if(selectedManual && !exactSource)exactSource=stockMapKey(product,lot,movePrice,origin,packunit,stockProddate,fromLocation,stockRowId);
      let candidates = (exactSource ? [map[exactSource]].filter(Boolean) : Object.values(map))
        .filter(s=>matchesRow(s) && (stockRowId ? stockLocationKey(s.stockLocation) === stockLocationKey(fromLocation) : sameStockIdentity(s, product, lot, origin, packunit, movePrice, stockProddate, fromLocation)))
        .filter(s=>selectedManual || s.stock>tolerance)
        .sort((a,b)=>String(a.proddate||'').localeCompare(String(b.proddate||'')) || (a.price||0)-(b.price||0));
      candidates.forEach(s=>{
        if(remaining <= 0) return;
        const moved = selectedManual ? remaining : Math.min(remaining, Math.max(0, s.stock));
        touch(s);
        s.total_adjust -= moved;
        s.stock -= moved;
        movedBuckets.push(s);
        remaining -= moved;
      });
      const hasOrigin = movedBuckets.length===1&&remaining<=tolerance;
      if(remaining > (selectedManual ? 0 : tolerance)){
        const fallback = ensureBucket(product, lot, origin, movePrice, packunit, stockProddate, fromLocation, stockRowId);
        applyBucketProductMeta(fallback, t);
        fallback.total_adjust -= remaining;
        fallback.stock -= remaining;
        movedBuckets.push(fallback);
      }
      const recordedBoxes=parseOptionalBoxCount(t.boxCount);
      const moveBoxesKnown = hasOrigin && movedBuckets[0].stockBoxes !== null && recordedBoxes !== null;
      movedBuckets.forEach(s=>{ if(moveBoxesKnown) applyStockBoxes(s, t.boxCount, -1); else s.stockBoxes = null; });
      const dest = ensureBucket(product, lot, origin, movePrice, packunit, stockProddate, toLocation, stockRowId);
      if(!stockRowId)trackLegacyOrigin(dest,day,hasOrigin ? legacyOrigin(movedBuckets[0],selection) : null);
      applyBucketProductMeta(dest, t);
      const receiptDates = [dest.inboundDate,...movedBuckets.map(s=>s.inboundDate)].filter(Boolean).sort();
      if(receiptDates.length) dest.inboundDate = receiptDates[0];
      const originalReceiptDates=[dest.originalInboundDate,...movedBuckets.map(s=>s.originalInboundDate)].filter(Boolean).sort();
      if(originalReceiptDates.length)dest.originalInboundDate=originalReceiptDates[0];
      const movedProductionDate = movedBuckets[0]?.factoryProductionDate;
      if(movedProductionDate && movedBuckets.every(s=>s.factoryProductionDate===movedProductionDate)){
        dest.factoryProductionDate = movedProductionDate;
      }
      dest.total_adjust += weight;
      dest.stock += weight;
      if((pdaTransfer && hasOrigin && Number.isSafeInteger(recordedBoxes)) || (moveBoxesKnown && movedBuckets[0].stockBoxes !== null)) applyStockBoxes(dest, t.boxCount);
      else dest.stockBoxes = null;
      if(!dest.source) dest.source = '재고이동';
    } else if(rawShipmentSites.has(site)){
      // A barcode receipt has an exact source. Debit the actual kg and boxes
      // independently, including a box-only component or a one-cent shortage.
      const bucket=ensureBucket(product,lot,t.origin,selectedStockPrice,packunit,stockProddate,stockLocation,stockRowId);
      applyBucketProductMeta(bucket,t);
      if(t.type==='출고') bucket.total_out+=weight;
      else bucket.total_use+=weight;
      bucket.stock-=weight;
      if(!isWeightOnlyMovement(t))applyStockBoxes(bucket,t.boxCount,-1);
    } else {
      let remaining = weight;
      const usedBuckets = [];
      const origin = normalizeOriginName(t.origin||'');
      const sourcePrice=t.stockUnitPrice ?? t.sourceStockPrice ?? t.stockPrice ?? (t.type==='사용' ? unitPrice : 0);
      // Legacy picker keys encode fields in a different order. Resolve a new
      // explicit selection from its exact receipt fields before applying FIFO.
      const selectedSale=t.type==='출고' && selectedManual;
      const chosenSource=selectedSale || (selection!==undefined && !stockRowId)
        ? map[stockMapKey(product,lot,sourcePrice,origin,packunit,stockProddate,stockLocation,stockRowId)] : undefined;
      let candidates = selectedSale || chosenSource ? [chosenSource].filter(Boolean) : Object.values(map).filter(s=>matchesRow(s) && (stockRowId ? stockLocationKey(s.stockLocation) === stockLocationKey(stockLocation) : sameStockIdentity(s, product, lot, origin, packunit, '', '', stockLocation)));
      candidates = candidates.filter(s=>selectedSale || s.stock>0.01);
      const preferredStockPrice = selectedStockPrice || (t.type==='사용' ? unitPrice : 0);
      if(stockProddate){
        const exactDate = candidates.filter(s=>stockDateKey(s.proddate || '') === stockProddate);
        if(exactDate.length) candidates = exactDate;
      }
      if(preferredStockPrice){
        const exact = candidates.filter(s=>stockPriceKey(s.price) === stockPriceKey(preferredStockPrice));
        if(exact.length) {
          const rest = candidates.filter(s=>stockPriceKey(s.price) !== stockPriceKey(preferredStockPrice))
            .sort((a,b)=>String(a.source||'').localeCompare(String(b.source||'')) || (a.price||0)-(b.price||0));
          candidates = [...exact, ...rest];
        } else {
          candidates = candidates.sort((a,b)=>String(a.source||'').localeCompare(String(b.source||'')) || (a.price||0)-(b.price||0));
        }
      } else {
        candidates = candidates.sort((a,b)=>String(a.source||'').localeCompare(String(b.source||'')) || (a.price||0)-(b.price||0));
      }
      candidates.forEach(s=>{
        if(remaining <= 0) return;
        const used = selectedSale ? remaining : Math.min(remaining, Math.max(0, s.stock));
        touch(s);
        if(t.type==='출고') s.total_out += used;
        else s.total_use += used;
        s.stock -= used;
        usedBuckets.push(s);
        remaining -= used;
      });
      if(remaining > (selectedSale ? 0 : 0.01)){
        const fallback = chosenSource ? touch(chosenSource) : ensureBucket(product, lot, origin, t.type==='사용' ? unitPrice : (selectedStockPrice || 0), packunit, stockProddate, stockLocation, stockRowId);
        applyBucketProductMeta(fallback, t);
        if(t.type==='출고') fallback.total_out += remaining;
        else fallback.total_use += remaining;
        fallback.stock -= remaining;
        usedBuckets.push(fallback);
      }
      if(!isWeightOnlyMovement(t)){
        if(usedBuckets.length === 1 && remaining <= 0.01) applyStockBoxes(usedBuckets[0], t.boxCount, -1);
        else usedBuckets.forEach(s=>{ s.stockBoxes = null; });
      }
    }
    for(const [bucket,before] of touched)allocateArrivals(arrivalGroups,before,bucket,t,day,selection);
    if(arrivingAt && !ids.length && packagesAt.size){
      // Older grouped or manual transfers did not identify which boxes moved.
      for(const [id,entry] of packagesAt){
        if(entry.stockRowId===stockRowId && entry.location===from)packagesAt.delete(id);
      }
    }
    for(const id of ids){
      if(arrivingAt || isReceipt(t))packagesAt.set(id,{stockRowId,location:arrivingAt || stockLocation,date:arrivingAt ? day : ''});
      else if(t.type==='출고' || t.type==='사용')packagesAt.delete(id);
    }
    if(t.type==='재고조정' && t._labelWeightSplitId && stockRowId && selection!==undefined){
      const children=labelMergeDelta(t) ? [t._labelWeightMergedLabelId] :
        (Array.isArray(t._labelWeightChildIds) ? t._labelWeightChildIds : []);
      for(const id of children)if(id)packagesAt.set('label:'+id,{stockRowId,location:stockLocation,date:selection});
    }
  });
  const productionOrigins = new Map();
  const editedReceipts = new Map();
  const inboundPrices = new Map();
  const inboundDates = new Map();
  stockTxns.forEach(({t})=>{
    if(isReceipt(t) && t.stockRowId && t._stockNoteEdited && !t._pdaProvisional){
      editedReceipts.set(String(t.stockRowId),t);
    }
    if(t.type === '생산입고' && t.stockRowId){
      productionOrigins.set(String(t.stockRowId), {
        note:String(t.stockNote || ''),
        welstorySpecId:t.welstorySpecId,
        date:t._pdaProvisional === true ? '' : getStockTxnProddate(t)
      });
    }
    if(t.type === '입고' && t.stockRowId){
      inboundPrices.set(String(t.stockRowId), getTxnUnitPrice(t));
      inboundDates.set(String(t.stockRowId), stockLedgerDateKey(t.date));
    }
  });
  Object.values(map).forEach(bucket=>{
    const production = productionOrigins.get(bucket.stockRowId);
    if(production){
      bucket.stockNote = production.note;
      if(production.welstorySpecId) bucket.welstorySpecId=production.welstorySpecId;
      if(production.date) bucket.factoryProductionDate = production.date;
    }
    // 이동 당시 단가가 남아 있어도 현재 재고 평가는 정정한 입고원본 단가를 따른다.
    if(bucket.stockRowId && inboundPrices.has(bucket.stockRowId)) bucket.price = inboundPrices.get(bucket.stockRowId);
    if(bucket.stockRowId && inboundDates.has(bucket.stockRowId)) bucket.inboundDate = inboundDates.get(bucket.stockRowId);
  });
  // 과거 재고행은 품목 스냅샷이 없을 수 있다. 영구 ID/제품코드 또는 유일하게
  // 식별되는 품목만 마스터와 연결해 브랜드·등급을 보완한다.
  Object.values(map).forEach(bucket=>{
    let managed = null;
    const managedId = bucket.labelProductId || bucket.productId || '';
    if(managedId) managed = labelProducts.find(p=>String(p.id||'')===String(managedId));
    if(!managed && bucket.productCode) managed = labelProducts.find(p=>String(p.productCode||'')===String(bucket.productCode));
    if(!managed){
      let candidates = labelProducts.filter(p=>samePriceText(p.name,bucket.product));
      if(bucket.origin) candidates = candidates.filter(p=>sameOriginText(p.origin,bucket.origin));
      if(bucket.packunit) candidates = candidates.filter(p=>samePriceText(p.packunit,bucket.packunit));
      if(bucket.brand) candidates = candidates.filter(p=>samePriceText(p.brand,bucket.brand));
      if(candidates.length===1) managed=candidates[0];
    }
    if(managed) applyBucketProductMeta(bucket,managed);
    if(bucket.brand===undefined) bucket.brand='';
    if(bucket.grade===undefined) bucket.grade='';
  });
  function applySourceNote(bucket,row,arrival){
    let receipt=editedReceipts.get(bucket.stockRowId);
    if(!bucket.stockRowId){
      const sources=Array.from(legacyOrigin(bucket,arrival)||[]);
      if(sources.length===1 && sources[0].id)row.legacyReceiptId=sources[0].id;
      else if(sources.length>1 && sources.every(t=>t.id) && new Set(sources.map(receiptKey)).size===1){
        row.legacyReceiptIds=sources.map(t=>t.id);
      }
      if(sources.every(t=>t._stockNoteEdited && t.stockNote===sources[0].stockNote))receipt=sources[0];
    }
    if(receipt?._stockNoteEdited){
      row.stockNote=String(receipt.stockNote || '');
      row._stockNoteEdited=true;
      if(!receipt.welstorySpecId)delete row.welstorySpecId;
    }
  }
  for(const [baseKey,bucket] of Object.entries(map)){
    const slices=arrivalGroups.get(bucket);
    if(!slices){
      bucket.stockArrivalDate='';
      applySourceNote(bucket,bucket,'');
      continue;
    }
    delete map[baseKey];
    for(const [arrival,quantities] of slices){
      const row={...bucket,...quantities,stockArrivalDate:arrival,
        stock:Math.abs(quantities.stock)<0.000001 ? 0 : quantities.stock,
        inboundDate:arrival || bucket.originalInboundDate || bucket.inboundDate || ''};
      applySourceNote(bucket,row,arrival);
      map[arrivalKey(baseKey,arrival)]=row;
    }
  }
  return map;
}

function rows(map){
  return Object.values(map).map(row=>({...row, stock:Math.abs(row.stock)<0.005 ? 0 : row.stock}));
}
function filterRows(items, {status='재고', query='', location=''}={}){
  const q = String(query).trim().toLowerCase();
  return items.filter(row=>{
    if(status==='재고' && !(row.stock>0.01 || row.stock<-0.005)) return false;
    if(status==='소진' && !(row.stock>=-0.005 && row.stock<=0.01)) return false;
    if(location && stockLocationKey(row.stockLocation)!==stockLocationKey(location)) return false;
    return !q || ((root.DBMTStockLocations?.label(row.stockLocation) ?? row.stockLocation)+row.product+(row.brand||'')+(row.grade||'')+(row.packunit||'')+row.lot+(row.proddate||'')+row.origin+String(row.price||'')+(row.stockNote||'')+(row.stockRowId||'')).toLowerCase().includes(q);
  });
}
function summarize(items){
  return {
    count:items.length,
    totalWeight:items.reduce((sum,row)=>sum+(Number(row.stock)||0),0),
    totalAmount:items.reduce((sum,row)=>sum+Math.round((Number(row.stock)||0)*(Number(row.price)||0)),0)
  };
}
root.DBMTStockLedger = Object.freeze({calculate, rows, filterRows, summarize, receiptKey, arrivalKey, selectedArrival, inputStockKey, labelMergeDelta});
})(globalThis);
