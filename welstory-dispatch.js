(function(root){
  'use strict';
  const id='p-welstory-dispatch';
  const tableCols=['품목명','센터·입고장','포장 준비','발주량','박스당 kg','총중량','현재고'];
  const state={snapshot:null,stock:null,token:'',date:'',timer:0,pending:null,failures:0};
  const fmt=new Intl.NumberFormat('ko-KR',{maximumFractionDigits:3});
  const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const dispatchDateAtOffset=(base,offset)=>{
    const day=new Date(base+'T00:00:00Z');
    day.setUTCDate(day.getUTCDate()+offset);
    return day.toISOString().slice(0,10);
  };
  const dateShortcuts=()=>host().querySelectorAll('[data-wsr-offset]');
  function syncDateShortcuts(date){
    const base=today();
    for(const button of dateShortcuts()){
      const active=date===dispatchDateAtOffset(base,Number(button.dataset.wsrOffset));
      button.setAttribute('aria-pressed',String(active));
      button.classList.toggle('btn-primary',active);
    }
  }
  const timestamp=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short',hour12:false});
  const checkTime=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const slotTime=i=>String(7+Math.floor(i/2)).padStart(2,'0')+':'+(i%2?'30':'00');
  const colors=['#e2e8f0','#bfdbfe','#bbf7d0','#fde68a','#fed7aa','#ddd6fe','#a5f3fc','#fecdd3','#fbcfe8','#c7d2fe','#bef264'];
  const kinds={added:'추가',changed:'변경',removed:'취소·제외'};
  function badge(slot,label){
    const tag=document.createElement('span');
    tag.className='wsr-tag';
    tag.style.backgroundColor=colors[slot]||colors[0];
    tag.style.color='#152334';
    tag.textContent=slotTime(slot)+' '+label;
    return tag;
  }
  const token=()=>root.DBMTAuth?.getSessionToken()||'';
  const allowed=()=>Boolean(token() && root.DBMTAuth?.isPersonal() && root.DBMTAuth.can('welstory_management','view'));
  const host=()=>document.getElementById(id);
  const field=k=>host()?.querySelector('[data-wsr="'+k+'"]');
  const visible=()=>host()?.classList.contains('active');
  const number=v=>v==null?'미확인':fmt.format(v);
  const units={BOX:'박스',KG:'kg',PAC:'팩'};
  const kg=v=>v==null?'미확인':number(v)+' kg';
  const status=(s,problem=false)=>{field('status').textContent=s;field('status').classList.toggle('wsr-error',problem);};
  function mount(){
    if(!host()||field('date')) return;
    host().innerHTML='<section class="card wsr-card"><div class="card-title"><div class="ct-bar"></div>출고요청서</div><div class="wsr-tools"><label>출고일 <input type="date" data-wsr="date"></label><div class="wsr-tools" role="group" aria-label="출고일 빠른 선택"><button class="btn btn-sm" data-wsr-offset="0" type="button" aria-pressed="false">당일</button><button class="btn btn-sm" data-wsr-offset="1" type="button" aria-pressed="false">+1일</button><button class="btn btn-sm" data-wsr-offset="2" type="button" aria-pressed="false">+2일</button><button class="btn btn-sm" data-wsr-offset="3" type="button" aria-pressed="false">+3일</button></div><button class="btn btn-sm" data-wsr="refresh" type="button">새로고침</button><span data-wsr="time"></span><button class="btn btn-primary btn-sm" data-wsr="excel" type="button" disabled>엑셀 다운로드</button><button class="btn btn-sm" data-wsr="print" type="button" disabled>인쇄 미리보기</button></div><p data-wsr="status" role="status"></p><div class="wsr-total" data-wsr="total"></div><section class="wsr-delta" data-wsr="delta" hidden><h3>직전 갱신 대비 추가</h3><ul data-wsr="added"></ul></section><section class="wsr-delta" data-wsr="morning" hidden><h3>기존 오전 발주 변경 이력</h3><p class="wsr-note" data-wsr="coverage"></p><div data-wsr="events"></div></section><section class="wsr-delta" data-wsr="history" hidden><h3>발주 변경 이력 (추가·변경·취소)</h3><p class="wsr-note">실제 발주 입력 시각이 아닌 정기 조회 확인 시각입니다. 변경된 회차만 표시합니다.</p><div data-wsr="history-events"></div></section><h3>최신 출고 내역</h3><div class="wsr-table"><table aria-label="최신 출고 내역"><thead><tr>'+tableCols.map(c=>'<th scope="col">'+c+'</th>').join('')+'</tr></thead><tbody data-wsr="body"></tbody></table></div><p class="wsr-note">센터 입고용 포장 준비 내역입니다. 직송은 제외하며 재고나 출고를 확정하지 않습니다.</p></section>';
    field('body').closest('section').insertAdjacentHTML('beforeend',`
      <dialog class="ws-card wc-dialog" data-wsr="lots" aria-labelledby="wsr-lots-title">
        <div class="section-header"><div class="card-title" id="wsr-lots-title">이력번호별 현재고</div>
          <form method="dialog"><button type="submit" class="btn btn-sm btn-secondary">닫기</button></form>
        </div>
        <strong data-wsr="lot-name"></strong><p class="wsr-note" data-wsr="lot-codes"></p>
        <div data-wsr="lot-details"></div>
      </dialog>`);
    field('date').value=today();
    field('date').addEventListener('change',load);
    for(const button of dateShortcuts()){
      button.addEventListener('click',()=>{
        field('date').value=dispatchDateAtOffset(today(),Number(button.dataset.wsrOffset));
        return load();
      });
    }
    syncDateShortcuts(field('date').value);
    field('refresh').addEventListener('click',load);
    field('excel').addEventListener('click',download);
    field('print').addEventListener('click',printPreview);
    document.addEventListener('visibilitychange',refreshVisible);
    root.addEventListener('online',refreshVisible);
  }
  function refreshVisible(){
    clearTimeout(state.timer);
    if(!document.hidden&&visible())return load();
  }
  function reset(){
    clearTimeout(state.timer);
    state.pending?.controller.abort();
    state.pending=null;state.failures=0;
    clearView();
  }
  function clearView(){
    state.snapshot=null;state.stock=null;
    if(field('lots')?.open)field('lots').close();
    for(const k of ['body','added','time','total','coverage','events','history-events','lot-name','lot-codes','lot-details'])field(k)?.replaceChildren();
    for(const k of ['delta','morning','history'])if(field(k))field(k).hidden=true;
    for(const k of ['excel','print'])if(field(k))field(k).disabled=true;
  }
  function applyPermissions(){
    if(!field('date'))return;
    if(!allowed()||state.token!==token()){
      reset(); state.token=allowed()?token():'';
      if(!allowed())status('조회 권한이 없습니다.',true);
    }
  }
  // Store-specific production instruction, without changing the order or SKU.
  const melaStoreEnd=/하우스플랜\s*\(\s*의정부\s*\)(?:\s*점)?$/;
  function melaRed(el){
    el.style.color='#c62828';el.style.fontWeight='700';
    el.style.printColorAdjust='exact';
    return el;
  }
  function appendMelaText(el,value){
    const text=String(value??'');
    const re=/하우스플랜\s*\(\s*의정부\s*\)(?:\s*점)?(?:\s+\(?[\d,]+(?:\.\d+)?\s*(?:BOX|KG|PAC)\)?)?(?=$|[\s,;/])/gi;
    let start=0;
    for(const m of text.matchAll(re)){
      el.append(text.slice(start,m.index));
      const mark=melaRed(el.ownerDocument.createElement('strong'));
      mark.textContent=m[0]+' [멜라스펙]';
      el.append(mark);start=m.index+m[0].length;
    }
    el.append(text.slice(start));
  }
  function renderAllocations(td,value){
    // The last number belongs to the unit, even when the center has no gate number.
    for(const part of String(value??'').split(/\s*\/\s*/)){
      if(td.hasChildNodes())td.append(' / ');
      const match=part.trim().match(/^(.+?)\s+([\d,]+(?:\.\d+)?)\s*(BOX|KG|PAC)$/i);
      if(!match){appendMelaText(td,part);continue;}
      const [,center,qty,unit]=match;
      // Let long outlet names wrap; only the quantity and its unit stay together.
      const amount=td.ownerDocument.createElement('strong');
      amount.textContent='('+qty+' '+unit+')';
      amount.style.whiteSpace='nowrap';
      appendMelaText(td,center.replace(/\s+(\d+)$/,' $1번')+' ');
      if(melaStoreEnd.test(center.trim()))melaRed(amount);
      td.append(amount);
    }
  }
  function renderPack(td,value){
    // Keep plus signs inside notes like "(+1박스)" with their original term.
    const parts=String(value??'').split(/\+(?![^()]*\))/).map(part=>part.trim());
    if(parts.length===1||parts.some(part=>!part)){td.textContent=value;return;}
    for(const part of parts){
      if(td.hasChildNodes())td.append(' + ');
      const term=td.ownerDocument.createElement('span');
      term.style.whiteSpace='nowrap';
      term.textContent=part.startsWith('(')&&part.endsWith(')')?part:'('+part+')';
      td.append(term);
    }
  }
  function addRow(body,r){
    const tr=body.insertRow();
    const name=tr.insertCell();
    name.textContent=r.name;
    renderAllocations(tr.insertCell(),r.allocations);
    renderPack(tr.insertCell(),r.pack);
    tr.insertCell().textContent=number(r.qty)+' '+(units[r.unit]||r.unit);
    tr.insertCell().textContent=r.unit==='BOX'?number(r.boxKg):'—';
    tr.insertCell().textContent=kg(r.kg);
    tr.insertCell().textContent='조회 중…';
    return name;
  }
  function showLots(row,stock,data){
    if(!allowed()||state.token!==token())return;
    field('lot-name').textContent=row.name;
    field('lot-codes').textContent='납품 품목코드 '+stock.items.map(item=>item.code).join(', ')+
      ' · 발주 중량 '+kg(stock.demand)+(stock.short?' · 부족 '+kg(stock.demand-stock.current):'');
    field('lot-details').innerHTML=root.DBMTWelstoryCatalog.stockHtml(data,stock.links,{groupLots:true,showProductionDate:true});
    field('lots').showModal();
  }
  function fillStock(body,summary,data){
    summary.forEach((row,i)=>{
      const cell=body.rows[i].cells[tableCols.length-1];
      const stock=state.stock?.[i];
      if(!stock){cell.textContent=state.stock?'미연결':'조회 실패';return;}
      if(!data){
        cell.textContent=kg(stock.current);
        if(stock.short)cell.className='wsr-short';
        return;
      }
      const btn=document.createElement('button');
      btn.type='button';
      btn.className='wsr-stock'+(stock.short?' wsr-short':'');
      btn.textContent=kg(stock.current);
      btn.title=(stock.short?'재고 부족 · ':'')+'이력번호별 현재고 보기';
      btn.addEventListener('click',()=>showLots(row,stock,data));
      cell.replaceChildren(btn);
    });
  }
  async function loadStock(summary,job,current){
    if(!summary?.length)return;
    let data;
    try{
      // One permission-checked catalog snapshot for all rows and their lot details.
      const result=await sbRpc('dbmt_erp_get_welstory_catalog',{p_token:state.token,p_product_ids:[]},{signal:job.controller.signal});
      if(!current())return;
      if(!result?.ok){
        if(result?.code==='session_expired'||result?.code==='permission_denied'){
          reset();status('다시 로그인하거나 조회 권한을 확인해 주세요.',true);return;
        }
        throw Error('catalog unavailable');
      }
      data=root.DBMTWelstoryCatalogModel.prepare(result);
      state.stock=summary.map(row=>root.DBMTWelstoryDispatchStock.lookup(row,data));
    }catch(error){
      if(!current())return;
      state.failures++;
      status('현재고를 조회하지 못했습니다. 출고 내역은 그대로 표시합니다. 새로고침해 주세요.',true);
    }
    fillStock(field('body'),summary,data);
    field('print').disabled=false;
  }
  function renderMorning(m,cutoff){
    const prior=e=>!cutoff||new Date(e.checkedAt).getTime()<new Date(cutoff).getTime();
    const rounds=(m?.rounds||[]).filter(prior), events=(m?.events||[]).filter(prior), byName=new Map(), bySlot=new Map();
    const first=rounds[0], last=rounds.at(-1);
    field('coverage').textContent=first
      ? (first.slot===0?'07:00 기준 ('+checkTime.format(new Date(first.checkedAt))+' 확인)':'07:00 기준 없음 · '+slotTime(first.slot)+'부터 확인')
         +' / '+slotTime(last.slot)+' 회차까지 · '+rounds.length+'회 확인'
         +(rounds.length<last.slot-first.slot+1?' · 중간 미조회 회차 있음':'')
         +' · 시각은 발주 입력 시간이 아닌 조회 회차입니다.'
      : '';
    const list=document.createDocumentFragment();
    let shown=0;
    for(const e of events){
      if(!bySlot.has(e.slot))bySlot.set(e.slot,[]);
      bySlot.get(e.slot).push(e);
      if(e.kind==='removed')continue;
      const k=e.name+'|'+e.unit, tags=byName.get(k)||{};
      tags[e.kind]=e.slot;byName.set(k,tags);
    }
    for(const round of [...rounds].reverse()){
      const rows=bySlot.get(round.slot)||[];
      if(!rows.length)continue;
      shown++;
      const group=document.createElement('details'), heading=document.createElement('summary');
      group.open=true;
      heading.append(badge(round.slot,'조회'),' '+checkTime.format(new Date(round.checkedAt))+' 확인 · 변경 '+rows.length+'건');
      group.append(heading);
      if(rows.length){
        const ul=document.createElement('ul');
        for(const x of rows){
          const li=document.createElement('li'), unit=units[x.unit]||x.unit;
          const qty=x.kind==='added'?'+'+number(x.after)+' '+unit:x.kind==='removed'?number(x.before)+' '+unit+' → 0':number(x.before)+' → '+number(x.after)+' '+unit;
          const weight=x.beforeBoxKg!==x.afterBoxKg&&x.kind==='changed'?' · 박스당 '+kg(x.beforeBoxKg)+' → '+kg(x.afterBoxKg):'';
          li.append(badge(x.slot,kinds[x.kind]));
          appendMelaText(li,' '+x.center+' · '+x.store+' / '+x.name+' '+qty+weight+(x.previousSlot==null && x.previousAt?' (새 기준 '+checkTime.format(new Date(x.previousAt))+' 이후 확인)':x.previousSlot!=null && x.previousSlot<x.slot-1?' ('+slotTime(x.previousSlot)+' 이후 확인)':''));
          ul.append(li);
        }
        group.append(ul);
      }
      list.append(group);
    }
    field('events').replaceChildren(list);
    field('morning').hidden=shown===0;
    return byName;
  }
  function historyBadge(at,label){
    const tag=document.createElement('span');
    tag.className='wsr-tag';
    const minute=Math.floor(new Date(at).getTime()/60000);
    tag.style.backgroundColor='hsl('+((minute*137%360+360)%360)+' 78% 84%)';
    tag.style.color='#152334';
    tag.textContent=timestamp.format(new Date(at))+' '+label;
    return tag;
  }
  function renderHistory(rounds){
    const byName=new Map(),list=document.createDocumentFragment();
    for(const round of [...rounds].reverse()){
      if(!round.events?.length)continue;
      const group=document.createElement('details'),heading=document.createElement('summary');
      group.open=true;
      heading.append(historyBadge(round.checkedAt,'조회'),' · 변경 '+round.events.length+'건');
      group.append(heading);
      const ul=document.createElement('ul');
      for(const e of round.events){
        const li=document.createElement('li'),unit=units[e.unit]||e.unit;
        const qty=e.kind==='added'?'+'+number(e.after)+' '+unit:
          e.kind==='removed'?number(e.before)+' '+unit+' → 0':
          number(e.before)+' → '+number(e.after)+' '+unit;
        const weight=e.beforeBoxKg!==e.afterBoxKg&&e.kind==='changed'?' · 박스당 '+kg(e.beforeBoxKg)+' → '+kg(e.afterBoxKg):'';
        li.append(historyBadge(round.checkedAt,kinds[e.kind]||'변경'));
        appendMelaText(li,' '+e.center+' · '+e.store+' / '+e.name+' '+qty+weight);
        ul.append(li);
        const k=e.name+'|'+e.unit,marks=byName.get(k)||{};
        if(!marks[e.kind])marks[e.kind]=round.checkedAt;
        byName.set(k,marks);
      }
      group.append(ul);list.append(group);
    }
    field('history-events').replaceChildren(list);
    field('history').hidden=!rounds.some(r=>r.events?.length);
    return byName;
  }
  function render(s){
    state.stock=null;
    field('time').textContent='최종 확인 '+timestamp.format(new Date(s.checkedAt))+(s.baselineAt?' · 새 비교 기준 '+timestamp.format(new Date(s.baselineAt)):'');
    field('total').textContent='총중량 '+kg(s.totalKg);
    const history=Array.isArray(s.changeHistory)?s.changeHistory.filter(r=>r.events?.length).sort((a,b)=>new Date(a.checkedAt)-new Date(b.checkedAt)):[];
    const marks=renderMorning(s.morning,history[0]?.checkedAt);
    const exactMarks=renderHistory(history);
    const tracked=Boolean(s.morning?.rounds?.length);
    const lastMorning=s.morning?.rounds?.at(-1)?.checkedAt;
    // Old payloads keep their recent delta visible if it occurred after the morning coverage.
    const changes=history.length||lastMorning&&new Date(s.observedAt)<=new Date(lastMorning)?[]:(s.additions||[]);
    const names=new Set(changes.map(x=>x.name+'|'+x.unit));
    const body=field('body');
    body.replaceChildren();
    for(const value of s.summary||[]){
      const td=addRow(body,value);
      const m=marks.get(value.name+'|'+value.unit);
      if(m)for(const k of ['added','changed'])if(m[k]!=null)td.append(' ',badge(m[k],kinds[k]));
      const exact=exactMarks.get(value.name+'|'+value.unit);
      if(exact)for(const k of ['added','changed','removed'])if(exact[k])td.append(' ',historyBadge(exact[k],kinds[k]));
      if(names.has(value.name+'|'+value.unit)){
        td.append(' ',historyBadge(s.observedAt,'추가'));
      }
    }
    const delta=document.createDocumentFragment();
    for(const x of changes){
      const item=document.createElement('li');
      item.append(historyBadge(s.observedAt,'추가'));
      appendMelaText(item,' '+x.center+' · '+x.store+' / '+x.name+' +'+number(x.qty)+' '+(units[x.unit]||x.unit)+(x.unit!=='KG'&&x.kg!=null?' (+'+kg(x.kg)+')':''));
      delta.append(item);
    }
    field('added').replaceChildren(delta);field('delta').hidden=!changes.length;
    field('excel').disabled=!s.hasExcel;field('print').disabled=true;
    status((s.summary||[]).length?(tracked||history.length||changes.length?'':'직전 갱신 대비 추가된 품목이 없습니다.'):'출고 예정 발주가 없습니다.');
  }
  function load(){
    applyPermissions();if(!allowed()||!field('date'))return;
    const date=field('date').value || today(), t=token();
    syncDateShortcuts(date);
    if(state.date!==date){reset();state.date=date;status('불러오는 중…');}
    if(state.pending)return state.pending.promise;
    clearTimeout(state.timer);
    const job=state.pending={controller:new AbortController()};
    job.promise=fetchDispatch(job,date,t);
    return job.promise;
  }
  async function fetchDispatch(job,date,t){
    const current=()=>job===state.pending&&allowed()&&t===token()&&date===state.date;
    const timeout=setTimeout(()=>job.controller.abort(),30000);
    try{
      const r=await sbRpc('dbmt_erp_get_welstory_dispatch',{p_token:t,p_ship_date:date},{signal:job.controller.signal});
      if(!current())return;
      if(!r?.ok){
        if(r?.code==='session_expired'||r?.code==='permission_denied'){reset();status('다시 로그인하거나 조회 권한을 확인해 주세요.',true);return;}
        throw Error('request failed');
      }
      state.failures=0;
      if(r.snapshot){
        state.snapshot=r.snapshot;
        render(r.snapshot);
        await loadStock(r.snapshot.summary,job,current);
      }else {clearView();status('이 날짜의 검증된 출고표가 아직 없습니다.');}
    }catch(e){
      if(current()){
        state.failures++;
        status(state.snapshot?'갱신하지 못해 마지막으로 확인된 출고표를 표시합니다.':'출고요청서를 불러오지 못했습니다. 다시 조회해 주세요.',true);
      }
    }finally{
      clearTimeout(timeout);
      if(state.pending===job){
        state.pending=null;
        if(!document.hidden&&visible()&&allowed())state.timer=setTimeout(refreshVisible,60000*2**Math.min(state.failures,2));
      }
    }
  }
  async function download(){
    if(!allowed()||!state.snapshot?.hasExcel)return;
    const t=token(), d=state.date, stamp=state.snapshot.observedAt;
    try{
      const r=await sbRpc('dbmt_erp_get_welstory_dispatch',{p_token:t,p_ship_date:d,p_excel:true});
      if(!allowed()||t!==token()||d!==state.date)return;
      if(!r?.ok||r.snapshot?.observedAt!==stamp||!r.excel){await load();status('출고표를 다시 확인했습니다. 엑셀 다운로드를 다시 눌러주세요.',true);return;}
      const bytes=Uint8Array.from(atob(r.excel),c=>c.charCodeAt(0));
      const url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
      const link=document.createElement('a');link.href=url;link.download=String(r.filename||('출고요청서_'+d+'.xlsx')).replace(/[\\/:*?"<>|]/g,'_');link.click();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch(e){status('엑셀을 다운로드하지 못했습니다. 다시 시도해 주세요.',true);}
  }
  function fitPrintTable(sheet,table){
    // Measure the final rows, including wrapped product names and multiple gates.
    const page=sheet.getBoundingClientRect();
    table.style.removeProperty('--extra-gap');
    const bottom=page.bottom-3;
    function fits(tenths){
      table.style.fontSize=(tenths/10)+'pt';
      const bounds=table.getBoundingClientRect();
      return bounds.bottom<=bottom && bounds.width<=page.width+0.5;
    }
    let low=1,high=140;
    while(low<high){
      const mid=Math.ceil((low+high)/2);
      if(fits(mid))low=mid;
      else high=mid-1;
    }
    table.style.fontSize=(low/10)+'pt';
    // A small font change can remove a whole line from many rows at once.
    const spare=bottom-table.getBoundingClientRect().bottom;
    if(spare>0)table.style.setProperty('--extra-gap',Math.min(3.5,spare/(2*table.rows.length))+'px');
  }
  async function printPreview(){
    const data=state.snapshot;
    if(!allowed()||!data?.summary?.length)return;
    const frame=document.createElement('iframe');frame.className='wsr-print-frame';frame.title='출고요청서 인쇄 미리보기';document.body.append(frame);
    const d=frame.contentDocument;
    d.documentElement.lang='ko';
    const style=d.createElement('style');
    style.textContent=`
      @page{size:A4 landscape;margin:8mm}
      html,body{padding:0;margin:0}
      body{width:280mm;height:192mm;color:#111;font:11pt/1.25 "Malgun Gothic",sans-serif}
      header{display:flex;align-items:baseline;justify-content:space-between;padding-bottom:3mm}
      h1,p{margin:0}h1{font-size:16pt}
      table{width:100%;table-layout:fixed;border-collapse:collapse;line-height:1.22}
      th:nth-child(1){width:27%}
      th:nth-child(2){width:29%}
      th:nth-child(3){width:13%}
      th:nth-child(4){width:8%}
      th:nth-child(5){width:8%}
      th:nth-child(6){width:8%}
      th:nth-child(7){width:7%}
      th,td{border:1px solid #999;padding:calc(max(0px,.65em - 5.5px) + var(--extra-gap,0px)) .38em}
      th{background:#eee;print-color-adjust:exact}
      .wsr-short{color:#c62828;font-weight:700;print-color-adjust:exact}
      th,td:nth-child(n+4){white-space:nowrap}
      td{vertical-align:top}
      td:nth-child(-n+3){white-space:normal;word-break:normal;overflow-wrap:anywhere}
      td:nth-child(n+3){text-align:center}
      tr{break-inside:avoid}
    `;
    d.head.append(style);
    const title=d.createElement('h1');title.textContent=state.date+' 삼성웰스토리 출고요청서';const note=d.createElement('p');note.textContent='총중량 '+kg(data.totalKg)+' / 직송 제외';
    const table=d.createElement('table'), head=table.createTHead().insertRow(), body=table.createTBody();
    for(const c of tableCols){const th=d.createElement('th');th.textContent=c;head.append(th);}
    for(const row of data.summary)addRow(body,row);
    fillStock(body,data.summary);
    const header=d.createElement('header');
    header.append(title,note);
    d.body.append(header,table);
    const win=frame.contentWindow;
    const fit=()=>fitPrintTable(d.body,table);
    win.addEventListener('afterprint',()=>frame.remove(),{once:true});
    win.addEventListener('beforeprint',fit);
    await d.fonts.ready;
    if(!frame.isConnected||!allowed()||state.snapshot!==data){frame.remove();return;}
    fit();
    win.focus();
    win.print();
  }
  async function open(reason){
    mount();applyPermissions();if(!allowed())return;
    if(reason==='menu'&&!field('date').value)field('date').value=today();
    await refreshVisible();
  }
  root.DBMTWelstoryDispatch=Object.freeze({open,applyPermissions});
})(window);
