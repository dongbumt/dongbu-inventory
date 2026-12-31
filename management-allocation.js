/* 월별 영업이익과 비용 편집은 같은 월 전체 자료와 초안을 사용한다. */
(function(global){
  'use strict';
  const core=global.DBMTManagementAllocationCore,profit=global.DBMTManagementProfitCore;
  const el=id=>document.getElementById('ma-'+id),root=document.getElementById('management-allocation');
  const analysis='p-operating-profit',costs='p-cost-allocation';
  const labels=field=>Object.fromEntries([...el(field).options].map(o=>[o.value,o.text]));
  const kinds=labels('kind'),bases=labels('basis');
  const recommended={delivery:'kg',commission:'sales',processing:'processedKg',admin:'sales',other:'sales'};
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const won=n=>n==null?'—':Math.round(n).toLocaleString('ko-KR');
  const cash=n=>n==null?'—':won(n)+'원';
  const kg=n=>n.toLocaleString('ko-KR',{minimumFractionDigits:2,maximumFractionDigits:6});
  const pct=n=>n==null?'—':n.toFixed(1)+'%';
  const loss=n=>n<0?'ma-loss':'';
  const known=g=>g.count>g.pendingCount;
  const canView=()=>global.DBMTAuth?.isPersonal()&&DBMTAuth.can('management_profit','view');
  const canWrite=()=>canView()&&DBMTAuth.can('management_profit','update')&&DBMTAuth.can('expenses','view');
  const session=()=>canView()?DBMTAuth.getSessionToken():'';
  const writable=()=>!!(saved?.canEdit&&canWrite()&&token===session());
  const selected=new Set();
  // A missing change inherits the prior rule. An explicit null stops it next month.
  const ruleChanges=new Map();
  const sameRule=(a,b)=>a===b||!!a&&!!b&&['kind','basis','traderKey','productKey'].every(k=>a[k]===b[k]);
  const rulesChanged=()=>ruleChanges.size!==saved.changes.size||
    [...ruleChanges].some(([name,value])=>!sameRule(value,saved.changes.get(name)));
  const nextRule=name=>ruleChanges.has(name)?ruleChanges.get(name):saved.inherited.get(name);
  let categoryFilter='';
  const categoryOf=e=>e.allocationCategory||e.category?.trim()||'미분류';
  let token='',page='',saved=null,draft=[],result=null,dirty=false,request=null,editing=null;
  let groups=[],mode='trader',sortKey='sales',dir=-1,detail=null;
  let message='',warn=false,conflict=false;
  const targets={trader:new Map(),product:new Map()};

  function clearEditor(){
    if(el('editor').open)el('editor').close();
    editing=null;
    el('edit-form').reset();
    for(const key of ['edit-product','edit-trader','edit-category','edit-source','preview','recur-info'])el(key).replaceChildren();
    el('edit-title').textContent='비용 설정';
  }
  function clearCategories(){
    categoryFilter='';
    el('categories').replaceChildren();
    el('rules').open=false;
    el('rule-summary').textContent='다음 달 자동 배분 기준';
    el('rule-list').replaceChildren();
    ruleChanges.clear();
    el('category-edit').hidden=true;
    el('category-edit').textContent='';
  }
  function reset(){
    request?.abort();
    token=page=message='';saved=result=request=detail=null;draft=[];groups=[];dirty=warn=conflict=false;
    selected.clear();targets.trader.clear();targets.product.clear();
    mode='trader';sortKey='sales';dir=-1;
    clearEditor();clearCategories();
    for(const key of ['month','search','filter','trader','product'])el(key).value='';
    for(const key of ['notice','body','head','total','detail','totals','warnings','cost-summary','cost-body','count'])el(key).replaceChildren();
    root.hidden=el('content').hidden=el('editable').hidden=true;
    controls();
  }
  function applyPermissions(){
    if(token&&(session()!==token||(saved?.canEdit&&!canWrite())))reset();
  }
  function controls(){
    const busy=!!request,edit=writable();
    root.setAttribute('aria-busy',String(busy));
    root.querySelectorAll('#ma-month,#ma-refresh,[data-ma-step],#ma-revert,#ma-add,[data-ma-edit],[data-ma-classify],#ma-rules button').forEach(b=>b.disabled=busy);
    if(edit)showSelection();
    el('save').hidden=!edit;
    el('save').disabled=busy||!dirty||conflict;
    el('revert').hidden=!edit||!dirty;
    const pieces=[];
    if(saved)pieces.push(saved.month+' · '+saved.time+' 조회');
    if(dirty)pieces.push('저장 전 미리보기');
    if(dirty&&edit&&rulesChanged())pieces.push('다음 달 자동 배분 기준 변경');
    if(saved&&!edit)pieces.push('조회 전용');
    if(message)pieces.push(message);
    el('notice').textContent=pieces.join('  ·  ');
    el('notice').classList.toggle('ma-warn',warn||dirty);
  }
  function indexTargets(rows){
    for(const key of ['trader','product']){
      const map=targets[key],labels=new Map();
      map.clear();
      for(const r of rows){
        const id=core.targetKey(r,key);
        if(!labels.has(id))labels.set(id,new Set());
        labels.get(id).add(key==='trader'?r.trader:r.productName);
      }
      for(const [id,names] of labels){
        const first=names.values().next().value;
        map.set(id,first+(names.size>1?' 외 '+(names.size-1)+(key==='product'?'개 규격 포함':'개 명칭 포함'):''));
      }
    }
  }
  function adopt(data,month){
    if(!data?.ok||!data.revision||!Array.isArray(data.transactions)||!Array.isArray(data.products)||!Array.isArray(data.expenses))
      throw Error('월별 손익 응답 형식 오류');
    const [year,number]=month.split('-').map(Number);
    const facts=profit.analyze(data.transactions,{from:month+'-01',to:localDateString(new Date(year,number,0)),products:data.products});
    const expenses=data.expenses.map(r=>({...r,amount:Number(r.amount),allocationCategory:r.allocationCategory||''}));
    const allocation=core.allocate(facts.rows,expenses);
    const canEdit=data.canEdit===true&&canWrite();
    saved={...facts,expenses,month,revision:data.revision,canEdit,
      inherited:new Map(Object.entries(canEdit&&data.categoryRules||{})),
      changes:new Map(Object.entries(canEdit&&data.ruleChanges||{})),
      time:new Date(data.loadedAt||Date.now()).toLocaleTimeString('ko-KR',{hourCycle:'h23'})};
    resetRules();
    draft=expenses.slice();result=allocation;dirty=warn=conflict=false;selected.clear();
    for(const key of ['cost-body','count','detail'])el(key).replaceChildren();
    if(!saved.canEdit){
      clearCategories();
      el('editable').hidden=true;
      el('search').value=el('filter').value='';
    }
    indexTargets(facts.rows);
    el('month').value=month;
    render();
  }
  async function sync(save=false){
    applyPermissions();
    if(request||!token||editing)return;
    if(save&&(!writable()||!dirty||conflict))return;
    const month=save?saved.month:el('month').value;
    if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month<'1000-01'){
      if(saved)el('month').value=saved.month;
      message='기준월을 확인해주세요.';warn=true;controls();return;
    }
    if(!save&&dirty&&!confirm('저장하지 않은 비용 설정을 버리고 서버에서 다시 조회할까요?')){
      el('month').value=saved.month;return;
    }
    const job=request=new AbortController();
    const timer=setTimeout(()=>job.abort(),20000);
    message=save?'비용 배분 저장 중…':'월별 출고와 비용 조회 중…';warn=false;controls();
    const args={p_token:token,p_month:month+'-01'};
    if(save){
      args.p_revision=saved.revision;
      const items=draft.map(({id,source,kind,basis,traderKey,productKey,note,item,amount,allocationCategory,autoApplied})=>({
        id,source,kind,basis,traderKey,productKey,note,allocationCategory,autoApplied:!!autoApplied,
        ...(source==='manual'?{item,amount}:{})
      }));
      args.p_items=rulesChanged()?{items,ruleChanges:Object.fromEntries(ruleChanges)}:items;
    }
    try{
      const data=await sbRpc(save?'dbmt_erp_save_management_allocation':'dbmt_erp_management_allocation',args,{signal:job.signal});
      if(job!==request)return;
      if(token!==session()){reset();return;}
      job.signal.throwIfAborted();
      const changed=saved?.month!==month;
      if(changed){
        clearCategories();
        for(const key of ['search','filter','trader','product'])el(key).value='';
      }
      adopt(data,month);
      message=save?'배분을 저장했습니다.':'';
    }catch(err){
      if(job!==request)return;
      if(token!==session()){reset();return;}
      if(err.code==='42501'||[401,403].includes(err.status)){
        reset();root.hidden=false;el('notice').textContent='로그인 상태와 경영통계 권한을 다시 확인해주세요.';return;
      }
      if(saved)el('month').value=saved.month;
      if(err.code==='40001')conflict=true;
      warn=true;
      message=conflict?'지출 내역이나 배분 기준이 변경되어 저장하지 못했습니다. 초안을 확인한 뒤 다시 조회해주세요.':
        err.code==='22023'?err.message:save?'저장 결과를 확인하지 못했습니다. 초안을 유지했습니다. 다시 조회해 저장 여부를 확인하세요.':
          '조회 실패 · '+(saved?'이전 결과를 표시합니다. ':'')+'다시 조회해주세요.';
    }finally{
      clearTimeout(timer);
      if(request===job){request=null;controls();}
    }
  }
  function stat(name,value,sub,cls=''){
    return '<div class="stat '+cls+'"><div class="stat-label">'+name+'</div><div class="stat-val">'+value+'</div><small>'+sub+'</small></div>';
  }
  function warnings(){
    const t=result.totals,all=core.summarize(result.rows),notes=[];
    if(t.reviewCount)notes.push('검토 필요 '+won(t.reviewCount)+'건 ('+cash(t.review)+')');
    if(t.unallocatedCount)notes.push('배분 대상 없음 '+won(t.unallocatedCount)+'건 ('+cash(t.unallocated)+')');
    if(all.pendingCount)notes.push('원가 미확정 '+won(all.pendingCount)+'건 · 비용 '+cash(t.held)+' 보류');
    if(saved.unavailableSalesCount)notes.push('매출 확인 필요 '+won(saved.unavailableSalesCount)+'건');
    if(!result.expenses.some(e=>e.allocated))notes.push('반영한 운영비가 없어 추정 영업이익은 현재 매출이익과 같습니다.');
    el('warnings').textContent=notes.length?'월 전체 미반영 내역  ·  '+notes.join('  /  '):'';
    el('warnings').hidden=!notes.length;
  }
  const columns=[['kg','출고중량'],['sales','전체 매출액'],['confirmedSales','원가 확정 매출'],['cost','매출원가'],
    ['profit','매출이익'],['direct','직접비'],['common','공통비'],['operating','추정 영업이익'],
    ['operatingMargin','영업이익률'],['operatingPerKg','KG당 영업이익']];
  const value=(g,key)=>!known(g)&&!['name','kg','sales','confirmedSales'].includes(key)?null:g[key];
  function headings(by,interactive){
    return '<tr>'+[['name',by==='trader'?'거래처':'제품 / 규격'],...columns].map(([key,label])=>{
      if(!interactive)return '<th>'+label+'</th>';
      const on=sortKey===key;
      return '<th aria-sort="'+(on?(dir>0?'ascending':'descending'):'none')+'"><button type="button" data-ma-sort="'+key+'">'+
        label+(on?(dir>0?' ▲':' ▼'):'')+'</button></th>';
    }).join('')+'</tr>';
  }
  function row(g,label){
    return '<tr><td>'+label+(g.pendingCount?'<small class="ma-warn">원가 미확정 '+won(g.pendingCount)+'건</small>':'')+'</td>'+
      columns.map(([key])=>{
        const n=value(g,key);
        const text=key==='kg'?kg(n):key==='operatingMargin'?pct(n):won(n);
        return '<td class="'+loss(n)+'">'+(key==='operating'?'<b>'+text+'</b>':text)+'</td>';
      }).join('')+'</tr>';
  }
  function breakdown(t){
    return '<div class="ma-kinds">'+Object.keys(recommended).map(k=>
      '<span>'+kinds[k]+' <strong>'+cash(t.kinds[k])+'</strong></span>').join('')+
      (t.held?'<span>보류 <strong>'+cash(t.held)+'</strong></span>':'')+'</div>';
  }
  function showDetail(g){
    detail=detail===g?null:g;
    const box=el('detail'),by=mode==='trader'?'product':'trader';
    box.hidden=!detail;box.replaceChildren();
    root.querySelectorAll('[data-ma-group]').forEach(b=>b.setAttribute('aria-expanded',String(groups[b.dataset.maGroup]===detail)));
    if(!detail)return;
    const lines=core.group(g.rows,by).sort((a,b)=>b.sales-a.sales);
    box.innerHTML='<div class="section-header"><b>'+esc(g.name)+' · '+(by==='product'?'제품':'거래처')+'별 내역</b>'+
      '<button type="button" class="btn btn-secondary btn-sm" data-ma-close>닫기</button></div>'+breakdown(g)+
      '<div class="tbl-wrap"><table><thead>'+headings(by,false)+'</thead><tbody>'+
      lines.map(r=>row(r,esc(r.name))).join('')+'</tbody></table></div>';
    box.scrollIntoView({block:'nearest'});
  }
  function drawAnalysis(){
    const filtered=profit.filterRows(result.rows,{trader:el('trader').value,product:el('product').value});
    const t=core.summarize(filtered),ok=known(t);
    el('totals').innerHTML=stat('전체 매출액',cash(t.sales),kg(t.kg)+' KG · '+won(t.count)+'건')+
      stat('매출이익',ok?cash(t.profit):'—','원가 확정 매출 '+cash(t.confirmedSales),loss(t.profit))+
      stat('반영 비용',ok?cash(t.direct+t.common):'—','직접비 + 공통비')+
      stat('추정 영업이익',ok?cash(t.operating):'—','영업이익률 '+pct(t.operatingMargin),loss(t.operating))+
      stat('KG당 영업이익',cash(t.operatingPerKg),'원가 확정 '+kg(t.confirmedKg)+' KG',loss(t.operating));
    root.querySelectorAll('[data-ma-mode]').forEach(b=>b.setAttribute('aria-pressed',String(mode===b.dataset.maMode)));
    groups=core.group(filtered,mode).sort((a,b)=>{
      const x=value(a,sortKey),y=value(b,sortKey);
      if(x==null||y==null)return Number(x==null)-Number(y==null);
      return dir*(sortKey==='name'?x.localeCompare(y,'ko',{numeric:true}):x-y);
    });
    el('head').innerHTML=headings(mode,true);
    el('body').innerHTML=groups.length?groups.map((g,i)=>row(g,'<button type="button" data-ma-group="'+i+
      '" aria-controls="ma-detail" aria-expanded="false">'+esc(g.name)+' ›</button>')).join(''):
      '<tr><td colspan="11" class="ma-empty">해당 출고 내역이 없습니다.</td></tr>';
    el('total').innerHTML=groups.length?row(t,'합계'):'';
    el('list').scrollTop=0;showDetail(null);
  }
  function render(){
    const isCosts=page===costs;
    el('content').hidden=!saved;
    el('title').textContent=isCosts?'비용 배분':'영업이익 분석';
    el('switch').textContent=isCosts?'영업이익 분석':'비용 배분';
    el('analysis').hidden=isCosts;
    el('costs').hidden=!isCosts;
    if(!saved)return;
    warnings();
    if(isCosts)drawCosts();else drawAnalysis();
  }
  function open(id,reason){
    applyPermissions();
    if(!session()||![analysis,costs].includes(id)||!document.getElementById(id)?.classList.contains('active')||
       document.body.classList.contains('erp-auth-locked'))return;
    if(!token){token=session();el('month').value=localMonthString();}
    page=id;
    const host=document.getElementById(id);
    if(root.parentElement!==host)host.appendChild(root);
    root.hidden=false;
    render();controls();
    if(!dirty&&(!saved||reason==='menu'||reason==='resume'))return sync();
  }
  function scopeLabel(line){
    const dest=[];
    for(const key of ['trader','product']){
      const id=line[key+'Key'];
      if(id)dest.push(targets[key].get(id)||'이번 달 출고 없음');
    }
    return dest.join(' / ')||'전체';
  }
  function status(line){
    if(line.kind==='review'||line.kind==='exclude')return line.kind;
    return line.unallocated?'unallocated':'assigned';
  }
  function resetRules(){
    ruleChanges.clear();
    for(const [name,value] of saved.changes)ruleChanges.set(name,value);
  }
  function nextMonthLabel(){
    const [year,month]=saved.month.split('-').map(Number);
    return (month===12?(year+1)+'년 ':'')+(month%12+1)+'월';
  }
  function categoryNames(){
    return [...new Set([...EXP_CAT_LIST,...draft.map(categoryOf),...saved.inherited.keys(),...ruleChanges.keys()])]
      .filter(name=>name!=='미분류');
  }
  function ruleLabel(value){
    if(!value)return '자동 적용 안 함';
    return value.kind==='exclude'?kinds.exclude:[kinds[value.kind],bases[value.basis],scopeLabel(value)].join(' · ');
  }
  function drawRules(){
    const names=categoryNames().filter(name=>saved.inherited.has(name)||ruleChanges.has(name));
    const count=names.filter(name=>nextRule(name)).length;
    el('rule-summary').textContent='다음 달 자동 배분 기준 · '+nextMonthLabel()+' 적용 '+count+'개'+
      (rulesChanged()?' · 저장 전':'');
    el('rule-list').innerHTML=names.map(name=>{
      const active=nextRule(name),prior=saved.inherited.get(name),changed=ruleChanges.has(name);
      const category=esc(name);
      const state=!active?'중지':!changed?'유지':prior?'변경':'신규';
      const action=(attr,label)=>'<button type="button" class="btn btn-secondary btn-sm" data-ma-'+attr+'="'+category+'">'+label+'</button>';
      return '<div class="ma-rule"><strong>'+category+'</strong><span>'+esc(ruleLabel(active||prior))+'</span>'+
        '<span>'+nextMonthLabel()+' '+state+'</span><div class="ma-row">'+
        (active?action('rule','변경')+(prior?action('stop','중지'):''):'')+
        (changed?action('undo',!active?'중지 취소':prior?'이전 기준 복원':'기준 취소'):'')+'</div></div>';
    }).join('');
  }
  // Category totals always describe the whole month. The table also applies status and search.
  function drawCategories(){
    const totals=new Map([['',{count:0,amount:0}]]);
    for(const e of draft){
      for(const name of ['',categoryOf(e)]){
        if(!totals.has(name))totals.set(name,{count:0,amount:0});
        const t=totals.get(name);
        t.count++;t.amount+=e.amount;
      }
    }
    if(!totals.has(categoryFilter))categoryFilter='';
    const names=['',...categoryNames(),'미분류'].filter(name=>totals.has(name));
    el('categories').innerHTML=names.map(name=>{
      const {count,amount}=totals.get(name);
      return '<button type="button" data-ma-category="'+esc(name)+'" aria-pressed="'+(categoryFilter===name)+'">'+
        '<span>'+esc(name||'전체')+'</span><small>'+won(count)+'건</small><strong>'+cash(amount)+'</strong></button>';
    }).join('');
  }
  function showSelection(){
    const all=el('all'),n=selected.size;
    const count=el('cost-body').querySelectorAll('[data-ma-check]').length;
    all.disabled=!count;
    all.checked=!!n&&n===count;all.indeterminate=n>0&&n<count;
    el('batch').disabled=!n||!!request;
    el('batch').hidden=!!categoryFilter&&!n;
    el('batch').textContent=n?'선택 '+n+'건 설정':'선택 항목 설정';
    el('category-edit').hidden=!categoryFilter||!!n;
    el('category-edit').disabled=!count||!!request;
    el('category-edit').textContent='조회 '+won(count)+'건 일괄 설정';
  }
  function drawExpenses(){
    const filter=el('filter').value,q=el('search').value.trim().toLowerCase();
    const states={assigned:'배분 완료',unallocated:'배분 불가',review:'검토 필요',exclude:'계산 제외'};
    const entries=result.expenses.map((e,i)=>({e,i})).filter(({e})=>{
      if(categoryFilter&&categoryOf(e)!==categoryFilter)return false;
      if(filter&&(filter==='manual'?e.source!=='manual':filter==='auto'?!e.autoApplied:status(e)!==filter))return false;
      return !q||[e.store,categoryOf(e),e.item,e.note,kinds[e.kind],scopeLabel(e)].some(v=>v?.toLowerCase().includes(q));
    });
    el('count').textContent=won(entries.length)+'건 · '+cash(entries.reduce((s,{e})=>s+e.amount,0));
    el('cost-body').innerHTML=entries.map(({e,i})=>{
      const state=status(e),target=state==='review'||state==='exclude'?'—':esc(scopeLabel(e))+'<small>'+bases[e.basis]+'</small>';
      const source=e.source==='manual'?'월 비용':esc(e.date);
      const title=[e.store,e.item].filter(Boolean).join(' · ')||e.category||'지출';
      const changed=e.source==='expense'&&e.allocationCategory&&e.allocationCategory!==e.category;
      return '<tr><td><input type="checkbox" data-ma-check="'+i+'" aria-label="'+esc(title)+' 선택" '+(selected.has(i)?'checked':'')+'></td>'+
        '<td>'+source+'</td><td><button type="button" data-ma-classify="'+i+'" title="지출 카테고리 설정">'+esc(categoryOf(e))+'</button>'+
        (changed?'<small>원본 · '+esc(e.category||'미분류')+'</small>':'')+'</td>'+
        '<td>'+esc(title)+(e.note?'<small>'+esc(e.note)+'</small>':'')+'</td>'+
        '<td>'+won(e.amount)+'</td><td>'+kinds[e.kind]+(e.autoApplied?'<small>자동 적용</small>':'')+'</td><td>'+target+'</td>'+
        '<td class="'+(['review','unallocated'].includes(state)?'ma-warn':'')+'">'+states[state]+
        (e.held?'<small>보류 '+cash(e.held)+'</small>':'')+(e.stale?'<small>원본 재확인</small>':'')+
        '</td><td><button type="button" class="btn btn-secondary btn-sm" data-ma-edit="'+i+'">설정</button></td></tr>';
    }).join('')||'<tr><td colspan="9" class="ma-empty">해당 비용이 없습니다.</td></tr>';
    showSelection();
  }
  function drawCosts(){
    const t=result.totals;
    el('totals').innerHTML=stat('이달 반영 비용',cash(t.direct+t.common),'직접비 '+cash(t.direct)+' · 공통비 '+cash(t.common))+
      stat('검토 필요',cash(t.review),won(t.reviewCount)+'건')+stat('배분 불가',cash(t.unallocated),won(t.unallocatedCount)+'건')+
      stat('원가 미확정분',cash(t.held),'원가 확정까지 보류')+stat('계산 제외',cash(t.excluded),'원가 포함 등');
    el('cost-summary').innerHTML=breakdown(core.summarize(result.rows))+
      (writable()?'<div class="ma-guide">카테고리를 선택한 뒤 일괄 설정하면 다음 달부터 같은 기준을 자동 적용할 수 있습니다. 개별 지출은 따로 수정할 수 있습니다.</div>':
        '<div class="ma-guide">비용을 설정하려면 경영통계 수정 권한과 지출관리 조회 권한이 모두 필요합니다.</div>');
    el('editable').hidden=!writable();
    if(writable()){drawCategories();drawRules();drawExpenses();}
    else el('cost-body').replaceChildren();
  }
  function options(key,value){
    const select=el('edit-'+key);
    const names=[...targets[key]].sort((a,b)=>a[1].localeCompare(b[1],'ko',{numeric:true}));
    const counts=new Map();
    for(const [,name] of names)counts.set(name,(counts.get(name)||0)+1);
    select.replaceChildren(new Option(key==='trader'?'전체 거래처':'전체 제품',''));
    for(const [id,name] of names){
      const suffix=counts.get(name)>1?(id.startsWith('name:')?' (이름 기준)':' (등록 '+id.slice(-5)+')'):'';
      select.add(new Option(name+suffix,id));
    }
    if(value&&!targets[key].has(value))select.add(new Option('기존 대상 · 이번 달 출고 없음',value));
    select.value=value||'';
  }
  function toggleCategoryInput(){
    const custom=el('edit-category').value==='__new';
    el('new-category-label').hidden=el('new-category').disabled=!custom;
    el('new-category').required=custom;
    el('new-category').setCustomValidity('');
  }
  function categoryOptions(first,many){
    const menu=el('edit-category');
    const original=many?'원본 기준으로 되돌리기':first?.source==='expense'?'지출관리 기준 · '+(first.category||'미분류'):'미분류';
    menu.replaceChildren(new Option(original,''));
    if(many)menu.add(new Option('각 항목의 카테고리 유지','__keep'),0);
    for(const name of categoryNames())menu.add(new Option(name,name));
    menu.add(new Option('+ 직접 입력','__new'));
    menu.value=many?'__keep':first?.allocationCategory||'';
    toggleCategoryInput();
  }
  function assignedCategory(){
    const choice=el('edit-category').value;
    if(choice==='__new')return normalizeExpenseCategory(el('new-category').value.trim());
    if(choice&&choice!=='__keep')return choice;
    const names=new Set(editing.indices.map(i=>choice==='__keep'?categoryOf(draft[i]):draft[i].category?.trim()));
    return names.size===1?[...names][0]:'';
  }
  function updateRecurrence(){
    const name=assignedCategory(),kind=el('kind').value;
    const show=!editing.ruleOnly&&name&&name!=='미분류'&&kind!=='review'&&kind!=='keep';
    el('recur-wrap').hidden=el('recur').disabled=!show;
    const applies=show&&el('recur').checked;
    const existing=show&&nextRule(name);
    el('recur-info').textContent=!show?'':applies?
      nextMonthLabel()+'부터 ‘'+name+'’ 전체에 적용합니다. '+(existing?'기존 자동 배분 기준을 변경합니다.':'금액과 메모는 복사하지 않습니다.'):
      existing?'다음 달 ‘'+name+'’ 기준 유지 · '+ruleLabel(existing):'이번 달 지출에만 적용합니다.';
  }
  function loadRule(value){
    el('kind').value=value.kind;
    el('basis').value=value.basis;
    options('trader',value.traderKey);
    options('product',value.productKey);
  }
  function edit(indices,entryPoint='',ruleName=null){
    if(!writable()||request||editing)return;
    const ruleOnly=ruleName!==null;
    const first=draft[indices[0]],manual=!ruleOnly&&(!first||first.source==='manual'&&indices.length===1);
    const many=indices.length>1;
    editing={indices,manual,many,ruleOnly,ruleTouched:false};
    el('edit-title').textContent=ruleOnly?'다음 달 자동 배분 기준':!first?'월 비용 추가':many?'선택 '+indices.length+'건 함께 설정':'비용 설정';
    el('manual').hidden=!manual;
    el('delete').hidden=!manual||!first;
    el('item').disabled=el('amount').disabled=!manual;
    el('item').value=manual&&first?first.item:'';
    el('amount').value=manual&&first?first.amount:'';
    el('edit-source').textContent=ruleOnly?nextMonthLabel()+'부터 새 지출에 적용합니다. 이번 달 배분 내역은 유지됩니다.':
      manual?'지출관리에 없는 월 비용만 입력하세요. 환불 금액은 음수로 입력합니다.':
      many?(categoryFilter||'선택한 지출')+' · '+indices.length+'건 · 합계 '+cash(indices.reduce((s,i)=>s+draft[i].amount,0)):
      [first.date,first.category,first.store,first.item,cash(first.amount)].filter(Boolean).join(' · ');
    categoryOptions(first,many);
    const menu=el('edit-category');
    menu.disabled=!!ruleName;
    if(ruleOnly){
      menu.options[0].text='카테고리 선택';
      menu.value=ruleName;
    }
    menu.required=ruleOnly;
    el('note-label').hidden=many||ruleOnly;
    el('note').value=first?.note||'';
    const keep=el('kind').querySelector('[value="keep"]');
    keep.hidden=keep.disabled=!many;
    const review=el('kind').querySelector('[value="review"]');
    review.hidden=review.disabled=ruleOnly;
    const base=ruleOnly?nextRule(ruleName):!many&&first;
    loadRule(base||{kind:many?'keep':ruleOnly?'other':'review',basis:'sales'});
    const name=assignedCategory();
    el('recur').checked=!!(name&&!ruleOnly&&name!=='미분류'&&entryPoint==='batch'&&(categoryFilter||many)&&
      !el('filter').value&&!el('search').value.trim()&&draft.filter(e=>categoryOf(e)===name).length===indices.length);
    preview();
    el('editor').showModal();
    el(entryPoint==='category'||ruleName===''?'edit-category':manual?'item':'kind').focus();
  }
  function rule(){
    const kind=el('kind').value;
    if(!recommended[kind])return {kind,basis:'sales',traderKey:'',productKey:''};
    return {kind,basis:el('basis').value,traderKey:el('edit-trader').value,productKey:el('edit-product').value};
  }
  function preview(){
    if(!editing)return;
    updateRecurrence();
    const line=rule(),active=!!recommended[line.kind];
    el('basis').disabled=!active;
    el('targets').hidden=!active;
    const box=el('preview');
    box.classList.remove('ma-warn');
    if(editing.ruleOnly){
      box.textContent=ruleLabel(line)+(line.traderKey||line.productKey?' · 해당 출고가 없는 달에는 배분되지 않습니다.':'');
      return;
    }
    if(line.kind==='keep'){
      box.textContent='카테고리만 바꾸면 기존 비용 종류와 배분 기준·대상은 그대로 유지됩니다.';
      return;
    }
    if(!active){
      box.textContent=line.kind==='exclude'?'이미 원가에 포함된 매입비나 영업비용이 아닌 금액은 다시 빼지 않습니다.':
        '검토가 끝날 때까지 비용에 넣지 않습니다. 종류를 고르면 추천 기준이 자동으로 선택됩니다.';
      return;
    }
    const amounts=editing.manual?[el('amount').valueAsNumber]:editing.indices.map(i=>draft[i].amount);
    const ready=amounts.every(Number.isSafeInteger)&&amounts.some(n=>n!==0);
    const test=core.allocate(saved.rows,(ready?amounts:[1]).map(amount=>({...line,amount})));
    if(test.totals.unallocatedCount){
      box.classList.add('ma-warn');
      box.textContent='선택한 조건에 맞는 출고가 없어 비용이 배분되지 않습니다. 대상이나 기준을 확인하세요.';
      return;
    }
    const how={kg:'출고중량',processedKg:'가공제품 출고중량',sales:'매출액'};
    const who=line.traderKey||line.productKey?scopeLabel(line)+'에만':'이달 전체 출고에';
    box.textContent=who+' '+how[line.basis]+' 비율로 나눕니다.'+
      (line.basis==='processedKg'?' 원료육 직매와 가공 여부가 불분명한 출고는 제외합니다.':'');
    if(!ready)return;
    const parts=core.group(test.rows,'trader').map(g=>({name:g.name,share:g.direct+g.common+g.held,held:g.held}))
      .filter(g=>g.share||g.held).sort((a,b)=>Math.abs(b.share)-Math.abs(a.share));
    if(!parts.length)return;
    const list=document.createElement(parts.length>3?'details':'div');
    if(parts.length>3){
      const summary=document.createElement('summary');
      summary.textContent='거래처 '+won(parts.length)+'곳에 나뉘는 금액 보기';
      list.append(summary);
    }
    for(const g of parts){
      const row=document.createElement('div');
      row.textContent=g.name+' · '+cash(g.share)+(g.held?' (이 중 '+cash(g.held)+' 원가 확정까지 보류)':'');
      list.append(row);
    }
    box.append(list);
  }
  function changeDraft(items){
    draft=items;
    result=core.allocate(saved.rows,draft);
    dirty=rulesChanged()||JSON.stringify(draft)!==JSON.stringify(saved.expenses);
    if(!conflict){message='';warn=false;}
    clearEditor();selected.clear();render();controls();
  }
  function categoryChanged(){
    if(!editing)return;
    const name=assignedCategory();
    if(editing.ruleOnly){
      loadRule(nextRule(name)||{kind:'other',basis:'sales'});
    }else if(!editing.many&&!editing.ruleTouched){
      // When a new or unassigned expense is categorized, preview this month's default.
      const entry=draft[editing.indices[0]];
      if(!entry||entry.autoApplied||entry.kind==='review'){
        const original=entry&&name===categoryOf(entry);
        const value=original?entry:saved.inherited.get(name);
        loadRule(value||{kind:'review',basis:'sales'});
        editing.autoApplied=original?entry.autoApplied:!!value;
      }
    }
    preview();
  }
  function apply(event){
    event.preventDefault();
    if(!editing||!writable()||request)return;
    const {indices,manual,many}=editing;
    const settings=el('kind').value==='keep'?{}:rule(),next=draft.slice();
    const choice=el('edit-category').value;
    if(choice==='__new'){
      const field=el('new-category'),name=field.value.trim();
      if(!name||['__keep','__new','전체','미분류'].includes(name)||/[\x00-\x1f\x7f]/.test(name)){
        field.setCustomValidity('전체, 미분류 등 기본 표시와 겹치지 않는 카테고리명을 입력하세요.');
        field.reportValidity();return;
      }
      settings.allocationCategory=normalizeExpenseCategory(name);
    }else if(choice!=='__keep')settings.allocationCategory=choice;
    if(editing.ruleOnly){
      const name=assignedCategory();
      if(!name||name==='미분류')return;
      ruleChanges.set(name,rule());
      changeDraft(next);return;
    }
    if(many&&!Object.keys(settings).length){clearEditor();return;}
    if(!many)settings.note=el('note').value.trim();
    if(manual){
      const item=el('item').value.trim(),amount=el('amount').valueAsNumber;
      if(!item||!Number.isSafeInteger(amount)||!amount){
        el('preview').textContent='비용명과 0원이 아닌 정수 금액을 입력해주세요.';
        el('preview').classList.add('ma-warn');
        el(item?'amount':'item').focus();return;
      }
      Object.assign(settings,{item,amount});
    }
    if(!el('recur').disabled&&el('recur').checked)ruleChanges.set(assignedCategory(),rule());
    if(indices.length){
      for(const i of indices){
        next[i]={...draft[i],...settings};
        if(draft[i].autoApplied&&(!sameRule(draft[i],next[i])||categoryOf(next[i])!==categoryOf(draft[i])))
          next[i].autoApplied=false;
        if(!many&&editing.autoApplied&&!editing.ruleTouched)next[i].autoApplied=true;
        if(settings.kind&&next[i].stale)next[i].stale=false;
      }
    }else{
      if(editing.autoApplied&&!editing.ruleTouched)settings.autoApplied=true;
      next.push({source:'manual',id:crypto.randomUUID(),date:saved.month+'-01',...settings});
      categoryFilter=el('filter').value=el('search').value='';
    }
    changeDraft(next);
  }
  function monthChange(step){
    if(request||editing)return;
    if(step){
      const [year,m]=el('month').value.split('-').map(Number);
      el('month').value=localMonthString(new Date(year,m-1+step,1));
    }
    void sync();
  }
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button)return;
    applyPermissions();
    if(!token)return;
    const d=button.dataset;
    if(d.maMode){mode=d.maMode;drawAnalysis();}
    else if(d.maStep)monthChange(+d.maStep);
    else if(d.maSort){
      dir=sortKey===d.maSort?-dir:d.maSort==='name'?1:-1;
      sortKey=d.maSort;drawAnalysis();
    }else if(d.maGroup!=null)showDetail(groups[d.maGroup]);
    else if(d.maClose!=null)showDetail(null);
    else if(d.maCategory!=null&&writable()){
      categoryFilter=d.maCategory;
      for(const b of el('categories').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===button));
      selected.clear();drawExpenses();
      el('cost-body').closest('.tbl-wrap').scrollTop=0;
    }
    else if(d.maRule!=null)edit([],'',d.maRule);
    else if((d.maStop!=null||d.maUndo!=null)&&writable()&&!request){
      if(d.maStop!=null)ruleChanges.set(d.maStop,null);
      else ruleChanges.delete(d.maUndo);
      changeDraft(draft);
    }
    else if(d.maClassify!=null)edit([Number(d.maClassify)],'category');
    else if(d.maEdit!=null)edit([Number(d.maEdit)]);
    else switch(button.id){
      case 'ma-refresh': void sync();break;
      case 'ma-switch': document.getElementById(page===analysis?'nav-cost-allocation':'nav-operating-profit').click();break;
      case 'ma-clear': el('product').value=el('trader').value='';drawAnalysis();break;
      case 'ma-save': void sync(true);break;
      case 'ma-revert':
        if(writable()&&!request&&confirm('저장 전 변경사항을 취소할까요?')){
          resetRules();
          changeDraft(saved.expenses.slice());
          if(conflict)void sync();
        }break;
      case 'ma-add': edit([]);break;
      case 'ma-add-rule': edit([],'','');break;
      case 'ma-batch': if(selected.size)edit([...selected],'batch');break;
      case 'ma-category-edit': {
        const visible=Array.from(el('cost-body').querySelectorAll('[data-ma-check]'),b=>+b.dataset.maCheck);
        if(categoryFilter&&visible.length)edit(visible,'batch');
        break;
      }
      case 'ma-cancel': clearEditor();break;
      case 'ma-delete':
        if(writable()&&editing?.manual&&editing.indices.length&&confirm('추가한 월 비용을 삭제할까요? 배분 저장 후 서버에 반영됩니다.')){
          changeDraft(draft.filter((_,i)=>i!==editing.indices[0]));
        }break;
    }
  });
  el('month').addEventListener('change',()=>monthChange(0));
  for(const key of ['trader','product'])el(key).addEventListener('input',()=>{if(saved)drawAnalysis();});
  for(const key of ['search','filter'])el(key).addEventListener('input',()=>{
    if(writable()){selected.clear();drawExpenses();}
  });
  el('all').addEventListener('change',()=>{
    selected.clear();
    root.querySelectorAll('[data-ma-check]').forEach(b=>{
      b.checked=el('all').checked;
      if(b.checked)selected.add(+b.dataset.maCheck);
    });
    showSelection();
  });
  el('cost-body').addEventListener('change',event=>{
    const box=event.target;
    if(box.dataset.maCheck==null)return;
    if(box.checked)selected.add(+box.dataset.maCheck);else selected.delete(+box.dataset.maCheck);
    showSelection();
  });
  el('edit-category').addEventListener('change',()=>{
    toggleCategoryInput();
    categoryChanged();
    if(!el('new-category').disabled)el('new-category').focus();
  });
  el('new-category').addEventListener('input',()=>{
    el('new-category').setCustomValidity('');
    categoryChanged();
  });
  el('recur').addEventListener('change',updateRecurrence);
  el('kind').addEventListener('change',()=>{
    editing.ruleTouched=true;
    el('basis').value=recommended[el('kind').value]||'sales';preview();
  });
  for(const key of ['basis','edit-trader','edit-product'])el(key).addEventListener('change',()=>{
    editing.ruleTouched=true;preview();
  });
  el('amount').addEventListener('input',preview);
  el('edit-form').addEventListener('submit',apply);
  el('editor').addEventListener('cancel',event=>{event.preventDefault();clearEditor();});
  global.addEventListener('beforeunload',event=>{
    if(dirty&&writable()){event.preventDefault();event.returnValue='';}
  });
  global.DBMTManagementAllocation=Object.freeze({open,reset,applyPermissions});
})(window);
