(function(){
  'use strict';
  const POLL_MS=15000, MAX_POLL_MS=120000;
  const state = {rows:[], editing:null, saving:false, loading:false, request:0, token:''};
  let draggingId=null, dropDate=null, timer=null, failures=0, read=null;
  const el = id => document.getElementById('ps-' + id);
  const can = action => Boolean(window.DBMTAuth?.isPersonal() && DBMTAuth.can('production_schedule',action));
  const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const dateText = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const todayText = () => dateText(new Date());
  const quantity = value => Number(value).toLocaleString('ko-KR',{maximumFractionDigits:2});
  const linked = row => row.source==='work_order';
  const canOpenWorkOrder = () => Boolean(window.DBMTAuth?.isPersonal() && DBMTAuth.can('workorders','view'));
  function linkedState(row){return row.carryTo?'부분 완료 · '+row.carryTo+'로 이월':row.status==='completed'?'✓ 완료':'생산 예정';}
  async function openWorkOrder(id){
    const row=state.rows.find(item=>item.id===id);
    if(!row||!linked(row)||!canOpenWorkOrder())return;
    const date=document.getElementById('wo-list-date'),search=document.getElementById('wo-list-search');
    if(date)date.value=row.date;if(search)search.value='';
    if(typeof showPage==='function')showPage('p-workorders',document.getElementById('nav-workorders'));
    if(window.DBMTWorkOrders)await DBMTWorkOrders.start();
    const target=[...document.querySelectorAll('#wo-list-wrap tr[data-work-order-id]')].find(el=>el.dataset.workOrderId===row.workOrderId);
    target?.scrollIntoView({block:'nearest'});
  }
  function anchorValue(){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(el('anchor-date').value)) el('anchor-date').value=todayText();
    return el('anchor-date').value;
  }
  function calendarDates(anchor){
    const [year,mon,day]=anchor.split('-').map(Number);
    const first=new Date(year,mon-1,day,12);
    first.setDate(first.getDate()-first.getDay());
    const dates=[];
    for(const d=new Date(first);dates.length<21;d.setDate(d.getDate()+1)) dates.push(dateText(d));
    return dates;
  }
  function message(text='',error=false){
    el('message').textContent=text;
    el('message').classList.toggle('error',error);
  }
  function clearDrag(){
    el('calendar').querySelector('.ps-item.dragging')?.classList.remove('dragging');
    el('calendar').querySelector('.ps-day.drop-target')?.classList.remove('drop-target');
    draggingId=null;dropDate=null;
  }
  function syncControls(){
    const action=state.editing?'update':'create';
    el('editor').hidden=!can(action);
    el('editor-title').textContent=state.editing?'생산일정 수정':'생산예정 추가';
    el('save').textContent=state.saving?'저장 중…':state.editing?'수정 저장':'+ 일정 추가';
    el('editor').querySelectorAll('input,select,button').forEach(node=>{node.disabled=state.saving || state.loading || !can(action);});
    document.querySelectorAll('#p-production-schedule .ps-toolbar button,#ps-anchor-date').forEach(node=>{node.disabled=state.saving;});
  }
  function clearEditor(date=el('date').value || todayText()){
    state.editing=null;
    el('editor').reset();
    el('date').value=date;
    syncControls();
  }
  function applyPermissions({renderCalendar=true}={}){
    const token=window.DBMTAuth?.getSessionToken() || '';
    if(token!==state.token || !can('view')){
      clearTimeout(timer);
      read?.controller.abort();
      read=null;failures=0;
      clearDrag();
      state.token=token;
      state.request++;
      state.rows=[];state.editing=null;state.loading=false;state.saving=false;
      clearEditor(todayText());
      el('calendar').innerHTML='';el('summary').textContent='';
      message('');
    }
    syncControls();
    if(renderCalendar && can('view') && el('calendar').children.length) render();
  }
  function render(){
    if(!can('view')) return;
    syncControls();
    const dates=calendarDates(anchorValue());
    el('title').textContent=`${dates[0].replaceAll('-','.')} ~ ${dates[20].replaceAll('-','.')} · 3주`;
    const visible=state.rows.filter(row=>row.date>=dates[0] && row.date<=dates[20]);
    const pending=visible.filter(row=>row.status==='planned');
    const completed=visible.filter(row=>row.status==='completed');
    const unknown=visible.filter(row=>row.qty===null).length;
    el('summary').textContent=`예정 ${pending.length}건 · 완료 ${completed.length}건 · 예정수량 ${quantity(pending.reduce((sum,row)=>sum+Number(row.qty||0),0))} KG · 완료수량 ${quantity(completed.reduce((sum,row)=>sum+Number(row.qty||0),0))} KG${unknown?' · 수량 미정 '+unknown+'건':''}`;
    const byDate=new Map();
    state.rows.forEach(row=>{if(!byDate.has(row.date)) byDate.set(row.date,[]);byDate.get(row.date).push(row);});
    const head=['일','월','화','수','목','금','토'].map((day,i)=>`<div class="ps-weekday ${i===0?'ps-sunday':i===6?'ps-saturday':''}">${day}</div>`).join('');
    el('calendar').innerHTML=head+dates.map((date,i)=>{
      const rows=(byDate.get(date)||[]).slice().sort((a,b)=>(a.status==='completed')-(b.status==='completed')||a.product.localeCompare(b.product,'ko')||a.id.localeCompare(b.id));
      const holiday=typeof getKoreanHoliday==='function'?getKoreanHoliday(date):'';
      const items=rows.map(row=>`<div class="ps-item ${row.status==='completed'?'completed':''} ${!linked(row)&&can('delete')?'has-delete':''}" data-plan-id="${esc(row.id)}" draggable="${!linked(row)&&can('update')&&!state.saving&&!state.loading}" ${!linked(row)&&can('update')?'title="다른 날짜로 드래그하여 이동"':''}>
        <button type="button" class="ps-item-main" data-action="${linked(row)?'workorder':'edit'}" data-id="${esc(row.id)}" ${(linked(row)?!canOpenWorkOrder():!can('update'))||state.saving?'disabled':''} title="${linked(row)?'작업지시에서 확인·수정':'클릭하여 수정 · 드래그하여 날짜 이동'}">
          <strong>${esc(row.product)} ${linked(row)?(row.status==='completed'?'생산 ':'투입 '):''}${row.qty===null?'수량 미정':quantity(row.qty)+' KG'}</strong>
          ${row.trader||row.note?`<span>${[row.trader,row.note].filter(Boolean).map(esc).join(' · ')}</span>`:''}<span class="ps-item-state">${linked(row)?'작업지시 · '+esc(linkedState(row)):(row.status==='completed'?'✓ 완료':'생산 예정')}</span>
        </button>${!linked(row)&&can('delete')?`<button type="button" class="ps-item-delete" data-action="delete" data-id="${esc(row.id)}" aria-label="${esc(row.product)} 일정 삭제" title="삭제" ${state.saving?'disabled':''}>×</button>`:''}</div>`).join('');
      const pendingRows=rows.filter(row=>row.status==='planned');
      const completedRows=rows.filter(row=>row.status==='completed');
      return `<div class="ps-day ${el('date').value===date?'selected':''}" data-date="${date}">
        <div class="ps-day-head"><button type="button" class="ps-date ${date===todayText()?'today':''} ${i%7===0?'ps-sunday':i%7===6?'ps-saturday':''}" data-action="date" data-date="${date}" aria-label="${date} 생산예정 추가" ${!can('create')||state.saving?'disabled':''}>${Number(date.slice(5,7))}/${Number(date.slice(-2))}</button><span class="ps-holiday">${esc(holiday)}</span></div>
        ${items}${rows.some(row=>row.qty!==null)?`<div class="ps-day-total"><span>예정 ${quantity(pendingRows.reduce((sum,row)=>sum+Number(row.qty||0),0))} KG</span><span>완료 ${quantity(completedRows.reduce((sum,row)=>sum+Number(row.qty||0),0))} KG</span></div>`:''}</div>`;
    }).join('');
  }
  async function load({quiet=false}={}){
    if(state.saving) return;
    applyPermissions({renderCalendar:!quiet});
    if(!can('view')){message('생산일정 조회 권한이 없습니다.',true);return;}
    const dates=calendarDates(anchorValue());
    if(read?.request===state.request && read.start===dates[0])return read.promise;
    clearTimeout(timer);
    read?.controller.abort();
    if(!quiet)clearDrag();
    const job=read={request:++state.request,start:dates[0],controller:new AbortController()};
    job.promise=fetchSchedule(job,dates,quiet);
    return job.promise;
  }
  async function fetchSchedule(job,dates,quiet){
    const {controller,request}=job,token=state.token;
    const timeout=setTimeout(()=>controller.abort(),30000);
    if(!quiet){state.loading=true;state.rows=[];render();message('생산일정을 불러오는 중입니다…');}
    try{
      const result=await sbRpc('dbmt_erp_get_production_schedule',{p_token:token,p_start:dates[0],p_end:dates[dates.length-1]},{signal:controller.signal});
      if(request!==state.request || token!==DBMTAuth.getSessionToken() || !can('view')) return;
      if(!result?.ok) throw new Error(result?.message||'생산일정을 불러오지 못했습니다.');
      failures=0;state.loading=false;
      const next=result.events || [];
      if(!el('calendar').children.length || JSON.stringify(next)!==JSON.stringify(state.rows)){state.rows=next;render();}
      if(!quiet)message(state.rows.length?'':'등록된 생산일정이 없습니다. 날짜를 선택해 품목을 추가하세요.');
    }catch(error){
      if(request!==state.request || token!==DBMTAuth.getSessionToken())return;
      failures++;
      if(!quiet) message(error.message||String(error),true);
    }finally{
      clearTimeout(timeout);
      if(read===job){
        read=null;state.loading=false;syncControls();schedule();
      }
    }
  }
  function reset(date){
    if(state.saving) return;
    clearEditor(typeof date==='string'?date:undefined);render();
  }
  function edit(id){
    if(state.saving || !can('update')) return;
    const row=state.rows.find(item=>item.id===id);
    if(!row) return;
    if(linked(row)){void openWorkOrder(id);return;}
    state.editing={...row};
    for(const key of ['date','product','qty','trader','note','status']) el(key).value=row[key]??'';
    render();el('product').focus();
    el('editor').scrollIntoView({block:'nearest',behavior:'smooth'});
  }
  async function save(){
    if(state.saving || state.loading || !can(state.editing?'update':'create')) return;
    if(!el('editor').reportValidity()) return;
    const record={date:el('date').value,product:el('product').value.trim(),qty:el('qty').value===''?null:Number(el('qty').value),trader:el('trader').value.trim(),note:el('note').value.trim(),status:el('status').value};
    if(!record.product){message('생산예정 품목을 입력하세요.',true);return;}
    const previous=state.editing, token=state.token;
    state.saving=true;state.request++;syncControls();render();message('생산일정을 저장하는 중입니다…');
    try{
      const result=await sbRpc('dbmt_erp_save_production_schedule',{p_token:token,p_id:previous?.id||null,p_record:record,p_revision:previous?.revision||null});
      if(token!==DBMTAuth.getSessionToken()) return;
      if(!result?.ok) throw new Error(result?.message||'생산일정 저장에 실패했습니다.');
      state.rows=state.rows.filter(row=>row.id!==result.event.id).concat(result.event);
      state.saving=false;
      clearEditor(record.date);
      const dates=calendarDates(anchorValue());
      if(record.date<dates[0] || record.date>dates[20]){
        el('anchor-date').value=record.date;await load();
      }else render();
      message('생산일정을 저장했습니다.');
    }catch(error){
      if(token===DBMTAuth.getSessionToken()) message(error.message||String(error),true);
    }finally{if(token===state.token){state.saving=false;syncControls();render();}}
  }
  async function move(id,date){
    if(state.saving || state.loading || !can('update') || !calendarDates(anchorValue()).includes(date)) return;
    const row=state.rows.find(item=>item.id===id);
    if(!row || linked(row) || row.date===date) return;
    const token=state.token;
    const record={date,product:row.product,qty:row.qty,trader:row.trader,note:row.note,status:row.status};
    state.saving=true;state.request++;render();message(`${row.product} 일정을 ${date}로 옮기는 중입니다…`);
    try{
      const result=await sbRpc('dbmt_erp_save_production_schedule',{p_token:token,p_id:id,p_record:record,p_revision:row.revision});
      if(token!==DBMTAuth.getSessionToken()) return;
      if(!result?.ok) throw new Error(result?.message||'생산일정 이동에 실패했습니다.');
      state.rows=state.rows.filter(item=>item.id!==id).concat(result.event);
      if(state.editing?.id===id){state.editing={...result.event};el('date').value=date;}
      message(`${row.product} 일정을 ${date}로 옮겼습니다.`);
    }catch(error){if(token===DBMTAuth.getSessionToken()) message(error.message||String(error),true);}
    finally{if(token===state.token){state.saving=false;render();}}
  }
  async function remove(id){
    if(state.saving || !can('delete')) return;
    const row=state.rows.find(item=>item.id===id);
    if(!row || linked(row) || !confirm(`${row.date} ${row.product} 생산일정을 삭제할까요?`)) return;
    const token=state.token;
    state.saving=true;state.request++;render();message('생산일정을 삭제하는 중입니다…');
    try{
      const result=await sbRpc('dbmt_erp_delete_production_schedule',{p_token:token,p_id:id,p_revision:row.revision});
      if(token!==DBMTAuth.getSessionToken()) return;
      if(!result?.ok) throw new Error(result?.message||'생산일정 삭제에 실패했습니다.');
      state.rows=state.rows.filter(item=>item.id!==id);
      if(state.editing?.id===id) clearEditor(row.date);
      message('생산일정을 삭제했습니다.');
    }catch(error){if(token===DBMTAuth.getSessionToken()) message(error.message||String(error),true);}
    finally{if(token===state.token){state.saving=false;render();}}
  }
  function moveWeek(delta){
    if(state.saving) return;
    const [year,mon,day]=anchorValue().split('-').map(Number);
    el('anchor-date').value=dateText(new Date(year,mon-1,day+delta*7,12));return load();
  }
  async function init(){
    applyPermissions();
    if(!can('view')) return;
    el('anchor-date').value=todayText();
    if(typeof updateTraderList==='function') updateTraderList();
    if(!el('date').value) clearEditor(todayText());
    if(visible())await load();
  }
  el('calendar').addEventListener('click',event=>{
    const button=event.target.closest('button[data-action]');
    if(!button || button.disabled) return;
    if(button.dataset.action==='date'){reset(button.dataset.date);el('product').focus();}
    if(button.dataset.action==='edit') edit(button.dataset.id);
    if(button.dataset.action==='workorder')void openWorkOrder(button.dataset.id);
    if(button.dataset.action==='delete') remove(button.dataset.id);
  });
  el('calendar').addEventListener('dragstart',event=>{
    const card=event.target.closest?.('.ps-item');
    if(!card || event.target.closest('.ps-item-delete') || card.draggable!==true || state.saving || state.loading || !can('update')){
      event.preventDefault();return;
    }
    draggingId=card.dataset.planId;
    event.dataTransfer.effectAllowed='move';
    event.dataTransfer.setData('text/plain',draggingId);
    card.classList.add('dragging');
  });
  el('calendar').addEventListener('dragover',event=>{
    if(!draggingId || state.saving || state.loading || !can('update')) return;
    const day=event.target.closest?.('.ps-day');
    const source=state.rows.find(row=>row.id===draggingId);
    if(!day || !source || day.dataset.date===source.date) return;
    event.preventDefault();event.dataTransfer.dropEffect='move';
    if(dropDate!==day.dataset.date){
      el('calendar').querySelector('.ps-day.drop-target')?.classList.remove('drop-target');
      day.classList.add('drop-target');dropDate=day.dataset.date;
    }
  });
  el('calendar').addEventListener('dragleave',event=>{
    const day=event.target.closest?.('.ps-day');
    if(day?.dataset.date===dropDate && !day.contains(event.relatedTarget)){
      day.classList.remove('drop-target');dropDate=null;
    }
  });
  el('calendar').addEventListener('drop',event=>{
    const day=event.target.closest?.('.ps-day');
    if(!draggingId || !day) return;
    event.preventDefault();
    const id=draggingId,date=day.dataset.date;
    clearDrag();
    void move(id,date);
  });
  el('calendar').addEventListener('dragend',clearDrag);
  function visible(){
    return !document.hidden&&document.getElementById('p-production-schedule')?.classList.contains('active')&&can('view');
  }
  function schedule(){
    clearTimeout(timer);
    if(!visible())return;
    const delay=POLL_MS*2**Math.min(failures,3);
    timer=setTimeout(()=>{
      if(!visible())return;
      if(delay<MAX_POLL_MS && window.DBMTSyncActivity?.idle()){
        timer=setTimeout(refreshVisible,MAX_POLL_MS-delay);
      }else refreshVisible();
    },delay);
  }
  function refreshVisible(){
    clearTimeout(timer);
    if(!visible() || read)return;
    if(draggingId || state.saving){schedule();return;}
    void load({quiet:true});
  }
  for(const name of ['focus','online','dbmt-sync-active'])window.addEventListener(name,refreshVisible);
  document.addEventListener('visibilitychange',refreshVisible);
  document.addEventListener('dbmt-work-orders-changed',refreshVisible);
  window.DBMTProductionSchedule={init,load,save,reset,moveWeek,applyPermissions,
    today(){if(state.saving)return;el('anchor-date').value=todayText();reset(todayText());return load();}};
})();
