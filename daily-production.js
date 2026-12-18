/* Daily, read-only production scenarios. All edits are scoped to the current lookup. */
(function(global){
  'use strict';
  const el=id=>document.getElementById('dp-'+id);
  const model=global.DBMTDailyModel;
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=(n,places=0)=>n==null?'—':n.toLocaleString('ko-KR',{maximumFractionDigits:places});
  const won=n=>n==null?'—':fmt(n)+'원';
  const qty=n=>n==null?'—':fmt(n,3)+' KG';
  const tone=n=>n<0?'dp-loss':n>0?'dp-gain':'';
  const limit=n=>fmt(Math.floor(n*100+1e-7)/100,2);
  const value=input=>input.validity.valid&&Number.isFinite(input.valueAsNumber)?input.valueAsNumber:null;
  const session=()=>global.DBMTAuth?.isPersonal()&&DBMTAuth.canOpenPage('p-daily-production')?DBMTAuth.getSessionToken():'';
  let snapshot=null,token='',request=null,dirty=false,scenario=null;

  function busy(loading){
    for(const id of ['query','latest','date'])el(id).disabled=loading;
    el('result').setAttribute('aria-busy',String(loading));
  }
  function notice(text,warn=false){
    el('status').textContent=text;
    el('status').classList.toggle('dp-warn',warn);
  }
  function clearResult(){
    snapshot=null;scenario=null;dirty=false;
    el('result').hidden=true;el('settings').open=false;
    for(const id of ['warnings','stats','limits','staff','rate','expenses','body','total','basis'])el(id).replaceChildren();
    el('days').value=el('salary').value='';
  }
  function reset(){
    request?.abort();request=null;token='';
    clearResult();busy(false);notice('');el('date').value='';
  }
  function applyPermissions(){
    if(token&&(session()!==token||snapshot?.usedPrices&&!DBMTAuth.can('prices','view')))reset();
  }
  function status(){
    if(!snapshot||request)return;
    const s=snapshot.data;
    const changed=el('date').value!==snapshot.date;
    const parts=[snapshot.date+' 작업분','생산 '+s.workCount+'건',s.rows.length+'개 품목','순생산 '+qty(snapshot.kg)];
    if(s.skippedBundles)parts.push('묶음 '+s.skippedBundles+'건 제외');
    if(s.excludedKg)parts.push('당일 재투입 '+qty(s.excludedKg)+' 차감');
    if(dirty)parts.push('가정 변경 중');
    if(changed)parts.push('날짜 변경 · 조회 전까지 이전 결과 표시');
    notice(parts.join(' · '),changed);
  }
  function field(key,caption,r,v,max){
    return '<input type="number" min="0" max="'+max+'" step="any" data-field="'+key+
      '" aria-label="'+esc(r.name+' '+caption)+'" value="'+(v??'')+'" placeholder="'+(key==='speed'?'선택':'입력')+'">';
  }
  function populate(){
    const data=snapshot.data;
    dirty=false;
    el('days').value=WORK_DAYS;
    el('salary').value=DEFAULT_MONTHLY_SALARY;
    el('expenses').innerHTML=snapshot.expenses.map(e=>'<div><span>'+esc(e.name)+'</span>'+
      '<input type="number" min="0" max="999999999999" step="1" aria-label="'+esc(e.name)+' 월 금액" value="'+
      (e.amount??'')+'" placeholder="월 금액"> 원/월 <select aria-label="'+esc(e.name)+' 비용 분류">'+
      [['labor','생산 인건비'],['fixed','기타 고정비'],['skip','제외']].map(([k,n])=>
        '<option value="'+k+'"'+(k===e.kind?' selected':'')+'>'+n+'</option>').join('')+'</select></div>').join('');
    el('body').innerHTML=data.rows.map(r=>{
      const unit=r.material===null?null:Number((r.material/r.kg).toFixed(6));
      return '<tr><td><b>'+esc(r.name)+'</b><small>'+esc([r.brand,r.packunit,r.origin,r.grade].filter(Boolean).join(' · '))+'</small></td>'+
        '<td>'+field('kg','생산량',r,r.kg,9999999)+'<small>일보 '+fmt(r.kg,3)+'</small></td>'+
        '<td>'+field('unit','생산원가',r,unit,999999999)+'<small>'+(unit===null?'원가 미확정':'일보 '+fmt(unit,2))+'</small></td>'+
        '<td>'+field('variable','추가 변동비',r,0,999999999)+'</td>'+
        '<td>'+field('sell','예상 판매단가',r,r.sell,999999999)+'<small>'+esc(r.sellSource)+'</small></td>'+
        '<td class="dp-price"></td><td class="dp-op"></td><td>'+field('speed','표준 생산성',r,null,999999)+'</td></tr>';
    }).join('');
    const labels=['','생산 KG','생산원가 원/KG','추가 변동비 원/KG','예상 판매단가 원/KG','손익분기 단가 원/KG','예상 손익 원','표준 생산성 KG/인시'];
    for(const tr of el('body').rows){
      for(let i=1;i<tr.cells.length;i++)tr.cells[i].dataset.label=labels[i];
    }
    el('result').hidden=false;
    calculate();
  }
  function stat(id,title,amount,note='',color=''){
    return '<div class="stat"><div class="stat-label">'+title+'</div><div class="stat-val '+color+'" id="dp-'+id+'">'+
      amount+'</div><small>'+note+'</small></div>';
  }
  function laborView(t){
    const affordable=t.maxHours!==null;
    const perHour=t.dayRate===null?null:t.dayRate/t.shift;
    el('rate').textContent='1인 8시간 기준 · 일급 '+won(t.dayRate)+' · 시간당 '+won(perHour);
    const fallback=t.budget===null;
    const planned=t.plannedHours;
    el('labor-title').textContent=fallback?'설정 인건비로 환산한 인원과 시간':'손익분기점에서 감당할 수 있는 인원과 시간';
    el('limits').innerHTML=fallback?
      stat('budget','설정한 하루 인건비',won(t.labor),'손익분기 한도 산출 전')+
      stat('people','8시간 기준 인원',planned===null?'—':fmt(planned/t.shift,2)+'명','기준 월급 '+won(value(el('salary'))))+
      stat('hours','설정 인건비 환산 시간',planned===null?'—':limit(planned)+'인시','시간당 '+won(perHour)+' 기준')+
      stat('speed','이 시간에 필요한 생산성',planned>0&&t.kg>0?fmt(Math.ceil(t.kg/planned*100)/100,2)+' KG/인시':'—','한 사람이 한 시간에 생산할 양'):
      stat('budget','생산 인건비 한도',won(t.budget),'기타 고정비 차감 후',tone(t.budget))+
      stat('people','8시간 근무 가능 인원',affordable?t.maxPeople+'명':'—',affordable?'추가 '+limit(t.maxHours-t.maxPeople*t.shift)+'인시 여유':'온전한 근무일 기준')+
      stat('hours','총 작업시간 한도',affordable?limit(t.maxHours)+'인시':'—','시간당 '+won(perHour)+' 기준')+
      stat('speed','손익분기 최소 생산성',t.minSpeed===null?'—':fmt(Math.ceil(t.minSpeed*100-1e-8)/100,2)+' KG/인시','한 사람이 한 시간에 생산할 양');
    const note=[];
    if(fallback)note.push('원가와 판매가를 확인하면 매출로 감당할 수 있는 한도로 전환됩니다.');
    else if(planned!==null)note.push('설정 인건비 환산 '+fmt(planned/t.shift,2)+'명 · '+limit(planned)+'인시');
    if(t.budget<0)note.push('인건비를 지출하기 전부터 '+won(-t.budget)+' 부족합니다.');
    else if(t.budget===0)note.push('인건비를 반영할 여력이 없습니다.');
    if(t.minutes>0&&t.minutes<t.shift*60){
      note.push('시간제 균등 배치 예시 '+t.headcount+'명 × 최대 '+Math.floor(t.minutes/60)+'시간 '+t.minutes%60+'분');
    }
    if(t.hours!==null){
      note.push('표준 생산성 기준 필요 작업량 '+fmt(t.hours,2)+'인시 · 8시간 기준 최소 '+fmt(t.people)+'명');
      if(affordable)note.push(t.hours>t.maxHours+1e-8?'시간 한도 초과 '+fmt(t.hours-t.maxHours,2)+'인시':
        t.people>t.maxPeople?'시간 한도 이내 · 일부 시간제 근무 필요':'8시간 기준 인원 한도 이내');
    }else note.push('표준 생산성까지 입력하면 작업에 필요한 인원과 시간도 비교할 수 있습니다.');
    el('staff').textContent=note.join(' · ');
  }
  function calculate(){
    if(!snapshot||session()!==token)return;
    const trs=[...el('body').rows];
    const items=trs.map((tr,i)=>{
      const row={};
      tr.querySelectorAll('input').forEach(input=>{
        const key=input.dataset.field;
        const v=value(input);
        const missing=v===null&&key!=='speed'&&(key==='kg'||row.kg!==0);
        input.classList.toggle('dp-missing',missing);
        row[key]=key==='unit'&&snapshot.data.rows[i].material!==null&&input.value===input.defaultValue
          ?snapshot.data.rows[i].material/snapshot.data.rows[i].kg:v;
      });
      return row;
    });
    const expenses=[...el('expenses').children].map(element=>{
      const input=element.querySelector('input'),kind=element.querySelector('select').value;
      input.disabled=kind==='skip';
      return {kind,amount:value(input)};
    });
    const t=scenario=model.calculate({items,expenses,days:value(el('days')),salary:value(el('salary'))});
    const notes=[...snapshot.data.warnings];
    if(t.kg===null)notes.push('생산량을 확인해주세요.');
    if(t.kg===0)notes.push('생산량이 0 KG입니다. 판매할 생산량을 입력해주세요.');
    if(t.missingCost)notes.push('원가·추가 변동비 확인 '+t.missingCost+'건');
    if(t.missingPrice)notes.push('판매단가 입력 필요 '+t.missingPrice+'건');
    if(t.unpricedFloor!==null)notes.push('미입력 품목 '+qty(t.unpricedKg)+' 전체가 평균 '+won(t.unpricedFloor)+'/KG 이상이면 하루 적자를 피할 수 있습니다.');
    el('fill').hidden=t.unpricedFloor===null;
    if(t.fixed===null||t.dayRate===null)notes.push('경비 설정에서 월 금액, 조업일수와 기준 월급을 확인해주세요.');
    if(items.some(i=>i.speed===0)||el('body').querySelector('[data-field=speed]:invalid'))notes.push('표준 생산성은 0보다 큰 값만 사용합니다.');
    if(t.contribution!==null&&t.contribution<=0)notes.push('판매단가가 변동원가 이하라 현재 구성으로는 생산량을 늘려도 이익이 늘지 않습니다.');
    el('warnings').textContent=notes.join(' · ');
    const gap=t.gap===null?'품목 비율 유지 기준':t.gap===0?'손익분기량 도달':qty(Math.abs(t.gap))+(t.gap>0?' 부족':' 초과');
    const raise=t.net<0?'평균 '+won(Math.ceil(-t.net/t.kg-1e-8))+'/KG 인상 필요':'전량 판매 가정';
    el('stats').innerHTML=stat('mass','시뮬레이션 생산량',qty(t.kg),'예상 매출 '+won(t.sales))+
      stat('net','예상 영업이익',won(t.net),raise,tone(t.net))+
      stat('floor','손익분기 평균단가',t.floor===null?'—':won(t.floor)+'/KG','예상 평균 '+won(t.avg))+
      stat('goal','손익분기 판매량',qty(t.goal),gap,tone(-t.gap));
    laborView(t);
    trs.forEach((tr,i)=>{
      const row=t.rows[i],op=tr.querySelector('.dp-op');
      const sell=tr.querySelector('[data-field=sell]');
      sell.nextElementSibling.textContent=sell.dataset.assumed?'손익분기 단가 가정':
        sell.value!==sell.defaultValue?'직접 입력':snapshot.data.rows[i].sellSource;
      tr.querySelector('.dp-price').textContent=fmt(row.floor);
      op.textContent=fmt(row.net);op.className='dp-op '+tone(row.net);
    });
    el('total').innerHTML='<tr><td>합계 / 평균</td><td>'+fmt(t.kg,3)+'</td><td colspan="2">변동비 '+won(t.cost)+
      '</td><td>'+fmt(t.avg,2)+'</td><td>'+fmt(t.floor)+'</td><td class="'+tone(t.net)+'">'+fmt(t.net)+'</td><td></td></tr>';
    el('basis').textContent='현재 경비 설정 기준 · 하루 생산 인건비 '+won(t.labor)+' + 기타 고정비 '+won(t.other)+' = '+won(t.fixed)+
      ' · 품목별 고정비는 '+(t.hours!==null?'표준 작업시간':'생산중량')+' 비율로 배분합니다.';
    status();
  }

  async function query(date){
    const key=session();
    if(!key){reset();return}
    if(request)return;
    token=key;
    const job=request=new AbortController();
    const timer=setTimeout(()=>job.abort(),15000);
    busy(true);notice('생산일보와 경비 설정을 확인하고 있습니다.');
    try{
      const data=await sbRpc('dbmt_erp_daily_production',{p_token:key,p_date:date},{signal:job.signal});
      if(job!==request)return;
      if(key!==session()){reset();return}
      if(!data?.ok||!/^\d{4}-\d{2}-\d{2}$/.test(data.date)||date&&date!==data.date||
        !['entries','transactions','expenses','prices','products'].every(k=>Array.isArray(data[k])))throw Error('잘못된 응답');
      const usedPrices=data.hasPrices===true&&DBMTAuth.can('prices','view');
      const source=global.DBMTDailySources.build({...data,prices:usedPrices?data.prices:[]});
      clearResult();
      el('date').value=data.date;
      if(!source.rows.length){notice(data.date+'에 분석할 생산 실적이 없습니다.');return}
      snapshot={date:data.date,data:source,usedPrices,kg:source.rows.reduce((sum,r)=>sum+r.kg,0),
        expenses:model.expenseRows(data.expenses)};
      populate();
    }catch(error){
      if(job!==request)return;
      if(key!==session()){reset();return}
      if(error?.code==='42501'||/권한|로그인/.test(error?.message)){
        clearResult();notice('로그인 상태와 경영통계·생산일보·경비 설정 조회 권한을 확인해주세요.',true);
      }else{
        notice('자료를 불러오지 못했습니다. 다시 조회해주세요.'+(snapshot?' 이전 결과 표시 중 · '+snapshot.date:''),true);
      }
    }finally{
      clearTimeout(timer);
      if(job===request){request=null;busy(false);if(snapshot&&!el('status').classList.contains('dp-warn'))status()}
    }
  }
  function open(reason){
    applyPermissions();
    if(!session()||request||document.body.classList.contains('erp-auth-locked'))return;
    if(snapshot&&(dirty||reason!=='menu'&&reason!=='resume'))return;
    return query(el('date').value||null);
  }
  el('form').addEventListener('submit',e=>{e.preventDefault();void query(el('date').value)});
  el('date').addEventListener('input',status);
  el('latest').addEventListener('click',()=>query(null));
  el('reset').addEventListener('click',()=>{applyPermissions();if(snapshot)populate()});
  el('fill').addEventListener('click',()=>{
    if(!scenario||session()!==token)return;
    scenario.rows.forEach((row,i)=>{
      const input=el('body').rows[i].querySelector('[data-field=sell]');
      if(row.floor!==null&&input.value===''&&!input.validity.badInput){
        input.value=row.floor;input.dataset.assumed='1';
      }
    });
    dirty=true;calculate();
  });
  el('result').addEventListener('input',event=>{
    if(!snapshot)return;
    delete event.target.dataset.assumed;dirty=true;calculate();
  });
  global.DBMTDailyProduction={open,reset,applyPermissions};
})(globalThis);
