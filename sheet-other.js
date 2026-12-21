// Single-record editors keep the original form, picker, permission checks and save path.
(function(root){
  'use strict';
  const sheet=root.DBMTSheet;
  if(!sheet)return;
  const definitions=[
    {
      panel:'#p-product-specs', menu:'product_specs', prefix:'spec-', body:'#spec-rows',
      save:'#spec-save', edit:'button[data-action="edit"]', reset:'.spec-editor-heading button',
      columns:['trader','distribution-choice','material','brand','origin','cutting','inner-packaging','outer-packaging','monthly-usage','price-kg','price-box','note'],
      paste:'브랜드부터 비고까지', editing:p=>p.querySelector('#spec-editor-title').textContent.includes('수정')
    },
    {
      panel:'#p-prices', menu:'prices', prefix:'pr-', body:'#price-body',
      save:'#pr-form-card button[onclick^="savePrice("]', edit:'button[onclick^="editPrice("]', reset:'button[onclick^="cancelEditPrice("]',
      columns:['product','origin','trader','price'],
      paste:'등록 품목명부터 단가까지', editing:p=>p.querySelector('#pr-edit-idx').value!=='-1'
    },
    {
      panel:'#p-expense', menu:'expenses', prefix:'exp-', body:'#exp-body',
      save:'#exp-add-btn', edit:'button[onclick^="editExpense("]', reset:'button[onclick^="clearExpenseForm("]',
      columns:['date','paytype','storetype','store','category','item','amount','note'],
      paste:'품목/내용부터 비고까지', editing:p=>p.querySelector('#exp-edit-banner').style.display!=='none'
    }
  ];
  function register(def){
    let events, revision=0;
    const fields=p=>def.columns.map(key=>p.querySelector('#'+def.prefix+key));
    const can=action=>root.DBMTAuth?.isPersonal() && root.DBMTAuth.can(def.menu,action);
    const advance=()=>{revision++;};
    function hasDraft(el){
      if(el.tagName==='SELECT')return el.selectedIndex>0;
      if(el.type==='date')return el.value&&(typeof today==='undefined'||el.value!==today);
      return Boolean(el.value);
    }
    function toggle(p,enabled){
      events?.abort();
      p.querySelector('.sheet-record-help')?.remove();
      const form=p.querySelector(def.save)?.closest('#spec-editor,.card');
      if(!form)return;
      form.classList.toggle('sheet-record-editor',enabled);
      if(!enabled)return;
      advance();
      events=new AbortController();
      const {signal}=events;
      const help=document.createElement('p');
      help.className='sheet-record-help';
      help.textContent='한 건씩 저장 · '+def.paste+' 한 줄 붙여넣기 · 목록에서 칸을 더블클릭하면 수정 화면이 열립니다.';
      form.querySelector('.spec-editor-heading,.form-row').before(help);
      // Starting a different record invalidates undo, even when both records have identical values.
      p.addEventListener('click',event=>{
        if(event.target.closest([def.edit,def.reset,'#spec-rows [data-action="copy"]','[onclick^="prefillFromPdf("]'].join(',')))advance();
      },{signal,capture:true});
      form.addEventListener('reset',advance,{signal});
      p.addEventListener('dblclick',event=>{
        if(event.defaultPrevented||event.target.closest('button,input,select,a,label')||!can('update'))return;
        const cell=event.target.closest(def.body+' td');
        if(!cell||cell.cellIndex>=def.columns.length)return;
        const edit=cell.parentElement.lastElementChild.querySelector(def.edit);
        if(!edit||edit.disabled||!edit.getClientRects().length||edit.closest('[inert],[aria-hidden=true]'))return;
        const controls=fields(p);
        if(controls.some(hasDraft)&&!root.confirm('입력 중인 내용을 목록의 수정 항목으로 교체할까요?'))return;
        edit.click();
        const target=controls[cell.cellIndex];
        target.focus();
        if(target.type==='text')target.select();
      },{signal});
    }
    sheet.register({
      panel:def.panel,onToggle:toggle,
      grids(p){
        const row=fields(p);
        const custom=p.querySelector('#spec-distribution');
        if(custom&&!custom.hidden)row.splice(2,0,custom);
        const writable=can(def.editing(p)?'update':'create');
        const identity=revision+'/'+(p.querySelector('#spec-material-product-id')?.value||'');
        return [{
          rows:[row],save:writable?p.querySelector(def.save):null,
          identity:()=>identity,
          nativeKeys:el=>el.id==='spec-material'||el.id==='exp-store',
          canFill:el=>writable&&el.matches('input[type=number],input:not([type])')&&!el.readOnly,
          allowNegative:el=>el.id==='exp-amount',
          validate(el,value){
            if(el.id==='pr-product'&&value&&!root.getCanonicalPriceProductName(value))return '품목관리에 등록된 품목명을 사용하세요.';
          }
        }];
      }
    });
  }
  definitions.forEach(register);
})(window);
