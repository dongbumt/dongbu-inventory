(function(global){
  'use strict';
  let dialog,active=null,seq=0,busy=false;
  const pending=new Map();
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function canCarry(){return typeof DBMTAuth==='object'&&DBMTAuth.isPersonal()&&['view','create','update'].every(a=>DBMTAuth.can('workorders',a));}
  function buttonHtml(row){
    const buttons=[];
    if(canCarry()&&(!row._carryoverTo||pending.has(String(row.id))))buttons.push(`<button class="btn btn-secondary btn-sm" onclick="DBMTWorkOrderCarryover.open(${jsArg(row.id)})">${pending.has(String(row.id))?'이월 저장 확인':'잔량 이월'}</button>`);
    if(row._carryoverFrom&&!row._carryoverTo&&typeof DBMTAuth==='object'&&DBMTAuth.can('workorders','update')&&DBMTAuth.can('workorders','delete'))buttons.push(`<button class="btn btn-secondary btn-sm" onclick="DBMTWorkOrderCarryover.cancel(${jsArg(row.id)})">이월 취소</button>`);
    return buttons.join('');
  }
  async function cancel(id){
    if(busy||!confirm('라벨 출력 전의 이월 작업을 취소하고 원 작업지시로 되돌릴까요? 생산일보와 재고는 변경하지 않습니다.'))return;
    const version=DBMTWorkOrders.versionFor(id);if(!version){toast('최신 작업지시 목록을 확인해주세요.');return;}
    busy=true;const parent=workOrders.find(row=>String(row.id)===String(id))?._carryoverFrom?.id;
    try{await DBMTWorkOrders.cancelCarry(id,version);if(parent)pending.delete(String(parent));renderWorkOrders();toast('이월을 취소하고 원 작업지시로 되돌렸습니다.');}
    catch(error){alert('이월 취소를 완료하지 못했습니다.\n'+(error.message||error));}
    finally{busy=false;}
  }
  function link(id,date,label){return `<button class="wo-carry-nav" onclick="DBMTWorkOrderCarryover.navigate(${jsArg(id)},${jsArg(date)})">${esc(date)} ${esc(label)}</button>`;}
  function relationHtml(row){
    const parts=[];
    if(row._carryoverFrom)parts.push(link(row._carryoverFrom.id,row._carryoverFrom.date,'작업에서 이월'));
    if(row._carryoverTo)parts.push(`${row._carryoverTo.productionId?'부분 완료 · ':''}${link(row._carryoverTo.id,row._carryoverTo.date,'작업으로 이월')}`);
    return parts.length?`<span class="wo-carry-link">${parts.join('<br>')}</span>`:'';
  }
  function navigate(id,date){
    const dateEl=document.getElementById('wo-list-date');if(dateEl)dateEl.value=date;
    const search=document.getElementById('wo-list-search');if(search)search.value='';
    renderWorkOrders();
    document.getElementById('wo-list-wrap')?.scrollIntoView({block:'nearest'});
  }
  function ensure(){
    if(dialog)return;
    dialog=document.createElement('dialog');dialog.id='wo-carry-dialog';dialog.setAttribute('aria-labelledby','wo-carry-title');
    dialog.innerHTML='<h3 id="wo-carry-title">잔량 이월</h3><div id="wo-carry-body"></div><div id="wo-carry-message" role="status"></div><div class="wc-actions"><button class="btn btn-secondary" id="wo-carry-close">닫기</button><button class="btn btn-primary" id="wo-carry-save">이월 저장</button></div>';
    document.body.append(dialog);
    dialog.querySelector('#wo-carry-close').onclick=()=>{if(!busy)dialog.close();};
    dialog.querySelector('#wo-carry-save').onclick=submit;
    dialog.addEventListener('change',event=>{
      if(event.target.matches('.wc-include,.wc-unused'))updateControls();
    });
    dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
    dialog.addEventListener('close',()=>{if(!dialog.open){seq++;active=null;}});
  }
  function message(text){dialog.querySelector('#wo-carry-message').textContent=text;}
  function nextDate(date){const d=new Date((date||localDateString())+'T12:00:00');d.setDate(d.getDate()+1);return localDateString(d);}
  function applyEditor(row){
    const locked=!!row?._carryoverFrom;
    document.querySelectorAll('#wo-source-rows input,#wo-source-rows button').forEach(el=>{el.disabled=locked;});
    const add=document.getElementById('wo-add-source');if(add)add.disabled=locked;
    const note=document.getElementById('wo-carry-note');if(note)note.textContent=locked?'이월 작업입니다. 원료·이월 중량·박스수는 이월 등록값을 유지합니다.':'';
  }
  function sourceRow(source,saved){
    const name=esc([source.product,source.lot].filter(Boolean).join(' '));
    const selected=saved?.qty>0;
    const usage=source.needsUnusedConfirmation
      ? `기록 없음<label class="wc-check"><input type="checkbox" class="wc-unused" aria-label="${name} 미사용 확인" ${saved?.unusedConfirmed?'checked':''}> 미사용 확인</label>`
      : (source.usedKg==null?'확인 필요':esc(source.usedKg)+' KG');
    return `<tr data-source="${esc(source.index)}">
      <td data-label="이월 선택"><input type="checkbox" class="wc-include" aria-label="${name} 이월 선택" ${selected?'checked':''}></td>
      <td data-label="원료 / 이력번호">${esc(source.product)}<br><small>${esc(source.lot)}</small></td>
      <td data-label="원 투입량">${esc(source.originalKg)} KG</td><td data-label="기록 투입량">${usage}</td>
      <td data-label="이월 상한">${esc(source.maxKg)} KG${source.maxBoxes==null?'':'<br>'+esc(source.maxBoxes)+'박스'}</td>
      <td data-label="이월 박스수"><input class="wc-boxes" type="number" aria-label="${name} 이월 박스수" min="0" step="1" placeholder="미기록" value="${esc(saved?.boxCount)}"></td>
      <td data-label="이월 중량(KG)"><input class="wc-weight" type="number" aria-label="${name} 이월 중량" min="0" step="0.01" max="${esc(source.maxKg)}" placeholder="0.00" value="${selected?esc(saved.qty):''}"></td></tr>`;
  }
  function draw(){
    const s=active.context.state,order=s.order,values=active.args||active.values;
    dialog.querySelector('#wo-carry-body').innerHTML=`<strong>${esc(order.title||order.product)}</strong>
      <div class="wc-info">원 작업일 ${esc(order.date)} · 출력 라벨 ${Number(s.labelKg).toLocaleString()} KG / ${s.labelBoxes}박스<br>다음 날 쓸 원료를 선택한 뒤 이월 중량을 입력하세요. 박스수는 선택 사항입니다.</div>
      <label for="wo-carry-date">다음 작업일</label><input id="wo-carry-date" type="date" value="${esc(values?.p_date||[nextDate(order.date),nextDate(localDateString())].sort().at(-1))}" min="${esc(nextDate(order.date))}">
      <div class="wc-table"><table><thead><tr><th>이월 선택</th><th>원료 / 이력번호</th><th>원 투입량</th><th>기록 투입량</th><th>이월 상한</th><th>이월 박스수</th><th>이월 중량(KG)</th></tr></thead><tbody>${s.sources.map(source=>sourceRow(source,values?.p_sources.find(x=>x.index===source.index))).join('')}</tbody></table></div>`;
    updateControls();
  }
  function updateControls(){
    const s=active.context.state;
    const retry=!!active.args;
    const locked=retry||!s.canCarry;
    dialog.querySelector('#wo-carry-date').disabled=locked;
    let needsConfirmation=false,hasSelection=false;
    for(const row of dialog.querySelectorAll('tr[data-source]')){
      const confirm=row.querySelector('.wc-unused'),include=row.querySelector('.wc-include');
      if(confirm){
        confirm.disabled=locked;
        if(!confirm.checked){include.checked=false;needsConfirmation=true;}
      }
      const weight=row.querySelector('.wc-weight');
      include.disabled=locked||Number(weight.max)<=0||(confirm&&!confirm.checked);
      weight.disabled=row.querySelector('.wc-boxes').disabled=locked||!include.checked;
      if(include.checked)hasSelection=true;
    }
    dialog.querySelector('#wo-carry-save').disabled=!retry&&(!s.canCarry||needsConfirmation||!hasSelection);
    dialog.querySelector('#wo-carry-save').textContent=retry?'같은 요청 다시 확인':'이월 저장';
    if(retry)message('저장 결과를 다시 확인할 수 있습니다. 중복 작업지시는 생성되지 않습니다.');
    else if(!s.canCarry)message(s.reason);
    else if(needsConfirmation)message('생산일보에 기록이 없는 원료는 실제로 사용하지 않았는지 확인한 뒤 ‘미사용 확인’을 체크하세요.');
    else message(hasSelection?'':'이월할 원료를 선택하세요.');
  }
  async function open(id){
    if(busy||!canCarry())return;
    ensure();const request=++seq,token=getSupabasePassword();
    active=null;dialog.querySelector('#wo-carry-body').textContent='이월할 작업지시를 불러오는 중입니다.';message('');
    dialog.querySelector('#wo-carry-save').disabled=true;if(!dialog.open)dialog.showModal();
    if(pending.has(String(id))){
      if(pending.get(String(id)).token===token){active=pending.get(String(id));draw();return;}
      pending.delete(String(id));
    }
    try{
      const context=await DBMTWorkOrders.getCarryState(String(id));
      if(seq!==request||!dialog.open||getSupabasePassword()!==token||!canCarry())return;
      active={id:String(id),context,token,args:null};draw();
    }catch(error){if(seq===request&&dialog.open)message(error.message||String(error));}
  }
  async function submit(){
    if(busy||!active||!canCarry())return;
    if(getSupabasePassword()!==active.token){message('로그인 상태가 변경되었습니다. 이월 창을 다시 열어주세요.');return;}
    if(!active.args){
      const date=dialog.querySelector('#wo-carry-date').value;
      if(!date||date<=active.context.state.order.date){message('다음 작업일은 원래 작업일 이후로 선택해주세요.');return;}
      const sources=[];
      for(const row of dialog.querySelectorAll('tr[data-source]')){
        const index=Number(row.dataset.source),unused=row.querySelector('.wc-unused');
        if(unused&&!unused.checked){message('생산일보에 없는 원료의 미사용 여부를 확인해주세요.');return;}
        if(!row.querySelector('.wc-include').checked){
          if(unused)sources.push({index,qty:0,unusedConfirmed:true});
          continue;
        }
        const text=row.querySelector('.wc-weight').value,boxText=row.querySelector('.wc-boxes').value;
        const qty=Number(text),limit=active.context.state.sources.find(s=>s.index===index);
        const boxes=boxText===''?null:Number(boxText);
        if(!text||qty<=0){message(limit.product+'의 이월 중량을 0보다 크게 입력해주세요.');return;}
        if(!Number.isFinite(qty)||qty<=0||qty>limit.maxKg||Math.abs(qty*100-Math.round(qty*100))>0.000001){message('이월 중량은 원료별 이월 상한 이내로, 소수 둘째 자리까지 입력해주세요.');return;}
        if(boxes!==null&&(!Number.isSafeInteger(boxes)||boxes<0||boxes>999999999||(limit.maxBoxes!==null&&boxes>limit.maxBoxes))){message('이월 박스수는 상한 이내의 0 이상 정수로 입력하거나 공란으로 두세요.');return;}
        sources.push(unused?{index,qty,boxCount:boxes,unusedConfirmed:true}:{index,qty,boxCount:boxes});
      }
      if(!sources.some(source=>source.qty>0)){message('이월할 원료를 선택해주세요.');return;}
      active.args={p_id:active.id,p_date:date,p_sources:sources,p_state_version:active.context.stateVersion,p_request_id:crypto.randomUUID()};
      active.values={p_date:date,p_sources:sources};
      pending.set(active.id,active);
    }
    busy=true;dialog.querySelectorAll('input,button').forEach(el=>{el.disabled=true;});message('이월 작업지시를 저장하는 중입니다…');
    const operation=active;
    try{
      await DBMTWorkOrders.carry(operation.args);
      pending.delete(operation.id);busy=false;dialog.close();
      if(document.getElementById('p-workorders')?.classList.contains('active'))renderWorkOrders();
      toast('잔량 이월 작업지시가 저장됐습니다.');
    }catch(error){
      if(error.status&&error.status<500){pending.delete(operation.id);operation.args=null;}
      draw();message((error.status&&error.status<500?'':'저장 결과가 확인되지 않았습니다. 같은 요청으로 다시 확인해주세요.\n')+(error.message||error));
    }finally{busy=false;dialog.querySelector('#wo-carry-close').disabled=false;}
  }
  global.DBMTWorkOrderCarryover={open,buttonHtml,relationHtml,navigate,applyEditor,cancel};
})(window);
