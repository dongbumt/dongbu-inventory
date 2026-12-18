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
  let token='',page='',saved=null,draft=[],result=null,dirty=false,request=null,editing=null;
  let groups=[],mode='trader',sortKey='sales',dir=-1,detail=null;
  let message='',warn=false,conflict=false;
  const targets={trader:new Map(),product:new Map()};

  function clearEditor(){
    if(el('editor').open)el('editor').close();
    editing=null;
    el('edit-form').reset();
    for(const key of ['edit-product','edit-trader','edit-source','preview'])el(key).replaceChildren();
  }
  function reset(){
    request?.abort();
    token=page=message='';saved=result=request=detail=null;draft=[];groups=[];dirty=warn=conflict=false;
    selected.clear();targets.trader.clear();targets.product.clear();
    mode='trader';sortKey='sales';dir=-1;
    clearEditor();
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
    root.querySelectorAll('#ma-month,#ma-refresh,[data-ma-step],#ma-revert,#ma-add,[data-ma-edit]').forEach(b=>b.disabled=busy);
    el('save').hidden=!edit;
    el('save').disabled=busy||!dirty||conflict;
    el('revert').hidden=!edit||!dirty;
    const pieces=[];
    if(saved)pieces.push(saved.month+' · '+saved.time+' 조회');
    if(dirty)pieces.push('저장 전 미리보기');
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
    const expenses=data.expenses.map(r=>({...r,amount:Number(r.amount)}));
    const allocation=core.allocate(facts.rows,expenses);
    saved={...facts,expenses,month,revision:data.revision,canEdit:data.canEdit===true&&canWrite(),
      time:new Date(data.loadedAt||Date.now()).toLocaleTimeString('ko-KR',{hourCycle:'h23'})};
    draft=expenses.slice();result=allocation;dirty=warn=conflict=false;selected.clear();
    for(const key of ['cost-body','count','detail'])el(key).replaceChildren();
    if(!saved.canEdit){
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
      args.p_items=draft.map(({id,source,kind,basis,traderKey,productKey,note,item,amount})=>({
        id,source,kind,basis,traderKey,productKey,note,...(source==='manual'?{item,amount}:{})
      }));
    }
    try{
      const data=await sbRpc(save?'dbmt_erp_save_management_allocation':'dbmt_erp_management_allocation',args,{signal:job.signal});
      if(job!==request)return;
      if(token!==session()){reset();return;}
      job.signal.throwIfAborted();
      const changed=saved?.month!==month;
      if(changed)for(const key of ['search','filter','trader','product'])el(key).value='';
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
      message=conflict?'지출 또는 배분 내역이 변경되어 저장하지 못했습니다. 초안을 확인한 뒤 다시 조회해주세요.':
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
  function showSelection(){
    const all=el('all'),n=selected.size;
    const count=el('cost-body').querySelectorAll('[data-ma-check]').length;
    all.disabled=!count;
    all.checked=!!n&&n===count;all.indeterminate=n>0&&n<count;
    el('batch').disabled=!n||!!request;
    el('batch').textContent=n?'선택 '+n+'건 설정':'선택 항목 설정';
  }
  function drawExpenses(){
    const filter=el('filter').value,q=el('search').value.trim().toLowerCase();
    const states={assigned:'배분 완료',unallocated:'배분 불가',review:'검토 필요',exclude:'계산 제외'};
    const entries=result.expenses.map((e,i)=>({e,i})).filter(({e})=>{
      if(filter&&(filter==='manual'?e.source!=='manual':status(e)!==filter))return false;
      return !q||[e.store,e.category,e.item,e.note,kinds[e.kind],scopeLabel(e)].some(v=>v?.toLowerCase().includes(q));
    });
    el('count').textContent=won(entries.length)+'건 · '+cash(entries.reduce((s,{e})=>s+e.amount,0));
    el('cost-body').innerHTML=entries.map(({e,i})=>{
      const state=status(e),target=state==='review'||state==='exclude'?'—':esc(scopeLabel(e))+'<small>'+bases[e.basis]+'</small>';
      const source=e.source==='manual'?'월 비용':esc(e.date);
      const title=[e.store,e.item].filter(Boolean).join(' · ')||e.category||'지출';
      const info=[e.category,e.note].filter(Boolean).join(' · ');
      return '<tr><td><input type="checkbox" data-ma-check="'+i+'" aria-label="'+esc(title)+' 선택" '+(selected.has(i)?'checked':'')+'></td>'+
        '<td>'+source+'</td><td>'+esc(title)+(info?'<small>'+esc(info)+'</small>':'')+'</td>'+
        '<td>'+won(e.amount)+'</td><td>'+kinds[e.kind]+'</td><td>'+target+'</td>'+
        '<td class="'+(['review','unallocated'].includes(state)?'ma-warn':'')+'">'+states[state]+
        (e.held?'<small>보류 '+cash(e.held)+'</small>':'')+(e.stale?'<small>원본 재확인</small>':'')+
        '</td><td><button type="button" class="btn btn-secondary btn-sm" data-ma-edit="'+i+'">설정</button></td></tr>';
    }).join('')||'<tr><td colspan="8" class="ma-empty">해당 비용이 없습니다.</td></tr>';
    showSelection();
  }
  function drawCosts(){
    const t=result.totals;
    el('totals').innerHTML=stat('이달 반영 비용',cash(t.direct+t.common),'직접비 '+cash(t.direct)+' · 공통비 '+cash(t.common))+
      stat('검토 필요',cash(t.review),won(t.reviewCount)+'건')+stat('배분 불가',cash(t.unallocated),won(t.unallocatedCount)+'건')+
      stat('원가 미확정분',cash(t.held),'원가 확정까지 보류')+stat('계산 제외',cash(t.excluded),'원가 포함 등');
    el('cost-summary').innerHTML=breakdown(core.summarize(result.rows))+
      (writable()?'<div class="ma-guide">지출관리에서 불러온 내역은 검토 후 반영됩니다. 급여·임차료 등 따로 관리하는 비용은 월 비용으로 추가하세요.</div>':
        '<div class="ma-guide">비용을 설정하려면 경영통계 수정 권한과 지출관리 조회 권한이 모두 필요합니다.</div>');
    el('editable').hidden=!writable();
    if(writable())drawExpenses();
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
  function edit(indices){
    if(!writable()||request||editing)return;
    const first=draft[indices[0]],manual=!first||first.source==='manual'&&indices.length===1;
    const many=indices.length>1;
    editing={indices,manual,many};
    el('edit-title').textContent=!first?'월 비용 추가':many?'선택 '+indices.length+'건 함께 설정':'비용 설정';
    el('manual').hidden=!manual;
    el('delete').hidden=!manual||!first;
    el('item').disabled=el('amount').disabled=!manual;
    el('item').value=manual&&first?first.item:'';
    el('amount').value=manual&&first?first.amount:'';
    el('edit-source').textContent=manual?'지출관리에 없는 월 비용만 입력하세요. 환불 금액은 음수로 입력합니다.':
      many?'선택한 비용의 종류와 배분 대상을 함께 바꿉니다. 합계 '+cash(indices.reduce((s,i)=>s+draft[i].amount,0)):
      [first.date,first.category,first.store,first.item,cash(first.amount)].filter(Boolean).join(' · ');
    el('note-label').hidden=many;
    el('note').value=first?.note||'';
    el('kind').value=many?'review':first?.kind||'review';
    el('basis').value=many?'sales':first?.basis||'sales';
    options('trader',many?'':first?.traderKey);
    options('product',many?'':first?.productKey);
    preview();
    el('editor').showModal();
    el(manual?'item':'kind').focus();
  }
  function rule(){
    const kind=el('kind').value;
    if(!recommended[kind])return {kind,basis:'sales',traderKey:'',productKey:''};
    return {kind,basis:el('basis').value,traderKey:el('edit-trader').value,productKey:el('edit-product').value};
  }
  function preview(){
    if(!editing)return;
    const line=rule(),active=!!recommended[line.kind];
    el('basis').disabled=!active;
    el('targets').hidden=!active;
    const box=el('preview');
    box.classList.remove('ma-warn');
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
    dirty=JSON.stringify(draft)!==JSON.stringify(saved.expenses);
    if(!conflict){message='';warn=false;}
    clearEditor();selected.clear();render();controls();
  }
  function apply(event){
    event.preventDefault();
    if(!editing||!writable()||request)return;
    const {indices,manual,many}=editing;
    const settings=rule(),next=draft.slice();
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
    if(indices.length){
      for(const i of indices)next[i]={...draft[i],...settings,stale:false};
    }else{
      next.push({source:'manual',id:crypto.randomUUID(),date:saved.month+'-01',...settings});
      el('filter').value=el('search').value='';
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
    else if(d.maEdit!=null)edit([Number(d.maEdit)]);
    else switch(button.id){
      case 'ma-refresh': void sync();break;
      case 'ma-switch': document.getElementById(page===analysis?'nav-cost-allocation':'nav-operating-profit').click();break;
      case 'ma-clear': el('product').value=el('trader').value='';drawAnalysis();break;
      case 'ma-save': void sync(true);break;
      case 'ma-revert':
        if(writable()&&!request&&confirm('저장 전 변경사항을 취소할까요?')){
          changeDraft(saved.expenses.slice());
          if(conflict)void sync();
        }break;
      case 'ma-add': edit([]);break;
      case 'ma-batch': if(selected.size)edit([...selected]);break;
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
  el('kind').addEventListener('change',()=>{
    el('basis').value=recommended[el('kind').value]||'sales';preview();
  });
  for(const key of ['basis','edit-trader','edit-product'])el(key).addEventListener('change',preview);
  el('amount').addEventListener('input',preview);
  el('edit-form').addEventListener('submit',apply);
  el('editor').addEventListener('cancel',event=>{event.preventDefault();clearEditor();});
  global.addEventListener('beforeunload',event=>{
    if(dirty&&writable()){event.preventDefault();event.returnValue='';}
  });
  global.DBMTManagementAllocation=Object.freeze({open,reset,applyPermissions});
})(window);
