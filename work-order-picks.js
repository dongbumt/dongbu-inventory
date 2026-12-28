(()=>{
  'use strict';
  const $=id=>document.getElementById(id);
  let editing=null;
  function refreshLocks(){
    const locked=!!editing?.sourceInputs?.some(i=>i._pdaPick);
    const blocked=locked&&!!(editing._carryoverFrom||editing._carryoverTo||workOrderBlendRecipe()||
      globalThis.DBMTWorkOrders?.isCompleted?.(editing.id));
    $('wo-pda-sources').disabled=blocked;
    $('wo-source-help').hidden=locked;
    const notice=$('wo-pda-notice');
    notice.hidden=!locked;
    if(locked)notice.textContent=blocked?'이 작업지시의 원료육은 변경할 수 없습니다.':
      '기존 투입분은 잠겨 있습니다. 추가할 원료육은 아래에서 새 행으로 입력하세요.';
  }
  function editor(row){
    editing=row;
    const field=$('wo-pda-waiting');
    const locked=!!row?.sourceInputs?.some(i=>i._pdaPick);
    field.checked=!!row?.pdaWaiting;
    field.disabled=locked||!!row?._carryoverFrom;
    refreshLocks();
    $('wo-pda-sources').hidden=field.checked;
    $('wo-date').readOnly=locked;
  }
  function toggle(){
    const field=$('wo-pda-waiting');
    if(field.checked&&workOrderSourceRows().some(r=>r._sourceStock)&&
       !confirm('대기로 저장하면 현재 지정한 원료를 제외합니다. 계속할까요?'))field.checked=false;
    $('wo-pda-sources').hidden=field.checked;
  }
  const find=id=>workOrders.find(o=>String(o.id)===String(id));
  function open(id){
    const dialog=document.createElement('dialog');
    dialog.style.cssText='width:min(740px,95vw);height:min(780px,90vh);border:1px solid #cdd6df;border-radius:8px;padding:12px';
    dialog.innerHTML='<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px"><strong>작업지시 · PDA 투입 관리</strong><button type="button" class="btn btn-sm btn-secondary">닫기</button></div><iframe title="PDA 투입 내역" style="width:100%;height:calc(100% - 44px);border:0"></iframe>';
    const url=new URL('pda-work.html?office=1&v=20261217',document.baseURI);
    url.searchParams.set('date',find(id)?.date||$('wo-list-date').value||localDateString());
    if(id)url.searchParams.set('id',id);
    dialog.querySelector('iframe').src=url;
    dialog.querySelector('button').onclick=()=>dialog.close();
    dialog.onclose=()=>dialog.remove();
    document.body.append(dialog);dialog.showModal();
  }
  function qr(id){
    const row=find(id);if(!row)return;
    const code=qrcode(0,'M');code.addData('WO:'+id);code.make();
    const win=window.open('','_blank','width=480,height=620');
    if(!win){alert('작업지시 QR 인쇄 창을 허용해주세요.');return;}
    win.document.write(`<!doctype html><meta charset="utf-8"><title>작업지시 QR</title>
      <style>body{font:16px "Malgun Gothic",sans-serif;text-align:center;overflow-wrap:anywhere}
      img{width:46mm;height:auto;image-rendering:pixelated}button{padding:8px 30px}@media print{button{display:none}}</style>
      <h3>동부엠티 · 작업지시 ${htmlEscape(row.date)}</h3><h2>${htmlEscape(row.product)}</h2>
      <b>${htmlEscape(row.title||'')}</b><div>${code.createImgTag(6,24)}</div>
      <button onclick="window.print()">인쇄</button>`);
    win.document.close();
  }
  let generation=0;
  async function showStock(body,rows){
    const seq=++generation,first=body.firstChild,token=getSupabasePassword();
    if(!token||!window.DBMTAuth?.isPersonal())return;
    try{
      const result=await sbRpc('dbmt_work_pick',{p_token:token,p_action:'stock',p_data:{}});
      if(seq!==generation||first!==body.firstChild||token!==getSupabasePassword())return;
      const byId=new Map(result.rows.map(r=>[r.source+'|'+r.arrival,r]));
      body.querySelectorAll('[data-pick-stock]').forEach(el=>{
        const row=rows[Number(el.dataset.pickStock)];
        if((row.stockLocation||'가공장')!=='가공장')return;
        const keys=new Set((row._inventoryStockRows||[row]).map(r=>r.stockRowId+'|'+(r.stockArrivalDate||'')));
        let held=0,open=0;
        keys.forEach(id=>{held+=Number(byId.get(id)?.held||0);open+=Number(byId.get(id)?.remaining||0);});
        if(held||open)el.textContent=`예약 ${held.toFixed(2)} · 개봉 ${open.toFixed(2)} · 미개봉 ${(row.stock-held-open).toFixed(2)} · 투입가능 ${(row.stock-held).toFixed(2)} KG`;
      });
    }catch(error){console.warn('PDA 예약 조회 실패:',error.message);}
  }
  window.DBMTWorkPicks={editor,refreshLocks,toggle,open,qr,showStock};
})();
