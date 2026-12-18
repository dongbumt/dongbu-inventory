/* 일일 생산 분석용 읽기 전용 자료. 생산량은 작업일의 생산일보에서만 가져온다. */
(function(root){
  'use strict';
  const text=v=>String(v??'').trim().replace(/\s+/g,' ');
  const key=v=>text(v).toLowerCase();
  const idOf=r=>text(r.labelProductId||r.productId);
  const list=v=>Array.isArray(v)?v:[];
  const weight=v=>Math.round(v*1e6)/1e6;
  const present=v=>v!=null&&text(v)!=='';
  const pending=r=>r._productionCostStatus==='pending'||String(r._pdaProvisional)==='true';
  function number(value){
    if(typeof value==='number')return Number.isFinite(value)?value:null;
    if(typeof value!=='string'||!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value.trim()))return null;
    const n=Number(value.replace(/,/g,''));
    return Number.isFinite(n)?n:null;
  }
  function day(value){
    const parts=text(value).split(/[T ]/)[0].replace(/\//g,'-').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if(!parts)return '';
    const result=[parts[1],parts[2].padStart(2,'0'),parts[3].padStart(2,'0')].join('-');
    const dt=new Date(result+'T00:00:00Z');
    return Number.isFinite(dt.getTime())&&dt.toISOString().slice(0,10)===result?result:'';
  }
  function live(rows){
    const seen=new Set();
    return list(rows).filter(r=>{
      if(!r||r.deleted_at||r.deletedAt||r._deletedAt)return false;
      const id=text(r.id);
      if(!id)return true;
      if(seen.has(id))return false;
      seen.add(id);return true;
    });
  }
  function quantity(row){return number(row.qty??row.weight);}
  function amount(row){
    if(present(row.amount))return number(row.amount);
    const price=number(row.price??row.stockUnitPrice);
    return price===null?null:price*quantity(row);
  }

  // 저장 단가에는 로스가 반영되어 있다. 투입금액을 다시 더하지 않는다.
  function workOutputs(job,warnings){
    const outputs=list(job.outputs).filter(r=>r&&quantity(r)>0).map(row=>({
      row,job,kg:quantity(row),used:0,cost:amount(row)
    }));
    if(outputs.length!==list(job.outputs).length)warnings.add('중량이 없거나 올바르지 않은 생산 행은 집계에서 제외했습니다.');
    const inputs=list(job.inputs).filter(Boolean);
    const provisional=pending(job)||inputs.some(r=>pending(r)||
      ([r.price,r.amount,r.stockUnitPrice].some(present)&&!(amount(r)>0)));
    if(provisional||outputs.some(o=>pending(o.row))){
      for(const o of outputs)if(provisional||pending(o.row))o.cost=null;
      return outputs;
    }
    // 일부 과거 일보는 생산단가가 없다. 생산일보와 같이 입력된 금액을 먼저
    // 차감하고, 확인된 투입 잔액만 단가 없는 행의 KG 비율로 나눈다.
    const missing=outputs.filter(o=>o.cost===null&&!present(o.row.price)&&!present(o.row.amount));
    if(missing.length&&inputs.length&&inputs.every(r=>amount(r)>0)&&outputs.every(o=>o.cost>0||missing.includes(o))){
      const remaining=inputs.reduce((s,r)=>s+amount(r),0)-outputs.reduce((s,o)=>s+(o.cost||0),0);
      const kg=missing.reduce((s,o)=>s+o.kg,0);
      if(remaining>0){
        for(const o of missing)o.cost=Math.ceil(remaining/kg)*o.kg;
        warnings.add('생산금액이 없는 행은 확인된 원료 투입 잔액을 생산중량 기준으로 배분했습니다.');
      }
    }
    return outputs;
  }

  function netOutputs(jobs,warnings){
    const outputs=jobs.flatMap(job=>workOutputs(job,warnings));
    const source=new Map(),legacyNames=new Set();
    for(const o of outputs){
      const id=text(o.row.stockRowId);
      if(id)source.set(id,source.has(id)?null:o);
      else if(text(o.row.product))legacyNames.add(key(o.row.product));
    }
    // 구형 일보의 이름·LOT만으로 전일 재고와 당일 생산품을 구분할 수 없다.
    for(const job of jobs)for(const input of list(job.inputs)){
      if(!input||!(quantity(input)>0))continue;
      const id=text(input.stockRowId);
      if(!source.has(id)){
        if(legacyNames.has(key(input.product)))warnings.add('재고 식별번호가 없는 동명 생산품은 재투입 여부를 확인해주세요.');
        continue;
      }
      const o=source.get(id);
      if(!o||o.job===job){
        warnings.add('재고 식별번호가 중복된 재투입은 자동 차감하지 않았습니다.');continue;
      }
      if(weight(o.used+quantity(input))>o.kg)warnings.add('당일 재투입량이 생산량을 초과해 생산량까지만 차감했습니다.');
      o.used=Math.min(o.kg,weight(o.used+quantity(input)));
    }
    return outputs;
  }

  const attributes=['brand','packunit','origin','grade'];
  function normalize(field,v){
    const s=key(v);
    if(field==='origin')return ({__proto__:null,'미국':'미국산','호주':'호주산','국내':'국내산','한국':'국내산','국산':'국내산'})[s]||s;
    return field==='packunit'?s.replace(/\s/g,''):s;
  }
  const compatible=(r,p)=>attributes.every(k=>!text(r[k])||!text(p[k])||normalize(k,r[k])===normalize(k,p[k]));
  function indexBy(rows,field){
    const result=new Map();
    for(const r of rows){
      const id=key(r[field]);
      if(!result.has(id))result.set(id,[]);
      result.get(id).push(r);
    }
    return result;
  }
  function catalog(products){
    const byId=new Map(products.map(p=>[text(p.id),p])),byName=indexBy(products,'name');
    function matches(row){
      const name=key(row.product||row.name);
      return (byName.get(name)||[]).filter(p=>compatible(row,p)&&
        (!text(row.productCode)||!text(p.productCode)||text(row.productCode)===text(p.productCode)));
    }
    function describe(row){
      const supplied=idOf(row),possible=supplied?[]:matches(row);
      const product=supplied?byId.get(supplied):possible.length===1?possible[0]:null;
      const productId=supplied||text(product?.id),name=text(row.product||row.name)||text(product?.name);
      const info={productId,name,productCode:text(row.productCode)||text(product?.productCode)};
      for(const k of attributes)info[k]=text(row[k])||text(product?.[k]);
      info.id=JSON.stringify([productId,productId?'':info.productCode,key(name),...attributes.map(k=>normalize(k,info[k]))]);
      return info;
    }
    return {matches,describe};
  }

  function salesPrices(rows,date,transactions,prices,items,outputs){
    const start=new Date(Date.parse(date)-29*86400000).toISOString().slice(0,10);
    const byName=indexBy(rows,'name'),byId=indexBy(rows,'productId');
    const sourceIds=new Map(),averages=new Map(),quotes=new Map();
    function remember(id,productId){
      if(id&&productId)sourceIds.set(id,sourceIds.has(id)&&sourceIds.get(id)!==productId?null:productId);
    }
    for(const o of outputs)remember(text(o.row.stockRowId),idOf(o.row));
    for(const t of transactions)if((t.type==='생산입고'||t.type==='입고')&&day(t.date)<=date)remember(text(t.stockRowId),idOf(t));
    function match(r,sourceId=''){
      const id=idOf(r)||sourceId;
      const candidates=id?byId.get(key(id)):byName.get(key(r.product||r.name));
      if(!candidates||sourceId===null||(sourceId&&sourceId!==id))return;
      const exact=candidates.filter(p=>compatible(r,p)&&(!id||p.productId===id));
      if(exact.length!==1)return;
      if(!id){
        if(r._pdaRawRequestId||r._pdaRawPackageId||r.erpRawOutbound)return;
        if(text(r.productCode)&&exact[0].productCode&&text(r.productCode)!==exact[0].productCode)return;
        const possible=items.matches(r);
        if(possible.length>1||possible.length===1&&text(possible[0].id)!==exact[0].productId)return;
      }
      return exact[0].id;
    }
    for(const t of transactions){
      if(t.type!=='출고'||t._isProdUse||t._isProdOut||t._prodId||t._pdaSummaryRows)continue;
      const when=day(t.date);
      if(!when||when<start||when>date)continue;
      const kg=number(t.weight??t.qty),sales=present(t.amount)?number(t.amount):number(t.price)*kg;
      if(!(kg>0&&sales>0))continue;
      const id=match(t,sourceIds.get(text(t.stockRowId)));
      if(!id)continue;
      const total=averages.get(id)||{amount:0,kg:0,count:0};
      total.amount+=sales;total.kg+=kg;total.count++;
      averages.set(id,total);
    }
    for(const p of prices){
      const rate=number(p.price);
      if(!(rate>0)||day(p.date)>date)continue;
      const id=match(p);
      if(!id)continue;
      if(!quotes.has(id))quotes.set(id,new Set());
      quotes.get(id).add(rate);
    }
    for(const row of rows){
      const total=averages.get(row.id),quote=quotes.get(row.id);
      if(total){
        row.sell=Math.round(total.amount/total.kg);
        row.sellSource='최근 30일 출고 가중평균 · '+total.count+'건';
      }else if(quote?.size===1){
        row.sell=[...quote][0];
        row.sellSource='현재 단가표';
      }else{
        row.sell=null;
        row.sellSource=quote?.size>1?'단가표 금액 상이':'판매단가 미확인';
      }
    }
  }

  function build({date,entries,transactions,prices,products}){
    const target=day(date);
    if(!target)throw Error('작업일을 확인해주세요.');
    const warnings=new Set();
    const daily=live(entries).filter(e=>day(e.work_date||e.date||e.key?.[0])===target);
    const jobs=daily.filter(e=>(e.job_type||e.jobType||'생산')==='생산');
    const outputs=netOutputs(jobs,warnings),items=catalog(live(products));
    const grouped=new Map();
    let excludedKg=0;
    for(const o of outputs){
      excludedKg+=o.used;
      const kg=weight(o.kg-o.used);
      if(!(kg>0))continue;
      const description=items.describe(o.row);
      if(!description.name)description.name='품목 미입력';
      const group=grouped.get(description.id)||{...description,kg:0,material:0,jobs:new Set()};
      group.jobs.add(o.job);
      group.kg=weight(group.kg+kg);
      const cost=kg===o.kg?o.cost:o.cost*kg/o.kg;
      const won=Math.round(cost+Number.EPSILON*cost);
      group.material=group.material!==null&&won>0&&Number.isSafeInteger(won)?group.material+won:null;
      grouped.set(description.id,group);
    }
    const rows=Array.from(grouped.values(),({jobs,...row})=>({...row,workCount:jobs.size}));
    if(rows.length)salesPrices(rows,target,live(transactions),live(prices),items,outputs);
    if(jobs.some(e=>!list(e.outputs).length))warnings.add('생산 품목이 없는 작업은 집계에서 제외했습니다.');
    return {rows,workCount:jobs.length,skippedBundles:daily.length-jobs.length,excludedKg:weight(excludedKg),warnings:[...warnings]};
  }
  root.DBMTDailySources=Object.freeze({build});
})(globalThis);
