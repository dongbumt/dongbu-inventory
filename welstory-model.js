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
    const stockMap=root.DBMTStockLedger.calculate(ctx.transactions,{products:ctx.products});
    const receiptRows=new Map(),legacyReceipts=new Map(),sourceMatches=new Map();
    const legacyKey=row=>JSON.stringify([key(row.product),text(row.lot)]);
    const mappedNames=new Set(ctx.products.filter(p=>byProduct.has(text(p.id))).map(p=>key(p.name)));
    for(const row of ctx.transactions){
      if(!['입고','생산입고'].includes(row.type))continue;
      if(!row.stockRowId){
        const group=legacyKey(row);
        if(!legacyReceipts.has(group))legacyReceipts.set(group,[]);
        legacyReceipts.get(group).push(row);continue;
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
        linked={...linked,spec:null,memo:'',ambiguous:true,overlappingPresets:false};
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
    for(const stock of Object.values(stockMap)){
      if(cents(stock.stock)===0 && !Number(stock.stockBoxes))continue;
      const legacy=!stock.stockRowId?legacyReceipts.get(legacyKey(stock)):null;
      const linked=sourceMatch(text(stock.stockRowId))|| (legacy?.length?matchReceipts(legacy):null) ||
        match({...stock,labelProductId:'',productId:''},stock.stockNote);
      if(linked.spec || linked.options.length || (!linked.productId&&mappedNames.has(key(stock.product))))stocks.push({row:stock,link:linked});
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

  function report(data,month){
    const bySpec=new Map(data.specs.map(spec=>[String(spec.id),{spec,stock:0,sales:0,stockRows:[],saleRows:[]}]));
    const issues=new Map();
    function add(entry,isStock){
      const {row,link}=entry,kg=cents(isStock?row.stock:row.weight);
      let target=bySpec.get(text(link.spec?.id));
      if(!target){
        const id=JSON.stringify([link.productId,key(link.productName),key(link.memo),link.explicit,link.ambiguous,link.overlappingPresets]);
        if(!issues.has(id))issues.set(id,{...link,stock:0,sales:0,stockRows:[],saleRows:[]});
        target=issues.get(id);
      }
      if(isStock){target.stock+=kg;target.stockRows.push(row);}
      else {target.sales+=kg;target.saleRows.push(row);}
    }
    data.stocks.forEach(item=>add(item,true));
    data.sales.filter(item=>item.row.date.slice(0,7)===month).forEach(item=>add(item,false));
    return {rows:Array.from(bySpec.values()).sort((a,b)=>collator.compare(a.spec.trader,b.spec.trader)||
      collator.compare(a.spec.material,b.spec.material)||collator.compare(a.spec.cutting_spec,b.spec.cutting_spec)),
      issues:Array.from(issues.values()).sort((a,b)=>collator.compare(a.productName,b.productName)||collator.compare(a.memo,b.memo))};
  }
  root.DBMTWelstoryModel=Object.freeze({prepare,report,key});
})(globalThis);
