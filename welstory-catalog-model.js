/* Resolve ERP inventory independently of the customer/spec shipment mappings. */
(function(root){
  'use strict';
  const welstory=root.DBMTWelstoryModel;
  const {key}=welstory;
  const text=value=>String(value??'').trim();
  const collator=new Intl.Collator('ko',{numeric:true,sensitivity:'base'});

  function prepare(snapshot,extraIds=[]){
    const items=snapshot.items;
    const links=items.flatMap(item=>item.links||[]);
    const ids=new Set([...links.map(link=>link.product_id),...extraIds].map(text).filter(Boolean));
    // Use the same receipt, transfer and ambiguous legacy SKU handling as the
    // stock report. Pass only a product filter, never the saved spec rules.
    const {products,stocks}=welstory.prepare({
      products:snapshot.products,ledger:snapshot.ledger,
      specs:[{id:'catalog',sales_products:Array.from(ids,id=>({id}))}]
    });
    const byProduct=new Map(),notes=new Map();
    for(const id of ids){
      byProduct.set(id,[]);
      notes.set(id,new Map());
    }
    function suggest(id,value){
      const memo=key(value);
      if(memo&&!notes.get(id).has(memo))notes.get(id).set(memo,text(value));
    }
    for(const link of links){
      const id=text(link.product_id);
      if(id)for(const memo of link.memos||[])suggest(id,memo);
    }
    for(const {row} of stocks){
      const id=row.labelProductId;
      if(!byProduct.has(id))continue;
      byProduct.get(id).push(row);
      suggest(id,row.stockNote);
    }
    for(const [id,values] of notes)notes.set(id,Array.from(values.values()).sort(collator.compare));
    return {items,products,byProduct,notes};
  }

  function match(data,links){
    const selected=new Set();
    let total=0;
    for(const link of links||[]){
      const terms=(link.memos||[]).map(key).filter(Boolean);
      for(const row of data.byProduct.get(text(link.product_id))||[]){
        // One receipt may be split across multiple warehouses or arrival dates.
        // Deduplicate the ledger rows themselves, not receipt IDs or LOTs.
        if(selected.has(row))continue;
        const memo=key(row.stockNote);
        if(terms.length&&!terms.some(term=>memo.includes(term)))continue;
        selected.add(row);
        total+=Math.round(row.stock*100);
      }
    }
    return {rows:Array.from(selected),kg:total/100};
  }

  root.DBMTWelstoryCatalogModel=Object.freeze({prepare,match,key});
})(globalThis);
