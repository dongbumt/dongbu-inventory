/* Reports use the original stock source for attribution, independently of shipping center. */
(function(root){
  'use strict';
  const text=value=>String(value??'').trim();
  const key=value=>text(value).normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
  const collator=new Intl.Collator('ko',{numeric:true,sensitivity:'base'});
  const centers=new Set(['광주','김해','오산','왜관','용인','평택'].flatMap(city=>
    ['삼성','삼성웰스토리'].flatMap(name=>[name+'('+city+'센터)',name+city+'센터'])));
  const isCenter=name=>centers.has(key(name))||key(name)==='삼성웰스토리';
  const cents=value=>Math.round(Number(value||0)*100);

  function prepare(snapshot){
    const specs=snapshot.specs, byId=new Map(specs.map(s=>[String(s.id),s])),byProduct=new Map();
    for(const spec of specs){
      const id=text(spec.sales_product_id);
      if(!id)continue;
      if(!byProduct.has(id))byProduct.set(id,[]);
      byProduct.get(id).push(spec);
    }
    const ledger=root.DBMTLedgerModel;
    const ctx=ledger.prepare({products:snapshot.products,transactions:snapshot.ledger.filter(t=>!t.deleted_at && !t._pdaProvisional)});
    // Resolve the raw posting identity below, before any product-master display enrichment.
    const stockLedger=root.DBMTStockLedger,stockMap=stockLedger.calculate(ctx.transactions);
    const receiptRows=new Map(),legacyReceipts=new Map(),legacyLots=new Map(),sourceMatches=new Map();
    const legacyKey=row=>JSON.stringify([key(row.product),text(row.lot)]);
    const mappedNames=new Set(ctx.products.filter(p=>byProduct.has(text(p.id))).map(p=>key(p.name)));
    for(const row of ctx.transactions){
      if(!['입고','생산입고'].includes(row.type))continue;
      if(!row.stockRowId){
        const bucket=stockLedger.receiptKey(row),lot=legacyKey(row);
        if(!legacyReceipts.has(bucket))legacyReceipts.set(bucket,[]);
        legacyReceipts.get(bucket).push(row);
        if(!legacyLots.has(lot))legacyLots.set(lot,[]);
        legacyLots.get(lot).push(row);continue;
      }
      const source=text(row.stockRowId);
      if(!receiptRows.has(source))receiptRows.set(source,[]);
      receiptRows.get(source).push(row);
    }
    function match(row,note,guessFromSource=true){
      const explicit=text(row.welstorySpecId);
      const source=text(row.stockRowId);
      // Use original transaction metadata. The stock display can infer similar product names.
      const originals=receiptRows.get(source);
      const product=ledger.productFor(guessFromSource&&originals?.length===1 ? originals[0] : row,ctx);
      const productId=text(product?.id);
      const options=byProduct.get(productId)||[];
      const memo=text(note);
      const memoKey=key(memo);
      let matches=[];
      let overlappingPresets=false;
      if(explicit){
        matches=[byId.get(explicit)].filter(Boolean);
      }else if(memoKey){
        matches=options.filter(spec=>key(spec.preset)===memoKey || spec.aliases?.some(alias=>key(alias)===memoKey));
        if(!matches.length){
          matches=options.filter(spec=>{
            const presetKey=key(spec.preset);
            return presetKey && memoKey.includes(presetKey);
          });
          overlappingPresets=matches.length>1;
        }
      }
      return {spec:matches.length===1?matches[0]:null,productId,productName:product?.name||row.product||'',memo,
        options:overlappingPresets?matches:options,explicit,ambiguous:matches.length>1,overlappingPresets};
    }
    function matchReceipts(originals){
      const possible=originals.map(t=>match(t,t.stockNote||t.note,false));
      let linked=possible[0];
      if(linked&&possible.some(item=>item.productId!==linked.productId || item.spec?.id!==linked.spec?.id ||
        (!linked.spec && key(item.memo)!==key(linked.memo)))){
        const mixedProducts=possible.some(item=>item.productId!==linked.productId);
        linked={...linked,spec:null,memo:'',ambiguous:true,overlappingPresets:false,mixedProducts};
      }
      return linked;
    }
    function sourceMatch(source){
      if(sourceMatches.has(source))return sourceMatches.get(source);
      const linked=matchReceipts(receiptRows.get(source)||[]);
      sourceMatches.set(source,linked);
      return linked;
    }
    const stocks=[],sales=[];
    for(const [bucket,stock] of Object.entries(stockMap)){
      if(cents(stock.stock)===0 && !Number(stock.stockBoxes))continue;
      let originals=legacyReceipts.get(bucket);
      if(!stock.stockRowId&&!originals&&stock.source==='재고이동'&&!stock.stockNote){
        const id=text(stock.labelProductId||stock.productId);
        originals=legacyLots.get(legacyKey(stock))?.filter(row=>!id||text(ledger.productFor(row,ctx)?.id)===id);
      }
      let linked=sourceMatch(text(stock.stockRowId))|| (originals?.length?matchReceipts(originals):null) || match(stock,stock.stockNote);
      if(linked.mixedProducts)linked={...linked,productId:'',options:[]};
      if(linked.spec || linked.options.length || (!linked.productId&&mappedNames.has(key(stock.product)))){
        const row=!stock.stockNote&&linked.memo?{...stock,stockNote:linked.memo}:stock;
        stocks.push({row,link:linked});
      }
    }
    for(const t of ctx.transactions){
      if(t.type!=='출고'||t._isProdUse||t._isProdOut||t._prodId||!t.date)continue;
      const origin=sourceMatch(text(t.stockRowId));
      // A recorded outbound selection or memo is a snapshot. A later edit to the
      // source memo must not reassign a completed shipment with its own snapshot.
      let linked=t.welstorySpecId ? match(t,t.stockNote||origin?.memo) :
        origin?.explicit && (!t.stockNote || key(t.stockNote)===key(origin.memo)) ? origin :
        text(t.stockNote) ? match(t,t.stockNote) : origin||match(t,'');
      // Conflicting explicit SKU identities on a sale and its source are not evidence of a delivery.
      const postedSku=text(t.labelProductId||t.productId);
      if(postedSku && origin?.productId && postedSku!==origin.productId)linked={...linked,spec:null,ambiguous:true,overlappingPresets:false};
      if(isCenter(t.trader) || (linked.spec && key(linked.spec.trader)===key(t.trader))){
        sales.push({row:t,link:linked});
      }
    }
    return {specs,products:ctx.products,stocks,sales};
  }

  const dayMs=86400000;
  const isoDate=date=>date.toISOString().slice(0,10);
  const koreaDate=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());

  function usagePeriod(month,today){
    const validMonth=/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month);
    let end=today;
    if(validMonth && month<today.slice(0,7)){
      const monthEnd=new Date(month+'-01T00:00:00Z');
      monthEnd.setUTCMonth(monthEnd.getUTCMonth()+1,0);
      end=isoDate(monthEnd);
    }
    // Two calendar months preceding the exclusive end. Clamp the shifted
    // day to the length of its month (including February in a leap year).
    const exclusive=new Date(Date.parse(end)+dayMs);
    const start=new Date(exclusive);
    start.setUTCMonth(exclusive.getUTCMonth()-1,0);
    start.setUTCDate(Math.min(exclusive.getUTCDate(),start.getUTCDate()));
    return {start:isoDate(start),end};
  }

  function report(data,month,today=koreaDate()){
    const period=usagePeriod(month,today),actualMonth=period.end.slice(0,7);
    const bySpec=new Map(),wholeByProduct=new Map();
    for(const spec of data.specs){
      const id=text(spec.sales_product_id),wholeItemStock=Boolean(id&&!key(spec.preset));
      const usage={monthly:null,mode:'none',start:'',end:period.end,days:0,total:0,rows:[]};
      const line={spec,wholeItemStock,stock:0,sales:0,stockRows:[],saleRows:[],usage};
      bySpec.set(String(spec.id),line);
      if(wholeItemStock){
        if(!wholeByProduct.has(id))wholeByProduct.set(id,[]);
        wholeByProduct.get(id).push(line);
      }
    }
    const issues=new Map();
    function issueFor(link){
      const id=JSON.stringify([link.productId,key(link.productName),key(link.memo),link.explicit,link.ambiguous,link.overlappingPresets]);
      if(!issues.has(id))issues.set(id,{...link,stock:0,sales:0,stockRows:[],saleRows:[]});
      return issues.get(id);
    }
    for(const {row,link} of data.stocks){
      const whole=wholeByProduct.get(link.productId)||[],targets=[...whole];
      const matched=bySpec.get(text(link.spec?.id));
      if(matched){
        if(!matched.wholeItemStock)targets.push(matched);
      }else if(!whole.length || link.options.some(s=>key(s.preset))){
        targets.push(issueFor(link));
      }
      for(const target of targets){target.stock+=cents(row.stock);target.stockRows.push(row);}
    }
    const firstShipment=new Map();
    for(const {row,link} of data.sales){
      if(!row.date||row.date>period.end)continue;
      const line=bySpec.get(text(link.spec?.id)),weight=cents(row.weight);
      if(line){
        const first=firstShipment.get(line);
        if(weight>0 && (!first || row.date<first))firstShipment.set(line,row.date);
        if(row.date>=period.start)line.usage.rows.push(row);
      }
      if(row.date.slice(0,7)===actualMonth){
        const target=line||issueFor(link);
        target.sales+=weight;target.saleRows.push(row);
      }
    }
    for(const line of bySpec.values()){
      const usage=line.usage,first=firstShipment.get(line);
      if(!first){usage.rows=[];continue;}
      const established=first<=period.start;
      usage.mode=established?'average':'projected';
      usage.start=established?period.start:first;
      usage.days=(Date.parse(period.end)-Date.parse(usage.start))/dayMs+1;
      if(!established)usage.rows=usage.rows.filter(row=>row.date>=first);
      usage.total=usage.rows.reduce((sum,row)=>sum+cents(row.weight),0);
      usage.monthly=Math.round(established?usage.total/2:usage.total*30/usage.days)||0;
    }
    return {period,rows:Array.from(bySpec.values()).sort((a,b)=>collator.compare(a.spec.trader,b.spec.trader)||
      collator.compare(a.spec.material,b.spec.material)||collator.compare(a.spec.cutting_spec,b.spec.cutting_spec)),
      issues:Array.from(issues.values()).sort((a,b)=>collator.compare(a.productName,b.productName)||collator.compare(a.memo,b.memo))};
  }
  root.DBMTWelstoryModel=Object.freeze({prepare,report,key,koreaDate});
})(globalThis);
