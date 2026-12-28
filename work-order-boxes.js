// Selections belong to the draft only. The work-order write reserves them in one transaction.
(function(global){
  'use strict';
  const cents=value=>Math.round(Number(value)*100);
  const sum=packs=>packs.reduce((n,p)=>n+cents(p.weight),0);
  const members=s=>s?._workOrderStockRows||(s?[s]:[]);
  const key=s=>JSON.stringify([s.stockRowId,s.stockArrivalDate||'']);
  const ref=({stockRowId,stockArrivalDate})=>({stockRowId,stockArrivalDate:stockArrivalDate||''});
  const qty=row=>row.querySelector('.wo-input-weight');
  const count=row=>row.querySelector('.wo-input-box-count');
  const chosen=row=>row._woBoxes||[];
  const current=()=>workOrders.find(w=>String(w.id)===document.getElementById('wo-edit-id').value);
  function eligible(row){
    const order=current();
    return !order?._carryoverFrom&&!order?._carryoverTo&&row.dataset.pdaLocked!=='1'
      && !global.DBMTWorkOrders?.isCompleted?.(order?.id) && !workOrderBlendRecipe()
      && row.dataset.carryLocked!=='1' && (row._sourceStock?.stockLocation||'가공장')==='가공장'
      && members(row._sourceStock).some(s=>s.stockRowId);
  }
  function sync(row){
    let button=row.querySelector('.wo-box-pick');
    const selected=chosen(row);
    if(!eligible(row)){
      button?.remove();row._woBoxes=null;return;
    }
    if(selected.length && (row._woBoxSource!==row._sourceStock ||
      sum(selected)!==cents(qty(row).value)||selected.length!==Number(count(row).value)))row._woBoxes=null;
    if(!button){
      button=document.createElement('button');
      button.type='button';
      button.className='btn btn-secondary btn-sm wo-box-pick';
      button.onclick=()=>pick(row,button);
      row.append(button);
    }
    const packs=chosen(row);
    button.textContent=packs.length?'PDA '+packs.length+'박스 변경':'PDA 박스 선택';
    button.title=packs.length?packs.map(p=>p.barcode+' · '+Number(p.weight).toFixed(2)+' kg').join('\n'):'등록 박스를 선택해 박스수와 중량 입력';
  }
  async function load(rows,direct=false){
    const sources=new Map();
    for(const row of rows)for(const s of members(row._sourceStock)){
      if(s.stockRowId)sources.set(key(s),ref(s));
    }
    if(!sources.size)return [];
    const token=getSupabasePassword();
    const result=await sbRpc('dbmt_erp_work_material_boxes',{p_token:token,p_sources:[...sources.values()]},
      {signal:AbortSignal.timeout(20000)});
    if(!token||token!==getSupabasePassword())throw new Error('로그인 상태가 변경되었습니다.');
    if(!result?.ok||!Array.isArray(result.rows))throw new Error(result?.message||'PDA 박스를 조회하지 못했습니다.');
    const found=new Map(result.rows.map(s=>[key(s),s]));
    return rows.map(row=>{
      const stock=row._sourceStock,packages=[];
      let free=0,available=0,reserved=0;
      for(const s of members(stock)){
        const state=found.get(key(s));
        if(!state){free+=cents(s.stock);available+=cents(s.stock);continue;}
        reserved+=cents(state.reserved||0);
        // The editor already deducted this order's picks from the stock shown for new rows.
        const otherHeld=Math.max(0,cents(state.reserved||0)-cents(s._woReservedKg||0));
        const remaining=Math.max(0,Math.min(cents(s.stock)-otherHeld,cents(state.quantity)));
        available+=remaining;
        free+=Math.max(0,remaining-cents(state.heldWeight));
        for(const pack of state.packages)packages.push({...pack,...ref(s)});
      }
      if(reserved&&(!available||(!direct&&cents(qty(row).value)>available)))
        throw new Error(stock.product+'의 예약·개봉 잔량을 제외한 투입 가능 중량은 '+(available/100).toFixed(2)+' kg입니다. PDA 투입 내역을 확인해주세요.');
      return {row,product:stock.product,lot:stock.lot,note:stock.stockNote,stock:stock.stock,
        weight:Number(qty(row).value),boxCount:parseOptionalBoxCount(count(row).value),
        direct,requireBoxes:!!row._woRequireBoxes,selected:chosen(row),free:free/100,packages};
    }).filter(group=>group.packages.length);
  }
  function apply(row,packs){
    row._woBoxes=packs;
    row._woBoxSource=row._sourceStock;
    if(packs.length){
      qty(row).value=(sum(packs)/100).toFixed(2);
      count(row).value=String(packs.length);
    }
    sync(row);
  }
  async function pick(row,button){
    if(workOrderSaving||button.disabled)return;
    const draft=workOrderDraftSignature();
    button.disabled=true;
    try{
      const groups=await load([row],true);
      if(!row.isConnected||workOrderSaving||draft!==workOrderDraftSignature())return;
      if(!groups.length){
        apply(row,[]);
        toast('이 재고에 선택 가능한 PDA 등록 박스가 없습니다.');
        return;
      }
      const selected=await DBMTWorkBoxDialog.choose(groups);
      if(!selected||!row.isConnected||draft!==workOrderDraftSignature())return;
      apply(row,selected[0]);
      updateWorkOrderInputTotal();
      refreshWorkOrderPreview();
    }catch(error){alert(error.message);}
    finally{button.disabled=false;}
  }
  // A displayed receipt group may span several stock rows. Charge the actual
  // carton sources, never the default oldest-first allocation for that group.
  function inputs(row,stock){
    const packs=chosen(row);
    if(!packs.length)return null;
    if(cents(qty(row).value)!==sum(packs)||Number(count(row).value)!==packs.length)
      throw new Error('선택한 PDA 박스의 중량과 박스수를 다시 확인해주세요.');
    const byKey=new Map(members(stock).map(s=>[key(s),s]));
    const parts=new Map();
    for(const pack of packs){
      const s=byKey.get(key(pack));
      if(!s)throw new Error('선택한 박스의 입고 재고를 다시 확인해주세요.');
      if(!parts.has(s))parts.set(s,[]);
      parts.get(s).push(pack);
    }
    return Array.from(parts,([s,boxes])=>{
      const n=workOrderStockBoxes(s);
      if(sum(boxes)>cents(s.stock)||(n!=null&&boxes.length>n))
        throw new Error(s.product+'의 선택 박스가 해당 입고분의 잔량을 초과합니다.');
      return {sourceStockKey:s.key,sourceStock:workOrderStockSnapshot(s),inputWeight:sum(boxes)/100,boxCount:boxes.length};
    });
  }
  async function prepare(order){
    if(order.pdaWaiting)return {};
    const rows=workOrderSourceRows().filter(eligible);
    if(!rows.length)return {};
    const draft=workOrderDraftSignature();
    const groups=await load(rows.filter(row=>!chosen(row).length));
    if(draft!==workOrderDraftSignature())throw new Error('조회 중 입력 내용이 바뀌었습니다. 다시 저장해주세요.');
    if(rows.some(row=>row._woRequireBoxes&&!chosen(row).length&&!groups.some(group=>group.row===row)))
      throw new Error('이미 PDA로 투입한 재고입니다. 추가로 선택할 수 있는 미예약 박스가 없습니다.');
    if(groups.length){
      const choices=await DBMTWorkBoxDialog.choose(groups);
      if(!choices)return null;
      if(draft!==workOrderDraftSignature())throw new Error('입력 내용이 바뀌었습니다. 다시 저장해주세요.');
      groups.forEach(({row},i)=>apply(row,choices[i]));
      updateWorkOrderInputTotal();
    }
    const boxes=rows.flatMap(chosen).map(p=>({...ref(p),barcode:p.barcode,revision:p.revision}));
    if(boxes.length>200)throw new Error('PDA 박스는 작업지시당 200개까지 선택해주세요.');
    if(new Set(boxes.map(p=>p.barcode)).size!==boxes.length)throw new Error('같은 박스를 한 번만 선택해주세요.');
    return boxes.length?{requestId:crypto.randomUUID(),boxes}:{};
  }
  function signature(){
    return workOrderSourceRows().map(row=>chosen(row).map(p=>[p.barcode,p.revision]));
  }
  global.DBMTWorkOrderBoxes={sync,inputs,prepare,signature};
})(window);
