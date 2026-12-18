// Use the outbound grid for corrections without running its new-shipment allocator.
(function(global){
  'use strict';
  const el=id=>document.getElementById(id);
  let session=null;

  function sourceKey(row){
    const arrival=row.stockArrivalDate ?? /\|arrival\|(\d{4}-\d{2}-\d{2})$/.exec(row.sourceStockKey || '')?.[1];
    return stockMapKey(row.product,row.lot,row.stockUnitPrice ?? row.sourceStockPrice ?? row.stockPrice ?? 0,
      row.origin,row.packunit,getStockTxnProddate(row),getTxnStockLocation(row),row.stockRowId,arrival);
  }

  function balances(rows){
    // Replay the sale date once without the selected postings. This also restores
    // fully depleted stock and includes any other sales from the same source.
    const ids=new Set(rows.map(row=>String(row.id)));
    const postings=userTransactions.filter(row=>!ids.has(String(row.id)));
    return DBMTStockLedger.calculate(postings,{asOfDate:rows[0].date,openingStock:EXCEL_STOCK,products:labelProducts});
  }

  function setStatus(text,error=false){
    const status=el('bulk-out-edit-status');
    status.textContent=text;
    status.toggleAttribute('data-error',error);
  }

  function refreshBalances(){
    if(!session) return;
    const map=balances(session.rows);
    for(const [i,tr] of session.lines.entries()){
      const stock=map[sourceKey(session.rows[i])];
      tr.querySelector('.bulk-out-stock-cell').textContent=stock ? Number(stock.stock).toFixed(2)+' KG' : '확인 필요';
      tr.querySelector('.bulk-out-stock').value=stock?.stock ?? '';
      updateBulkOutboundAmount(tr);
    }
    return map;
  }

  function addEditRow(row){
    const tr=addBulkOutboundRow();
    const product=document.createElement('div');
    product.className='bulk-out-edit-product';
    product.textContent=[row.product,row.packunit,row.brand].filter(Boolean).join(' · ');
    const info=document.createElement('small');
    info.textContent=[DBMTStockLocations.label(getTxnStockLocation(row)),row.stockArrivalDate || row.stockProddate,row.stockNote].filter(Boolean).join(' · ');
    product.append(info);
    tr.querySelector('.bulk-out-stock-search').replaceWith(product);
    tr.querySelector('.bulk-out-origin-cell').textContent=row.origin || '-';
    tr.querySelector('.bulk-out-lot-cell').textContent=row.lot || '-';
    tr.querySelector('.bulk-out-trader').value=row.trader || '';
    tr.querySelector('.bulk-out-box-count').value=row.boxCount ?? '';
    tr.querySelector('.bulk-out-weight').value=row.weight;
    const price=tr.querySelector('.bulk-out-price-input');
    price.value=row.price ?? '';
    price.dataset.manual='1';
    const note=document.createElement('input');
    note.className='bulk-out-edit-note';
    note.setAttribute('aria-label','비고');
    note.value=row.note || '';
    tr.lastElementChild.replaceChildren(note);
    return tr;
  }

  function open(rows,commit){
    if(session || !rows.length || !DBMTAuth.can('transactions','update')) return;
    if(el('bulk-out-save-btn').disabled || global.DBMTRawOutboundSave?.pending('bulk')){
      throw Error('진행 중인 출고 일괄 저장을 먼저 마쳐주세요.');
    }
    const tbody=el('bulk-outbound-tbody');
    const date=el('bulk-out-date'), common=el('bulk-out-trader-common');
    const title=el('bulk-out-title'), help=el('bulk-out-help');
    const heading=el('bulk-out-last-heading');
    const draft={mode:currentTxnEntryMode(),lines:[...tbody.children],date:date.value,common:common.value,title:title.textContent,
      help:help.textContent,open:el('bulk-outbound-toggle').getAttribute('aria-expanded')==='true'};
    session={rows,commit,draft,lines:[],saving:false,token:DBMTAuth.getSessionToken()};
    try{
      tbody.replaceChildren();
      date.value=rows[0].date;
      date.disabled=true;
      common.value='';
      title.textContent='출고 일괄 수정 · '+rows.length+'건';
      help.textContent='출고일과 재고 품목은 고정됩니다. 출고일 재고는 선택한 출고분을 포함합니다.';
      el('bulk-out-product-heading').textContent='재고 품목';
      el('bulk-out-apply-trader').title='수정 중인 모든 행에 거래처 적용';
      heading.textContent='비고';
      heading.classList.add('edit-note');
      el('bulk-out-create-actions').hidden=true;
      el('bulk-out-price-save-status').hidden=true;
      el('bulk-out-edit-actions').hidden=false;
      session.lines=rows.map(addEditRow);
      refreshBalances();
      setStatus('수정한 행만 기존 거래에 반영됩니다.');
      selectTxnEntryMode('outbound');
      el('txn-entry-card').scrollIntoView({block:'start'});
    }catch(error){
      reset();
      throw error;
    }
  }

  function reset(){
    if(!session) return;
    const {draft}=session;
    session=null;
    el('bulk-outbound-tbody').replaceChildren(...draft.lines);
    el('bulk-out-date').value=draft.date;
    el('bulk-out-date').disabled=false;
    el('bulk-out-trader-common').value=draft.common;
    el('bulk-out-title').textContent=draft.title;
    el('bulk-out-help').textContent=draft.help;
    el('bulk-out-product-heading').textContent='재고 품목 선택';
    el('bulk-out-apply-trader').title='비어있는 모든 행에 거래처 채우기';
    el('bulk-out-last-heading').textContent='';
    el('bulk-out-last-heading').classList.remove('edit-note');
    el('bulk-out-create-actions').hidden=false;
    el('bulk-out-edit-actions').hidden=true;
    el('bulk-outbound-body').inert=false;
    el('bulk-out-edit-save').disabled=false;
    toggleBulkCard('outbound',draft.open);
    if(currentTxnEntryMode()==='outbound') selectTxnEntryMode(draft.mode,false);
    global.DBMTTransactionDateSelection.changed();
  }

  function cancel(){
    if(!session || session.saving) return;
    reset();
    el('txn-bulk-date-toolbar').scrollIntoView({block:'center'});
  }

  function readRow(row,tr,index){
    const trader=tr.querySelector('.bulk-out-trader').value.trim();
    const note=tr.querySelector('.bulk-out-edit-note').value;
    const weight=tr.querySelector('.bulk-out-weight').valueAsNumber;
    const boxes=tr.querySelector('.bulk-out-box-count');
    const boxCount=parseOptionalBoxCount(boxes.value);
    const price=parseTransactionUnitPrice(tr.querySelector('.bulk-out-price-input'));
    const prefix=(index+1)+'번째 행 · ';
    const raw=row._erpRawOutbound || row.erpRawOutbound;
    if(!Number.isFinite(weight) || weight<0 || (!weight && !(raw && boxCount>0)) ||
       Math.abs(weight*100-Math.round(weight*100))>0.000001){
      throw Error(prefix+'출고중량을 소수 둘째 자리까지 입력해주세요.');
    }
    if(boxes.validity.badInput || Number.isNaN(boxCount)) throw Error(prefix+'박스수는 0 이상의 정수로 입력해주세요.');
    if(price===null || !Number.isFinite(price)) throw Error(prefix+'출고 단가를 입력해주세요. 무상 출고는 0을 입력하세요.');
    const next={...row};
    if(trader!==String(row.trader||'').trim()){
      next.trader=trader;
      const partnerId=getTraderInfo(trader).id || '';
      if(row.traderId) next.traderId=partnerId;
      if('businessPartnerId' in row) next.businessPartnerId=partnerId;
    }
    if(note!==String(row.note||'').replace(/[\r\n]/g,'')) next.note=note;
    if(boxCount!==parseOptionalBoxCount(row.boxCount)) next.boxCount=boxCount;
    if(weight!==Number(row.weight) || price!==Number(row.price) || row.price==null || row.price===''){
      next.weight=weight;
      next.price=price;
      next.amount=Math.round(price*weight);
    }
    return next;
  }

  function buildUpdates(edit){
    if(session!==edit || el('bulk-out-date').value!==edit.rows[0].date){
      throw Error('선택한 출고와 날짜를 다시 확인해주세요.');
    }
    const map=refreshBalances();
    const totals=new Map(),updates=[];
    edit.rows.forEach((row,i)=>{
      const next=readRow(row,edit.lines[i],i);
      if(Object.keys(next).some(key=>next[key]!==row[key])) updates.push(next);
      const key=sourceKey(row);
      if(!totals.has(key)) totals.set(key,{row,weight:0,boxes:0,changed:false});
      const sum=totals.get(key);
      sum.weight+=Number(next.weight);
      sum.boxes+=Number(next.boxCount || 0);
      if(next.weight!==row.weight || next.boxCount!==row.boxCount) sum.changed=true;
    });
    const partitioned=new Set(Object.values(map).filter(s=>s.stockArrivalDate && s.stockRowId).map(bulkOutboundSourceKey));
    for(const [key,sum] of totals){
      if(!sum.changed) continue;
      const row=sum.row, stock=map[key];
      if(!stock) throw Error(row.product+'의 출고일 기준 재고를 찾을 수 없습니다. 개별 수정에서 재고를 확인해주세요.');
      // A manual ERP shipment of a PDA receipt may exceed the book balance,
      // except when a particular arrival slice was selected.
      if((row._erpRawOutbound || row.erpRawOutbound) && !partitioned.has(bulkOutboundSourceKey(stock))) continue;
      if(sum.weight>stock.stock+0.000001) throw Error(row.product+'의 출고 합계가 출고일 재고 '+Number(stock.stock).toFixed(2)+' KG를 초과합니다.');
      if(stock.stockBoxes!=null && sum.boxes>stock.stockBoxes) throw Error(row.product+'의 박스 합계가 출고일 재고 '+stock.stockBoxes+'박스를 초과합니다.');
    }
    return updates;
  }

  async function save(){
    const edit=session;
    if(!edit || edit.saving || edit.token!==DBMTAuth.getSessionToken()) return;
    edit.saving=true;
    el('bulk-outbound-body').inert=true;
    el('bulk-out-edit-save').disabled=true;
    try{
      const updates=buildUpdates(edit);
      if(!updates.length) throw Error('변경된 출고 내용이 없습니다.');
      if(!confirm('변경한 출고 '+updates.length+'건을 수정할까요?')) return;
      setStatus('최신 재고 확인 후 저장 중입니다.');
      const count=await edit.commit(()=>buildUpdates(edit));
      if(session!==edit || !count) return;
      const stillEditing=el('bulk-outbound-body').getClientRects().length>0;
      reset();
      if(stillEditing) el('t-table').scrollIntoView({block:'start'});
      toast('출고 '+count+'건을 수정했습니다.');
    }catch(error){
      if(session===edit) setStatus(error.message || '출고 수정에 실패했습니다.',true);
    }finally{
      edit.saving=false;
      if(session===edit){
        el('bulk-outbound-body').inert=false;
        el('bulk-out-edit-save').disabled=false;
      }
    }
  }

  global.DBMTOutboundEdit={open,save,cancel,reset,refreshBalances,active:()=>!!session};
})(window);
