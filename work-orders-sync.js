(function(global){
  'use strict';
  const POLL_MS=15000, MAX_POLL_MS=120000;
  let running=false,ready=false,revision=null,versions={},timer=null,read=null,busy=false,epoch=0,failures=0;
  function allowed(){
    return typeof DBMTAuth==='object' && DBMTAuth.isPersonal() && DBMTAuth.can('workorders','view') && !!getSupabasePassword();
  }
  function visible(){
    return !document.hidden && document.getElementById('p-workorders')?.classList.contains('active');
  }
  function status(message){
    const el=document.getElementById('wo-sync-status');
    if(el) el.textContent=message;
  }
  // For users with access to the journal, reflect completions and cancellations
  // as inventory sync arrives. The server checks all writes independently.
  function completedIds(){
    const ids=new Set();
    if(typeof userProdEntries!=='undefined'){
      for(const entry of userProdEntries){
        const id=entry._labelCompletion?.workOrderId;
        if(id && !entry.deleted_at && !entry.deletedAt) ids.add(String(id));
      }
    }
    return ids;
  }
  function isCompleted(id){return completedIds().has(String(id));}
  function refreshProductLocks(){
    const ids=completedIds();
    const locked=ids.has(document.getElementById('wo-edit-id')?.value);
    global.DBMTWorkPicks?.refreshLocks?.();
    const notice=document.getElementById('wo-completed-notice');
    if(notice)notice.hidden=!locked;
    const product=document.getElementById('wo-product');
    if(product)product.readOnly=locked;
    for(const button of document.querySelectorAll('#wo-product ~ button, #wo-extra-products button')){
      button.disabled=locked;
    }
    for(const button of document.querySelectorAll('#wo-list-wrap [data-delete-work-order]')){
      button.disabled=ids.has(button.closest('[data-work-order-id]').dataset.workOrderId);
      button.title=button.disabled?'생산완료된 작업지시는 삭제할 수 없습니다.':'';
    }
  }
  function refreshVisible(){
    clearTimeout(timer);
    if(visible())void refresh();
  }
  function schedule(){
    clearTimeout(timer);
    if(!running || !visible())return;
    const delay=POLL_MS*2**Math.min(failures,3);
    timer=setTimeout(()=>{
      if(!visible())return;
      if(delay<MAX_POLL_MS && global.DBMTSyncActivity?.idle()){
        timer=setTimeout(refreshVisible,MAX_POLL_MS-delay);
      }else void refresh();
    },delay);
  }
  function cancelRead(){
    clearTimeout(timer);
    read?.controller.abort();
    read=null;
  }
  async function rpc(name,args,controller=new AbortController()){
    const timeout=setTimeout(()=>controller.abort(),30000);
    try{return await sbRpc(name,args,{signal:controller.signal});}
    finally{clearTimeout(timeout);}
  }
  function apply(data){
    if(!data?.ok) throw new Error(data?.message || '작업지시를 불러오지 못했습니다.');
    if(!data.unchanged){
      if(!Array.isArray(data.rows)||!data.versions) throw new Error('작업지시 응답 형식을 확인해주세요.');
      versions=data.versions;
      workOrders=data.rows;
      document.dispatchEvent(new Event('dbmt-work-orders-changed'));
      try{localStorage.setItem('dbmt_work_orders',JSON.stringify(workOrders));}catch(_){}
      // Refresh only the list, never initialize or reset the draft form.
      if(document.getElementById('p-workorders')?.classList.contains('active')) renderWorkOrders();
    }
    revision=data.revision;ready=true;failures=0;
    status('자동 갱신 중 · 사용 시 15초 간격');
    const editing=document.getElementById('wo-edit-id')?.value;
    if(editing && global.workOrderEditVersion && versions[editing]!==global.workOrderEditVersion){
      status('편집 중인 작업지시가 다른 PC에서 변경되었습니다. 작성 내용은 유지됩니다.');
    }
  }
  function refresh(force=false){
    if(!running||!allowed()||busy) return Promise.resolve(false);
    // A poll started before a committed correction may still have the old prices.
    if(force && read){epoch++;cancelRead();}
    if(read) return read.promise;
    clearTimeout(timer);
    const token=getSupabasePassword(),requestEpoch=epoch;
    const job=read={controller:new AbortController()};
    job.promise=(async()=>{
      try{
        const data=await rpc('dbmt_erp_get_work_orders',{p_token:token,p_revision:force?null:revision},job.controller);
        if(!running||epoch!==requestEpoch||getSupabasePassword()!==token||!allowed()) return false;
        apply(data);return true;
      }catch(error){
        if(running&&epoch===requestEpoch){
          failures++;
          status('자동 갱신 대기 · 연결을 확인하고 다시 불러옵니다.');
        }
        return false;
      }finally{
        if(read===job){read=null;schedule();}
      }
    })();
    return job.promise;
  }
  function start(){
    if(!allowed()) return Promise.resolve(false);
    running=true;
    // Login already loaded appData.workOrders. Fetch row versions on actual menu entry.
    return visible()?refresh():Promise.resolve(true);
  }
  function stop(){
    running=false;ready=false;revision=null;versions={};epoch++;failures=0;busy=false;
    cancelRead();status('로그인 후 자동 갱신됩니다.');
  }
  async function mutate(name,args,remove=false){
    if(!allowed()) throw new Error('작업지시 권한 또는 로그인 상태를 확인해주세요.');
    if(!ready) throw new Error('서버의 작업지시 목록을 불러온 후 다시 저장해주세요.');
    if(busy) throw new Error('작업지시 저장을 처리하고 있습니다. 잠시 기다려주세요.');
    busy=true;epoch++;cancelRead();
    const requestEpoch=epoch,token=getSupabasePassword();
    let confirmed=false;
    status(remove?'삭제 중…':'저장 중…');
    try{
      const data=await rpc(name,{...args,p_token:token});
      if(!running||epoch!==requestEpoch||getSupabasePassword()!==token) throw new Error('로그인 상태가 변경되었습니다. 다시 확인해주세요.');
      if(!data?.ok) throw new Error(data?.message || '서버 저장에 실패했습니다.');
      apply(data);confirmed=true;return data;
    }catch(error){
      if(epoch===requestEpoch)status('저장 확인 필요 · 입력 내용은 유지됩니다.');
      throw error;
    }finally{
      if(epoch===requestEpoch){
        busy=false;
        // Confirmed writes already return all rows and edit versions. Reconcile only uncertain writes.
        if(confirmed)schedule();
        else void refresh();
      }
    }
  }
  function write(row,expectedVersion,remove=false,selection=null){
    if(selection&&!remove){
      return mutate('dbmt_erp_write_work_order_boxes',{p_row:row,p_expected_version:expectedVersion??null,
        p_request_id:selection.requestId,p_boxes:selection.boxes});
    }
    return mutate('dbmt_erp_write_work_order',{p_row:row,p_expected_version:expectedVersion??null,p_delete:remove},remove);
  }
  async function getCarryState(id){
    if(!allowed())throw new Error('작업지시 조회 권한 또는 로그인 상태를 확인해주세요.');
    return rpc('dbmt_erp_get_work_order_carryover',{p_token:getSupabasePassword(),p_id:id});
  }
  function carry(args){return mutate('dbmt_erp_carry_work_order',args);}
  function cancelCarry(id,version){return mutate('dbmt_erp_cancel_work_order_carryover',{p_id:id,p_expected_version:version},true);}
  function versionFor(id){return ready&&Object.prototype.hasOwnProperty.call(versions,String(id))?versions[String(id)]:null;}
  global.DBMTWorkOrders={start,stop,refresh,write,versionFor,isReady:()=>ready,getCarryState,carry,cancelCarry,
    isCompleted,refreshProductLocks};
  for(const name of ['focus','online','dbmt-sync-active'])global.addEventListener(name,refreshVisible);
  document.addEventListener('visibilitychange',refreshVisible);
})(window);
