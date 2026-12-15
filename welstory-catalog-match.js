/* Read-only candidates. Contract codes and ERP product IDs are never inferred
   from each other. A suggestion can only reuse a registered customer/spec link. */
(function(root){
  'use strict';
  const text=value=>String(value??'').trim();
  const key=value=>text(value).normalize('NFKC').toLowerCase().replace(/\s+/g,'');
  const trader=value=>key(value).replace(/^(?:\(주\)|주식회사)/,'').replace(/\(주\)$/,'');

  // Identify the cut before considering the cooking method. In particular,
  // 목전지(갈비용) is not 갈비, and 우삼겹 is not pork belly.
  function material(value){
    const s=key(value).replace(/(?:냉장|냉동|수입)/g,'')
      .replace(/우삼겹(?!양지)/g,'삼겹양지').replace(/등심덧살/g,'가브리')
      .replace(/미박(전지|후지)/g,'미$1').replace(/다짐육|분쇄육/g,'민찌')
      .replace(/(?:미티)?백립/g,'백립').replace(/앞다리/g,'전지').replace(/뒷다리/g,'후지');
    const part=s.match(/목전지|미전지|미후지|후지|전지|차돌양지|삼겹양지|차돌박이|삼겹|가브리|등심|안심|목심|목살|항정|살치|부채|아롱사태|사태|(?:우|돈)?민찌|우둔|볼살|사골|잡뼈|곱창|스지|홍두깨|로인립|백립|등갈비|la갈비|갈비|전각|우지방/);
    return part?.[0]||s.split(/[,(/]/)[0];
  }
  const methods=[
    /원물|덩어리/, /큐브|찹스테이크/, /돌돌|말이/, /탕수육/, /돈(?:까스|가스|카츠)/,
    /잡채|유슬|채썰|(?:^|[,()]|mm)채(?:[,()]|$)/, /제육|불고기/, /갈비용|\(갈비\)|갈비$/, /카레|짜장/,
    /수육/, /슬라이스|대패/, /반절|반컷/, /십자/, /찜용/
  ];
  const method=s=>methods.find(pattern=>pattern.test(s));
  const temperature=s=>s.match(/냉장|냉동/)?.[0];
  function origins(value){
    const s=key(value).replace(/국내|한국|한우|한돈|국산/g,'국내');
    return [...new Set(s.match(/국내|미국|호주|스페인|캐나다|덴마크|오스트리아|칠레|프랑스|독일|뉴질랜드|네덜란드|멕시코|폴란드|브라질|아일랜드|영국|벨기에|이탈리아|헝가리/g))].sort().join('/');
  }
  function dimensions(value){
    const s=key(value).replace(/[x×✕]/g,'*');
    const axes=[];
    for(const m of s.matchAll(/(\d+(?:\.\d+)?(?:\*\d+(?:\.\d+)?){0,2})(mm|cm)?/g)){
      if(!m[2]&&!m[1].includes('*'))continue;
      for(const n of m[1].split('*'))axes.push(Math.round(Number(n)*(m[2]==='cm'?100:10)));
    }
    return axes.sort((a,b)=>a-b).join('*');
  }
  // Compare a unit pack with a unit pack and box totals with box totals.
  // A variable-weight "20KG내외" on the contract is not a fixed box weight.
  function packaging(value,inner=''){
    const s=key(value);
    const pack=s.match(/([\d.]+)(kg|g)[*x×](\d+)(?:pac[k]?|pk|ea|팩|개|봉)/);
    const grams=m=>m?Math.round(Number(m[1])*(m[2]==='kg'?1000:1)):0;
    const single=grams(pack||s.match(/([\d.]+)(kg|g)\/(?:pack?|pk|ea|팩)/)||key(inner).match(/([\d.]+)(kg|g)/));
    const box=pack?single*Number(pack[3]):grams(s.match(/([\d.]+)(kg|g)\/(?:box|박스)/));
    return [single,box];
  }

  function candidate(contract,spec,products){
    const customer=trader(spec.trader);
    if(customer!==contract.trader&&!customer.startsWith(contract.trader+'('))return;
    const ids=[...new Set((spec.sales_products||[]).map(p=>text(p.id)).filter(id=>id&&products.get(id)?.isActive!==false&&products.has(id)))];
    const skus=ids.map(id=>products.get(id));
    if(!skus.length||!skus.some(p=>material(p.name)===contract.part))return;
    const memos=[...new Map((spec.presets||[]).filter(key).map(v=>[key(v),text(v)])).values()];
    const links=ids.map(product_id=>({product_id,memos:[...memos]}));
    const issues=[],matches=['거래처·품목 일치'];
    let score=0;
    if(material(spec.material)!==contract.part||skus.some(p=>material(p.name)!==contract.part)){
      issues.push('원재료와 납품 품목 확인');score-=5;
    }
    const cut=key(spec.cutting_spec);
    const label=[spec.material,...skus.map(p=>p.name),...memos].map(key).join(',');
    const usage=method(cut)||method(label);
    const size=dimensions(cut);
    if(contract.method&&usage){
      if(contract.method===usage){score+=16;matches.push('가공 방식 일치');}
      else{score-=16;issues.push('가공 방식 다름');}
    }else if(contract.raw&&(size||label.includes('(작업)')||skus.some(p=>p.kind==='제품'))){
      score-=10;issues.push('원물·가공품 확인');
    }
    if(contract.tender!==(cut+label).includes('연육')){score-=5;issues.push('연육 여부 확인');}
    if(contract.storage){
      const mismatch=skus.some(p=>(temperature(key(p.storage))||temperature(key(p.name))||temperature(key(spec.material)))!==contract.storage);
      if(mismatch){score-=6;issues.push(contract.storage+' 보관 여부 확인');}
      else score+=3;
    }
    if(contract.size&&size){
      if(contract.size===size){score+=12;matches.push('세절 치수 일치');}
      else{score-=8;issues.push('세절 치수 다름');}
    }
    const origin=origins(spec.origin),skuOrigin=origins(skus.map(p=>p.origin).join(','));
    if(contract.origin&&[origin,skuOrigin].some(v=>v&&v!==contract.origin)){score-=7;issues.push('원산지 다름');}
    else if(contract.origin&&(origin||skuOrigin)){score+=3;matches.push('원산지 일치');}
    const weights=packaging(spec.outer_packaging_spec,spec.inner_packaging_spec);
    const common=weights.map((weight,i)=>weight&&contract.pack[i]?weight===contract.pack[i]:null);
    if(common.includes(false)){score-=5;issues.push('포장 중량 다름');}
    else if(common.includes(true)){score+=5;matches.push('포장 중량 일치');}
    if(!memos.length)issues.push('비고가 없어 전체 재고 포함');
    return {spec,links,score,issues,matches};
  }

  function suggest(snapshot){
    const products=new Map(snapshot.products.map(p=>[text(p.id),p]));
    const rows=snapshot.items.filter(item=>!item.links?.length).map(item=>{
      const parts=key(item.name).match(/^\(([^()]+)\)(.+)$/);
      if(!parts)return {item,candidates:[]};
      const body=parts[2]+','+key(item.spec);
      const contract={trader:trader(parts[1]),part:material(body),method:method(body),origin:origins(body),
        storage:temperature(body),tender:body.includes('연육'),raw:/원물|덩어리/.test(body),
        size:dimensions(item.spec)||dimensions(parts[2]),pack:packaging(body)};
      if(!contract.trader||!contract.part)return {item,candidates:[]};
      const ranked=snapshot.specs.map(s=>candidate(contract,s,products)).filter(Boolean)
        .sort((a,b)=>b.score-a.score||text(a.spec.id).localeCompare(text(b.spec.id)));
      const candidates=ranked.map(({spec,links,score,issues,matches})=>{
        if(ranked.length>1&&ranked[0].score===ranked[1].score&&score===ranked[0].score)issues.unshift('동일 조건의 후보가 여러 개입니다');
        else if(score<ranked[0].score)issues.push('다른 후보가 계약 조건에 더 가깝습니다');
        return {spec,links,review:issues.length>0,reasons:issues.length?issues:matches};
      });
      return {item,candidates};
    });
    // Different codes may legitimately share inventory. Warn about overlapping
    // first choices without promoting a less relevant cut to avoid the warning.
    const targets=new Map();
    for(const {item,candidates:[best]} of rows){
      for(const {product_id,memos} of best?.links||[]){
        if(!targets.has(product_id))targets.set(product_id,[]);
        targets.get(product_id).push({code:item.code,best,terms:memos.map(key)});
      }
    }
    const shared=new Set();
    for(const group of targets.values())for(const {code,best,terms} of group){
      if(group.some(g=>g.code!==code&&(!g.terms.length||!terms.length||terms.some(t=>g.terms.includes(t)))))shared.add(best);
    }
    for(const best of shared){
      best.reasons=['다른 품목코드와 재고 공유 가능',...(best.review?best.reasons:[])];
      best.review=true;
    }
    return rows;
  }
  root.DBMTWelstoryCatalogMatch=Object.freeze({suggest});
})(globalThis);
