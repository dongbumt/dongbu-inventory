/* Shared ERP ledger. Only replace server rows, never rebuild data-entry forms. */
(function(global){
  'use strict';
  const POLL_MS=15000, IDLE_MS=120000, RESUME_MS=250, MAX_RETRY_MS=120000;
  const el=id=>document.getElementById(id);
  const inventoryPages={'p-stock':'stock','p-production':'production','p-transactions':'transactions','p-workorders':'workorders'};
  let running=false,session='',timer,request,status='off',lastOK='',revision=null,scope='';
  let renderedRevision=-1,refreshList=false,stockAccess=false,failures=0;
  // The editable arrays can contain optimistic local changes. Merge only into
  // the last confirmed server snapshot, including when a write was rejected.
  let baseline=null,incremental=false;
  const validating=new Set(),editSources=new Map();
  function access(){
    if(!global.DBMTAuth?.isPersonal() || DBMTAuth.getSessionToken()!==session)return null;
    const can=menu=>DBMTAuth.can(menu,'view');
    const preferred=inventoryPages[activePageId()];
    const stock=can('transactions')||can('stock'),prod=can('production');
    const menu=preferred && can(preferred) && (preferred!=='workorders'||stock) ? preferred :
      ['stock','transactions','production'].find(can);
    return menu ? {menu,stock,prod,scope:JSON.stringify([stock,prod,can('transactions')])} : null;
  }
  function display(next,changed=false,reason=''){
    const previous=status;
    status=next;
    const badge=el('inventory-sync-status');
    if(badge){
      const target=stockAccess?'재고':'생산일보';
      const label={off:'',checking:reason?target+' · '+reason:target+' 확인 중…',ready:target+' 최신 · '+lastOK,
        pending:target+' · '+(reason||'갱신 대기'),error:target+' 확인 실패 · 재시도'}[next];
      badge.hidden=next==='off';
      badge.dataset.state=next;
      badge.textContent=label;
      const hint=next==='pending'?'작업이 끝나면 자동으로 다시 확인합니다.':
        next==='error'?(reason||'서버 응답을 확인하지 못했습니다.')+' 자동 재시도 예정 · 눌러서 지금 확인':'눌러서 다시 확인';
      badge.title=(lastOK?'마지막 '+target+' 확인 '+lastOK+' · ':'')+hint;
      if(el('gs-status-badge'))el('gs-status-badge').hidden=next!=='off';
    }
    if(next!=='off' && (changed || next!==previous))inventorySyncRefreshPicker(changed);
  }
  function blocked(){
    if(productionWritePending)return '생산일보 저장 중';
    if(transactionWritePending)return '거래 저장 중';
    if(labelProductionRefreshPromise || inventoryRefreshPromise)return '자료 조회 중';
    if(el('stock-note-modal')?.open)return '비고 수정 중';
    if(el('stock-adjust-modal')?.classList.contains('hidden')===false)return '재고 정리 중';
    return '';
  }
  function refreshDraftBalances(){
    global.DBMTOutboundEdit?.refreshBalances();
    // These fields describe the selection. Never set an entered amount, price, or quantity.
    const single=el('t-stock-search'),key=el('t-stock-key')?.value;
    if(key && single && !_editTxnId && single!==document.activeElement){
      const item=getTxnStockSearchOptions(el('t-type')?.value==='사용'?'':key).find(s=>s.key===key);
      single.value=item?bulkOutboundStockLabel(item):'재고 변경 · 다시 선택해주세요';
    }
    const rows=[...document.querySelectorAll('#bulk-outbound-tbody tr')].filter(tr=>tr.querySelector('.bulk-out-key')?.value);
    if(rows.length){
      const selectedKeys=new Set(rows.map(tr=>tr.querySelector('.bulk-out-key').value));
      const byKey=new Map(bulkOutboundShipmentStockOptions(el('bulk-out-date').value,selectedKeys).map(row=>[row.key,row]));
      for(const tr of rows){
        const stock=byKey.get(tr.querySelector('.bulk-out-key').value);
        const input=tr.querySelector('.bulk-out-stock-input');
        tr.querySelector('.bulk-out-stock-cell').textContent=stock?Number(stock.stock).toFixed(2)+' KG':'재선택 필요';
        if(stock && input!==document.activeElement)input.value=bulkOutboundStockLabel(stock);
      }
    }
    global.DBMTBulkTransfer?.refreshBalances?.();
    const inputs=document.querySelectorAll('#prod-input-rows [id^="prod-in-sel-"][data-stock-key]');
    if(!_editProdId && inputs.length){
      const options=bulkOutboundStockOptions();
      for(const input of inputs){
        if(!input.dataset.stockKey || input===document.activeElement)continue;
        const sources=input.closest('.production-input-row')?._receiptStockSources;
        let available=options;
        if(sources){
          // An additional receipt can have the same display key but is not part of this draft.
          const keys=new Set(sources.map(stock=>stock.key));
          const selected=excludeSelectedProductionInputStock(options,input).filter(stock=>keys.has(stock.key));
          available=DBMTWorkOrderStockGroups.group(selected,transactions);
        }
        const stock=available.find(row=>row.key===input.dataset.stockKey);
        input.value=stock && stock.stock>0.01 ? getProdInputStockLabel(stock) : '재고 변경 · 다시 선택해주세요';
      }
    }
    for(const row of document.querySelectorAll('.wo-source-row')){
      const key=row.querySelector('.wo-stock-key')?.value;
      if(!key || row.dataset.carryLocked==='1' || row._sourceInputs?.some(input=>input._pdaPick))continue;
      const stock=findWorkOrderStock(key,row.querySelector('.wo-stock-search'),row._sourceStock);
      row.querySelector('.wo-source-summary').textContent=stock?workOrderStockLabel(stock):'재고 변경 · 다시 선택해주세요';
    }
  }
  function redrawList(){
    if(!refreshList || activePageId()!=='p-transactions' || !transactionListQueryActive)return;
    if(document.activeElement?.closest('#t-body') || document.querySelector('#t-body .txn-date-select-row:checked'))return;
    renderTransactions();
    refreshList=false;
  }
  function patchRows(original,ids,rows,positions){
    if(!Array.isArray(ids) || !Array.isArray(rows))throw Error('재고 변경 내역 누락');
    const changed=new Set(ids);
    if(ids.some(id=>typeof id!=='string') || rows.some(row=>row?.id==null || !changed.has(String(row.id))) ||
       new Set(rows.map(row=>String(row.id))).size!==rows.length)throw Error('재고 변경 내역 오류');
    if(!changed.size)return original;
    // Apply deletions first. Server positions preserve the exact tie-break
    // order even when the browser and PostgreSQL use different locales.
    const merged=original.filter(row=>!changed.has(String(row.id)));
    let last=-1;
    for(const row of [...rows].sort((a,b)=>positions?.[a.id]-positions?.[b.id])){
      const index=positions?.[row.id];
      if(!Number.isSafeInteger(index) || index<=last || index>merged.length)throw Error('재고 정렬 정보 불일치');
      merged.splice(index,0,row);
      last=index;
    }
    return merged;
  }
  function mergeChanges(data,rights,previous){
    if(!baseline || !previous || data.baseRevision!==previous || previous===data.revision)
      throw Error('재고 기준 버전 불일치');
    const times={...baseline.transactionRegistrationTimes};
    if(rights.stock){
      if(!Array.isArray(data.transactionIds))throw Error('거래 변경 내역 누락');
      for(const id of data.transactionIds)delete times[id];
    }
    return {
      transactions:rights.stock?patchRows(baseline.transactions,data.transactionIds,data.transactions,data.transactionPositions):null,
      prod:rights.prod?patchRows(baseline.prod,data.productionIds,data.prod,data.productionPositions):null,
      transactionRegistrationTimes:{...times,...data.transactionRegistrationTimes}
    };
  }
  function apply(data,rights){
    if((rights.stock ? !Array.isArray(data.transactions) : data.transactions!==null) ||
       (rights.prod ? !Array.isArray(data.prod) : data.prod!==null))throw Error('재고 조회 권한 또는 자료 형식이 바뀌었습니다.');
    const hadStock=stockSearchActivated && !stockSearchDirty && !stockRenderTimer;
    if(rights.stock){
      global.transactionRegistrationTimes = data.transactionRegistrationTimes || {};
      userTransactions=data.transactions.map(row=>({...row,date:String(row.date||'').replaceAll('/','-')}));
      transactions=[...EXCEL_TRANSACTIONS,...userTransactions];
      safeLocalStorageSet('dbmt_user_transactions',isSupabaseServerManagedLocalKey('dbmt_user_transactions')?'':JSON.stringify(userTransactions),true);
    }
    if(rights.prod){
      userProdEntries=data.prod;
      safeLocalStorageSet('dbmt_user_prod',isSupabaseServerManagedLocalKey('dbmt_user_prod')?'':JSON.stringify(userProdEntries),true);
    }
    markLocalCoreChanged({fromInventorySync:true});
    if(rights.stock){
      refreshDraftBalances();
      if(hadStock)renderStock();
      refreshList=transactionListQueryActive;
    }
    if(rights.prod && activePageId()==='p-production' && productionListQueryActive)renderProduction();
  }
  function cancel(){
    const prior=request;
    request=null;
    prior?.controller.abort();
  }
  function schedule(delay){
    clearTimeout(timer);
    if(running && !document.hidden)timer=setTimeout(retry,delay);
  }
  // Poll only the local guards while a write or dialog is holding the ledger.
  // A read started before a local change must never be shared by the next save.
  function localChanged(){
    if(!running)return;
    cancel();
    schedule(RESUME_MS);
    try{display('pending',false,blocked());}
    catch(error){console.warn('재고 대기 표시 실패',error);}
  }
  function failed(reason){
    failures++;
    schedule(Math.min(MAX_RETRY_MS,POLL_MS*2**Math.min(failures,3)));
    display('error',false,reason);
  }
  function check(background=false){
    if(!running)return;
    clearTimeout(timer);
    const rights=access();
    if(!rights){cancel();failed('로그인과 조회 권한을 확인해주세요.');return Promise.resolve(false);}
    stockAccess=rights.stock;
    if(navigator.onLine===false){cancel();failed('인터넷 연결을 확인해주세요.');return Promise.resolve(false);}
    if(blocked()){
      localChanged();
      return Promise.resolve(false);
    }
    if(request){
      if(!background)display('checking');
      return request.promise;
    }
    const core=localCoreRevision;
    const previous=scope===rights.scope && (baseline || renderedRevision===core) ? revision : null;
    const job=request={controller:new AbortController()};
    const timeout=setTimeout(()=>job.controller.abort(),20000);
    const slow=setTimeout(()=>{
      if(request===job)display('checking',false,'서버 응답 지연');
    },3000);
    if(!background || status!=='ready')display('checking');
    job.promise=(async()=>{
      try{
        const data=await sbRpc(incremental?'dbmt_erp_check_inventory_changes':'dbmt_erp_check_inventory',{
          p_token:session,p_menu:rights.menu,p_revision:previous
        },{signal:job.controller.signal});
        if(request!==job)return false;
        job.controller.signal.throwIfAborted();
        if(access()?.scope!==rights.scope || core!==localCoreRevision || blocked()){
          localChanged();return false;
        }
        if(!data?.ok || !data.revision || typeof data.unchanged!=='boolean' ||
           (data.unchanged && (data.delta || !previous || previous!==data.revision)))throw Error('재고 확인 실패');
        const changed=!data.unchanged || renderedRevision!==core;
        if(changed){
          try{
            const snapshot=data.unchanged?baseline:data.delta?mergeChanges(data,rights,previous):data;
            apply(incremental?structuredClone(snapshot):snapshot,rights);
            if(incremental)baseline=snapshot;
          }catch(error){
            // Never advance past an unusable patch. Force a full read next time.
            baseline=null;revision=null;renderedRevision=-1;
            throw error;
          }
        }
        redrawList();
        revision=data.revision;scope=rights.scope;renderedRevision=localCoreRevision;
        lastOK=new Date().toLocaleTimeString('ko-KR',{hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
        failures=0;
        display('ready',changed);
        schedule(global.DBMTSyncActivity?.idle()?IDLE_MS:POLL_MS);
        return true;
      }catch(error){
        if(request===job){
          if(error.name!=='AbortError')console.warn('재고 자동 확인 실패',error.message);
          failed(error.name==='AbortError' || error.code==='57014'?'서버 응답 시간이 초과됐습니다.':'');
        }
        return false;
      }finally{
        clearTimeout(slow);
        clearTimeout(timeout);
        if(request===job)request=null;
      }
    })();
    return job.promise;
  }
  // JSONB may return the same fields in a different order after the first save.
  function fingerprint(row){
    return JSON.stringify(row,(_,value)=>value && typeof value==='object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])) : value);
  }
  function watchEdit(kind,row){
    editSources.set(kind,{id:String(row.id),original:fingerprint(row)});
  }
  async function beforeSave(kind){
    if(!running){
      if(global.DBMTAuth?.isPersonal() && typeof SUPABASE_ENABLED_KEY!=='undefined' &&
         localStorage.getItem(SUPABASE_ENABLED_KEY)==='1'){
        toast('재고 확인이 준비되지 않았습니다. 로그인 상태를 확인해주세요.');return false;
      }
      return;
    }
    if(validating.has(kind))return false;
    validating.add(kind);
    const token=session;
    try{
      // A poll begun before the Save click cannot validate that click. Wait
      // for it, then take a fresh read. The server also checks at commit time.
      if(request)await request.promise;
      if(!running || token!==session || !await check() || !running || token!==session || blocked() || renderedRevision!==localCoreRevision ||
        status!=='ready' || !revision || access()?.scope!==scope){
        toast('최신 재고를 확인한 뒤 다시 저장해주세요. 입력 내용은 유지됩니다.');return false;
      }
      const editing=kind==='production'?_editProdId:kind==='single'?_editTxnId:null;
      if(editing){
        const rows=kind==='production'?userProdEntries:userTransactions;
        const row=rows.find(item=>String(item.id)===String(editing));
        const watched=editSources.get(kind);
        if(!row || (watched?.id===String(editing) && watched.original!==fingerprint(row))){
          alert('수정 중인 내역이 다른 곳에서 변경됐습니다. 입력 내용을 확인하고 목록에서 다시 열어주세요.');return false;
        }
      }
      return revision;
    }finally{validating.delete(kind);}
  }
  function retry(){
    if(!running || document.hidden)return;
    if(status==='pending' && blocked()){schedule(RESUME_MS);return;}
    void check(true);
  }
  function stop(){
    running=false;session='';revision=null;scope='';renderedRevision=-1;
    baseline=null;incremental=false;
    lastOK='';refreshList=false;editSources.clear();
    failures=0;clearTimeout(timer);cancel();display('off');
  }
  function start(login){
    stop();
    session=global.DBMTAuth?.getSessionToken();
    const rights=session && access();
    if(!rights)return;
    running=true;
    if(login?.inventoryRevision && Array.isArray(login.transactions) && Array.isArray(login.prod)){
      baseline=structuredClone({
        transactions:rights.stock?login.transactions:null,prod:rights.prod?login.prod:null,
        transactionRegistrationTimes:rights.stock?login.transactionRegistrationTimes:null
      });
      incremental=true;
      revision=login.inventoryRevision;scope=rights.scope;renderedRevision=localCoreRevision;
    }
    void check();
  }
  global.addEventListener('dbmt-sync-active',retry);
  global.addEventListener('focus',retry);
  global.addEventListener('online',retry);
  global.addEventListener('offline',()=>{if(running){cancel();failed('인터넷 연결을 확인해주세요.');}});
  document.addEventListener('visibilitychange',retry);
  global.DBMTInventorySync={start,stop,check,beforeSave,watchEdit,fingerprint,localChanged,state:()=>status,
    current:()=>!running?undefined:renderedRevision===localCoreRevision && status==='ready'?revision:false,
    enter:id=>{if(inventoryPages[id])void check();},
    conflict:localChanged};
})(window);
