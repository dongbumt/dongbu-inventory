/* One uncertain sale per form and signed-in user. Replay uses the same IDs. */
(function(){
  'use strict';
  const inFlight=new Set();

  function requestKey(scope){
    if(!['single','bulk'].includes(scope))throw new Error('출고 입력 화면을 확인해주세요.');
    const user=window.DBMTAuth?.auditIdentity?.()?.userId;
    return user ? 'dbmt_raw_outbound_'+scope+'_'+user : '';
  }
  function pending(scope){
    const key=requestKey(scope);
    return key ? JSON.parse(sessionStorage.getItem(key)||'null') : null;
  }
  function applyReceipt(request,result){
    const ids=result?.transactionIds ?? request.rows.map(row=>row.id);
    if(result?.ok!==true || result.transactions!==request.rows.length || !Array.isArray(ids) || !ids.length
       || new Set(ids).size!==ids.length || !Array.isArray(result.rows)){
      throw new Error('서버 출고 저장 응답을 확인할 수 없습니다.');
    }
    const remaining=new Set(ids);
    for(const row of result.rows){
      if(row?.type!=='출고' || !remaining.delete(String(row.id)))throw new Error('출고 행을 확인할 수 없습니다.');
    }
    if(remaining.size && result.alreadySaved!==true)throw new Error('일부 출고 행의 저장 결과를 확인할 수 없습니다.');
    const replace=new Set([...ids,...request.rows.map(row=>row.id)]);
    userTransactions=userTransactions.filter(row=>!replace.has(String(row.id))).concat(result.rows);
    transactions=[...EXCEL_TRANSACTIONS,...userTransactions];
    markLocalCoreChanged();
    safeLocalStorageSet('dbmt_user_transactions',JSON.stringify(userTransactions),true);
    if(!result.alreadySaved)recordTransactionChange(result.rows);
  }
  async function send(scope,key,token,request,retrying){
    if(inFlight.has(key))throw new Error('출고를 저장 중입니다.');
    inFlight.add(key);
    transactionWritePending++;
    try{
      const result=await sbRpc(request.revision?'dbmt_erp_create_outbound_batch_checked':'dbmt_erp_create_outbound_batch',{
        ...(request.revision?{p_revision:request.revision}:{}),
        p_token:token,p_request_id:request.id,p_rows:request.rows
      });
      if(result?.code==='inventory_changed')globalThis.DBMTInventorySync?.conflict();
      if(result?.ok===false)throw Object.assign(new Error(result.message||'출고를 저장할 수 없습니다.'),{code:result.code,rejected:true});
      if(requestKey(scope)!==key || DBMTAuth.getSessionToken()!==token)throw new Error('로그인 상태가 변경되었습니다.');
      applyReceipt(request,result);
      sessionStorage.removeItem(key);
      return result;
    }catch(error){
      const denied=['permission_denied','session_expired','42501','28000'].includes(error.code) || [401,403].includes(error.status);
      const rejected=error.rejected || (error.code && error.status>=400 && error.status<500 && error.status!==408);
      if(rejected && !(retrying && denied)){
        sessionStorage.removeItem(key);
        throw error;
      }
      throw new Error('이전 출고의 저장 결과를 확인해주세요. 다시 저장하면 같은 요청으로 확인합니다. '+error.message);
    }finally{
      transactionWritePending--;
      inFlight.delete(key);
    }
  }
  async function submit(scope,rows,revision){
    const token=personalServerWriteToken('transactions','create');
    const key=requestKey(scope);
    if(!key)throw new Error('개인 사용자로 로그인해주세요.');
    if(pending(scope))throw new Error('이전 출고의 저장 결과를 먼저 확인해주세요.');
    const id=crypto.randomUUID();
    const request={id,revision,rows:rows.map((row,i)=>({...row,id:'tx_rawout_'+id+'_'+(i+1)}))};
    sessionStorage.setItem(key,JSON.stringify(request));
    return send(scope,key,token,request,false);
  }
  function retry(scope){
    const key=requestKey(scope),request=pending(scope);
    if(!request)return null;
    return send(scope,key,personalServerWriteToken('transactions','create'),request,true);
  }
  window.DBMTRawOutboundSave={pending,submit,retry};
})();
