// Recommendations and edits stay in this dialog until the checked rows are saved.
(function(root){
  'use strict';
  const {key}=root.DBMTWelstoryCatalogModel;
  const labels={suggested:'추천',review:'확인 필요',none:'추천 없음',edited:'직접 수정'};
  const sourceLabel=s=>[s.trader,s.material,s.origin,s.cutting_spec,s.inner_packaging_spec,s.outer_packaging_spec].filter(Boolean).join(' · ');
  const type=row=>row.edited?'edited':!row.links.length?'none':row.candidates[row.index]?.review?'review':'suggested';

  function create({host,edit,reload,can,token,esc,description,words}){
    const panel=document.createElement('dialog');
    panel.className='ws-card wc-dialog wc-review';
    panel.setAttribute('aria-labelledby','wc-review-title');
    panel.innerHTML=`
      <div class="section-header"><div class="card-title" id="wc-review-title"><div class="ct-bar"></div>납품품목 자동 매칭</div>
        <span data-review="count"></span></div>
      <div class="wc-review-tools">
        <input data-review="query" aria-label="매칭 결과 검색" type="search" placeholder="코드·거래처·품목·규격·비고 검색">
        <select data-review="filter" aria-label="매칭 상태">
          <option value="">전체 미연결</option><option value="suggested">추천</option>
          <option value="review">확인 필요</option><option value="none">추천 없음</option>
          <option value="edited">직접 수정</option><option value="checked">체크한 품목</option>
        </select>
        <button type="button" class="btn btn-sm btn-secondary" data-review="clear">전체 체크 해제</button>
      </div>
      <p class="ws-rule-scope">거래처,품목 재고의 연결 정보를 참고한 결과입니다. 비고가 비어 있으면 해당 ERP 품목의 전체 재고가 연결됩니다.</p>
      <div class="ws-table-wrap wc-review-list">
        <table aria-label="자동 매칭 검토"><thead><tr>
          <th><input type="checkbox" data-review="all" aria-label="현재 목록의 연결 가능한 품목 전체 선택" title="현재 목록의 연결 가능한 품목 전체 선택"></th>
          <th>납품 품목명 · 코드</th><th>계약 규격 · 단위</th><th>기존 거래처 스펙</th>
          <th>연결할 ERP 품목 · 재고 비고</th><th>검토 사항</th><th>관리</th>
        </tr></thead><tbody data-review="rows"></tbody></table>
      </div>
      <div class="wc-footer">
        <span data-review="message" class="ws-message" role="status"></span>
        <span data-review="selection"></span>
        <button type="button" data-review="close" class="btn btn-secondary btn-sm">닫기</button>
        <button type="button" data-review="save" class="btn btn-primary btn-sm" disabled>선택 일괄 저장</button>
      </div>`;
    host.append(panel);
    const el=name=>panel.querySelector('[data-review="'+name+'"]');
    let sheet=null;
    const allowed=()=>can('view')&&can('update');
    const current=s=>sheet===s&&token()===s.token&&allowed();
    const selected=()=>sheet.rows.filter(row=>row.checked&&row.links.length);
    function message(msg='',error=false){
      el('message').textContent=msg;
      el('message').classList.toggle('error',error);
    }
    function updateSelection(){
      const shown=sheet.shown.filter(row=>row.links.length);
      const count=selected().length,checked=shown.filter(row=>row.checked).length;
      el('all').disabled=!shown.length;
      el('all').checked=!!checked&&checked===shown.length;
      el('all').indeterminate=checked>0&&checked<shown.length;
      el('selection').textContent='선택 '+count+'건'+(count>checked?' (필터로 숨김 '+(count-checked)+'건)':'');
      el('save').disabled=!count||count>200;
      el('clear').disabled=!count;
      if(count>200)el('selection').textContent+=' · 최대 200건';
    }
    function sourceHtml(row){
      const spec=row.candidates[row.index]?.spec;
      if(!spec)return '—';
      const choices=row.candidates.length>1?
        '<select aria-label="기존 스펙 후보 선택" data-choice="'+esc(row.item.code)+'">'+row.candidates.map((c,i)=>
          '<option value="'+i+'" title="'+esc(sourceLabel(c.spec))+'" '+(i===row.index?'selected':'')+'>'+(i+1)+'. '+
            esc([c.spec.trader,c.spec.cutting_spec||c.spec.material,c.spec.origin].filter(Boolean).join(' · '))+'</option>').join('')+'</select>':
        '<strong>'+esc(spec.trader)+'</strong>';
      return choices+'<small>'+esc([spec.material,spec.origin,spec.cutting_spec].filter(Boolean).join(' · '))+'</small>'+
        '<small>'+esc([spec.inner_packaging_spec,spec.outer_packaging_spec].filter(Boolean).join(' / '))+'</small>';
    }
    function linksHtml(row){
      return row.links.map(link=>{
        const product=sheet.products.get(link.product_id);
        return '<div class="wc-review-link"><strong>'+esc(product?.name||link.product_id)+'</strong>'+
          '<small>'+esc(description(product||{}))+'</small><div>비고　'+(link.memos.length?link.memos.map(esc).join(' · '):'<b>공란 (전체 재고)</b>')+'</div></div>';
      }).join('')||'<small>연결할 품목을 직접 선택하세요.</small>';
    }
    function render(){
      const terms=words(el('query').value),filter=el('filter').value;
      const totals={suggested:0,review:0,none:0,edited:0};
      sheet.shown=sheet.rows.filter(row=>{
        totals[type(row)]++;
        if(filter==='checked'?!row.checked:filter&&type(row)!==filter)return false;
        const {item,links,candidates}=row;
        const values=[item.code,item.name,item.spec,item.unit,sourceLabel(candidates[row.index]?.spec||{}),...links.flatMap(l=>{
          const p=sheet.products.get(l.product_id);
          return [p?.name,description(p||{}),...l.memos];
        })].map(key);
        return terms.every(t=>values.some(v=>v.includes(t)));
      });
      el('count').textContent='조회 '+sheet.shown.length+' / '+sheet.rows.length+'건　·　'+
        Object.entries(totals).map(([k,n])=>labels[k]+' '+n+'건').join('　');
      el('rows').innerHTML=sheet.shown.map(row=>{
        const item=row.item,code=esc(item.code),kind=type(row);
        const reasons=row.edited?['검토 목록에만 반영됨']:row.candidates[row.index]?.reasons||[];
        return '<tr data-match="'+code+'" class="'+(row.checked?'wc-checked':'')+'">'+
          '<td><input type="checkbox" aria-label="'+code+' 선택" data-check="'+code+'" '+(row.checked?'checked ':'')+(row.links.length?'':'disabled')+'></td>'+
          '<td><strong>'+esc(item.name)+'</strong><small>'+code+'</small></td>'+
          '<td>'+esc(item.spec)+'<small>'+esc(item.unit)+'</small></td>'+
          '<td>'+sourceHtml(row)+'</td><td>'+linksHtml(row)+'</td>'+
          '<td><b class="wc-mark wc-mark-'+kind+'">'+labels[kind]+'</b><small>'+reasons.map(esc).join(' · ')+'</small></td>'+
          '<td><button type="button" class="btn btn-secondary btn-sm" data-adjust="'+code+'">'+(row.links.length?'수정':'직접 연결')+'</button></td></tr>';
      }).join('')||'<tr><td colspan="7" class="ws-empty">'+(sheet.rows.length?'조건에 맞는 품목이 없습니다.':'미연결 납품 품목이 없습니다.')+'</td></tr>';
      updateSelection();
    }
    function showEdited(row){
      render();
      if(!sheet.shown.includes(row)){
        el('filter').value=el('query').value='';
        render();
      }
      Array.from(el('rows').children).find(tr=>tr.dataset.match===row.item.code)?.scrollIntoView({block:'nearest'});
    }
    async function open(){
      if(!allowed()||sheet)return;
      const s=sheet={token:token(),rows:[],shown:[],saved:false,busy:false};
      el('query').value=el('filter').value='';
      el('rows').replaceChildren();el('count').textContent='';
      updateSelection();message('미연결 품목과 기존 스펙을 대조하고 있습니다…');
      panel.showModal();
      try{
        const data=await sbRpc('dbmt_erp_get_welstory_catalog_candidates',{p_token:s.token});
        if(!current(s))return;
        if(!data?.ok)throw Error(data?.message||'자동 매칭 정보를 불러오지 못했습니다.');
        s.products=new Map(data.products.map(p=>[String(p.id),p]));
        s.rows=root.DBMTWelstoryCatalogMatch.suggest(data).filter(r=>!r.item.links?.length).map(r=>({
          ...r,index:0,links:r.candidates[0]?.links||[],checked:false,edited:false
        })).sort((a,b)=>Number(!a.links.length)-Number(!b.links.length));
        render();message();
      }catch(error){if(current(s))message(error.message||'자동 매칭에 실패했습니다.',true);}
    }
    function close(force=false){
      if(!sheet)return;
      if(!force&&(sheet.busy||sheet.rows.some(row=>row.checked||row.edited)&&
        !root.confirm('저장하지 않은 수정 내용과 체크를 지우고 닫을까요?')))return;
      const refresh=sheet.saved;
      sheet=null;panel.inert=false;panel.close();
      el('rows').replaceChildren();el('query').value='';el('count').textContent=el('selection').textContent='';
      message();
      if(refresh&&!force)reload();
    }
    async function save(){
      const s=sheet,checked=selected();
      if(s.busy||!current(s)||!checked.length||checked.length>200)return;
      const rows=checked.map(({item,links})=>({code:item.code,revision:item.revision,
        links:links.map(({product_id,memos})=>({product_id,memos}))}));
      const whole=rows.filter(r=>r.links.some(l=>!l.memos.length)).length;
      if(!root.confirm(el('selection').textContent+'을 저장할까요?'+(whole?'\n이 중 '+whole+'건은 비고가 비어 있는 ERP 품목의 전체 재고를 포함합니다.':'')))return;
      s.busy=true;panel.inert=true;message('선택한 연결을 저장하고 있습니다…');
      try{
        const reply=await sbRpc('dbmt_erp_save_welstory_catalog_links',{p_token:s.token,p_rows:rows});
        if(!current(s))return;
        if(!reply?.ok)throw Error(reply?.message||'연결을 저장하지 못했습니다.');
        const done=new Set([...reply.saved,...reply.skipped]);
        s.saved=true;
        s.rows=s.rows.filter(row=>!done.has(row.item.code));
        render();
        message(reply.saved.length+'건 저장 완료'+(reply.skipped.length?
          ' · 이미 연결되었거나 변경된 '+reply.skipped.length+'건 제외 ('+reply.skipped.join(', ')+')':''));
      }catch(error){
        if(current(s))message(error.message||'저장 결과를 확인할 수 없습니다. 새로고침 후 확인해주세요.',true);
      }finally{if(sheet===s){s.busy=false;panel.inert=false;}}
    }
    panel.addEventListener('cancel',event=>{event.preventDefault();close();});
    el('query').addEventListener('input',()=>{if(sheet)render();});
    el('filter').addEventListener('change',render);
    el('close').addEventListener('click',()=>close());
    el('save').addEventListener('click',save);
    el('clear').addEventListener('click',()=>{for(const row of sheet.rows)row.checked=false;render();});
    el('all').addEventListener('change',()=>{
      for(const row of sheet.shown)row.checked=el('all').checked&&!!row.links.length;
      render();
    });
    el('rows').addEventListener('change',({target})=>{
      const row=sheet.rows.find(r=>r.item.code===target.closest('tr').dataset.match);
      if(!row||sheet.busy)return;
      if(target.matches('[data-check]')){
        row.checked=target.checked&&!!row.links.length;
        if(el('filter').value==='checked')render();
        else{target.closest('tr').classList.toggle('wc-checked',row.checked);updateSelection();}
      }else if(target.matches('[data-choice]')){
        if(row.edited&&!root.confirm('직접 수정한 연결을 선택한 기존 스펙으로 바꿀까요?')){
          target.value=String(row.index);return;
        }
        row.index=Number(target.value);
        row.links=row.candidates[row.index].links;
        row.edited=true;
        showEdited(row);
        message('선택한 후보를 검토 목록에 반영했습니다.');
      }
    });
    el('rows').addEventListener('click',event=>{
      const button=event.target.closest('[data-adjust]'),s=sheet;
      if(!button||!current(s)||s.busy)return;
      const row=s.rows.find(r=>r.item.code===button.dataset.adjust);
      edit(row.item,{products:Array.from(s.products.values()),links:row.links,apply(links){
        if(!current(s))return;
        row.links=links;row.edited=true;
        showEdited(row);
        message(row.item.code+' 수정 내용은 검토 목록에만 반영되었습니다. '+(row.checked?'선택 일괄 저장을 눌러주세요.':'저장하려면 해당 품목을 체크해주세요.'));
      }});
    });
    return {open,close,isOpen:()=>!!sheet};
  }
  root.DBMTWelstoryCatalogReview=Object.freeze({create});
})(window);
