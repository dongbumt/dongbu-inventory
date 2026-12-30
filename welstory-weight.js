// Mount the isolated editor only when a permitted user opens the ERP tab.
(function(root){
  'use strict';
  const panel=()=>document.getElementById('p-welstory-weight');
  let bundle=null, session=null;

  function access(){
    const auth=root.DBMTAuth;
    if(!auth?.isPersonal() || !auth.can('welstory_weight','view'))return null;
    const token=auth.getSessionToken();
    if(!token)return null;
    const canEdit=auth.can('welstory_weight','create') && auth.can('welstory_weight','update');
    return {
      token,user:auth.auditIdentity().userId,canEdit,
      canImport:canEdit && auth.can('welstory_management','view'),
      canSend:canEdit && auth.can('welstory_weight','apiSend'),
      canDelete:canEdit && auth.can('welstory_weight','delete')
    };
  }

  function current(s){
    const rights=access();
    return s && s===session && rights && Object.keys(rights).every(key=>rights[key]===s[key]);
  }

  function clear(){
    const old=session;
    session=null;
    old?.controller.abort();
    try{old?.unmount?.();}finally{panel()?.replaceChildren();}
  }

  function notice(message,retry=false){
    const card=document.createElement('div');
    card.className='card';
    card.setAttribute('role','status');
    card.textContent=message;
    if(retry){
      const button=document.createElement('button');
      button.className='btn btn-secondary';
      button.type='button';
      button.textContent='다시 불러오기';
      button.onclick=open;
      card.append(' ',button);
    }
    panel().replaceChildren(card);
  }

  function loadBundle(){
    if(root.DBMTWelstoryWeightUI?.mount)return Promise.resolve();
    if(!bundle)bundle=new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src='welstory-weight-ui.js?v=20261230shipweight1';
      script.onload=()=>root.DBMTWelstoryWeightUI?.mount ? resolve() : reject();
      script.onerror=()=>reject();
      document.head.append(script);
    }).finally(()=>{bundle=null;});
    return bundle;
  }

  async function request(s,body){
    if(!current(s))throw new Error('사용자 권한이 변경되었습니다.');
    const action=body.action;
    const allowed=action==='list' || (s.canEdit && (
      (action==='dispatch' && s.canImport) ||
      ['save','saveMaster','saveMasterSites','importMasterRows','updateMasterGroupContacts','setMasterActive'].includes(action) ||
      (s.canSend && ['send','verify','refresh'].includes(action)) ||
      (s.canDelete && ['delete','deleteMaster'].includes(action))
    ));
    if(!allowed)throw new Error('실중량조정 작업 권한이 없습니다.');

    let response,data;
    try{
      response=await fetch(SUPABASE_URL+'/functions/v1/welstory-weight',{
        method:'POST',cache:'no-store',
        signal:AbortSignal.any([s.controller.signal,AbortSignal.timeout(75000)]),
        headers:{apikey:SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+SUPABASE_PUBLISHABLE_KEY,'Content-Type':'application/json'},
        body:JSON.stringify({...body,p_token:s.token})
      });
      data=await response.json();
    }catch(_){
      throw new Error(action==='send'
        ? '메일 발송 결과를 확인하지 못했습니다. 다시 발송하기 전에 전송이력을 새로고침해주세요.'
        : '서버 응답을 확인하지 못했습니다. 새로고침 후 처리 결과를 확인해주세요.');
    }
    if(!current(s))throw new Error('사용자 권한이 변경되었습니다.');
    if(response.status===401 || response.status===403){
      clear();
      notice('실중량조정 권한과 로그인 상태를 확인해주세요.',true);
      throw new Error('접근 권한을 다시 확인해주세요.');
    }
    if(!response.ok || !data || data.error)throw new Error(data?.error || '요청을 처리하지 못했습니다.');
    return data;
  }

  async function open(){
    if(!panel()?.classList.contains('active') || current(session))return;
    clear();
    const rights=access();
    if(!rights)return;
    const s=session={...rights,controller:new AbortController()};
    notice('실중량조정 화면을 불러오는 중입니다.');
    try{
      await loadBundle();
      if(!current(s))return;
      if(!panel().classList.contains('active')){clear();return;}
      const host=document.createElement('div');
      panel().replaceChildren(host);
      s.unmount=root.DBMTWelstoryWeightUI.mount(host,{
        request:body=>request(s,body),canEdit:s.canEdit,canSend:s.canSend,
        canManage:s.canEdit,canDelete:s.canDelete,canImport:s.canImport
      });
    }catch(_){
      if(!current(s))return;
      clear();
      notice('실중량조정 화면을 열지 못했습니다.',true);
    }
  }

  function applyPermissions(){
    if(!session || !current(session)){
      clear();
      if(access() && panel()?.classList.contains('active'))void open();
    }
  }
  root.DBMTWelstoryWeight=Object.freeze({open,applyPermissions});
})(window);
