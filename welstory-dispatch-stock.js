(function(root){
  'use strict';
  const text=value=>String(value??'').trim();
  const unit=value=>text(value).toUpperCase();
  const key=value=>text(value).normalize('NFKC').toLowerCase().replace(/\s+/g,'');

  // Older summaries have a reformatted display name instead of the original SKU.
  // Match within the same customer and unit, never by resemblance or by stock availability.
  function wording(value){
    return key(value).replace(/[×*]/g,'x').replace(/돼지고기|돼지/g,'돈')
      .replace(/소고기/g,'우').replace(/팩/g,'pac').replace(/삼겹살/g,'삼겹').replace(/우부채살/g,'부채살')
      .replace(/제육볶음용/g,'제육용').replace(/[,·/()]/g,'');
  }
  function legacyItems(row,items){
    const candidates=items.filter(item=>unit(item.unit)===unit(row.unit));
    const exact=candidates.filter(item=>key(item.name)===key(row.name));
    if(exact.length)return exact;
    const [buyer,...parts]=text(row.name).normalize('NFKC').split(/\s+/);
    if(!buyer||!parts.length)return [];
    const terms=parts.join(' ').replace(/소고기\s*다짐육/g,'우민찌').split(/\s+/).map(wording).filter(Boolean);
    if(!terms.some(t=>/[가-힣]{2}/.test(t)&&!t.endsWith('산')&&!['냉장','냉동','슬라이스','원물','큐브'].includes(t)))return [];
    return candidates.filter(item=>{
      const m=text(item.name).normalize('NFKC').match(/^\(([^)]+)\)(.+)$/);
      if(!m||key(m[1])!==key(buyer)||m[2].includes('직송'))return false;
      const desc=wording(m[2])+' '+wording(item.spec);
      return terms.every(t=>{
        if(!/^\d/.test(t))return desc.includes(t);
        // 1 mm must not match 11 mm or 1.1 mm.
        for(let i=desc.indexOf(t);i>=0;i=desc.indexOf(t,i+1)){
          if(!/[\d.]/.test(desc[i-1]||'') && !(/\d$/.test(t)&&/[\d.]/.test(desc[i+t.length]||'')))return true;
        }
        return false;
      });
    });
  }

  function demandKg(row){
    if(row.kg!=null && text(row.kg))return Number(row.kg);
    if(unit(row.unit)==='KG')return Number(row.qty);
    return row.boxKg>0 ? Number(row.qty)*Number(row.boxKg) : null;
  }
  function resolve(row,items){
    if(row.itemCodes!=null || row.itemCode!=null){
      const codes=Array.isArray(row.itemCodes)?row.itemCodes:[row.itemCode];
      return [...new Set(codes.map(text))].map(code=>items.find(item=>code&&text(item.code)===code));
    }
    const matches=legacyItems(row,items);
    return matches.length===1?matches:[];
  }
  function lookup(row,data){
    const items=resolve(row,data.items);
    if(!items.length||items.some(item=>!item?.links?.length))return null;
    const links=items.flatMap(item=>item.links);
    const current=root.DBMTWelstoryCatalogModel.match(data,links).kg;
    const demand=demandKg(row);
    const short=Number.isFinite(demand)&&Math.round(current*1000)<Math.round(demand*1000);
    return {items,links,current,demand,short};
  }
  root.DBMTWelstoryDispatchStock=Object.freeze({resolve,lookup});
})(globalThis);
