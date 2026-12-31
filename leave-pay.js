// UI for the existing employee and attendance app_data keys. No payroll data in static assets.
window.LeaveUI = (function(L){
  'use strict';
  const el=id=>document.getElementById(id);
  const today=()=>localDateString();
  const fmt=n=>Number(n).toLocaleString('ko-KR',{maximumFractionDigits:4});
  const won=n=>n==null?'시급 미등록':fmt(n)+'원';
  const can=action=>window.DBMTAuth?.can('employees',action) && window.DBMTAuth.can('attendance','view');
  const activeYear=()=>Number(today().slice(0,4));
  const employee=id=>employees.find(e=>e.id===id);
  const ledger=(e,date)=>L.summary(e,leaveRecs,leaveDeductRecs,date);
  const clockDate=y=>y<activeYear()?L.end(y):y>activeYear()?L.start(y):today();
  const selectedDate=()=>el('lv-asof').value || clockDate(+el('lv-year-select').value);
  const paidName=p=>p.kind==='monthly'?'월별':'연간';
  const rateText=t=>t?fmt(t.rate)+'원 × '+t.hours+'시간':'시급 미등록';
  function yearOptions(changed){
    const sel=el('lv-year-select'),input=el('lv-asof');
    const year=activeYear();
    if(sel.dataset.base!==String(year)){
      sel.replaceChildren();
      for(let y=year+1;y>=year-5;y--) sel.add(new Option(y+'년',y,false,y===year));
      sel.dataset.base=year;
      changed=true;
    }
    if(changed || !input.value) input.value=clockDate(+sel.value);
    input.min=L.start(+sel.value);
    input.max=L.end(+sel.value);
    return +sel.value;
  }
  function pickDate(){
    if(!el('lv-asof').validity.valid || !el('lv-asof').value) yearOptions(true);
    renderLeaves();
  }
  function pickYear(){
    yearOptions(true);
    renderLeaves();
  }
  function preview(){
    el('lv-year-select').value=activeYear()+1;
    pickYear();
    el('lv-year-select').scrollIntoView({block:'center'});
  }
  function setTerms(e){
    const t=L.termsAt(e||{},today());
    el('emp-hourly').value=t?.rate || '';
    el('emp-hours').value=t?.hours || 8;
    el('emp-effective').value=t ? today() : '';
    el('emp-effective').dataset.initial=el('emp-effective').value;
    el('emp-hourly').dataset.initial=String(t?.rate || '');
    el('emp-hours').dataset.initial=String(t?.hours || 8);
  }
  function editTerms(e,prev){
    const input=el('emp-hourly'),hours=el('emp-hours'),from=el('emp-effective');
    const changed=input.value!==(input.dataset.initial||'') || hours.value!==(hours.dataset.initial||'8');
    if(!changed && from.value===(from.dataset.initial||''))return true;
    const date=from.value || (!prev && e.hireDate);
    if(!date || (e.hireDate && date<e.hireDate) || !(+input.value>0) || !(+hours.value>0 && +hours.value<=8)){
      toast('통상시급과 소정근로시간(0시간 초과, 8시간 이하), 적용일을 확인하세요.');return false;
    }
    if(!unlocked(e.id,date))return false;
    const term={from:date,rate:+input.value,hours:+hours.value};
    journal(e,date+' 통상시급',rateText(L.termsAt(e,date)),rateText(term));
    putRate(e,term);
    return true;
  }
  function putRate(e,t){
    const book=e.leaveBook ||= {};
    book.rates=[...(book.rates||[]).filter(r=>r.from!==t.from),t].sort((a,b)=>a.from.localeCompare(b.from));
  }
  function unlocked(id,date){
    const closed=Object.keys(employee(id)?.leaveBook?.closed || {}).find(y=>y>=String(date).slice(0,4));
    if(!closed) return true;
    toast(closed+'년 마감 내역이 있습니다. 마감 해제 후 변경하세요.');return false;
  }
  function auditEntry(label,before,after){
    return {at:new Date().toISOString(),by:window.DBMTAuth?.auditIdentity()?.userName||'',label,before,after};
  }
  function journal(e,label,before,after){
    const book=e.leaveBook ||= {};
    (book.history ||= []).push(auditEntry(label,before,after));
  }
  function changedRecord(key,old,row){
    const item=row || old;
    const action=!row?'삭제':old?'수정':'저장';
    const describe=r=>r ? [r.date||r.month,r.type,r.days+'일',r.unpaid?'무급':'',r.amount?won(r.amount):''].filter(Boolean).join(' '):'없음';
    queueAppDataChangeDetail(key,{action,target:employee(item.empId)?.name,refId:item.id,
      summary:'근태 '+action+': '+describe(old)+' → '+describe(row)});
  }
  function correctionLabel(r){
    if(leaveDeductRecs.some(d=>d.unpaid && d.leaveIds?.includes(r.id)))return ' (무급)';
    return r.days>0 && leaveDeductRecs.some(d=>d.unpaid && !d.leaveIds?.length &&
      r.empId===d.empId && r.date.startsWith(d.month))?' (월 합계 조정)':'';
  }
  function links(edit){
    const wrap=el('ld-links');
    wrap.hidden=!el('ld-unpaid').checked;
    if(wrap.hidden) {wrap.replaceChildren();return;}
    const month=el('ld-month').value, id=el('ld-emp').value;
    const taken=new Set(leaveDeductRecs.filter(d=>d.unpaid && d.id!==el('ld-edit-id').value).flatMap(d=>d.leaveIds||[]));
    const choices=leaveRecs.filter(r=>id && month && r.empId===id && r.date.startsWith(month) && +r.days>0&&!taken.has(r.id))
      .sort((a,b)=>a.date.localeCompare(b.date)).map(r=>'<label><input type="checkbox" value="'+htmlEscape(r.id)+'" '+
        (edit?.leaveIds?.includes(r.id)?'checked':'')+'> '+htmlEscape(r.date.slice(5)+' '+r.type)+'</label>').join('');
    wrap.innerHTML=choices?choices+'<label><input id="ld-by-month" type="checkbox" '+
      (edit?.unpaid && !edit.leaveIds?.length?'checked':'')+'> 날짜 미지정 · 월 합계로 연결</label>':'<small>선택 가능한 연차 없음</small>';
    const byMonth=el('ld-by-month');
    if(byMonth){
      byMonth.onchange=()=>wrap.querySelectorAll('input:not(#ld-by-month)').forEach(n=>{
        n.disabled=byMonth.checked;
        if(n.disabled)n.checked=false;
      });
      byMonth.onchange();
    }
  }
  function deduction(obj,old){
    if(!unlocked(obj.empId,obj.month) || (old&&!unlocked(old.empId,old.month))) return false;
    obj.unpaid=el('ld-unpaid').checked;
    if(obj.unpaid&&!Number.isInteger(obj.days*2)){toast('무급 일수는 0.5일 단위입니다.');return false;}
    obj.leaveIds=obj.unpaid?[...el('ld-links').querySelectorAll('input:checked:not(#ld-by-month)')].map(n=>n.value):[];
    if(obj.leaveIds.length){
      const rows=leaveRecs.filter(r=>obj.leaveIds.includes(r.id)&&r.empId===obj.empId&&r.date.startsWith(obj.month));
      if(rows.reduce((n,r)=>n+Number(r.days),0)!==obj.days){toast('선택한 연차와 공제일수가 다릅니다.');return false;}
    }else if(obj.unpaid && !el('ld-by-month')?.checked){
      toast('연차 날짜 또는 월 합계 연결을 선택하세요.');return false;
    }
    if(L.usage({id:obj.empId},leaveRecs,[...leaveDeductRecs.filter(d=>d.id!==obj.id),obj]).conflict){
      toast('해당 월의 미연결 연차 일수가 부족합니다.');return false;
    }
    changedRecord('leaveDeductRecs',old,obj);
    return true;
  }
  function checkRecord(old,row){
    if((old&&!unlocked(old.empId,old.date))||(row&&!unlocked(row.empId,row.date)))return false;
    if(old && old.days>0 && leaveDeductRecs.some(d=>d.unpaid && (d.leaveIds?.includes(old.id) ||
      (!d.leaveIds?.length && d.empId===old.empId && old.date.startsWith(d.month) && old.days>0))) &&
      (!row || row.date!==old.date || row.empId!==old.empId || row.type!==old.type)){
      toast('연결된 무급 공제를 먼저 수정하세요.');return false;
    }
    if(row && row.days>0){
      const emp=employee(row.empId);
      if(!emp?.hireDate || row.date<emp.hireDate){toast('입사일을 확인하세요.');return false;}
      const next=[...leaveRecs.filter(r=>r.id!==row.id),row];
      const v=L.calculate(emp,next,leaveDeductRecs,row.date);
      if(v.over>0 && !confirm('발생분을 '+v.over+'일 초과합니다. 합의된 선사용으로 등록할까요?'))return false;
      row.advance=v.over>0;
    }
    changedRecord('leaveRecs',old,row);
    return true;
  }
  function balances(e,view){
    return L.payments(e,view).filter(p=>p.origin===view.year || Number(p.expires.slice(0,4))===view.year ||
      (p.expires>='2026-01-01' && (p.delta!==0 || (p.amount && !p.left))));
  }
  function renderPay(){
    const pane=el('leave-pay');
    pane.hidden=!can('view');
    el('lp-batch-open').hidden=pane.hidden || !can('update');
    const tbody=el('leave-pay-body');
    tbody.replaceChildren();
    if(pane.hidden)return;
    const date=selectedDate(), y=Number(date.slice(0,4));
    let count=0, target=0, paid=0, due=0, unknown=0,credit=0,days=0,known=0;
    const rows=[];
    const eligible=employees.filter(e=>e.hireDate && e.hireDate<=date && (!e.resignDate || e.resignDate>=date));
    for(const emp of eligible.sort(compareEmployeePosition)){
      const view=ledger(emp,date);
      const list=balances(emp,view);
      if(!list.length)list.push(null);
      for(const item of list){
        const terms=item?item.terms:L.termsAt(emp,date);
        const flag=!item?'잔여 없음':item.delta===null?'시급 미등록':item.delta<0?'차액 확인':
          item.amount && item.expires>date?'선지급':item.delta===0?'정산 완료':
          item.expires<date?'미지급':item.expires<=L.end(y)?'정산 예정':'이월 대상';
        const until=item && (Date.parse(item.expires)-Date.parse(date))/86400000;
        const deadline=!item || !item.left || until>30?'':until<0?'만료 · ':(until?'D-'+until:'오늘 만료')+' · ';
        if(item){
          days+=item.left;
          paid+=item.amount;
          if(item.target===null) unknown++;
          else {known++;target+=item.target;due+=Math.max(0,item.delta);credit+=Math.max(0,-item.delta);}
        }
        const status=emp.leaveBook?.closed?.[y]?' · 마감':'';
        rows.push('<tr><td><strong>'+htmlEscape(emp.name)+'</strong></td><td>'+(item?item.origin+' '+paidName(item):'–')+
          '</td><td>'+(item?.expires||'–')+'</td><td>'+fmt(item?.left||0)+'일</td><td>'+rateText(terms)+'</td><td>'+
          won(item?item.target:0)+'</td><td>'+won(item?.amount||0)+'</td><td>'+won(item?item.delta:0)+'</td><td class="'+
          (deadline && item.delta!==0?'lp-due':'')+'">'+deadline+flag+status+'</td><td><button class="btn btn-sm" data-emp="'+
          htmlEscape(emp.id)+'">상세</button></td></tr>');
      }
      count++;
    }
    tbody.innerHTML=rows.join('') || '<tr><td colspan="10">해당 직원 없음</td></tr>';
    el('lp-when').textContent=date+' 기준'+(date>today()?' · 예상':'');
    const amountLabel=unknown&&!known?'통상시급 등록 후 계산':
      '환산 '+won(target)+'  /  미지급 예상 '+won(due)+(credit?'  /  차액 확인 '+won(credit):'');
    el('lp-total').textContent=count+'명 · '+fmt(days)+'일  |  기지급 '+won(paid)+'  /  '+
      (unknown?'시급 미등록 '+unknown+'건 제외 · ':'')+amountLabel;
  }
  const dialog=()=>el('lp-dialog');
  let currentId, currentDate, original;
  const input=(label,id,type,value,attrs='')=>'<label>'+label+'<input id="lp-'+id+'" type="'+type+'" value="'+htmlEscape(value)+'" '+attrs+'></label>';
  const btn=(caption,action,id='')=>'<button class="btn btn-sm" data-action="'+action+'" data-id="'+htmlEscape(id)+'">'+caption+'</button>';
  const signature=e=>JSON.stringify([e,leaveRecs.filter(r=>r.empId===e.id),leaveDeductRecs.filter(r=>r.empId===e.id)]);
  function open(id,date){
    if(!can('view') || !window.DBMTAuth?.can('attendance','view'))return;
    const e=employee(id);
    if(!e)return;
    currentId=id;
    currentDate=date;
    original=signature(e);
    const view=ledger(e,date);
    const y=view.year,book=e.leaveBook || {},locked=!!book.closed?.[y],write=can('update');
    const terms=L.termsAt(e,date);
    const items=balances(e,view);
    const live=ledger(e,today());
    const payable=L.payments(e,live).filter(p=>items.some(r=>r.key===p.key) && p.delta>0 && !e.resignDate);
    const receipts=book.payments || [];
    const edit=write && !locked && !e.resignDate;
    const options=payable.map(p=>'<option value="'+p.key+'" data-amt="'+p.delta+'">'+p.origin+'년 '+paidName(p)+' · '+p.expires+'까지</option>').join('');
    const table=items.map(p=>'<tr><td>'+p.origin+' '+paidName(p)+'</td><td>'+p.expires+'</td><td>'+p.left+'일</td><td>'+
      won(p.target)+'</td><td>'+won(p.amount)+'</td><td>'+won(p.delta)+'</td></tr>').join('');
    const payRows=receipts.map(p=>'<li>'+htmlEscape(p.date+' '+p.key.replace('-monthly',' 월별').replace('-annual',' 연간')+' · '+p.type+
      ' '+won(p.amount)+' '+(p.memo||''))+(write&&!p.voidOf&&!receipts.some(r=>r.voidOf===p.id)?btn('기록 취소','void',p.id):'')+'</li>').join('');
    const close=write && !e.resignDate && L.end(y)<=today()?
      btn(locked?'마감 해제':'연차 일수 마감',locked?'unlock':'close'):'';
    const amountEdit=write && !e.resignDate && payable.length && date===today()?
      '<h4>실제 지급 기록</h4><div class="lp-fields"><label>대상<select id="lp-pool">'+options+'</select></label>'+
      input('지급일','paid-at','date',today(),'max="'+today()+'"')+input('실지급액 (원)','amount','number',payable[0].delta,'min="1"')+
      input('비고','memo','text','','maxlength="100"')+btn('지급 기록','pay')+'</div>':'';
    const rates=(book.rates||[]).map(t=>'<li>'+htmlEscape(t.from)+' · '+rateText(t)+'</li>').join('');
    const audit=[...(book.history||[])].reverse().map(a=>'<li>'+htmlEscape(a.at.slice(0,10)+' '+a.by+' · '+a.label)+
      '<small>'+htmlEscape(a.before+' → '+a.after)+'</small></li>').join('');
    el('lp-detail').innerHTML='<div class="section-header"><h3>'+htmlEscape(e.name)+' · '+date+' 기준'+(locked?' (마감)':'')+'</h3>'+
      btn('닫기','dismiss')+'</div><div class="lp-info">이월 '+view.opening+'일 · 발생 '+view.earned+'일 · 사용 '+view.used+
      '일 · 무급 제외 '+view.unpaid+'일 · 예약 '+view.reserved+'일 · 예약 제외 '+view.available+'일 · 만료 '+view.expired+'일</div>'+
      '<div class="tbl-wrap"><table><thead><tr><th>발생분</th><th>사용기한</th><th>미사용</th><th>환산액</th><th>기지급</th><th>차액</th></tr></thead><tbody>'+
      (table||'<tr><td colspan="6">정산 대상 없음</td></tr>')+'</tbody></table></div>'+
      (date!==today() && write?btn('오늘 기준으로 지급 관리','today'):amountEdit)+
      '<h4>지급 이력</h4><ul>'+(payRows||'<li>지급 내역 없음</li>')+'</ul>'+
      '<h4>시급 이력</h4><ul>'+(rates||'<li>시급 미등록</li>')+'</ul>'+
      (write&&!e.resignDate?'<div class="lp-fields">'+input('적용 시작일','from','date',today())+
        input('통상시급 (원)','rate','number',terms?.rate||'','min="0" step="any"')+
        input('1일 소정시간','hours','number',terms?.hours||8,'step="any" min="0" max="8"')+btn('시급 저장','rate')+'</div>':'')+
      (edit&&y>Number(e.hireDate.slice(0,4))?'<details><summary>'+y+'년 출근율 등 예외 조정</summary><div class="lp-fields">'+
        input('회계연도 부여 (월별 제외)','grant','number',book.grants?.[y]??L.fiscalGrant(e.hireDate,y),'min="0" max="25" step="0.5"')+
        input('입사 기념일 부여 (퇴직 비교)','legal','number',book.anniversaries?.[y]??Math.min(25,15+Math.floor((y-Number(e.hireDate.slice(0,4))-1)/2)))+
        btn('일수 저장','grant')+'</div></details>':'')+
      '<details><summary>변경 이력</summary><ul>'+(audit||'<li>변경 내역 없음</li>')+'</ul></details>'+close;
    const list=el('lp-pool');
    if(list) list.onchange=()=>{el('lp-amount').value=list.selectedOptions[0].dataset.amt;};
    if(!dialog().open)dialog().showModal();
  }
  let saving=false;
  async function handle(event){
    const target=event.target.closest('[data-action]');
    if(!target||saving)return;
    const action=target.dataset.action;
    if(action==='dismiss'){dialog().close();return;}
    if(action==='today'){open(currentId,today());return;}
    if(!can('update')||!can('view')||!window.DBMTAuth.can('attendance','view'))return;
    const e=employee(currentId), date=currentDate, y=Number(date.slice(0,4));
    if(!e || e.resignDate || signature(e)!==original){toast('자료가 변경되었습니다. 다시 열어주세요.');return;}
    const next=structuredClone(e);
    const book=next.leaveBook ||= {};
    const payments=book.payments ||= [];
    const closed=book.closed ||= {};
    let label,before,after;
    if(action==='rate'){
      const t={from:el('lp-from').value,rate:+el('lp-rate').value,hours:+el('lp-hours').value};
      if(!t.from || t.from<e.hireDate || !(t.rate>0 && t.hours>0 && t.hours<=8)){toast('시급, 근로시간 및 적용일을 확인하세요.');return;}
      if(!termsAtFirstExpiry(e,t) && !confirm('새 적용일보다 먼저 만료된 미정산 연차가 있습니다. 해당 기간의 시급은 별도로 등록해야 합니다. 계속할까요?'))return;
      if(!unlocked(e.id,t.from))return;
      label=t.from+' 통상시급';
      before=rateText(L.termsAt(e,t.from));
      after=rateText(t);
      putRate(next,t);
    }else if(action==='pay'){
      const key=el('lp-pool').value, payDate=el('lp-paid-at').value, amount=+el('lp-amount').value;
      if(!payDate || payDate>today() || payDate<e.hireDate || !Number.isSafeInteger(amount) || amount<=0){toast('지급일 및 금액을 확인하세요.');return;}
      const p=L.payments(e,ledger(e,today())).find(p=>p.key===key);
      const atPayment=L.payments(e,ledger(e,payDate)).find(p=>p.key===key);
      if(!atPayment || !p || amount>p.delta || amount>atPayment.delta){toast('지급일 당시 시급 및 미지급액을 확인하세요.');return;}
      const type=payDate<=p.expires?'선지급':'정산';
      label=payDate+' '+type+' 기록';before=won(p.amount);after=won(p.amount+amount);
      payments.push({id:hrId(),key,date:payDate,amount,type,memo:el('lp-memo').value.trim(),days:atPayment.left,terms:atPayment.terms});
    }else if(action==='void'){
      const p=payments.find(p=>p.id===target.dataset.id);
      if(!p || p.voidOf || payments.some(r=>r.voidOf===p.id))return;
      const memo=prompt('지급 기록 취소 사유')?.trim();
      if(!memo)return;
      label='지급 기록 취소: '+memo;before=won(p.amount);after=won(0);
      payments.push({id:hrId(),key:p.key,date:today(),amount:-p.amount,type:'취소',memo,voidOf:p.id});
    }else if(action==='close'){
      if(closed[y]||today()<L.end(y))return;
      const snapshot=ledger(e,L.end(y));
      if(snapshot.conflict){toast('연결된 무급 처리 일수를 확인하세요.');return;}
      label=y+'년 연차 마감';before='미마감';after='발생 '+snapshot.earned+'일 / 사용 '+snapshot.used+'일';
      closed[y]={at:new Date().toISOString(),snapshot};
    }else if(action==='unlock'){
      if(!closed[y] || Object.keys(closed).some(k=>Number(k)>y)){toast('가장 최근 연도부터 해제하세요.');return;}
      const memo=prompt('마감 해제 사유')?.trim();
      if(!memo)return;
      const snap=closed[y].snapshot;
      label=y+'년 마감 해제: '+memo;before='발생 '+snap.earned+'일 / 사용 '+snap.used+'일';after='해제';
      delete closed[y];
    }else if(action==='grant'){
      if(!unlocked(e.id,date))return;
      const vals=[el('lp-grant').value,el('lp-legal').value];
      if(!vals.every(v=>v!=='' && +v>=0 && +v<=25)){toast('부여일수를 확인하세요.');return;}
      const memo=prompt('출근율 등 부여일수 조정 사유')?.trim();
      if(!memo)return;
      label=y+'년 부여 조정: '+memo;before=(book.grants?.[y]??L.fiscalGrant(e.hireDate,y))+' / '+(book.anniversaries?.[y]??'기본');
      after=vals.join(' / ');
      (book.grants ||= {})[y]=+vals[0];(book.anniversaries ||= {})[y]=+vals[1];
    }else return;
    if(!confirm(e.name+' · '+label+'\n'+before+' → '+after+'\n저장할까요?'))return;
    journal(next,label,before,after);
    saving=true;
    try{
      e.leaveBook=book;
      queueAppDataChangeDetail('employees',{action:'수정',target:e.name,summary:'연차 관리 · '+label.split(':')[0],refId:e.id});
      await saveHR();
      toast('연차 관리 기록을 저장했습니다.');
    }catch(err){toast('서버 동기화 실패 · 로컬 기록 확인 필요');}
    finally{saving=false;renderEmployees();renderLeaves();if(dialog().open)open(e.id,date);}
  }
  function termsAtFirstExpiry(e,t){
    return !L.payments(e,ledger(e,today())).some(p=>p.expires>='2026-01-01' && p.due<t.from && p.target===null);
  }
  const batchDialog=()=>el('lp-batch');
  const batchAllowed=()=>can('view') && can('update');
  const batchSource=()=>({employees,leaveRecs,leaveDeductRecs});
  const batchChecks=()=>Array.from(el('lp-batch-list').querySelectorAll('input:checked'));
  let batch=null;
  function batchTotals(){
    if(!batch)return;
    const checked=batchChecks();
    const selected=checked.map(c=>batch.groups[+c.value]);
    const total=selected.reduce((sum,g)=>sum+g.total,0);
    const count=selected.reduce((sum,g)=>sum+g.items.length,0);
    const all=el('lp-batch-all');
    all.checked=!!selected.length && selected.length===batch.groups.length;
    all.indeterminate=!!selected.length && !all.checked;
    all.disabled=saving || !batch.groups.length;
    el('lp-batch-count').textContent=selected.length+'명 · '+count+'건';
    el('lp-batch-total').textContent=won(total);
    el('lp-batch-save').disabled=saving || !selected.length || batch.day>today() || !batchAllowed();
    return {selected,total,count};
  }
  function drawBatch(){
    const year=+el('lp-batch-year').value, day=el('lp-batch-date').value;
    const valid=day && el('lp-batch-date').validity.valid;
    const {groups,review}=valid ? L.batchPlan([...employees].sort(compareEmployeePosition),
      leaveRecs,leaveDeductRecs,year,day,today()) : {groups:[],review:[]};
    batch={groups,day,year,source:JSON.stringify(batchSource()),asOf:today()};
    el('lp-batch-list').innerHTML=groups.map((g,i)=>{
      const rows=g.items.map(p=>'<span class="lp-batch-line"><span>'+p.expires+' 만료 · '+paidName(p)+
        ' '+fmt(p.left)+'일'+(p.amount?' (잔액)':'')+'</span>'+(g.items.length>1?'<span>'+won(p.delta)+'</span>':'')+'</span>').join('');
      return '<label><input type="checkbox" checked value="'+i+'" aria-label="'+htmlEscape(g.name)+'">'+
        '<span><strong>'+htmlEscape(g.name)+'</strong><b>'+won(g.total)+'</b>'+rows+'</span></label>';
    }).join('') || '<p>'+(valid?'지급일 전에 만료된 미지급 건이 없습니다.':'지급일을 확인하세요.')+'</p>';
    const notes=[];
    if(day>today())notes.push('미리보기 · 지급일 전에는 저장할 수 없습니다.');
    if(review.length)notes.push('개별 확인 필요: '+review.join(', '));
    el('lp-batch-note').textContent=notes.join(' ');
    batchTotals();
  }
  function openBatch(){
    if(saving || !batchAllowed())return;
    const year=activeYear(), sel=el('lp-batch-year');
    const selected=Math.min(year,Math.max(2026,Number(selectedDate().slice(0,4))));
    const yearEnd=today()===L.end(selected);
    sel.replaceChildren();
    for(let y=year;y>=2026;y--)sel.add(new Option(y+'년',y));
    sel.value=selected;
    el('lp-batch-date').value=yearEnd ? (selected+1)+'-01-05' : today();
    if(selected===year && year>2026 && today().slice(5,7)==='01')sel.value=year-1;
    drawBatch();
    batchDialog().showModal();
  }
  function closeBatch(){
    batch=null;
    batchDialog().close();
    el('lp-batch-list').replaceChildren();
    for(const id of ['note','count','total'])el('lp-batch-'+id).textContent='';
  }
  async function saveBatch(){
    if(saving || !batch || !batchDialog().open || !batchAllowed())return;
    const {day,year,source,asOf}=batch, {selected,total,count}=batchTotals();
    if(!day || day>today() || !selected.length)return;
    if(day!==el('lp-batch-date').value || year!==+el('lp-batch-year').value ||
       asOf!==today() || source!==JSON.stringify(batchSource())){
      drawBatch();
      el('lp-batch-note').textContent='자료가 변경되었습니다. 대상을 다시 확인하세요.';
      return;
    }
    if(!confirm(day+' · '+year+'년 만료분\n'+selected.length+'명 '+count+'건 · 세전 '+won(total)+
        '\n실제 지급을 마친 내역만 기록하실까요?\n계좌 이체는 실행되지 않습니다.'))return;
    const token=getSupabasePassword();
    if(!token || !batchAllowed()){el('lp-batch-note').textContent='로그인 상태와 지급 기록 권한을 확인하세요.';return;}
    const changes=selected.map(g=>{
      const entries=g.items.map(p=>({id:hrId(),key:p.key,date:day,expires:p.expires,amount:p.delta,
        type:'정산',memo:'연차수당 일괄 지급',days:p.left,terms:p.terms}));
      const audit=auditEntry(day+' 일괄 지급 기록 ('+year+'년 만료분 '+entries.length+'건)',
        '미지급 '+won(g.total),'지급 '+won(g.total));
      return {id:g.id,entries,audit};
    });
    saving=true;
    const modal=batchDialog();
    modal.querySelectorAll('button,input,select').forEach(x=>x.disabled=true);
    el('lp-batch-note').textContent='지급 기록 저장 중…';
    let committed=false;
    try{
      const result=await sbRpc('dbmt_erp_record_leave_batch',{
        p_token:token,p_expected:JSON.parse(source),p_changes:changes,p_date:day,p_year:year
      });
      if(!result?.ok || result.count!==count)throw new Error();
      committed=true;
      if(token!==getSupabasePassword() || !batchAllowed() || source!==JSON.stringify(batchSource())){
        closeBatch();
        toast('저장 완료 · 새로고침하여 최신 내역을 확인하세요.');return;
      }
      for(const change of changes){
        const book=employee(change.id).leaveBook;
        (book.payments ||= []).push(...change.entries);
        (book.history ||= []).push(change.audit);
      }
      cacheLeaveBatch(count,day);
      closeBatch();
      renderEmployees();renderLeaves();
      toast('연차수당 '+selected.length+'명 '+count+'건 지급 기록을 저장했습니다.');
    }catch(err){
      closeBatch();
      toast(err.code==='P0001' ? err.message :
        (committed?'서버 저장 완료':'저장 결과 확인 필요')+' · 새로고침 후 지급 이력을 확인하세요.');
    }finally{
      saving=false;
      modal.querySelectorAll('button,input,select').forEach(x=>x.disabled=false);
      el('lp-batch-save').disabled=true;
    }
  }
  function sessionChanged(){
    if(!el('leave-pay'))return;
    closeBatch();
    if(dialog().open)dialog().close();
    el('lp-detail').replaceChildren();
    el('leave-pay-body').replaceChildren();
    el('lp-total').textContent='';
    el('leave-pay').hidden=true;
    if(can('view') && el('p-leaves').classList.contains('active') && el('lv-asof').value)renderPay();
  }
  function init(){
    el('lp-batch-open').addEventListener('click',openBatch);
    el('lp-batch-cancel').addEventListener('click',closeBatch);
    batchDialog().addEventListener('cancel',ev=>{ev.preventDefault();if(!saving)closeBatch();});
    el('lp-batch-date').addEventListener('change',drawBatch);
    el('lp-batch-year').addEventListener('change',drawBatch);
    el('lp-batch-list').addEventListener('change',batchTotals);
    el('lp-batch-all').addEventListener('change',ev=>{
      el('lp-batch-list').querySelectorAll('input').forEach(c=>c.checked=ev.target.checked);
      batchTotals();
    });
    el('lp-batch-save').addEventListener('click',saveBatch);
    el('leave-pay-body').addEventListener('click',ev=>{
      const b=ev.target.closest('[data-emp]');
      if(b) open(b.dataset.emp,selectedDate());
    });
    dialog().addEventListener('click',handle);
    ['ld-unpaid','ld-emp','ld-month'].forEach(id=>el(id).addEventListener('change',()=>links()));
    let previous=today();
    function refresh(){
      const date=today();
      if(previous===date)return;
      if(el('lv-asof').value===previous)el('lv-asof').value=date;
      for(const field of ['lv-cal-month','lv-record-month','ld-record-month']){
        if(el(field)?.value===previous.slice(0,7))el(field).value=date.slice(0,7);
      }
      previous=date;
      if(el('p-employees').classList.contains('active'))renderEmployees();
      if(el('p-leaves').classList.contains('active')){
        renderEmployees();renderLeaves();renderLeaveRecords();renderLeaveDeductions();renderLeaveCalendar();
      }
    }
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('focus',refresh);
    setInterval(refresh,30000);
  }
  document.addEventListener('DOMContentLoaded',init);
  return {ledger,yearOptions,selectedDate,pickDate,pickYear,preview,renderPay,setTerms,editTerms,unlocked,sessionChanged,
    journal,changedRecord,links,deduction,checkRecord,rateText,correctionLabel};
})(window.DBMTLeave);
