/* 한 달의 전체 출고행에 경비를 한 번만 배분한다. 검색과 거래처별·제품별 집계는 배분 후 수행한다. */
(function(root){
  'use strict';
  const profit=root.DBMTManagementProfitCore;
  const emptyKinds=()=>({delivery:0,commission:0,processing:0,admin:0,other:0});
  const expenseKinds=new Set(Object.keys(emptyKinds()));
  function targetKey(row,dimension){
    if(dimension!=='trader' && dimension!=='product')throw Error('배분 대상을 확인해주세요.');
    const id=dimension==='trader'?row.partnerId:row.productId;
    return id?'id:'+id:'name:'+row[dimension+'Key'];
  }

  // KG 단위의 소수점 6자리까지 원본 손익의 중량 합계와 같은 정밀도로 비교한다.
  // 원 단위 배분에서 큰 금액 × 중량을 곱해도 나머지의 순서가 변하지 않도록 정수로 처리한다.
  function units(value){
    return value>0 && Number.isFinite(value)?BigInt(value.toFixed(6).replace('.','')):0n;
  }
  function buildPool(candidates,basis,trader,product){
    const items=[];
    let total=0n;
    for(const c of candidates){
      if(trader && trader!==c.trader || product && product!==c.product)continue;
      const weight=basis==='sales'?c.sales:basis==='kg'||(basis==='processedKg' && c.row.processed)?c.kg:0n;
      if(weight>0n){
        items.push({row:c.row,id:c.id,weight});
        total+=weight;
      }
    }
    return {items,total};
  }

  // 최대잔여법. 동일한 나머지는 출고 ID로 정렬한다. 환불은 같은 배분 결과의 부호만 바꾼다.
  function distribute(pool,amount,field,kind){
    const absolute=BigInt(Math.abs(amount)),sign=amount<0?-1:1;
    let remaining=Math.abs(amount);
    const shares=pool.items.map(({row,id,weight})=>{
      const numerator=weight*absolute;
      const share=Number(numerator/pool.total);
      remaining-=share;
      return {row,id,share,remainder:numerator%pool.total};
    });
    if(remaining){
      shares.sort((a,b)=>a.remainder!==b.remainder?(a.remainder>b.remainder?-1:1):
        (a.id===b.id?0:a.id<b.id?-1:1));
      for(let i=0;i<remaining;i++)shares[i].share++;
    }
    let held=0;
    for(const {row,share} of shares){
      if(row.cost==null){
        row.held+=sign*share;
        held+=sign*share;
      }else{
        row[field]+=sign*share;
        row.kinds[kind]+=sign*share;
      }
    }
    return held;
  }

  function allocate(rows,expenses){
    const result=rows.map(row=>({...row,direct:0,common:0,held:0,kinds:emptyKinds()}));
    const candidates=result.map(row=>({row,id:String(row.id),sales:units(row.sales),kg:units(row.kg),
      trader:targetKey(row,'trader'),product:targetKey(row,'product')}));
    const pools=new Map();
    const totals={review:0,reviewCount:0,excluded:0,assigned:0,unallocated:0,unallocatedCount:0,held:0,direct:0,common:0};
    const charges=expenses.map(expense=>{
      const {amount,kind,basis,traderKey='',productKey=''}=expense;
      if(!Number.isSafeInteger(amount))throw Error('경비는 원 단위 정수로 입력해주세요.');
      const line={...expense,allocated:0,unallocated:0,held:0};
      if(kind==='exclude'){
        totals.excluded+=amount;
      }else if(!expenseKinds.has(kind)){
        totals.review+=amount;
        totals.reviewCount++;
      }else if(amount!==0){
        const key=JSON.stringify([basis,traderKey,productKey]);
        if(!pools.has(key))pools.set(key,buildPool(candidates,basis,traderKey,productKey));
        const pool=pools.get(key);
        if(!pool.total){
          line.unallocated=amount;
          totals.unallocated+=amount;
          totals.unallocatedCount++;
        }else{
          const field=traderKey||productKey?'direct':'common';
          line.allocated=amount;
          line.held=distribute(pool,amount,field,kind);
          totals.assigned+=amount;
          totals.held+=line.held;
          totals[field]+=amount-line.held;
        }
      }
      return line;
    });
    for(const row of result)row.operating=row.cost==null?null:row.sales-row.cost-row.direct-row.common;
    return {rows:result,expenses:charges,totals};
  }

  function withOperating(rows,base){
    let direct=0,common=0,held=0;
    const kinds=emptyKinds();
    for(const row of rows){
      direct+=row.direct??0;
      common+=row.common??0;
      held+=row.held??0;
      for(const kind of expenseKinds)kinds[kind]+=row.kinds?.[kind]??0;
    }
    const operating=base.profit-direct-common;
    return {...base,direct,common,held,kinds,operating,
      operatingMargin:base.confirmedSales?operating/base.confirmedSales*100:null,
      operatingPerKg:base.confirmedKg?operating/base.confirmedKg:null};
  }
  const summarize=rows=>withOperating(rows,profit.summarize(rows));
  const group=(rows,dimension)=>profit.group(rows,dimension).map(g=>withOperating(g.rows,g));
  root.DBMTManagementAllocationCore=Object.freeze({targetKey,allocate,summarize,group});
})(globalThis);
