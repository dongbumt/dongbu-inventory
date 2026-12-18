/* Read-only shipment reports. One set of controls follows the active statistics tab. */
(function(global){
  'use strict';
  const el=id=>document.getElementById(id),root=el('management-profit');
  const core=global.DBMTManagementProfitCore;
  const titles={trader:'거래처별 손익',product:'제품별 손익',pending:'원가 미확정'};
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money=n=>n==null?'—':Math.round(n).toLocaleString('ko-KR');
  const kg=n=>n.toLocaleString('ko-KR',{minimumFractionDigits:2,maximumFractionDigits:6});
  const percent=n=>n==null?'—':n.toFixed(1)+'%';
  const loss=n=>n<0?'mp-loss':'';
  const confirmed=g=>g.count>g.pendingCount;
  let token='',mode='',snapshot=null,request=null,selected=null,list=[],sort=null;
  const session=()=>global.DBMTAuth?.isPersonal() && DBMTAuth.can('management_profit','view') ? DBMTAuth.getSessionToken() : '';
  function loading(busy){
    root.querySelectorAll('[data-mp-period],#mp-query,#mp-reset').forEach(b=>b.disabled=busy);
    el('mp-list').setAttribute('aria-busy',String(busy));
  }
  function reset(){
    request?.abort();request=null;token='';snapshot=null;mode='';list=[];sort=null;selected=null;
    root.hidden=true;
    el('mp-filters').reset();
    loading(false);
    for(const id of ['mp-notice','mp-summary','mp-basis','mp-head','mp-body','mp-total','mp-detail'])el(id).replaceChildren();
    el('mp-detail').hidden=true;
  }
  function applyPermissions(){
    if(token && session()!==token)reset();
  }
  function period(key){
    const today=new Date(),year=today.getFullYear(),month=today.getMonth();
    el('mp-from').value=localDateString(new Date(year,key==='year'?0:key==='prev'?month-1:month,1));
    el('mp-to').value=localDateString(key==='prev'?new Date(year,month,0):today);
  }
  function filters(){
    return {from:el('mp-from').value,to:el('mp-to').value,trader:el('mp-trader').value.trim(),product:el('mp-product').value.trim()};
  }
  function notice(message='',warn=false){
    const current=snapshot?.filters;
    const dirty=current && JSON.stringify(current)!==JSON.stringify(filters());
    const info=current?[current.from+' ~ '+current.to,current.trader&&'거래처 '+current.trader,
      current.product&&'제품 '+current.product,snapshot.at+' 조회'].filter(Boolean).join(' · '):'';
    const status=message||(dirty?'조건 변경 · 조회 전까지 이전 결과가 표시됩니다.':'');
    el('mp-notice').textContent=[status,info].filter(Boolean).join('  ·  ');
    el('mp-notice').classList.toggle('mp-warn',!!(warn||dirty));
  }
  function clearDetail(){
    selected=null;
    el('mp-detail').hidden=true;
    el('mp-detail').replaceChildren();
  }
  function stat(label,value,sub,kind=''){
    return '<div class="stat '+kind+'"><div class="stat-label">'+label+'</div><div class="stat-val">'+value+
      '</div><small>'+sub+'</small></div>';
  }
  function totals(){
    const t=core.summarize(snapshot.rows),ok=confirmed(t),pending=mode==='pending';
    const zero=snapshot.rows.filter(r=>r.sales===0&&(!pending||r.cost==null)).length;
    el('mp-summary').innerHTML=pending?
      stat('원가 미확정 출고',money(t.pendingCount)+'건','전체 출고 '+money(t.count)+'건')+
      stat('미확정분 매출액',money(t.pendingSales)+'원','전체 매출 비중 '+(t.sales?percent(t.pendingSales/t.sales*100):'—'))+
      stat('미확정분 중량',kg(t.pendingKg)+' KG','출고일 기준'):
      stat('전체 매출액',money(t.sales)+'원',kg(t.kg)+' KG · '+money(t.count)+'건')+
      stat('매출원가',ok?money(t.cost)+'원':'—','확정 매출 '+money(t.confirmedSales)+'원')+
      stat('매출이익',ok?money(t.profit)+'원':'—','이익률 '+percent(t.margin),loss(t.profit))+
      stat('KG당 이익',ok?money(t.perKg)+'원':'—','확정 중량 '+kg(t.confirmedKg)+' KG',loss(t.profit))+
      '<button class="stat mp-pending" type="button" data-mp-pending><span class="stat-label">원가 미확정 ›</span>'+
      '<span class="stat-val">'+money(t.pendingCount)+'건</span><small>매출 '+money(t.pendingSales)+'원</small></button>';
    const notes=[pending?'원가가 미확정이거나 기록되지 않은 출고입니다. 원가가 반영되면 다시 조회하세요.':
      '매출액은 전체 출고 기준입니다. 매출원가·매출이익·이익률·KG당 이익은 원가가 확인된 출고만 반영합니다.'];
    if(zero)notes.push('매출 0원 출고 '+money(zero)+'건 포함 · 무상 출고나 단가 누락을 확인하세요.');
    if(snapshot.unavailableSalesCount)notes.push('매출액·단가 확인 필요 '+money(snapshot.unavailableSalesCount)+'건 제외');
    if(snapshot.undatedCount)notes.push('날짜 확인 필요 '+money(snapshot.undatedCount)+'건 제외');
    el('mp-basis').innerHTML='<div>'+notes.map((n,i)=>i?'<div class="mp-warn">'+n+'</div>':n).join('')+'</div>'+
      '<span>단위 KG · 원</span>';
  }
  const summaryCols=[['kg','출고중량'],['sales','매출액'],['pendingCount','원가 미확정'],['confirmedSales','확정 매출액'],
    ['cost','매출원가'],['profit','매출이익'],['margin','이익률'],['perKg','KG당 이익']];
  const pendingCols=[['date','출고일'],['trader','거래처'],['productName','제품 / 규격'],['lot','이력번호'],
    ['stockLocation','지점'],['kg','출고중량'],['price','판매단가'],['sales','매출액'],['reason','미확정 사유']];
  const cols=()=>mode==='pending'?pendingCols:[['name',mode==='trader'?'거래처':'제품 / 규격'],...summaryCols];
  const textKeys=new Set(['date','trader','productName','lot','stockLocation','reason','name']);
  function head(columns,interactive){
    return '<tr>'+columns.map(([key,label])=>{
      const active=interactive&&sort.key===key;
      const direction=active?(sort.dir===1?'ascending':'descending'):'none';
      const caption=interactive?'<button type="button" data-mp-sort="'+key+'">'+label+
        (active?(sort.dir===1?' ▲':' ▼'):'')+'</button>':label;
      return '<th scope="col" class="'+(textKeys.has(key)?'mp-left':'')+'"'+
        (interactive?' aria-sort="'+direction+'"':'')+'>'+caption+'</th>';
    }).join('')+'</tr>';
  }
  function pendingRow(r){
    return '<tr>'+pendingCols.map(([key])=>textKeys.has(key)?'<td class="mp-left">'+esc(r[key]||'—')+'</td>':
      '<td>'+(key==='kg'?kg(r.kg):money(r[key]))+'</td>').join('')+'</tr>';
  }
  function summaryRow(g,name){
    const ok=confirmed(g);
    const zero=g.rows?.filter(r=>r.sales===0).length;
    return '<tr><td class="mp-left">'+name+(zero?'<small class="mp-check">매출 0원 '+money(zero)+'건</small>':'')+'</td><td>'+kg(g.kg)+'</td><td>'+money(g.sales)+'</td>'+
      '<td class="'+(g.pendingCount?'mp-warn':'')+'">'+money(g.pendingCount)+'건'+
      (g.pendingCount?'<small>'+money(g.pendingSales)+'원</small>':'')+'</td>'+
      '<td>'+money(g.confirmedSales)+'</td><td>'+(ok?money(g.cost):'—')+'</td>'+
      '<td class="'+loss(g.profit)+'"><b>'+(ok?money(g.profit):'—')+'</b></td>'+
      '<td class="'+loss(g.margin)+'">'+percent(g.margin)+'</td><td class="'+loss(g.perKg)+'">'+money(g.perKg)+'</td></tr>';
  }
  function sortList(){
    const {key,dir}=sort;
    const value=g=>(key==='cost'||key==='profit')&&!confirmed(g)?null:g[key];
    list.sort((a,b)=>{
      const x=value(a),y=value(b);
      if(x==null||y==null)return Number(x==null)-Number(y==null);
      return dir*(textKeys.has(key)?String(x).localeCompare(String(y),'ko',{numeric:true}):x-y);
    });
  }
  function renderTable(){
    const columns=cols(),pending=mode==='pending';
    sortList();
    el('mp-head').innerHTML=head(columns,true);
    el('mp-body').innerHTML=list.length?list.map((row,i)=>pending?pendingRow(row):
      summaryRow(row,'<button type="button" data-mp-row="'+i+'" aria-controls="mp-detail" aria-expanded="'+
      (selected===row)+'">'+esc(row.name)+' <span aria-hidden="true">›</span></button>')).join(''):
      '<tr><td class="mp-empty" colspan="'+columns.length+'">'+(pending?'원가 미확정 출고가 없습니다.':'해당 조건의 출고 내역이 없습니다.')+'</td></tr>';
    el('mp-total').innerHTML=list.length&&!pending?summaryRow(core.summarize(snapshot.rows),'합계'):'';
    el('mp-list').scrollTop=0;
  }
  function render(){
    clearDetail();
    if(!snapshot)return;
    list=mode==='pending'?snapshot.rows.filter(r=>r.cost==null):core.group(snapshot.rows,mode);
    totals();
    renderTable();
  }
  function showDetail(row){
    if(!row||row===selected){clearDetail();}
    else{
      selected=row;
      const byTrader=mode==='trader',target=byTrader?'제품':'거래처';
      const items=core.group(row.rows,byTrader?'product':'trader').sort((a,b)=>b.sales-a.sales);
      const detail=el('mp-detail');
      const records=row.rows.slice().sort((a,b)=>b.date.localeCompare(a.date));
      detail.innerHTML='<div class="section-header"><strong>'+esc(row.name)+' · '+target+'별 손익</strong>'+
        '<button type="button" class="btn btn-secondary btn-sm" data-mp-close>닫기</button></div>'+
        '<div class="tbl-wrap"><table><thead>'+head([['name',target],...summaryCols],false)+'</thead><tbody>'+
        items.map(g=>summaryRow(g,esc(g.name))).join('')+'</tbody></table></div>'+
        '<details><summary>출고별 계산 내역 '+money(records.length)+'건</summary><div class="tbl-wrap"><table><thead>'+
        head([['date','출고일'],['name',target],['lot','이력번호'],['kg','출고중량'],['sales','매출액'],['cost','매출원가'],['profit','매출이익']],false)+
        '</thead><tbody>'+records.map(r=>'<tr><td class="mp-left">'+r.date+'</td><td class="mp-left">'+esc(byTrader?r.productName:r.trader)+
        '</td><td class="mp-left">'+esc(r.lot||'—')+'</td><td>'+kg(r.kg)+'</td><td>'+money(r.sales)+
        (r.sales===0?'<small class="mp-warn">판매단가 확인</small>':'')+'</td><td>'+(r.cost==null?esc(r.reason):money(r.cost))+
        '</td><td class="'+loss(r.sales-r.cost)+'">'+(r.cost==null?'—':money(r.sales-r.cost))+'</td></tr>').join('')+
        '</tbody></table></div></details>';
      detail.hidden=false;
      detail.scrollIntoView({block:'nearest'});
    }
    root.querySelectorAll('[data-mp-row]').forEach(b=>b.setAttribute('aria-expanded',String(list[b.dataset.mpRow]===selected)));
  }
  async function query(){
    applyPermissions();
    if(!token||request)return;
    const f=filters();
    if(!f.from||!f.to||f.from>f.to){notice('출고 시작일과 종료일을 확인해주세요.',true);return;}
    const job=request=new AbortController();
    const timer=setTimeout(()=>job.abort(),15000);
    loading(true);
    notice('서버 출고 내역 조회 중…');
    try{
      const data=await sbRpc('dbmt_erp_management_profit',{p_token:token,p_from:f.from,p_to:f.to},{signal:job.signal});
      if(job!==request)return;
      if(session()!==token){reset();return;}
      job.signal.throwIfAborted();
      if(!data?.ok||!Array.isArray(data.transactions)||!Array.isArray(data.products))throw Error('경영통계 응답 오류');
      const result=core.analyze(data.transactions,{...f,products:data.products});
      snapshot={...result,filters:f,at:new Date(data.loadedAt||Date.now()).toLocaleTimeString('ko-KR',{hourCycle:'h23'})};
      render();
      notice();
    }catch(error){
      if(job!==request)return;
      if(session()!==token){reset();return;}
      if(error.code==='42501'||[401,403].includes(error.status)){
        reset();root.hidden=false;notice('경영통계 조회 권한과 로그인 상태를 확인한 후 다시 로그인해주세요.',true);
      }else{
        notice('서버 조회 실패 · '+(snapshot?'이전 조회 결과를 표시합니다. ':'')+'다시 조회해주세요.',true);
      }
    }finally{
      clearTimeout(timer);
      if(job===request){request=null;loading(false);}
    }
  }
  function open(id,reason){
    applyPermissions();
    const next=id.slice('p-profit-'.length);
    if(!Object.hasOwn(titles,next)||!session()||!el(id)?.classList.contains('active')||
      document.body.classList.contains('erp-auth-locked'))return;
    if(!token){token=session();period('current');}
    el(id).appendChild(root);root.hidden=false;
    if(mode!==next){
      mode=next;
      el('mp-title').textContent=titles[mode];
      sort={key:mode==='pending'?'date':'sales',dir:-1};
      render();
    }
    if(!snapshot||reason==='menu'||reason==='resume')return query();
  }
  el('mp-filters').addEventListener('submit',event=>{event.preventDefault();void query();});
  el('mp-filters').addEventListener('input',()=>{if(!request)notice();});
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button)return;
    applyPermissions();
    if(!token)return;
    const d=button.dataset;
    if(d.mpPeriod||button.id==='mp-reset'){
      if(request)return;
      if(button.id==='mp-reset')el('mp-filters').reset();
      period(d.mpPeriod||'current');void query();
    }else if(d.mpSort){
      sort={key:d.mpSort,dir:sort.key===d.mpSort?-sort.dir:textKeys.has(d.mpSort)?1:-1};
      renderTable();
    }else if(d.mpRow!=null)showDetail(list[d.mpRow]);
    else if(d.mpClose!=null)showDetail(null);
    else if(d.mpPending!=null)el('nav-profit-pending').click();
  });
  global.DBMTManagementProfit=Object.freeze({open,applyPermissions,reset});
})(window);
