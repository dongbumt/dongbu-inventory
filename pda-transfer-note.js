// A transfer note belongs to an existing movement, never to the stock or scan.
(function(global){
  'use strict';
  const dialog=document.getElementById('txn-pda-move-note-dialog');
  const fieldset=dialog.querySelector('fieldset');
  const input=document.getElementById('txn-pda-move-note');
  const context=document.getElementById('txn-pda-move-context');
  const scope=document.getElementById('txn-pda-move-scope');
  const error=document.getElementById('txn-pda-move-error');
  let editing=null;

  function session(){
    const auth=global.DBMTAuth;
    return auth?.isPersonal() && auth.can('transactions','view') && auth.can('transactions','update')
      && document.getElementById('p-transactions')?.classList.contains('active')
      && localStorage.getItem(SUPABASE_ENABLED_KEY)==='1' && auth.getSessionToken();
  }
  function checkSession(){
    if(dialog.open && editing && editing.token!==session())dialog.close();
  }
  function originals(id){
    const rows=id.startsWith('pda-summary:') ? findPdaTransactionSummary(id)?._pdaSummaryRows
      : userTransactions.filter(row=>String(row.id)===id);
    if(!rows?.length || !rows.every(DBMTPdaTransactionSummary.isTransfer))return [];
    return rows;
  }
  function open(id){
    if(dialog.open)return;
    const token=session();
    if(!token){toast('로그인 상태와 거래내역 수정 권한을 확인해주세요.');return;}
    const rows=originals(String(id)),first=rows[0];
    if(!first || rows.some(row=>(row.note??'')!==(first.note??''))){
      toast('이동 내역을 다시 조회해주세요.');return;
    }
    const boxes=DBMTPdaTransactionSummary.countBoxes(rows);
    const kg=rows.reduce((sum,row)=>sum+Math.round(Number(row.weight)*100),0)/100;
    context.textContent=[first.date,first.product,first.lot && '이력번호 '+first.lot].filter(Boolean).join(' · ')+'\n'+
      [DBMTStockLocations.transactionLabel(first),boxes+'박스',kg.toFixed(2)+' KG'].join(' · ');
    scope.textContent=(rows.length>1?'선택한 묶음의 이동 '+rows.length+'건에 모두 적용합니다.\n':
      boxes>1?'이동 1건에 포함된 '+boxes+'박스에 함께 적용합니다.\n':'')+
      '빈칸으로 저장하면 이동 비고만 지워지고 재고 비고는 유지됩니다.';
    editing={id:String(id),token,note:first.note??'',
      snapshots:new Map(rows.map(row=>[String(row.id),DBMTInventorySync.fingerprint(row)]))};
    input.value=editing.note;
    error.textContent='';
    fieldset.disabled=false;
    dialog.showModal();
    input.select();
  }
  async function save(event){
    event.preventDefault();
    const draft=editing;
    if(!draft || !dialog.open || fieldset.disabled)return;
    if(draft.token!==session()){dialog.close();return;}
    const note=input.value.trim();
    if(note===draft.note){dialog.close();return;}
    error.textContent='';
    fieldset.disabled=true;
    try{
      const revision=await DBMTInventorySync.beforeSave('pda-transfer-note');
      if(!dialog.open || editing!==draft || session()!==draft.token)return;
      if(!revision)throw Error('최신 재고를 확인한 뒤 다시 저장해주세요.');
      const rows=originals(draft.id);
      if(rows.length!==draft.snapshots.size || rows.some(row=>draft.snapshots.get(String(row.id))!==DBMTInventorySync.fingerprint(row))){
        throw Error('이동 내역이 변경되었습니다. 목록에서 다시 열어주세요.');
      }
      const ids=[...draft.snapshots.keys()];
      transactionWritePending++;
      try{
        const result=assertPersonalServerResult(await sbRpc('dbmt_erp_update_pda_transfer_note',{
          p_token:draft.token,p_ids:ids,p_expected_note:draft.note,p_note:note,p_revision:revision
        }),'이동 비고를 저장하지 못했습니다.');
        if(session()!==draft.token || editing!==draft || !dialog.open)return;
        if(result.updatedCount!==ids.length || result.note!==note)throw Error('저장 결과를 확인할 수 없습니다. 다시 조회해주세요.');
        userTransactions=userTransactions.map(row=>draft.snapshots.has(String(row.id))?{...row,note}:row);
        transactions=[...EXCEL_TRANSACTIONS,...userTransactions];
        markLocalCoreChanged();
        safeLocalStorageSet('dbmt_user_transactions',JSON.stringify(userTransactions),true);
        dialog.close();
        renderTransactions();
        renderPdaTransactionDetails();
        toast('PDA 이동 비고 '+ids.length+'건을 저장했습니다.');
      }finally{transactionWritePending--;}
    }catch(e){
      if(editing===draft && dialog.open)error.textContent=String(e?.message||'이동 비고를 저장하지 못했습니다.');
    }finally{
      if(editing===draft)fieldset.disabled=false;
      checkSession();
    }
  }
  dialog.querySelector('form').addEventListener('submit',save);
  dialog.addEventListener('cancel',event=>{if(fieldset.disabled)event.preventDefault()});
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    editing=null;
    input.value=context.textContent=scope.textContent=error.textContent='';
  });
  global.DBMTPdaTransferNote=Object.freeze({open,checkSession});
})(window);
