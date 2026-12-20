// Edit one output in the list without loading or submitting the production form.
(function(root){
  'use strict';
  const body=document.getElementById('prod-body');
  const token=()=>root.DBMTAuth?.getSessionToken?.()||'';
  const allowed=()=>token() && DBMTAuth.can('production','view') && DBMTAuth.can('production','update');
  let draft=null;

  function editing(id){
    return draft?.id===String(id) && draft.token===token() && draft.editor.isConnected;
  }

  function buttonHtml(entry,out,index){
    if(!entry._isUser || !allowed())return '';
    const active=editing(entry.id) && draft.index===index && draft.previous.stockRowId===out.stockRowId;
    if(active)draft.focused=draft.editor.contains(document.activeElement);
    return `<button type="button" class="btn btn-secondary btn-sm prod-output-note-edit" data-entry-id="${htmlEscape(entry.id)}"
      data-index="${index}" ${active?'data-editing':''} title="생산품 비고 수정">비고 수정</button>`;
  }

  function showEditor(button,editor){
    button.disabled=true;
    button.closest('tr').querySelector('.prod-output-note').replaceChildren(editor);
  }

  // Inventory sync can rebuild the list mid-edit. Keep the input and its original
  // snapshot together, so a concurrent edit cannot silently become our baseline.
  function restore(){
    if(!draft)return;
    const button=body.querySelector('.prod-output-note-edit[data-editing]');
    if(!button){draft=null;return;}
    showEditor(button,draft.editor);
    if(draft.focused)draft.input.focus({preventScroll:true});
  }

  function open(button){
    if(!allowed() || productionWritePending)return;
    if(draft?.editor.isConnected && draft.token===token()){
      draft.input.focus();
      toast('입력 중인 비고를 먼저 저장하거나 취소해주세요.');
      return;
    }
    const id=button.dataset.entryId,index=Number(button.dataset.index);
    if(String(_editProdId)===id){toast('위에서 수정 중인 생산일보를 먼저 저장하거나 초기화해주세요.');return;}
    const out=userProdEntries.find(e=>String(e.id)===id)?.outputs?.[index];
    if(!out){toast('생산일보 목록을 새로고침해주세요.');return;}
    const editor=document.createElement('div');
    editor.className='prod-output-note-editor';
    editor.innerHTML=`<input class="prod-output-note-input" type="text" aria-label="생산품 비고" placeholder="생산품 비고" autocomplete="off">
      <button type="button" class="btn btn-primary btn-sm prod-output-note-save">저장</button>
      <button type="button" class="btn btn-secondary btn-sm prod-output-note-cancel">취소</button>`;
    const input=editor.querySelector('input');
    input.value=String(out.note||out.stockNote||'');
    const current=draft={id,index,previous:structuredClone(out),token:token(),input,editor};
    const cancel=()=>{
      if(draft!==current || input.disabled)return;
      draft=null;
      renderProduction();
    };
    input.onkeydown=event=>{
      if(event.isComposing || event.keyCode===229 || !['Enter','Escape'].includes(event.key))return;
      event.preventDefault();
      event.stopPropagation();
      if(event.key==='Enter')save(current);
      else cancel();
    };
    editor.querySelector('.prod-output-note-save').onclick=()=>save(current);
    editor.querySelector('.prod-output-note-cancel').onclick=cancel;
    showEditor(button,editor);
    input.focus();
  }

  async function save(current){
    const {id,index,input,editor,previous}=current;
    if(current!==draft || input.disabled)return;
    if(!allowed() || !editing(id)){draft=null;renderProduction();toast('로그인과 생산일보 수정 권한을 확인해주세요.');return;}
    const next=input.value.trim();
    if(next===String(previous.note||previous.stockNote||'').trim()){draft=null;renderProduction();return;}
    if(next.length>160){toast('생산품 비고는 160자 이내로 입력해주세요.');input.focus();return;}
    if(String(_editProdId)===id || productionWritePending || transactionWritePending || inventoryRefreshPromise || labelProductionRefreshPromise){
      toast('진행 중인 수정이나 조회를 마친 뒤 다시 저장해주세요.');return;
    }
    const controls=editor.querySelectorAll('input,button');
    controls.forEach(c=>c.disabled=true);
    productionWritePending++;
    try{
      const result=await sbRpc('dbmt_erp_save_production_output_note',{
        p_token:current.token,p_id:id,p_index:index,p_previous:previous,p_note:next
      });
      if(token()!==current.token)return;
      if(!result?.ok)throw new Error(result?.message||'생산품 비고를 저장하지 못했습니다.');
      if(String(result.entry?.id)!==id || result.entry.outputs?.[index]?.note!==next){
        throw new Error('저장 결과를 확인할 수 없습니다. 생산일보 목록을 새로고침해주세요.');
      }
      userProdEntries=userProdEntries.map(e=>String(e.id)===id ? result.entry : e);
      const receipt=result.rows?.[0];
      if(receipt){
        userTransactions=userTransactions.map(t=>String(t.id)===String(receipt.id) ? receipt : t);
        transactions=[...EXCEL_TRANSACTIONS,...userTransactions];
        safeLocalStorageSet('dbmt_user_transactions',isSupabaseServerManagedLocalKey('dbmt_user_transactions')?'':JSON.stringify(userTransactions),true);
      }
      markLocalCoreChanged();
      safeLocalStorageSet('dbmt_user_prod',isSupabaseServerManagedLocalKey('dbmt_user_prod')?'':JSON.stringify(userProdEntries),true);
      draft=null;
      renderProduction();
      toast('생산품 비고를 저장했습니다.');
    }catch(error){
      if(token()===current.token)toast(String(error?.message||error));
    }finally{
      productionWritePending--;
      controls.forEach(c=>c.disabled=false);
    }
  }

  body.addEventListener('click',event=>{
    const button=event.target.closest('.prod-output-note-edit');
    if(button)open(button);
  });
  root.DBMTProductionOutputNote={buttonHtml,restore,editing};
})(window);
