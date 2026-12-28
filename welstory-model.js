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
  const activeSpec=spec=>spec.is_active!==false;

  function normalizeSpec(spec){
    const saved=Array.isArray(spec.sales_products) ? spec.sales_products :
      [{id:spec.sales_product_id,name:spec.sales_product_name}];
    const products=new Map();
    for(const product of saved){
      const id=text(product?.id);
      if(id && !products.has(id))products.set(id,{id,name:text(product.name)});
    }
    const sales_products=[...products.values()];
    return {...spec,sales_products,sales_product_id:sales_products[0]?.id||'',sales_product_name:sales_products[0]?.name||'',
      presets:(spec.presets||[spec.preset]).filter(v=>key(v))};
  }

  function prepare(snapshot){
    const specs=snapshot.specs.map(normalizeSpec);
    const byId=new Map(specs.map(s=>[String(s.id),s])),byProduct=new Map();
    const rules=new Map();
    for(const spec of specs){
      for(const {id} of spec.sales_products){
        if(!byProduct.has(id))byProduct.set(id,[]);
        byProduct.get(id).push(spec);
      }
      const standard=spec.presets.map(key);
      rules.set(spec,{standard,exact:new Set([...standard,...(spec.aliases||[]).map(key)])});
    }
    const ledger=root.DBMTLedgerModel;
    const ctx=ledger.prepare({products:snapshot.products,transactions:snapshot.ledger.filter(t=>!t.deleted_at && !t._pdaProvisional)});
    // Resolve the raw posting identity below, before any product-master display enrichment.
    const stockLedger=root.DBMTStockLedger,stockMap=stockLedger.calculate(ctx.transactions);
    const receiptRows=new Map(),legacyReceipts=new Map(),legacyLots=new Map(),legacyById=new Map(),sourceMatches=new Map();
    const legacyKey=row=>JSON.stringify([key(row.product),text(row.lot)]);
    const activeProducts=new Set([...byProduct].filter(([,items])=>items.some(activeSpec)).map(([id])=>id));
    const mappedNames=new Set(ctx.products.filter(p=>activeProducts.has(text(p.id))).map(p=>key(p.name)));
    for(const row of ctx.transactions){
      if(!['입고','생산입고'].includes(row.type))continue;
      if(!row.stockRowId){
        legacyById.set(row.id,row);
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
    function shareStandard(matches,memoKey){
      return matches.length>1 && rules.get(matches[0]).standard.some(term=>
        memoKey.includes(term) && matches.every(s=>rules.get(s).standard.includes(term)));
    }
    function sharedSaleCandidates(link){
      if(link.stockSpecs.length!==1)return link.stockSpecs;
      // A specific inventory memo such as '파스타(큐브)' identifies the bin.
      // For center sales its common '큐브' term can still identify a shared cut.
      const memo=key(link.memo),anchor=link.stockSpecs[0];
      if(!rules.get(anchor).exact.has(memo))return [];
      const matches=link.options.filter(s=>rules.get(s).standard.some(term=>memo.includes(term)));
      return matches.includes(anchor) && shareStandard(matches,memo)?matches:[];
    }
    function match(row,note,guessFromSource=true){
      const explicit=text(row.welstorySpecId);
      const source=text(row.stockRowId);
      // Use original transaction metadata. The stock display can infer similar product names.
      const originals=receiptRows.get(source);
      const posting=guessFromSource&&originals?.length===1 ? originals[0] : row;
      const product=ledger.productFor(posting,ctx);
      const productId=text(product?.id || posting.labelProductId || posting.productId);
      const options=byProduct.get(productId)||[];
      const memo=text(note);
      const memoKey=key(memo);
      const chosen=byId.get(explicit);
      const exact=memoKey ? options.filter(s=>rules.get(s).exact.has(memoKey)) : [];
      const matches=exact.length || !memoKey ? exact :
        options.filter(s=>rules.get(s).standard.some(term=>memoKey.includes(term)));
      // Sharing requires a common registered term. Two unrelated partial matches
      // in one long memo still need review, even if they belong to different customers.
      const shared=matches.length>1 && (exact.length>0 || shareStandard(matches,memoKey));
      const overlappingPresets=!explicit && matches.length>1 && !shared;
      const spec=explicit ? chosen : matches.length===1 ? matches[0] : null;
      // Keep explicit shipment history, but a removed SKU no longer contributes live stock.
      const stockSpecs=shared && (!explicit || matches.includes(chosen)) ? matches : spec && options.includes(spec) ? [spec] : [];
      return {spec,stockSpecs,productId,productName:product?.name||row.product||'',memo,
        options:overlappingPresets||shared?matches:options,explicit,ambiguous:!explicit&&matches.length>1,overlappingPresets};
    }
    function matchReceipts(originals,beforeEdit=false){
      const possible=originals.map(t=>{
        if(!t._stockNoteEdited)return match(t,t.stockNote||t.note,false);
        if(beforeEdit)return match({...t,welstorySpecId:t._welstorySpecIdBeforeEdit},t._stockNoteBeforeEdit||t.note,false);
        return match(t,t.stockNote,false);
      });
      let linked=possible[0];
      if(linked&&possible.some(item=>item.productId!==linked.productId || item.spec?.id!==linked.spec?.id ||
        item.stockSpecs.length!==linked.stockSpecs.length || item.stockSpecs.some(s=>!linked.stockSpecs.includes(s)) ||
        (!linked.stockSpecs.length && key(item.memo)!==key(linked.memo)))){
        const mixedProducts=possible.some(item=>item.productId!==linked.productId);
        linked={...linked,spec:null,stockSpecs:[],memo:'',ambiguous:true,overlappingPresets:false,mixedProducts};
      }
      return linked;
    }
    const previousMatches=new Map();
    function sourceMatch(source,beforeEdit=false){
      const cache=beforeEdit?previousMatches:sourceMatches;
      if(cache.has(source))return cache.get(source);
      const linked=matchReceipts(receiptRows.get(source)||[],beforeEdit);
      cache.set(source,linked);
      return linked;
    }
    const stocks=[],sales=[];
    for(const [bucket,stock] of Object.entries(stockMap)){
      if(cents(stock.stock)===0 && !Number(stock.stockBoxes))continue;
      const legacyIds=stock.legacyReceiptIds||[stock.legacyReceiptId];
      const legacy=legacyIds.map(id=>legacyById.get(id)).filter(Boolean);
      let originals=legacy.length?legacy:legacyReceipts.get(bucket);
      if(!stock.stockRowId&&!originals&&stock.source==='재고이동'&&!stock.stockNote){
        const id=text(stock.labelProductId||stock.productId);
        originals=legacyLots.get(legacyKey(stock))?.filter(row=>!id||text(ledger.productFor(row,ctx)?.id)===id);
      }
      let linked=sourceMatch(text(stock.stockRowId))|| (originals?.length?matchReceipts(originals):null) || match(stock,stock.stockNote);
      if(linked.mixedProducts)linked={...linked,productId:'',options:[]};
      if(activeProducts.has(linked.productId) || (!linked.productId&&mappedNames.has(key(stock.product)))){
        const row={...stock,labelProductId:linked.productId,stockNote:stock.stockNote||linked.memo};
        // Some older transfers omit the production date. Only trust a unique receipt ID, never a LOT match.
        if(stock.source==='재고이동'&&!stock.factoryProductionDate&&!stock.proddate){
          const receipts=stock.stockRowId?receiptRows.get(text(stock.stockRowId)):legacy;
          if(receipts?.length===1)row.receiptProductionDate=receipts[0].stockProddate||receipts[0].proddate||'';
        }
        stocks.push({row,link:linked});
      }
    }
    for(const t of ctx.transactions){
      if(t.type!=='출고'||t._isProdUse||t._isProdOut||t._prodId||!t.date)continue;
      const origin=sourceMatch(text(t.stockRowId),!t._stockNoteEdited);
      // A recorded outbound selection or memo is a snapshot. A later edit to the
      // source memo must not reassign a completed shipment with its own snapshot.
      let linked=t._stockNoteEdited ? match(t,t.stockNote) :
        t.welstorySpecId ? match(t,t.stockNote||origin?.memo) :
        origin?.explicit && (!t.stockNote || key(t.stockNote)===key(origin.memo)) ? origin :
        text(t.stockNote) ? match(t,t.stockNote) : origin||match(t,'');
      // Conflicting explicit SKU identities on a sale and its source are not evidence of a delivery.
      const postedSku=text(t.labelProductId||t.productId),center=isCenter(t.trader);
      let bySharedPrice=false;
      if(postedSku && origin?.productId && postedSku!==origin.productId){
        linked={...linked,spec:null,ambiguous:true,overlappingPresets:false};
      }else if(linked.stockSpecs.length>1 && !center){
        // A direct delivery names its customer.
        const direct=linked.stockSpecs.filter(s=>key(s.trader)===key(t.trader));
        if(direct.length===1)linked={...linked,spec:direct[0],ambiguous:false};
      }else if(center && Array.isArray(t.welstoryPriceSpecIds)){
        // An outbound can inherit its production label's spec even when the
        // carton is shared. Preserve a separate outbound selection. A rate
        // can only distinguish candidates sharing this specific SKU and memo.
        const inherited=linked.explicit===origin?.explicit && !t._stockNoteEdited;
        if(!linked.explicit || inherited){
          const priced=sharedSaleCandidates(linked).filter(s=>t.welstoryPriceSpecIds.includes(text(s.id)));
          if(priced.length===1){
            linked={...linked,spec:priced[0],ambiguous:false};
            bySharedPrice=true;
          }
        }
      }
      // Resolve the customer with all historical rules first. Removing a
      // discontinued customer earlier could reassign sales of a shared SKU.
      if(linked.spec ? !activeSpec(linked.spec) : linked.options.length&&!linked.options.some(activeSpec))continue;
      if(center || (linked.spec && key(linked.spec.trader)===key(t.trader))){
        const row=bySharedPrice?{...t,stockNote:linked.memo,welstoryMatchedByPrice:true}:t;
        sales.push({row,link:linked});
      }
    }
    return {specs:specs.filter(activeSpec),products:ctx.products,stocks,sales};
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
    const nameById=new Map(data.products.map(p=>[String(p.id),p.name]));
    const bySpec=new Map(),wholeByProduct=new Map();
    for(const spec of data.specs){
      const productNames=spec.sales_products.map(item=>nameById.get(item.id)||item.name||'—');
      const wholeItemStock=Boolean(spec.sales_products.length&&!spec.presets.length);
      const usage={monthly:null,mode:'none',start:'',end:period.end,days:0,total:0,rows:[]};
      const line={spec,productNames,wholeItemStock,sharedStock:false,stock:0,lowStock:false,sales:0,stockRows:[],saleRows:[],usage};
      bySpec.set(String(spec.id),line);
      if(wholeItemStock)for(const {id} of spec.sales_products){
        if(!wholeByProduct.has(id))wholeByProduct.set(id,[]);
        wholeByProduct.get(id).push(line);
      }
    }
    const issues=new Map();
    function issueFor(link){
      const id=JSON.stringify([link.productId,key(link.productName),key(link.memo),link.explicit,link.ambiguous,link.overlappingPresets]);
      if(!issues.has(id))issues.set(id,{...link,options:link.options.filter(activeSpec),stock:0,sales:0,stockRows:[],saleRows:[]});
      return issues.get(id);
    }
    for(const {row,link} of data.stocks){
      const whole=wholeByProduct.get(link.productId)||[],targets=new Set(whole);
      const activeMatches=link.stockSpecs.filter(activeSpec);
      for(const spec of activeMatches){
        const matched=bySpec.get(text(spec.id));
        targets.add(matched);
        if(activeMatches.length>1)matched.sharedStock=true;
      }
      if(!link.stockSpecs.length && link.spec?.is_active!==false &&
          (!link.options.length || link.options.some(s=>activeSpec(s)&&(!whole.length || s.presets.length)))){
        targets.add(issueFor(link));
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
      // 월 환산과 같은 30일 기준으로, 7일분을 중간 반올림 없이 비교합니다.
      line.lowStock=usage.monthly>0 && (line.stockRows.length>0 || !!line.spec.sales_product_id) &&
        line.stock*30<=usage.monthly*7;
    }
    return {period,rows:Array.from(bySpec.values()).sort((a,b)=>collator.compare(a.spec.trader,b.spec.trader)||
      collator.compare(a.spec.material,b.spec.material)||collator.compare(a.spec.cutting_spec,b.spec.cutting_spec)),
      issues:Array.from(issues.values()).sort((a,b)=>collator.compare(a.productName,b.productName)||collator.compare(a.memo,b.memo))};
  }
  root.DBMTWelstoryModel=Object.freeze({prepare,report,key,koreaDate});
})(globalThis);
