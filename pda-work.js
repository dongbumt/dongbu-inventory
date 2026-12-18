(()=>{
  'use strict';
  const $=id=>document.getElementById(id), params=new URLSearchParams(location.search);
  const office=params.has('office')&&parent!==window, sessionKey='dbmt_pda_session_token';
  const api='https://hdwjwtmbsxfjrlvicgnn.supabase.co/rest/v1/rpc/';
  const key='sb_publishable_40Sg1P9a5KKA-2pXtzXJZA_qSXDqPZg';
  const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const kg=n=>Number(n||0).toFixed(2)+' KG', round=n=>Math.round(n*100)/100;
  const about=i=>[i.product,i.lot,i.brand,i.storage,i.stockNote].filter(Boolean).map(esc).join(' · ');
  const button=(action,index,label)=>`<button data-action="${action}" data-i="${index}">${label}</button>`;
  const line=(main,extra='',controls='')=>`<div class="row">${main}<small>${extra}</small>${controls?`<div class="controls">${controls}</div>`:''}</div>`;
  const sound=k=>window.DBMTPdaSound?.play(k);
  let token=office?parent.getSupabasePassword():sessionStorage.getItem(sessionKey);
  let storeKey, data, order, tab='orders', rows=[], pending=null, busy=false, queued=0, fifo=Promise.resolve();
  let details=false, editing, matches=[], selectedBatch, linkedItems=[];
  $('date').value=params.get('date')||new Date(Date.now()+32400000).toISOString().slice(0,10);
  document.body.classList.toggle('office',office);
  function status(message='',kind=''){
    $('status').textContent=message;$('status').className=kind;
    if(message&&kind==='error'){sound('error');$('status').scrollIntoView({block:'nearest'});}
  }
  async function rpc(name,body){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
    try{
      const res=await fetch(api+name,{method:'POST',headers:{apikey:key,'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});
      const json=await res.json();
      if(!res.ok||json?.ok===false){
        const e=Error(json.message||'요청이 거절되었습니다.');
        e.rejected=/^(P0001|23\d{3}|22\w{3})$/.test(json.code);throw e;
      }
      return json;
    }finally{clearTimeout(timer);}
  }
  const call=(action,body={})=>rpc('dbmt_work_pick',{p_token:token,p_action:action,p_data:body});
  async function run(fn){
    if(busy||queued)return;
    busy=true;status();
    try{await fn();}
    catch(e){$('panel').close();status(e.message,'error');}
    finally{busy=false;focusScan();}
  }
  function focusScan(){
    if(office||document.querySelector('dialog[open]')||pending)return;
    if(!$('work').hidden&&!$('entry').hidden)$('scan').focus({preventScroll:true});
    else if(!$('home').hidden)$('qr').focus({preventScroll:true});
  }
  function persist(){
    if(!storeKey||office)return;
    if(!rows.length&&!pending)localStorage.removeItem(storeKey);
    else localStorage.setItem(storeKey,JSON.stringify({order,rows,pending,name:$('name').value}));
  }
  function batchRow(b,i){
    const can=!b.done&&(data.canEdit||(data.canScan&&b.mine));
    let actions=button('detail',i,'박스별');
    if(can){
      if(b.orderId)actions+=button('detach',i,'연결 해제');
      else if(order&&!order.done)actions+=button('attach',i,'이 작업에 연결');
      actions+=button('release',i,'예약 취소');
    }
    return line(`<strong>${esc(b.name||'PDA 투입')} · ${b.count}박스 / ${kg(b.kg)}</strong>`,
      new Date(b.dt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})+(b.done?' · 생산완료':''),actions);
  }
  function renderHome(){
    $('home').hidden=false;$('work').hidden=$('bar').hidden=true;$('draft').hidden=!data.canScan;
    document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.tab===tab));
    let html='';
    if(tab==='orders')html=data.orders.map((o,i)=>`<button class="choice" data-action="order" data-i="${i}">
      <strong>${esc(o.title||o.product)}</strong><small>${esc(o.product)} · ${o.done?'생산완료':o.waiting?'투입 대기':(o.picked?'PDA 연결 · ':'')+kg(o.kg)}</small></button>`).join('');
    if(tab==='batches')html=data.batches.map((b,i)=>b.orderId?'':batchRow(b,i)).join('');
    if(tab==='open')html=data.open.map((b,i)=>line(`<strong>${about(b.info)} · ${kg(b.remaining)}</strong>`,
      `개봉 ${esc(b.opened)} · ${esc(b.alias)}`,(data.canEdit||data.canScan)?button('print',i,'잔량 라벨 출력'):'' )).join('');
    $('results').innerHTML=html||line('내역이 없습니다.');
  }
  function render(){
    $('home').hidden=true;$('work').hidden=false;$('name').hidden=!!order;$('name').disabled=!!pending;
    $('entry').hidden=$('bar').hidden=office||(!pending&&(!data.canScan||!!order?.done));
    $('selected').innerHTML=order?`<b>${esc(order.title||order.product)}</b><small>${esc(order.date)} · ${esc(order.product)} · ${order.done?'생산완료':kg(order.kg)}</small>`:'미지정 투입';
    const groups=new Map();
    rows.forEach(r=>{
      const key=about(r.info),g=groups.get(key)||{n:0,kg:0};g.n++;g.kg+=r.kg;groups.set(key,g);
    });
    const showBox=(r,i)=>line(`<b>${esc(r.info.product)}</b> · <strong class="amount">${kg(r.kg)}</strong>`,
      `${esc(r.info.lot)} · ${esc(r.alias||r.code)}${r.kg<r.available?`<br>잔량 ${kg(r.available-r.kg)}${r.print?' · 라벨 요청':''}`:''}`,
      pending?'':button('part',i,'부분투입')+button('remove',i,'제거'));
    $('view').textContent=details?'품목별 합계':'박스별 내역';
    $('recent').innerHTML=rows.length&&!details?showBox(rows.at(-1),rows.length-1):'';
    $('items').innerHTML=details?rows.map(showBox).reverse().join(''):[...groups].map(([k,g])=>line(k,g.n+'박스 · '+kg(g.kg))).join('');
    $('item-count').textContent=rows.length;
    $('total').textContent=rows.length+'박스 · '+kg(rows.reduce((s,r)=>s+r.kg,0));
    $('save-detail').textContent=pending?'전송 결과 확인 필요':queued?queued+'건 조회 중':order?'작업지시 투입':'미지정 묶음';
    $('save').disabled=!rows.length||!!queued;$('save').textContent=pending?'결과 재확인':order?'투입 확정':'묶음 저장';
    $('back').disabled=$('scan').disabled=$('manual').disabled=!!pending;
    const linked=data.batches.map((b,i)=>order&&b.orderId===order.id?batchRow(b,i):'').join('');
    const unassigned=data.batches.map((b,i)=>!b.orderId?batchRow(b,i):'').join('');
    $('linked').innerHTML=order?(`<h2>연결된 투입</h2>`+(linked||line('연결된 묶음이 없습니다.'))+
      (!order.done&&unassigned?'<h2>미지정 묶음</h2>'+unassigned:'')+
      (!order.done&&data.open.length?'<h2>개봉잔량</h2>'+data.open.map((b,i)=>line(about(b.info),
        kg(b.remaining)+' · '+esc(b.alias),(office||!data.canScan?'':button('use',i,'투입'))+((data.canEdit||data.canScan)?button('print',i,'라벨 출력'):''))).join(''):'')):'';
  }
  async function reload(id=null,work=false){
    const next=await call('list',{date:$('date').value,orderId:id});
    const selected=id?next.orders.find(o=>o.id===id):null;
    if(id&&!selected)throw Error('작업지시를 찾지 못했습니다.');
    data=next;order=selected;details=false;
    if(order||work)render();else renderHome();
  }
  async function start(session){
    if(!session?.user)throw Error('다시 로그인해주세요.');
    storeKey='dbmt_work_pick_'+session.user.id;
    const saved=!office&&JSON.parse(localStorage.getItem(storeKey)||'null');
    $('user-name').textContent=session.user.displayName||session.user.loginId;
    $('logout').hidden=$('operations').hidden=office;
    if(saved){
      data=await call('list',{date:$('date').value,orderId:saved.order?.id});
      order=saved.order;rows=saved.rows;pending=saved.pending;$('name').value=saved.name;
      render();status('저장 전 목록을 복구했습니다.','warning');
    }else await reload(office?params.get('id'):null);
    $('login').hidden=true;$('history-open').hidden=office;
  }
  $('login').onsubmit=e=>{e.preventDefault();run(async()=>{
    const s=await rpc('dbmt_erp_login',{p_login_id:$('login-id').value.trim(),p_login_password:$('password').value});
    if(!s.token)throw Error('로그인 정보를 확인해주세요.');
    token=s.token;sessionStorage.setItem(sessionKey,token);$('password').value='';await start(s);
  });};
  $('operations').onclick=e=>{
    if(busy||queued||(rows.length&&!confirm('스캔 목록은 이 기기에 임시 보관됩니다. 다른 작업으로 이동할까요?')))e.preventDefault();
  };
  $('logout').onclick=()=>run(async()=>{
    sessionStorage.removeItem(sessionKey);
    await rpc('dbmt_erp_logout',{p_token:token}).catch(()=>{});location.reload();
  });
  // Load batch and box details only when expanded. Never replace the active scan list.
  function historyRow(label,load){
    const row=document.createElement('details'),summary=document.createElement('summary'),body=document.createElement('div');
    row.className='history-row';summary.textContent=label;row.append(summary,body);
    row.ontoggle=async()=>{
      if(!row.open||body.hasChildNodes())return;
      body.textContent='조회 중';
      try{
        const entries=await load();
        body.replaceChildren(...(entries.length?entries:['내역이 없습니다.']));
      }catch(e){body.textContent=e.message;}
    };
    return row;
  }
  function historyBatch(b){
    const dt=new Date(b.dt).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'});
    return historyRow(`${dt} · ${b.name||'PDA 투입'} · ${b.count}박스 · ${kg(b.kg)}`,async()=>{
      const {items}=await call('detail',{batch:b.batch});
      return items.map(r=>{
        const box=document.createElement('small');
        box.textContent=[r.info.product,r.info.lot,kg(r.kg),r.code].filter(Boolean).join(' · ');
        return box;
      });
    });
  }
  $('history-open').onclick=async()=>{
    const date=order?.date||$('date').value;
    const list=document.createElement('div');
    list.textContent='조회 중';$('history-list').replaceChildren(list);$('history-dialog').showModal();
    try{
      const {orders,batches}=await call('list',{date});
      const entries=orders.filter(o=>o.picked).map(o=>historyRow(
        [o.title||o.product,'작업 전체 '+kg(o.kg),o.done?'생산완료':'투입 예약'].join(' · '),async()=>{
          const res=await call('list',{date,orderId:o.id});
          return res.batches.filter(b=>b.orderId===o.id).map(historyBatch);
        }));
      const heading=document.createElement('h2');heading.textContent=date+' 작업지시';
      list.replaceChildren(heading,...(entries.length?entries:['투입 내역이 없습니다.']));
      const drafts=batches.filter(b=>!b.orderId);
      if(drafts.length){
        const draftHeading=document.createElement('h2');draftHeading.textContent='미지정 묶음';
        list.append(draftHeading,...drafts.map(historyBatch));
      }
    }catch(e){list.textContent=e.message;}
  };
  $('history-close').onclick=()=>$('history-dialog').close();
  $('history-dialog').onclose=focusScan;
  $('date').onchange=$('refresh').onclick=()=>run(()=>reload());
  $('qrForm').onsubmit=e=>{
    e.preventDefault();const id=$('qr').value.trim().replace(/^(?:\]Q\d)?WO:/i,'');$('qr').value='';
    if(id)run(()=>reload(id));
  };
  $('draft').onclick=()=>run(()=>{order=null;$('name').value='';render();});
  $('name').oninput=persist;
  $('back').onclick=()=>run(async()=>{
    if(rows.length&&!confirm('저장 전 스캔 목록을 비우고 나갈까요?'))return;
    rows=[];persist();await reload();
  });
  $('view').onclick=()=>{details=!details;render();};
  $('keyboard').onchange=()=>{$('scan').inputMode=$('keyboard').checked?'text':'none';$('scan').focus();};
  function enqueue(code,manualKg){
    if(!code||busy||pending||$('entry').hidden)return;
    queued++;render();focusScan();
    fifo=fifo.then(async()=>{
      if(rows.length>=200)throw Error('200박스까지 저장 후 추가 투입해주세요.');
      const {item}=await call('lookup',{code,manualKg});
      if(rows.some(r=>r.unit===item.unit))throw Error('이미 스캔한 박스입니다.');
      rows.push({...item,scan:code,manualKg,kg:+item.available,print:false});
      persist();sound('success');status(item.info.product+' · '+kg(item.available)+(item.opened?' · 개봉잔량':''),'ok');
    }).catch(e=>status(e.message,'error')).finally(()=>{queued--;render();});
  }
  $('scanForm').onsubmit=e=>{e.preventDefault();const c=$('scan').value.trim();$('scan').value='';enqueue(c);};
  function calculate(){
    const r=rows[editing],v=+$('weight').value;
    const use=round($('partForm').elements.unit.value==='use'?v:r.available-v);
    $('calc').textContent=`투입 ${kg(use)} · 잔량 ${kg(r.available-use)}`;
    $('print').disabled=use>=r.available;
    $('apply').disabled=!(use>0&&use<=r.available);
    return use;
  }
  $('partForm').oninput=calculate;
  $('partForm').onsubmit=e=>{
    e.preventDefault();const r=rows[editing],v=calculate();if($('apply').disabled)return;
    r.kg=v;r.print=v<r.available&&$('print').checked;persist();render();$('part').close();
  };
  $('panel').onclose=$('part').onclose=focusScan;
  $('manual').onclick=()=>{
    if(queued||busy)return;
    $('heading').textContent='재고 검색';$('findForm').hidden=false;
    $('panelBody').textContent='';$('panel').showModal();$('query').focus();
  };
  $('findForm').onsubmit=e=>{e.preventDefault();run(async()=>{
    matches=(await call('search',{q:$('query').value.trim()})).items;
    $('panelBody').innerHTML=matches.map((r,i)=>line(esc(r.product)+' · '+kg(r.kg),
      [r.date,r.lot,r.code.startsWith('MAN:')?'수기 재고':r.code].map(esc).join(' · '),button('match',i,'선택'))).join('')||line('검색 결과 없음');
  });};
  $('save').onclick=()=>run(async()=>{
    if(!rows.length)return;
    if(!order&&!$('name').value.trim()){ $('name').focus();throw Error('미지정 묶음 이름을 입력해주세요.');}
    // A lost response must be retried with the original request, even after a reload.
    pending=pending||{requestId:crypto.randomUUID(),orderId:order?.id||null,version:order?.version,name:order?.title||$('name').value.trim(),
      items:rows.map(r=>({code:r.scan,manualKg:r.manualKg,unit:r.unit,revision:r.revision,kg:r.kg,print:r.print}))};
    persist();render();
    let result;
    try{result=await call('submit',pending);}
    catch(e){
      if(e.rejected){
        pending=null;persist();render();
        if(order){await reload(order.id);persist();}
        throw e;
      }
      throw Error('전송 결과 미확인. 목록을 유지합니다. '+e.message);
    }
    rows=[];pending=null;persist();render();sound('success');
    const msg=`${result.count}박스 · ${kg(result.kg)} ${order?'투입 예약':'미지정 저장'} 완료`;
    if(!order)tab='batches';
    try{await reload(order?.id);}catch{status(msg+' · 목록 새로고침 필요','warning');return;}
    status(msg,'ok');
  });
  document.addEventListener('click',e=>{
    const el=e.target.closest('button');if(!el||busy||queued)return;
    if(el.hasAttribute('data-close')){el.closest('dialog').close();return;}
    const {action,tab:next}=el.dataset,i=Number(el.dataset.i);
    if(next){tab=next;renderHome();focusScan();return;}
    if(!action)return;
    if(action==='match'){
      const r=matches[i];let w;
      if(r.code.startsWith('MAN:')){
        w=Number(prompt('실제 박스 전체 중량(KG)'));
        if(!(w>0&&w<=r.kg&&w===round(w)))return;
      }
      $('panel').close();enqueue(r.code,w);return;
    }
    if(action==='use'){enqueue(data.open[i].alias);return;}
    run(async()=>{
      if(action==='order')return reload(data.orders[i].id);
      if(action==='remove'){rows.splice(i,1);persist();render();return;}
      if(action==='part'){
        editing=i;const r=rows[i];$('meta').textContent=r.info.product+' · '+kg(r.available);
        $('partForm').elements.unit.value='use';$('weight').value=r.kg;$('weight').max=r.available;
        $('print').checked=r.print;calculate();$('part').showModal();$('weight').select();return;
      }
      if(action==='print'){
        await call('print',{unit:data.open[i].unit,requestId:crypto.randomUUID()});
        status('라벨 전용 화면에 잔량 출력 요청을 보냈습니다.','ok');return;
      }
      const b=action==='single'?selectedBatch:data.batches[i];
      if(action==='detail'){
        selectedBatch=b;linkedItems=(await call('detail',{batch:b.batch})).items;
        $('heading').textContent='박스별 투입 내역';$('findForm').hidden=true;
        $('panelBody').innerHTML=linkedItems.map((r,j)=>line(about(r.info)+' · '+kg(r.kg),esc(r.code),
          !b.done&&(data.canEdit||(data.canScan&&b.mine))?button('single',j,'예약 취소'):'')).join('');
        $('panel').showModal();return;
      }
      if(rows.length)throw Error('먼저 이번 스캔 목록을 저장해주세요.');
      const label={single:'이 박스의 예약을 취소',release:'묶음 전체의 예약을 취소',attach:'선택한 작업지시에 연결',detach:'예약은 유지하고 미지정으로 변경'}[action];
      if(!label||!confirm(label+'할까요?'))return;
      $('panel').close();
      await call(action==='single'?'release':action,{batch:b.batch,orderId:action==='attach'?order.id:b.orderId,
        version:order?.version,pickId:action==='single'?linkedItems[i].pickId:undefined,requestId:crypto.randomUUID()});
      if(office)parent.DBMTWorkOrders?.refresh(true);
      await reload(order?.id);status('반영되었습니다.','ok');
    });
  });
  $('login').hidden=office;
  if(token)run(async()=>start(await rpc('dbmt_erp_session',{p_token:token})));
})();
