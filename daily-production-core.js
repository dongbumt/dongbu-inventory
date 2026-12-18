// Daily planning only. Changing a scenario never changes production or expense records.
(function(root){
  'use strict';
  const sum=(rows,key)=>rows.reduce((total,r)=>total+r[key],0);
  const positive=v=>Number.isFinite(v)&&v>0;
  const nonnegative=v=>Number.isFinite(v)&&v>=0;
  const roundKg=n=>Math.round(n*1e6)/1e6;
  const ceil=n=>Math.ceil(n-1e-8);
  const shift=8;

  function expenseRows(records){
    const rows=records.filter(r=>r?.active===true).map(r=>{
      const name=String(r.name||'경비');
      const amount=Number(String(r.monthlyCost??'').replace(/,/g,'').trim()||NaN);
      const labor=/^(생산직?|생산팀|가공장?|현장|작업자)?인건비(\(.*\))?$/.test(name.replace(/\s/g,''));
      return {name,kind:labor?'labor':'fixed',amount:nonnegative(amount)?amount:null};
    });
    if(!rows.length)rows.push({name:'기타 고정비 (미설정)',amount:null,kind:'fixed'});
    if(!rows.some(r=>r.kind==='labor'))rows.push({name:'생산 인건비 (미설정)',amount:null,kind:'labor'});
    return rows;
  }

  function calculate({items,expenses,days,salary}){
    const daily=kind=>{
      const selected=expenses.filter(r=>r.kind===kind);
      return positive(days)&&selected.every(r=>nonnegative(r.amount))?
        Math.round(sum(selected,'amount')/days):null;
    };
    const labor=daily('labor'),other=daily('fixed');
    const fixed=labor===null||other===null?null:labor+other;
    const dayRate=positive(salary)&&positive(days)?salary/days:null;
    const rows=items.map(r=>{
      const kg=nonnegative(r.kg)?r.kg:null;
      const cost=kg!==null&&nonnegative(r.unit)&&nonnegative(r.variable)?Math.round(kg*(r.unit+r.variable)):null;
      return {kg,cost,sales:kg!==null&&nonnegative(r.sell)?Math.round(kg*r.sell):null,
        hours:positive(r.speed)&&kg!==null?kg/r.speed:null,share:null,net:null,floor:null};
    });
    const used=rows.filter(r=>positive(r.kg));
    const kg=rows.every(r=>r.kg!==null)?roundKg(sum(used,'kg')):null;
    const total=key=>kg>0&&used.every(r=>r[key]!==null)?sum(used,key):null;
    const sales=total('sales'),cost=total('cost'),hours=total('hours');
    const contribution=sales!==null&&cost!==null?sales-cost:null;
    const budget=contribution!==null&&other!==null?contribution-other:null;
    const net=budget!==null&&labor!==null?budget-labor:null;
    const unpriced=used.filter(r=>r.sales===null);
    const unpricedKg=roundKg(sum(unpriced,'kg'));
    const needed=unpricedKg>0&&cost!==null&&fixed!==null?
      Math.max(0,cost+fixed-sum(used.filter(r=>r.sales!==null),'sales')):null;
    const unpricedFloor=needed!==null?ceil(needed/unpricedKg):null;
    const goal=positive(contribution)&&fixed!==null?ceil(fixed*kg/contribution*100)/100:null;
    const maxHours=budget!==null&&budget>=0&&dayRate?budget/dayRate*shift:null;
    const headcount=maxHours>0?ceil(maxHours/shift):null;
    const minutes=headcount?Math.floor(maxHours*60/headcount+1e-8):null;
    // Only use time shares if every active product has a known rate. Distribute
    // the rounding remainder so the item profits always add up to the day.
    if(kg>0&&fixed!==null){
      let cumulative=0,assigned=0;
      for(const r of used){
        cumulative+=hours!==null?r.hours:r.kg;
        const next=Math.round(fixed*cumulative/(hours??kg));
        r.share=next-assigned;
        assigned=next;
        if(r.cost===null)continue;
        r.floor=ceil((r.cost+r.share)/r.kg);
        if(r.sales!==null)r.net=r.sales-r.cost-r.share;
      }
    }
    const plannedHours=labor!==null&&dayRate?labor/dayRate*shift:null;
    return {rows,kg,cost,sales,contribution,labor,other,fixed,budget,net,dayRate,shift,plannedHours,
      avg:sales!==null?sales/kg:null,floor:cost!==null&&fixed!==null?ceil((cost+fixed)/kg):null,
      goal,gap:goal!==null?roundKg(goal-kg):null,
      maxHours,maxPeople:maxHours!==null?Math.floor(maxHours/shift+1e-9):null,headcount,minutes,
      minSpeed:positive(maxHours)?kg/maxHours:null,
      hours,people:hours!==null?ceil(hours/shift):null,
      unpricedKg,unpricedFloor,missingPrice:unpriced.length,missingCost:used.filter(r=>r.cost===null).length};
  }
  root.DBMTDailyModel=Object.freeze({expenseRows,calculate});
})(globalThis);
