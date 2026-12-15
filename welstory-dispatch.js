(function(root){
  'use strict';
  const id='p-welstory-dispatch';
  const tableCols=['품목명','센터·입고장','포장 준비','발주량','박스당 kg','총중량'];
  const state={snapshot:null,token:'',date:'',sequence:0,timer:0,pending:false};
  const fmt=new Intl.NumberFormat('ko-KR',{maximumFractionDigits:3});
  const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const timestamp=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short',hour12:false});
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
    host().innerHTML='<section class="card wsr-card"><div class="card-title"><div class="ct-bar"></div>출고요청서</div><div class="wsr-tools"><label>출고일 <input type="date" data-wsr="date"></label><button class="btn btn-sm" data-wsr="refresh" type="button">새로고침</button><span data-wsr="time"></span><button class="btn btn-primary btn-sm" data-wsr="excel" type="button" disabled>엑셀 다운로드</button><button class="btn btn-sm" data-wsr="print" type="button" disabled>인쇄 미리보기</button></div><p data-wsr="status" role="status"></p><div class="wsr-total" data-wsr="total"></div><section class="wsr-delta" data-wsr="delta" hidden><h3>직전 갱신 대비 추가</h3><ul data-wsr="added"></ul></section><h3>최신 출고 내역</h3><div class="wsr-table"><table aria-label="최신 출고 내역"><thead><tr>'+tableCols.map(c=>'<th scope="col">'+c+'</th>').join('')+'</tr></thead><tbody data-wsr="body"></tbody></table></div><p class="wsr-note">센터 입고용 포장 준비 내역입니다. 직송은 제외하며 재고나 출고를 확정하지 않습니다.</p></section>';
    field('date').value=today();
    field('date').addEventListener('change',()=>load(true));
    field('refresh').addEventListener('click',()=>load(true));
    field('excel').addEventListener('click',download);
    field('print').addEventListener('click',printPreview);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden&&visible())load();});
  }
  function reset(){
    state.sequence++; state.pending=false; state.snapshot=null;
    for(const k of ['body','added','time','total'])field(k)?.replaceChildren();
    if(field('delta'))field('delta').hidden=true;
    for(const k of ['excel','print'])if(field(k))field(k).disabled=true;
  }
  function applyPermissions(){
    if(!field('date'))return;
    if(!allowed()||state.token!==token()){
      reset(); state.token=allowed()?token():'';
      if(!allowed()){clearInterval(state.timer);state.timer=0;status('조회 권한이 없습니다.',true);}
    }
  }
  const cells=r=>[r.name,r.allocations,r.pack,number(r.qty)+' '+(units[r.unit]||r.unit),r.unit==='BOX'?number(r.boxKg):'—',kg(r.kg)];
  function render(s){
    field('time').textContent='최종 확인 '+timestamp.format(new Date(s.checkedAt));
    field('total').textContent='총중량 '+kg(s.totalKg);
    const changes=s.additions||[], names=new Set(changes.map(x=>x.name+'|'+x.unit));
    const body=document.createDocumentFragment();
    for(const value of s.summary||[]){
      const tr=document.createElement('tr');
      for(const [i,v] of cells(value).entries()){
        const td=document.createElement('td');td.textContent=v;
        if(i===0&&names.has(value.name+'|'+value.unit)){
          const tag=document.createElement('span');tag.className='wsr-tag';tag.textContent='추가';td.append(' ',tag);
        }
        tr.append(td);
      }body.append(tr);
    }
    field('body').replaceChildren(body);
    const delta=document.createDocumentFragment();
    for(const x of changes){
      const item=document.createElement('li');
      item.textContent=x.center+' · '+x.store+' / '+x.name+' +'+number(x.qty)+' '+(units[x.unit]||x.unit)+(x.unit!=='KG'&&x.kg!=null?' (+'+kg(x.kg)+')':'');
      delta.append(item);
    }
    field('added').replaceChildren(delta);field('delta').hidden=!changes.length;
    field('excel').disabled=!s.hasExcel;field('print').disabled=!(s.summary||[]).length;
    status((s.summary||[]).length?(changes.length?'':'직전 갱신 대비 추가된 품목이 없습니다.'):'출고 예정 발주가 없습니다.');
  }
  async function load(force=false){
    applyPermissions();if(!allowed()||!field('date')||(!force&&state.pending))return;
    const date=field('date').value || today(), t=token();
    if(state.date!==date){reset();state.date=date;status('불러오는 중…');}
    const seq=++state.sequence;state.pending=true;
    const current=()=>seq===state.sequence&&allowed()&&t===token()&&date===state.date;
    try{
      const r=await sbRpc('dbmt_erp_get_welstory_dispatch',{p_token:t,p_ship_date:date});
      if(!current())return;
      if(!r?.ok){
        if(r?.code==='session_expired'||r?.code==='permission_denied'){reset();status('다시 로그인하거나 조회 권한을 확인해 주세요.',true);return;}
        throw Error('request failed');
      }
      if(r.snapshot){state.snapshot=r.snapshot;render(r.snapshot);}
      else {reset();status('이 날짜의 검증된 출고표가 아직 없습니다.');}
    }catch(e){
      if(current())status(state.snapshot?'갱신하지 못해 마지막으로 확인된 출고표를 표시합니다.':'출고요청서를 불러오지 못했습니다. 다시 조회해 주세요.',true);
    }finally{if(seq===state.sequence)state.pending=false;}
  }
  async function download(){
    if(!allowed()||!state.snapshot?.hasExcel)return;
    const t=token(), d=state.date, stamp=state.snapshot.observedAt;
    try{
      const r=await sbRpc('dbmt_erp_get_welstory_dispatch',{p_token:t,p_ship_date:d,p_excel:true});
      if(!allowed()||t!==token()||d!==state.date)return;
      if(!r?.ok||r.snapshot?.observedAt!==stamp||!r.excel){await load(true);status('출고표를 다시 확인했습니다. 엑셀 다운로드를 다시 눌러주세요.',true);return;}
      const bytes=Uint8Array.from(atob(r.excel),c=>c.charCodeAt(0));
      const url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
      const link=document.createElement('a');link.href=url;link.download=String(r.filename||('출고요청서_'+d+'.xlsx')).replace(/[\\/:*?"<>|]/g,'_');link.click();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch(e){status('엑셀을 다운로드하지 못했습니다. 다시 시도해 주세요.',true);}
  }
  function printPreview(){
    const data=state.snapshot;
    if(!allowed()||!data?.summary?.length)return;
    const frame=document.createElement('iframe');frame.className='wsr-print-frame';frame.title='출고요청서 인쇄 미리보기';document.body.append(frame);
    const d=frame.contentDocument;
    const style=d.createElement('style');style.textContent='@page{size:A4 landscape;margin:8mm}body{font:10pt sans-serif;color:#111}h1{font-size:16pt;margin:0 0 4mm}p{margin:0 0 4mm}table{border-collapse:collapse;width:100%;table-layout:auto}th,td{border:1px solid #aaa;padding:1mm 1.2mm}th{background:#eee}tr{break-inside:avoid}td:nth-child(n+3){text-align:center}';d.head.append(style);
    const title=d.createElement('h1');title.textContent=state.date+' 삼성웰스토리 출고요청서';const note=d.createElement('p');note.textContent='총중량 '+kg(data.totalKg)+' / 직송 제외';
    const table=d.createElement('table'), head=table.createTHead().insertRow(), body=table.createTBody();
    for(const c of tableCols){const th=d.createElement('th');th.textContent=c;head.append(th);}
    for(const row of data.summary){const tr=body.insertRow();for(const v of cells(row))tr.insertCell().textContent=v;}
    d.body.append(title,note,table);
    const win=frame.contentWindow;win.addEventListener('afterprint',()=>frame.remove(),{once:true});win.focus();win.print();
  }
  async function open(reason){
    mount();applyPermissions();if(!allowed())return;
    if(reason==='menu'&&!field('date').value)field('date').value=today();
    if(!state.timer)state.timer=setInterval(()=>{if(visible()&&!document.hidden)load();},60000);
    await load();
  }
  root.DBMTWelstoryDispatch=Object.freeze({open,applyPermissions});
})(window);
