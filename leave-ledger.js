// Calendar dates only. Never mix an ISO date parsed at UTC midnight with local midnight.
(function(root, factory){
  const api = factory();
  if(typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DBMTLeave = api;
})(globalThis, function(){
  'use strict';
  const year = date => Number(date.slice(0,4));
  const stamp = ms => new Date(ms).toISOString().slice(0,10);
  const shift = (date,days) => stamp(Date.parse(date)+days*86400000);
  const end = y => y+'-12-31';
  const start = y => y+'-01-01';
  const minDate = (a,b) => a < b ? a : b;
  function monthDate(hire,months){
    const [y,m,d] = hire.split('-').map(Number);
    const next = Date.UTC(y,m+months,1);
    return stamp(Math.min(next,Date.UTC(y,m-1+months,d)));
  }
  function annual(n){
    return Math.min(25,15+Math.floor((n-1)/2));
  }
  function fiscalGrant(hire,y){
    const diff = y-year(hire);
    if(diff<1) return 0;
    if(hire.endsWith('-01-01')) return annual(diff);
    if(diff>1) return annual(diff-1);
    const boundary = Date.parse(start(y));
    const prorated = 15*(boundary-Date.parse(hire))/(boundary-Date.parse(start(y-1)));
    // Preserve full-day rounding on grants already issued before 2027.
    return y<2027 ? Math.ceil(prorated) : Math.ceil(prorated*2)/2;
  }
  function termsAt(emp,date){
    return (emp.leaveBook?.rates || []).reduce((best,r)=>
      r.from<=date && (!best || r.from>=best.from) ? r : best,null);
  }
  function price(days,terms){
    if(!days) return 0;
    return terms?.rate>0 && terms.hours>0 ? Math.round(days*terms.hours*terms.rate) : null;
  }
  const charge = r => ['연차','오전반차','오후반차'].includes(r.type) || !r.type || r.date?.length===4
    ? Math.max(0,Number(r.days)||0) : 0;

  // A monthly payroll deduction only offsets leave when explicitly marked unpaid.
  // Imported month-only corrections retain the source dates without guessing which days were unpaid.
  function usage(emp,records,deductions){
    const rows = records.filter(r=>r.empId===emp.id && charge(r)>0).map(r=>({
      id:r.id, date:r.date.length===4 ? r.date+'-01-01' : r.date, days:charge(r), unpaid:0
    })).sort((a,b)=>a.date.localeCompare(b.date));
    const corrections = deductions.filter(d=>d.empId===emp.id && d.unpaid)
      .sort((a,b)=>Number(!!b.leaveIds?.length)-Number(!!a.leaveIds?.length));
    let conflict = false;
    for(const d of corrections){
      let left = Number(d.days);
      for(const r of rows){
        if(!r.date.startsWith(d.month) || (d.leaveIds?.length && !d.leaveIds.includes(r.id))) continue;
        const qty = Math.min(left,r.days);
        r.days-=qty;
        r.unpaid+=qty;
        left-=qty;
        if(!left) break;
      }
      if(left>0) conflict=true;
    }
    return {rows,conflict};
  }

  // Grant lots keep the issue year even when the first-year deadline is in the next year.
  function grants(emp,records,through){
    const hire = emp.hireDate;
    const absences = records.filter(r=>r.empId===emp.id && r.type==='결근');
    const lots = [];
    let legal=0;
    const firstEnd = shift(monthDate(hire,12),-1);
    for(let i=1;i<=11;i++){
      const date = monthDate(hire,i);
      const prev = monthDate(hire,i-1);
      if(date>through || absences.some(r=>r.date>=prev && r.date<date)) continue;
      lots.push({date,expires:firstEnd,days:1,kind:'monthly'});
      legal++;
    }
    for(let y=year(hire)+1;y<=year(through);y++){
      const idx=y-year(hire);
      const anniversary=monthDate(hire,12*idx);
      const days=emp.leaveBook?.grants?.[y] ?? fiscalGrant(hire,y);
      if(days) lots.push({date:start(y),expires:end(y),days,kind:'annual'});
      if(anniversary<=through) legal+=emp.leaveBook?.anniversaries?.[y] ?? annual(idx);
    }
    return {lots,legal,firstEnd};
  }

  function calculate(emp,records,deductions,asOf){
    const y=year(asOf);
    const cutoff=minDate(asOf,emp.resignDate || asOf);
    const hire=emp.hireDate;
    const empty={year:y,asOf,earned:0,planned:0,opening:0,used:0,reserved:0,expired:0,
      balance:0,available:0,unpaid:0,legal:0,fiscal:0,lifetimeUsed:0,lots:[],over:0,conflict:false};
    if(!hire || hire>cutoff || !Number.isFinite(Date.parse(hire))) return empty;
    const {rows,conflict}=usage(emp,records,deductions);
    const {lots,firstEnd}=grants(emp,records,emp.resignDate?minDate(end(y),emp.resignDate):end(y));
    const live=lots.filter(g=>g.date<=cutoff);
    const sum=xs=>xs.reduce((n,r)=>n+r.days,0);
    const pools=new Map();
    function pool(g){
      const key=year(g.date)+'-'+g.kind;
      if(!pools.has(key)) pools.set(key,{key,origin:year(g.date),kind:g.kind,expires:g.expires,issued:0,left:0});
      return pools.get(key);
    }
    const events=[
      ...live.map(g=>({date:g.date,grant:g})),
      ...rows.filter(r=>r.date<=cutoff && r.date>=hire && r.days>0)
    ].sort((a,b)=>a.date.localeCompare(b.date));
    const ordered=()=>Array.from(pools.values()).sort((a,b)=>a.expires.localeCompare(b.expires)||a.origin-b.origin);
    let debt=0,opening=0,lifetimeUsed=0;
    for(const event of events){
      if(year(event.date)<y && event.grant?.expires>=start(y)) opening+=event.grant.days;
      if(event.grant){
        const p=pool(event.grant);
        const prepaid=Math.min(debt,event.grant.days);
        debt-=prepaid;
        p.issued+=event.grant.days;
        p.left+=event.grant.days-prepaid;
        if(year(event.date)<y && p.expires>=start(y)) opening-=prepaid;
      }else{
        let due=event.days;
        lifetimeUsed+=due;
        for(const p of ordered()){
          if(!due) break;
          if(p.expires<event.date) continue;
          const qty=Math.min(p.left,due);
          p.left-=qty;
          if(year(event.date)<y && p.expires>=start(y)) opening-=qty;
          due-=qty;
        }
        debt+=due;
      }
    }
    const history=ordered();
    const current=rows.filter(r=>year(r.date)===y && r.date<=cutoff);
    const reserved=sum(rows.filter(r=>year(r.date)===y && r.date>cutoff && (!emp.resignDate || r.date<=emp.resignDate)));
    const balance=history.reduce((n,p)=>n+(p.expires>=cutoff?p.left:0),0)-debt;
    const expired=history.reduce((n,p)=>n+(p.expires>=start(y)&&p.expires<cutoff?p.left:0),0);
    return {...empty,opening,conflict,firstEnd,expired,over:debt,earned:sum(live.filter(g=>year(g.date)===y)),
      planned:sum(lots.filter(g=>g.date>cutoff)),used:sum(current),reserved,balance,available:balance-reserved,
      unpaid:current.reduce((n,r)=>n+r.unpaid,0),lots:history,lifetimeUsed,fiscal:sum(live),
      legal:grants(emp,records,cutoff).legal};
  }

  function summary(emp,records,deductions,asOf){
    const closed=emp.leaveBook?.closed?.[year(asOf)];
    if(closed && asOf===end(year(asOf))) return closed.snapshot;
    return calculate(emp,records,deductions,asOf);
  }
  // A payment is never a use of leave. Amounts for earlier lots remain on their own deadlines.
  function payments(emp,view,retiring=false){
    const book=emp.leaveBook || {};
    const date=view.asOf;
    const result=[];
    for(const p of view.lots){
      const paid=(book.payments || []).filter(t=>t.key===p.key && t.date<=date);
      if(!p.left && !paid.length) continue;
      const due=retiring?minDate(p.expires,date):p.expires;
      const terms=termsAt(emp,minDate(due,date));
      const target=price(p.left,terms);
      const amount=paid.reduce((n,t)=>n+t.amount,0);
      result.push({...p,due,paid,terms,target,amount,delta:target===null?null:target-amount});
    }
    return result;
  }
  function retirement(emp,records,deductions,date){
    const view=calculate({...emp,resignDate:date},records,deductions,date);
    const extra=Math.max(0,view.legal-view.fiscal-view.over);
    const terms=termsAt(emp,date);
    const items=payments(emp,view,true).filter(p=>year(p.expires)>=2026);
    const additional=price(extra,terms);
    const unresolved=items.some(t=>t.delta===null) || additional===null;
    const paid=items.reduce((n,t)=>n+t.amount,0);
    const review=items.reduce((n,t)=>n+Math.max(0,-t.delta),0);
    const days=items.reduce((n,t)=>n+t.left,0)+extra;
    const amount=unresolved?null:items.reduce((n,t)=>n+Math.max(0,t.delta),additional);
    return {view,terms,extra,days,paid,review,amount,items};
  }
  // Only expired lots are settled here. Historical payments must still be outstanding today.
  function batchPlan(employees,records,deductions,expiryYear,payDate,today){
    const groups=[],review=[];
    for(const emp of employees){
      if(!emp.hireDate || emp.hireDate>payDate || emp.resignDate)continue;
      const asOf=summary(emp,records,deductions,payDate);
      const current=payDate<today ? summary(emp,records,deductions,today) : asOf;
      const live=payments(emp,current);
      const items=[];
      for(const p of payments(emp,asOf)){
        if(year(p.expires)!==expiryYear || p.expires>=payDate || p.delta===0)continue;
        const now=live.find(r=>r.key===p.key);
        if(now?.delta===0)continue;
        if(asOf.conflict || current.conflict || !Number.isSafeInteger(p.delta) || p.delta<=0 ||
           !now || now.delta!==p.delta || now.left!==p.left || now.paid.length!==p.paid.length){
          review.push(emp.name);
          continue;
        }
        items.push(p);
      }
      if(items.length)groups.push({id:emp.id,name:emp.name,items,total:items.reduce((n,p)=>n+p.delta,0)});
    }
    return {groups,review:[...new Set(review)]};
  }
  return {start,end,monthDate,fiscalGrant,termsAt,price,usage,calculate,summary,payments,retirement,batchPlan};
});
