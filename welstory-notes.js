/* Search registered delivery notes for the selected production output SKU. */
(function(){
  'use strict';
  const fields=new WeakMap();
  const normalize=value=>String(value??'').normalize('NFKC').replace(/\s+/gu,'').toLocaleLowerCase('ko-KR');
  const el=id=>document.getElementById(id);
  const noteInput=row=>el('prod-out-note-'+row);
  const token=()=>window.DBMTAuth?.getSessionToken?.()||'';
  let dialog,request=0,active=null,choices=[];

  function restore(input,id,productId){
    if(!input)return;
    if(id&&productId) fields.set(input,{spec:String(id),product:String(productId),note:input.value});
    else fields.delete(input);
  }
  function selectedId(input,productId){
    const link=input&&fields.get(input);
    return link&&String(productId)===link.product&&input.value===link.note ? link.spec : '';
  }
  function productFor(row){
    const name=el('prod-out-product-'+row)?.value.trim();
    if(!name)return null;
    return findLabelProductForProduction(name,el('prod-out-packunit-'+row)?.value,el('prod-out-product-id-'+row)?.value);
  }
  function sameTarget(){
    return active && token()===active.token && active.input.isConnected && noteInput(active.row)===active.input &&
      String(productFor(active.row)?.id||'')===active.product;
  }
  function close(){
    ++request;active=null;choices=[];
    if(dialog?.open)dialog.close();
  }
  function select(choice){
    if(!sameTarget()){close();return;}
    const input=active.input;
    input.value=choice.preset;
    restore(input,choice.spec_id,active.product);
    close();input.focus();
  }
  function render(){
    const query=normalize(el('wel-note-query').value);
    const found=choices.filter(p=>[p.preset,p.trader,...(p.aliases||[])].some(v=>normalize(v).includes(query)));
    const list=el('wel-note-results');
    list.replaceChildren();
    for(const choice of found){
      const button=document.createElement('button');
      button.type='button';button.className='btn btn-secondary';
      button.textContent=choice.trader ? choice.preset+' · '+choice.trader : choice.preset;
      button.addEventListener('click',()=>select(choice));
      list.append(button);
    }
    el('wel-note-status').textContent=found.length ? '' : query ? '검색 결과가 없습니다.' : '이 생산품에 등록된 납품 비고가 없습니다.';
  }
  function createDialog(){
    if(dialog)return;
    dialog=document.createElement('dialog');dialog.className='wel-note-dialog';dialog.setAttribute('aria-labelledby','wel-note-title');
    dialog.innerHTML='<div class="wel-note-head"><h3 id="wel-note-title">납품 비고 선택</h3><button type="button" class="btn btn-secondary btn-sm" id="wel-note-close">닫기</button></div>'+
      '<input type="search" id="wel-note-query" aria-label="거래처·등록 비고 검색" placeholder="거래처·등록 비고 검색" autocomplete="off">'+
      '<div id="wel-note-status" role="status"></div><div id="wel-note-results"></div>';
    document.body.append(dialog);
    el('wel-note-close').addEventListener('click',close);
    dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
    el('wel-note-query').addEventListener('input',()=>{if(!el('wel-note-query').disabled)render();});
    el('wel-note-query').addEventListener('keydown',event=>{
      if(event.isComposing)return;
      const first=el('wel-note-results').firstElementChild;
      if(first&&event.key==='ArrowDown'){event.preventDefault();first.focus();}
      if(first&&!first.nextElementSibling&&event.key==='Enter'){event.preventDefault();first.click();}
    });
  }
  async function open(row){
    const input=noteInput(row),product=productFor(row),session=token();
    if(!input||!product?.id){toast('먼저 등록된 생산품목을 선택해주세요.');return;}
    if(!session){toast('등록 비고를 검색하려면 개인 사용자로 로그인해주세요.');return;}
    createDialog();
    const version=++request;
    active={input,row,product:String(product.id),token:session};choices=[];
    el('wel-note-results').replaceChildren();
    const query=el('wel-note-query');
    query.value='';query.disabled=true;
    el('wel-note-status').textContent='등록 비고를 불러오는 중입니다.';
    if(!dialog.open)dialog.showModal();
    try{
      const res=await sbRpc('dbmt_erp_get_welstory_presets',{p_token:session});
      if(version!==request)return;
      if(!sameTarget()){close();return;}
      if(!res?.ok||!Array.isArray(res.presets))throw new Error(res?.message||'등록 비고를 불러오지 못했습니다.');
      choices=res.presets.filter(p=>String(p.sales_product_id)===active.product&&p.spec_id&&p.preset)
        .sort((a,b)=>a.preset.localeCompare(b.preset,'ko'));
      query.disabled=false;render();query.focus();
    }catch(error){
      if(version!==request)return;
      if(!sameTarget()){close();return;}
      el('wel-note-status').textContent=error.message||'등록 비고를 불러오지 못했습니다.';
    }
  }
  function invalidate(input){if(input)fields.delete(input);}
  function permissionChanged(){if(active&&!sameTarget())close();}
  window.DBMTWelstoryNotes={open,restore,selectedId,invalidate,permissionChanged};
})();
