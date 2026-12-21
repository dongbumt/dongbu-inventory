// Keep the original editors, stock/label identities, picker callbacks and save buttons.
(function(root){
  'use strict';
  const sheet=root.DBMTSheet;
  if(!sheet)return;
  const fields=(p,ids)=>[ids.split(' ').map(id=>p.querySelector('#'+id))];
  const rows=(p,selector)=>Array.from(p.querySelectorAll(selector),row=>
    Array.from(row.querySelectorAll('input:not([type="hidden"])')));
  const editingId=()=>typeof _editProdId==='undefined'?null:_editProdId;
  const nativeKeys=el=>el.matches('[data-picker-context], select, [type="date"]');
  function validate(el,value){
    if(value!==''&&el.matches('[id^="prod-in-qty-"],[id^="prod-out-qty-"],.wo-input-weight')&&Number(value)<=0)
      return '중량은 0보다 큰 숫자로 입력해 주세요.';
  }
  function productionIdentity(el){
    const row=el.closest('.production-entry-row');
    const picker=row?.querySelector('[data-picker-context]');
    return JSON.stringify([editingId(),
      picker?.dataset.stockKey,picker?.dataset.stockArrivalDate,
      row?.querySelector('[id^="prod-out-product-id-"]')?.value,
      row?.querySelector('[id*="-stock-row-id-"]')?.value]);
  }
  function allowProductionFill(el){
    if(el.matches('input[type="number"],#prod-note'))return true;
    if(!el.id.startsWith('prod-out-note-'))return false;
    // Edits to a linked delivery memo invalidate its saved specification.
    const productId=el.closest('.production-output-row').querySelector('[id^="prod-out-product-id-"]').value;
    return !root.DBMTWelstoryNotes?.selectedId(el,productId);
  }

  // Open the same confirmed edit as the subtotal's 수정 button. Match the
  // displayed position, since several receipt rows may be shown as one.
  function editQuantity(event){
    const cell=event.target.closest('td.prod-list-quantity');
    if(!cell||cell.closest('.subtotal-row'))return;
    const row=cell.closest('tr');
    let index=0,subtotal=row.nextElementSibling;
    for(let prev=row.previousElementSibling;prev&&!prev.matches('.subtotal-row');prev=prev.previousElementSibling)index++;
    while(subtotal&&!subtotal.matches('.subtotal-row'))subtotal=subtotal.nextElementSibling;
    const edit=subtotal?.querySelector('button[onclick^="openEditProdEntry("]');
    if(!edit||!edit.getClientRects().length||edit.matches(':disabled')||edit.closest('[inert]'))return;
    const measures=Array.from(row.querySelectorAll('.prod-list-quantity'));
    const column=measures.indexOf(cell);
    const out=column>=2||(measures.length===2&&row.querySelector('.prod-output-note'));
    const side=out?'out':'in',field=column%2?'qty':'box-count';
    const selector='#prod-'+side+'-'+field+'-'+(index+1);
    const previous=document.querySelector(selector);
    edit.click();
    const target=document.querySelector(selector);
    if(!target||target===previous||target.matches(':disabled,[readonly]'))return;
    target.focus();
    target.select();
  }

  let cleanup;
  function toggleProduction(p,enabled){
    cleanup?.();
    cleanup=null;
    if(!enabled)return;
    const inputs=p.querySelector('#prod-input-rows'),outputs=p.querySelector('#prod-output-rows');
    const actions=p.querySelector('button[onclick="saveProdEntry()"]')?.closest('.btn-row');
    const history=p.querySelector('#prod-body');
    if(!inputs||!outputs||!actions)return;
    const heading=inputs.closest('.card')?.querySelector('.card-title');
    const caption=Array.from(heading?.childNodes||[]).find(n=>n.nodeType===Node.TEXT_NODE&&n.data.trim());
    const originalTitle=caption?.data;
    const summary=document.createElement('div'),hint=document.createElement('div');
    summary.className='sheet-prod-totals';
    hint.className='sheet-prod-hint';
    hint.textContent='박스수 또는 중량을 두 번 누르면 수정 확인 후 해당 입력 칸으로 이동합니다.';
    actions.before(summary);
    history?.closest('.tbl-wrap')?.before(hint);
    const total=(block,side)=>Array.from(block.querySelectorAll('[id^="prod-'+side+'-qty-"]'))
      .reduce((sum,el)=>sum+Math.max(0,el.valueAsNumber||0),0);
    function update(){
      if(caption){
        const title=editingId()!=null?'생산일보 수정':originalTitle;
        if(caption.data!==title)caption.data=title;
      }
      const a=total(inputs,'in'),b=total(outputs,'out');
      const loss=a&&b?(a-b).toFixed(2)+' kg ('+((a-b)/a*100).toFixed(1)+'%)':'—';
      const line='투입 '+a.toFixed(2)+' kg　·　생산 '+b.toFixed(2)+' kg　·　로스 '+loss;
      if(summary.textContent!==line)summary.textContent=line;
    }
    const observer=new MutationObserver(update);
    for(const block of [inputs,outputs])observer.observe(block,{childList:true});
    p.addEventListener('input',update);
    p.addEventListener('focusin',update);
    history?.addEventListener('dblclick',editQuantity);
    update();
    cleanup=()=>{
      observer.disconnect();
      p.removeEventListener('input',update);
      p.removeEventListener('focusin',update);
      history?.removeEventListener('dblclick',editQuantity);
      if(caption)caption.data=originalTitle;
      summary.remove();
      hint.remove();
    };
  }
  sheet.register({
    panel:'#p-production',
    onToggle:toggleProduction,
    grids:p=>{
      const options={nativeKeys,validate,identity:productionIdentity,canFill:allowProductionFill,
        save:p.querySelector('button[onclick="saveProdEntry()"]')};
      return [
        {...options,rows:fields(p,'prod-date prod-job-no prod-note prod-job-type')},
        {...options,rows:rows(p,'.production-input-row')},
        {...options,rows:rows(p,'.production-output-row')}
      ];
    }
  });
  sheet.register({
    panel:'#p-workorders',
    grids:p=>{
      const options={nativeKeys,validate,save:p.querySelector('#wo-save-btn'),
        canFill:el=>el.matches('.wo-input-box-count,.wo-input-weight,#wo-title,#wo-grade,#wo-ingredients'),
        identity:el=>JSON.stringify([p.querySelector('#wo-edit-id')?.value,p.querySelector('#wo-label-product-id')?.value,
          el.closest('.wo-source-row')?.querySelector('.wo-stock-key')?.value])};
      return [
        {...options,rows:fields(p,'wo-date wo-title wo-product')},
        {...options,rows:rows(p,'.wo-source-row')},
        {...options,rows:fields(p,'wo-label-size wo-origin wo-grade wo-mfgdate wo-expdate wo-temptype wo-itemno wo-ingredients')}
      ];
    }
  });
})(window);
