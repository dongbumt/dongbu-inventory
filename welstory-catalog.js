(function(root){
  'use strict';
  const model=root.DBMTWelstoryCatalogModel;
  const host=()=>document.getElementById('p-welstory-catalog');
  const field=name=>host().querySelector('[data-wc="'+name+'"]');
  const token=()=>root.DBMTAuth?.getSessionToken()||'';
  const can=action=>root.DBMTAuth?.isPersonal()&&root.DBMTAuth.can('welstory_management',action);
  const revision=()=>typeof localCoreRevision==='undefined'?null:localCoreRevision;
  const state={session:'',serial:0,data:null,revision:null,editor:null,busy:false,editable:false};
  const kg=value=>value.toLocaleString('ko-KR',{maximumFractionDigits:2})+' kg';
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const button=(action,label,attr='')=>'<button type="button" class="btn btn-sm btn-secondary" data-action="'+action+'" '+attr+'>'+label+'</button>';
  const description=p=>[p.productCode,p.brand,p.origin,p.grade,p.packunit,p.isActive===false?'중지':''].filter(Boolean).join(' · ');
  let review;
  const products=()=>state.editor?.draft?.products||state.data.products;
  const product=id=>products().find(p=>String(p.id)===id);
  const productName=link=>product(link.product_id)?.name||link.product_name||link.product_id;
  const words=query=>query.trim().split(/\s+/).map(model.key);
  function status(msg='',error=false){
    const box=field('dialog').open?field('feedback'):field('status');
    box.textContent=msg;
    box.classList.toggle('error',error);
  }
  function mount(){
    if(field('rows'))return;
    host().innerHTML=`
      <section class="card ws-card">
        <div class="section-header">
          <div class="card-title"><div class="ct-bar"></div>납품품목정보</div>
          <div class="wc-actions">${button('refresh','새로고침')}
            ${button('suggest','자동 매칭','data-wc="suggest" hidden')}
            <button type="button" class="btn btn-primary btn-sm" data-wc="create" data-action="create" hidden>+ 품목 등록</button></div>
        </div>
        <div class="wc-filters">
          <label>통합검색<input type="search" data-wc="query" placeholder="품목코드·품목명·규격·ERP 품목·재고 비고"></label>
          <label>단위<select data-wc="unit-filter"><option value="">전체 단위</option></select></label>
          <label>재고 연결<select data-wc="filter"><option value="">전체</option><option value="no">미연결</option><option value="yes">연결 완료</option></select></label>
          ${button('reset','검색 초기화')}
        </div>
        <div class="wc-summary"><span data-wc="count"></span><span class="ws-message" data-wc="status" role="status"></span></div>
        <div class="ws-table-wrap wc-list"><table aria-label="삼성웰스토리 납품품목정보">
          <thead><tr><th>품목코드</th><th>품목명</th><th>규격</th><th>단위</th><th>ERP 품목</th><th>재고 비고</th><th>현재 재고</th><th data-wc="manage">관리</th></tr></thead>
          <tbody data-wc="rows"></tbody></table></div>
      </section>
      <dialog class="ws-card wc-dialog" data-wc="dialog" aria-labelledby="wc-title">
        <div class="section-header"><div class="card-title" id="wc-title" data-wc="title"></div>${button('close','×','aria-label="닫기"')}</div>
        <div data-wc="body"></div>
        <div class="wc-footer"><span data-wc="feedback" class="ws-message" role="status"></span>
          ${button('close','닫기')}<button type="button" class="btn btn-primary btn-sm" data-wc="save" data-action="save">저장</button>
        </div>
      </dialog>`;
    review=root.DBMTWelstoryCatalogReview.create({host:host(),edit,reload:load,can,token,esc,description,words});
    host().addEventListener('click',handleClick);
    field('query').addEventListener('input',render);
    field('filter').addEventListener('change',render);
    field('unit-filter').addEventListener('change',render);
    field('dialog').addEventListener('cancel',event=>{event.preventDefault();close();});
    field('body').addEventListener('input',event=>{
      if(event.target===field('search'))fillChoices();
      else if(event.target.hasAttribute('data-memo'))preview();
    });
  }

  function render(){
    const data=state.data;
    if(!data)return;
    const terms=words(field('query').value),unit=field('unit-filter').value,filter=field('filter').value;
    const items=data.items.filter(item=>{
      if(unit&&item.unit!==unit || filter&&(item.links.length?'yes':'no')!==filter)return false;
      const values=[item.code,item.name,item.spec,item.unit,...item.links.flatMap(l=>[
        productName(l),description(product(l.product_id)||{}),...l.memos])].map(model.key);
      return terms.every(term=>values.some(v=>v.includes(term)));
    });
    const linked=data.items.filter(item=>item.links.length).length;
    field('count').textContent='조회 '+items.length+'건 / 전체 '+data.items.length+'건　·　연결 '+linked+'건　·　미연결 '+(data.items.length-linked)+'건';
    field('manage').hidden=!state.editable;
    field('rows').innerHTML=items.map(item=>{
      const links=item.links,code='data-code="'+esc(item.code)+'"',span=' rowspan="'+Math.max(links.length,1)+'"';
      const cells=link=>{
        const p=product(link.product_id);
        return '<td>'+esc(productName(link))+'<small>'+esc(p?description(p):'등록 정보 확인 필요')+'</small></td>'+
          '<td>'+(link.memos.map(esc).join('<br>')||'<small>전체 재고</small>')+'</td>';
      };
      return '<tr class="wc-start"><td'+span+'>'+esc(item.code)+'</td><td'+span+'><strong>'+esc(item.name)+'</strong></td>'+
        '<td'+span+'>'+esc(item.spec)+'</td><td'+span+'>'+esc(item.unit)+'</td>'+
        (links.length?cells(links[0]):'<td><small>미연결</small></td><td>—</td>')+
        '<td class="ws-num"'+span+'>'+(links.length?'<button type="button" class="ws-qty" data-action="stock" '+code+'>'+
          kg(model.match(data,links).kg)+'</button>':'—')+'</td>'+
        (state.editable?'<td'+span+'>'+button('edit',links.length?'수정':'연결',code)+'</td>':'')+'</tr>'+
        links.slice(1).map(l=>'<tr>'+cells(l)+'</tr>').join('');
    }).join('')||'<tr><td class="ws-empty" colspan="'+(state.editable?8:7)+'">조회 조건에 맞는 납품 품목이 없습니다.</td></tr>';
  }

  function stockHtml(data,links,{groupLots=false,showProductionDate=false}={}){
    const {rows,kg:total}=model.match(data,links);
    const byId=new Map(data.products.map(p=>[String(p.id),p]));
    const groups=new Map();
    for(const row of rows){
      const id=groupLots&&row.lot?row.lot:row;
      if(!groups.has(id))groups.set(id,[]);
      groups.get(id).push(row);
    }
    function groupHtml(group){
      const lines=group.map(r=>{
        const sku=byId.get(String(r.labelProductId));
        return '<tr><td>'+esc(sku?.name||r.product)+'<small>'+esc(sku?.productCode)+'</small></td>'+
          '<td>'+esc(root.DBMTStockLocations?.label(r.stockLocation)||r.stockLocation||'가공장')+'</td><td>'+esc(r.lot||'—')+'</td>'+
          (showProductionDate?'<td class="ws-num">'+esc(r.factoryProductionDate||r.proddate||r.receiptProductionDate||'—')+'</td>':'')+
          '<td>'+esc(r.stockNote||'—')+'</td><td class="ws-num">'+kg(r.stock)+'</td></tr>';
      }).join('');
      if(group.length===1)return lines;
      const sum=group.reduce((v,r)=>v+Math.round(r.stock*100),0)/100;
      return lines+'<tr><td colspan="'+(showProductionDate?5:4)+'"><strong>'+esc(group[0].lot)+' 합계</strong></td><td class="ws-num"><strong>'+kg(sum)+'</strong></td></tr>';
    }
    return '<div class="wc-summary"><strong>연결 재고 '+kg(total)+'</strong><span>'+rows.length+'건</span></div>'+
      (rows.length?'<div class="ws-table-wrap wc-lots"><table><thead><tr><th>ERP 품목</th><th>지점</th><th>이력번호</th>'+
        (showProductionDate?'<th class="ws-num">생산일자</th>':'')+'<th>재고 비고</th><th>재고</th></tr></thead><tbody>'+
        Array.from(groups.values(),groupHtml).join('')+'</tbody></table></div>':
        '<div class="ws-empty">해당 조건의 현재 재고가 없습니다.</div>');
  }

  function dialog(title,html,editing){
    field('title').textContent=title;
    field('body').innerHTML=html;
    field('feedback').textContent='';
    field('save').hidden=!editing;
    field('dialog').showModal();
  }
  function close(force=false){
    const editor=state.editor;
    if(!force && editor && (state.busy || (editor.initial!==JSON.stringify(values())&&!root.confirm('저장하지 않은 변경을 닫을까요?'))))return;
    state.editor=null;
    field('dialog').close();
    field('body').replaceChildren();
    field('dialog').inert=false;
  }
  function edit(item,draft=null){
    const editor=state.editor={item,draft,data:state.data,requests:0};
    dialog(draft?'자동 매칭 수정':item?'납품품목정보 수정 및 재고 연결':'납품 품목 등록',`
      <div class="wc-info">
        <label>품목코드<input data-wc="code" maxlength="64" ${item?'readonly':''} value="${esc(item?.code)}"></label>
        <label>품목명<textarea data-wc="name" maxlength="240" rows="2">${esc(item?.name)}</textarea></label>
        <label>규격<textarea data-wc="spec" maxlength="400" rows="2">${esc(item?.spec)}</textarea></label>
        <label>단위<input data-wc="unit" maxlength="40" list="wc-units" value="${esc(item?.unit)}"></label>
        <datalist id="wc-units"><option>KG</option><option>BOX</option><option>PAC</option></datalist>
      </div>
      <section class="ws-panel">
        <strong>ERP 품목 연결</strong>
        <div class="wc-picker">
          <input type="search" data-wc="search" aria-label="ERP 품목 검색" placeholder="품목명·코드·브랜드 검색">
          <select data-wc="choice" aria-label="ERP 품목 선택"></select>
          ${button('add','+ 품목 추가')}
        </div>
        <div class="ws-rule-scope">재고 비고에 입력한 문구 중 하나라도 포함되면 합산합니다. 비고를 비우면 그 품목의 전체 재고가 포함됩니다.</div>
        <div data-wc="links"></div>
      </section>
      <div data-wc="preview" aria-live="polite"></div>`,true);
    field('save').textContent=draft?'검토 목록에 적용':'저장';
    if(draft){
      field('body').querySelectorAll('.wc-info input,.wc-info textarea').forEach(el=>el.readOnly=true);
      field('body').querySelector('.wc-info').insertAdjacentHTML('afterend',
        '<div class="ws-rule-scope">품목을 바꾸려면 기존 연결을 해제하고 새 품목을 추가하세요. 변경 내용은 검토 목록에서 체크한 뒤 일괄 저장할 때만 반영됩니다.</div>');
    }
    for(const link of draft?.links||item?.links||[])addLink(link);
    editor.initial=JSON.stringify(values());
    fillChoices();refreshLinks();
    field(item?'search':'code').focus();
  }
  const linkNodes=()=>Array.from(field('links').children);
  function values(){
    const links=linkNodes().map(row=>({
      product_id:row.dataset.sku,
      memos:Array.from(row.querySelectorAll('[data-memo]'),node=>node.value.trim()).filter(Boolean)
    }));
    return {code:field('code').value.trim(),name:field('name').value.trim(),spec:field('spec').value.trim(),unit:field('unit').value.trim(),links};
  }
  function fillChoices(){
    const terms=words(field('search').value),used=new Set(linkNodes().map(row=>row.dataset.sku));
    const choices=products().filter(p=>{
      if(p.isActive===false||used.has(String(p.id)))return false;
      const label=model.key([p.kind,p.kind==='원료육'?'원물':'',p.name,description(p)].join(' '));
      return terms.every(term=>label.includes(term));
    });
    const select=field('choice');
    select.replaceChildren(new Option(choices.length?'ERP 품목 선택 ('+choices.length+'건)':'검색 결과 없음',''));
    for(const p of choices)select.add(new Option('['+p.kind+'] '+p.name+' · '+description(p),p.id));
    if(choices.length===1&&terms[0])select.selectedIndex=1;
  }
  function addMemo(row,memo=''){
    const node=document.createElement('div');
    node.className='ws-preset-row';
    node.innerHTML='<input data-memo aria-label="재고 비고" maxlength="160" placeholder="비고 입력 또는 선택">'+button('remove-memo','×','aria-label="비고 삭제"');
    const input=node.querySelector('input');
    input.setAttribute('list',row.querySelector('datalist').id);
    input.value=memo;
    row.querySelector('.wc-memos').append(node);
    return input;
  }
  let nextList=0;
  function addLink(link){
    const row=document.createElement('div'),p=product(link.product_id);
    row.dataset.sku=link.product_id;
    row.className='wc-link';
    row.innerHTML='<div><strong>'+esc(productName(link))+'</strong><small>'+esc(p?description(p):'등록 정보 확인 필요')+'</small></div>'+
      '<div class="wc-memos"><datalist id="wc-notes-'+(++nextList)+'"></datalist></div>'+button('add-memo','+ 비고')+button('unlink','연결 해제');
    field('links').append(row);
    for(const memo of link.memos.length?link.memos:[''])addMemo(row,memo);
    return row;
  }

  async function fetchData(ids=[]){
    const result=await sbRpc('dbmt_erp_get_welstory_catalog',{p_token:token(),p_product_ids:ids});
    if(!result?.ok)throw Error(result?.message||'납품품목정보를 불러오지 못했습니다.');
    return model.prepare(result,ids);
  }
  function preview(){
    const editor=state.editor,links=values().links,area=field('preview');
    const missing=links.some(l=>!editor.data.byProduct.has(l.product_id));
    field('save').disabled=missing;
    if(missing){
      area.textContent='재고 조회 중…';
      return;
    }
    area.innerHTML=links.length?stockHtml(editor.data,links):'';
  }
  async function refreshLinks(){
    const editor=state.editor;
    const request=++editor.requests;
    const ids=values().links.map(l=>l.product_id);
    const current=()=>state.editor===editor && editor.requests===request && token()===state.session && can('update');
    status();
    preview();
    if(field('save').disabled){
      try{
        const data=await fetchData(ids);
        if(!current())return;
        editor.data=data;
      }catch(error){
        if(current()){
          field('preview').innerHTML=button('retry','재고 다시 조회');
          status(error.message||'재고를 불러오지 못했습니다.',true);
        }
        return;
      }
    }
    for(const row of linkNodes()){
      const notes=editor.data.notes.get(row.dataset.sku)||[];
      row.querySelector('datalist').replaceChildren(...notes.map(m=>new Option(m,m)));
    }
    preview();
  }
  function applyPermissions(){
    if(!host()||!field('rows'))return;
    if(!can('view')||token()!==state.session){
      close(true);
      review.close(true);
      Object.assign(state,{session:token(),serial:state.serial+1,busy:false,data:null,revision:null});
      field('rows').replaceChildren();
      field('count').textContent='';
      field('query').value=field('filter').value='';
      field('unit-filter').replaceChildren(new Option('전체 단위',''));
      status();
    }
    const editable=Boolean(can('view')&&can('update'));
    if(state.editable!==editable){
      state.editable=editable;
      if(state.editor)close(true);
      if(!editable)review.close(true);
      render();
    }
    field('create').hidden=!editable;
    field('suggest').hidden=!editable;
  }
  async function load(saved=''){
    applyPermissions();
    if(!can('view')||field('dialog').open||review.isOpen())return;
    const serial=++state.serial,rev=revision();
    const current=()=>serial===state.serial && token()===state.session && can('view');
    state.busy=true;
    status(saved+'조회 중…');
    try{
      const data=await fetchData();
      if(!current())return;
      state.data=data;
      state.revision=rev;
      const select=field('unit-filter'),unit=select.value;
      const units=[...new Set(data.items.map(i=>i.unit))].sort();
      select.replaceChildren(new Option('전체 단위',''),...units.map(u=>new Option(u,u)));
      if(units.includes(unit))select.value=unit;
      render();
      status(saved);
    }catch(error){
      if(current())status(saved+(state.data?'이전 조회 결과입니다. ':'')+(error.message||'다시 조회해주세요.'),true);
    }finally{if(serial===state.serial)state.busy=false;}
  }
  async function save(){
    if(!state.editor || !can('update') || field('save').disabled)return;
    const editor=state.editor,item=editor.item,{code,name,spec,unit,links}=values();
    if(!code||/\s/.test(code)){field('code').focus();return status('공백 없는 품목코드를 입력해주세요.',true);}
    if(!name||!spec||!unit)return status('품목명, 규격, 단위를 모두 입력해주세요.',true);
    if(!item&&state.data.items.some(i=>i.code===code))return status('이미 등록된 품목코드입니다.',true);
    if(field('choice').value||field('search').value.trim())return status('검색한 ERP 품목을 추가하거나 검색과 선택을 비워주세요.',true);
    if(links.some(l=>new Set(l.memos.map(model.key)).size!==l.memos.length))return status('같은 ERP 품목에 중복된 비고가 있습니다.',true);
    if(editor.draft){
      if(!links.length)return status('연결할 ERP 품목을 추가해주세요.',true);
      close(true);
      editor.draft.apply(links);
      return;
    }
    if(item?.links.length&&!links.length&&!root.confirm('이 품목의 모든 재고 연결을 해제할까요?'))return;
    const serial=++state.serial;
    const current=()=>editor===state.editor && serial===state.serial && token()===state.session && can('update');
    state.busy=true;
    field('dialog').inert=true;
    status('저장 중…');
    try{
      const result=await sbRpc('dbmt_erp_save_welstory_catalog_item',{p_token:token(),p_code:item?.code??code,p_name:name,p_spec:spec,p_unit:unit,p_links:links,p_revision:item?.revision??0});
      if(!current())return;
      if(!result?.ok)throw Error(result?.message||'저장하지 못했습니다.');
      close(true);
      await load('품목코드 '+code+' 저장 완료. ');
    }catch(error){
      if(current())status(error.message||'저장 결과를 확인할 수 없습니다. 새로고침 후 확인해주세요.',true);
    }finally{
      if(serial===state.serial){state.busy=false;field('dialog').inert=false;}
    }
  }

  function handleClick(event){
    const btn=event.target.closest('[data-action]');
    if(!btn||!can('view'))return;
    const action=btn.dataset.action;
    if(action==='close')return close();
    if(state.busy)return;
    if(action==='refresh')return load();
    if(action==='reset'){
      field('query').value=field('filter').value=field('unit-filter').value='';
      render();return;
    }
    if(!state.data)return;
    const item=state.data.items.find(i=>i.code===btn.dataset.code);
    if(action==='stock'&&item)return dialog('연결 재고 상세',
      '<strong>'+esc(item.code)+' · '+esc(item.name)+'</strong><div>'+esc(item.spec)+' · '+esc(item.unit)+'</div>'+stockHtml(state.data,item.links),false);
    if(!can('update'))return;
    if(action==='suggest')return review.open();
    if(action==='create'||action==='edit')return edit(item);
    if(!state.editor)return;
    const row=btn.closest('.wc-link');
    switch(action){
      case 'add':{
        const id=field('choice').value;
        if(!id)return status('연결할 ERP 품목을 선택해주세요.',true);
        if(linkNodes().length>=40)return status('한 품목에 ERP 품목 40개까지 연결할 수 있습니다.',true);
        const added=addLink({product_id:id,memos:[]});
        field('search').value='';
        fillChoices();
        added.querySelector('input').focus();
        return refreshLinks();
      }
      case 'unlink': row.remove();fillChoices();return refreshLinks();
      case 'retry': return refreshLinks();
      case 'add-memo':{
        const inputs=Array.from(row.querySelectorAll('input'));
        const blank=inputs.find(i=>!i.value.trim());
        if(blank)return blank.focus();
        if(inputs.length>=40)return status('비고는 40개까지 등록할 수 있습니다.',true);
        addMemo(row).focus();break;
      }
      case 'remove-memo':
        if(row.querySelectorAll('input').length>1)btn.parentElement.remove();
        else row.querySelector('input').value='';
        preview();break;
      case 'save':return save();
    }
  }
  function open(reason='menu'){
    mount();applyPermissions();
    if(reason==='menu'||(host().classList.contains('active')&&!state.busy&&state.revision!==revision()))return load();
  }
  root.DBMTWelstoryCatalog=Object.freeze({open,applyPermissions,stockHtml});
})(window);
