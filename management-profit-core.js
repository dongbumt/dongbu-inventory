/* 출고 원본 기준 손익. 재고 잔액이나 현재 단가표로 과거 거래의 원가를 추정하지 않는다. */
(function(root){
  'use strict';

  const text=value=>String(value??'').trim().replace(/\s+/g,' ');
  const key=value=>text(value).toLowerCase();
  const search=value=>key(value).replace(/\s/g,'');
  const present=value=>value!=null && text(value)!=='';
  function numeric(value){
    if(typeof value==='number')return Number.isFinite(value)?value:null;
    if(typeof value!=='string' || !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value.trim()))return null;
    const n=Number(value.replace(/,/g,''));
    return Number.isFinite(n)?n:null;
  }

  function shipmentCost(t,kg){
    if(t._productionCostStatus==='pending' || String(t._pdaProvisional)==='true' ||
       (String(t.stockRowId).startsWith('stock_pending_') && t._productionCostStatus!=='final')){
      return {cost:null,reason:'생산원가 미확정'};
    }
    // PDA 정산 금액은 박스별로 원 단위 반올림되어 저장된다.
    const amount=numeric(t.productionCostAmount);
    if(amount>=0.5)return {cost:Math.round(amount),reason:''};
    const saved=[t.stockUnitPrice,t.productionCost,t.sourceStockPrice,t.stockPrice].find(present);
    if(saved===undefined && !present(t.productionCostAmount))return {cost:null,reason:'출고 원가 미기록'};
    const unit=numeric(saved);
    if(unit===0 || (saved===undefined && amount===0))return {cost:null,reason:'출고 원가 0원'};
    if(!(unit>0))return {cost:null,reason:'출고 원가 확인 필요'};
    const value=unit*kg;
    // 0.5원 경계에서 부동소수점 오차로 원가가 1원 작게 계산되는 것을 방지한다.
    const cost=Math.round(value+Number.EPSILON*value);
    return cost>0 && Number.isFinite(cost)?{cost,reason:''}:{cost:null,reason:'출고 원가 확인 필요'};
  }

  function matchNames({trader='',product=''}){
    const byTrader=search(trader),byProduct=search(product);
    return (name,parts)=>(!byTrader || search(name).includes(byTrader)) &&
      (!byProduct || parts.some(part=>search(part).includes(byProduct)));
  }

  // 월별 경비 배분을 마친 뒤에도 원본 손익 조회와 동일한 검색 기준을 사용한다.
  function filterRows(rows,filters={}){
    const matches=matchNames(filters);
    return rows.filter(r=>matches(r.trader,[r.product,r.brand,r.packunit,r.origin,r.grade]));
  }

  function analyze(transactions,{from='',to='',trader='',product='',products=[]}={}){
    const ledger=root.DBMTLedgerModel,date=ledger.date;
    if((from && date(from)!==from) || (to && date(to)!==to) || (from && to && from>to)){
      throw new Error('조회 기간을 확인해주세요.');
    }
    const matches=matchNames({trader,product});
    // 거래처원장과 같은 거래일·삭제·중복 ID 기준, 상품원장과 같은 품목 연결 기준.
    const ctx=ledger.prepare({transactions:transactions.filter(t=>t && !t.deleted_at),products});
    const rows=[];
    let undatedCount=0,unavailableSalesCount=0;
    for(const t of ctx.transactions){
      if(t.type!=='출고' || t._isProdUse || t._isProdOut || t._prodId || t._pdaSummaryRows)continue;
      const kg=numeric(t.weight??t.qty);
      if(!(kg>0))continue; // 박스 수만 차감한 0 KG 행 제외
      const day=t.date;
      if(day && ((from && day<from) || (to && day>to)))continue;
      const traderName=text(t.trader)||'거래처 미입력';
      const item=ledger.productFor(t,ctx);
      const field=k=>text(t[k])||text(item?.[k]);
      const name=text(t.product)||text(item?.name)||'품목 미입력';
      const brand=field('brand'),packunit=field('packunit'),origin=field('origin'),grade=field('grade');
      const parts=[name,brand,packunit,origin,grade];
      if(!matches(traderName,parts))continue;
      if(!day){undatedCount++;continue;}
      // 묶음 출고 시 반올림 차액이 나뉘기도 하므로 저장 금액(무상 0원 포함)이 우선이다.
      const price=numeric(t.price);
      const sales=present(t.amount)?numeric(t.amount):price==null?null:Math.round(price*kg);
      if(!Number.isFinite(sales)){unavailableSalesCount++;continue;}
      rows.push({id:t.id,date:day,trader:traderName,traderKey:key(traderName),
        partnerId:text(t.businessPartnerId),productId:text(t.labelProductId),processed:t.processed===true,
        product:name,brand,packunit,origin,grade,productKey:JSON.stringify(parts.map(key)),
        productName:parts.filter(Boolean).join(' · '),lot:text(t.lot),stockLocation:text(t.stockLocation),
        kg,price,sales,...shipmentCost(t,kg)});
    }
    return {rows,undatedCount,unavailableSalesCount};
  }

  function summarize(rows){
    let confirmedKg=0,confirmedSales=0,cost=0,pendingCount=0,pendingSales=0,pendingKg=0;
    for(const r of rows){
      if(r.cost==null){
        pendingCount++;pendingKg+=r.kg;pendingSales+=r.sales;
      }else{
        confirmedKg+=r.kg;confirmedSales+=r.sales;cost+=r.cost;
      }
    }
    const weight=n=>Number(n.toFixed(6));
    confirmedKg=weight(confirmedKg);
    pendingKg=weight(pendingKg);
    const profit=confirmedSales-cost;
    return {count:rows.length,kg:weight(confirmedKg+pendingKg),sales:confirmedSales+pendingSales,
      confirmedKg,confirmedSales,cost,profit,
      margin:confirmedSales?profit/confirmedSales*100:null,perKg:confirmedKg?profit/confirmedKg:null,
      pendingCount,pendingSales,pendingKg};
  }

  function group(rows,dimension){
    if(!['trader','product'].includes(dimension))throw new Error('손익 집계 기준을 확인해주세요.');
    const groups=new Map();
    for(const row of rows){
      const key=row[dimension+'Key'];
      if(!groups.has(key))groups.set(key,{key,name:dimension==='trader'?row.trader:row.productName,rows:[]});
      groups.get(key).rows.push(row);
    }
    return Array.from(groups.values(),g=>({...g,...summarize(g.rows)}));
  }

  root.DBMTManagementProfitCore=Object.freeze({analyze,filterRows,summarize,group});
})(globalThis);
