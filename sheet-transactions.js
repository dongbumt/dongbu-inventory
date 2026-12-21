// Extend the existing transaction controls. Picker selections, draft rows and all saves stay with the ERP.
(function(root){
  'use strict';
  if(!root.DBMTSheet)return;
  const byId=id=>document.getElementById(id);
  const value=id=>byId(id)?.value||'';
  const picker='.bulk-in-product,.bulk-in-trader,.bulk-out-stock-input,.bulk-out-trader,.bulk-transfer-stock';
  const allowed='.bulk-in-box-count,.bulk-in-weight,.bulk-in-price,.bulk-in-note,'+
    '.bulk-out-box-count,.bulk-out-weight,.bulk-out-price-input,.bulk-out-edit-note,'+
    '.bulk-transfer-boxes,.bulk-transfer-weight,.bulk-transfer-note,#t-box-count,#t-weight,#t-price,#t-note';
  const hints={
    inbound:'붙여넣기　이력번호(조회 전) → 박스수 → 중량 → 단가 → 비고',
    outbound:'붙여넣기　박스수 → 출고중량 → 단가',
    transfer:'붙여넣기　이동 박스수 → 이동 중량 → 비고'
  };
  const tbody=mode=>byId('bulk-'+mode+'-tbody');
  const nativeKeys=el=>el.matches(picker);
  function canFill(el){
    // A LOT edit invalidates all trace metadata. Never clear a previous lookup by pasting a rectangle.
    if(el.matches('.bulk-in-lot')){
      return !byId('bulk-in-meatwatch-lookup-all-btn').disabled &&
        !Array.from(el.closest('td').querySelectorAll('input[type=hidden]')).some(field=>field.value);
    }
    return el.matches(allowed);
  }
  function validate(el,v){
    if(el.matches('.bulk-in-lot')&&/^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i.test(v.trim()))
      return '엑셀의 이력번호를 텍스트 형식으로 복사해 주세요.';
  }
  function identity(el){
    const row=el.closest('tr');
    switch(row?.parentElement.id){
      case 'bulk-inbound-tbody':
        return JSON.stringify([value('bulk-in-date'),row.querySelector('.bulk-in-product-id').value]);
      case 'bulk-outbound-tbody':
        return JSON.stringify([value('bulk-out-date'),row.querySelector('.bulk-out-key').value,row.querySelector('.bulk-out-trader').value]);
      case 'bulk-transfer-tbody':
        return JSON.stringify([value('bulk-transfer-date'),value('bulk-transfer-from'),value('bulk-transfer-to'),row._transferStock?.key]);
      default:
        return JSON.stringify([typeof _editTxnId!=='undefined'?_editTxnId:null,
          ...['t-type','t-date','t-stock-key','t-label-product-id','t-lot','t-trader','t-stock-location','t-move-from','t-move-to'].map(value)]);
    }
  }
  function grids(){
    const mode=root.currentTxnEntryMode();
    if(mode==='single'){
      return [{rows:[['t-box-count','t-weight','t-price',null,'t-note'].map(id=>id&&byId(id))],
        canFill,identity,save:byId('t-add-btn')}];
    }
    const save=mode==='transfer'?byId('bulk-transfer-save-btn'):mode==='inbound'?
      byId('bulk-inbound-body').querySelector('button[onclick="saveBulkInbound()"]'):
      byId(root.DBMTOutboundEdit?.active()?'bulk-out-edit-save':'bulk-out-save-btn');
    // Retain gaps for calculated columns so paste never slides through a protected cell.
    const rows=Array.from(tbody(mode).rows,row=>Array.from(row.cells,td=>td.querySelector('input:not([type=hidden])')));
    return [{rows,canFill,nativeKeys,identity,validate,save}];
  }

  function summary(mode){
    const prefix=mode==='inbound'?'.bulk-in-':'.bulk-out-';
    let count=0,weight=0,amount=0,unpriced=0;
    for(const tr of tbody(mode).rows){
      const kg=Number(tr.querySelector(prefix+'weight').value);
      if(!kg)continue;
      count++;
      weight+=Math.round(kg*100);
      const price=tr.querySelector(prefix+(mode==='inbound'?'price':'price-input')).value;
      if(price===''||(mode==='inbound'&&!Number(price)))unpriced++;
      else amount+=Math.round(kg*Number(price));
    }
    return count+'행 · '+(weight/100).toFixed(2)+' KG · 입력 금액 '+amount.toLocaleString('ko-KR')+'원'+
      (unpriced?' ('+(mode==='inbound'?'자동 단가':'단가 미입력')+' '+unpriced+'행 제외)':'');
  }

  let cleanup;
  function onToggle(panel,enabled){
    cleanup?.();
    cleanup=null;
    if(!enabled)return;
    // Expand the matching grid only for an empty new entry. Never interrupt single-transaction edits.
    const mode=root.currentTxnEntryMode();
    const target={'입고':'inbound','출고':'outbound','재고이동':'transfer'}[value('t-type')];
    const standardRoute=target==='transfer'
      ? value('t-move-from')===STOCK_LOCATION_DEFAULT&&value('t-move-to')===STOCK_LOCATION_SECONDARY
      : value('t-stock-location')===STOCK_LOCATION_DEFAULT;
    const empty=byId('t-edit-banner').style.display==='none'&&(!value('t-date')||value('t-date')===root.localDateString())&&
      standardRoute&&!['t-stock-key','t-label-product-id','t-product-managed','t-stock-search','t-trader','t-lot',
        't-box-count','t-weight','t-price','t-note','t-proddate'].some(value);
    const opened=mode==='single'&&empty&&target&&!panel.querySelector('[data-txn-mode="'+target+'"]').hidden;
    if(opened)root.selectTxnEntryMode(target);
    else if(mode!=='single')root.toggleBulkCard(mode,true);

    const footers=new Map();
    let pending;
    function refresh(){
      pending=null;
      const active=root.currentTxnEntryMode();
      if(active!=='inbound'&&active!=='outbound')return; // Transfers already have a live subtotal.
      const total=footers.get(active).querySelector('strong');
      const text=summary(active);
      if(total.textContent!==text)total.textContent=text;
    }
    function schedule(){pending??=requestAnimationFrame(refresh);}
    const observer=new MutationObserver(schedule);
    for(const [name,hint] of Object.entries(hints)){
      const footer=document.createElement('div');
      footer.className='sheet-txn-summary';
      footer.append(hint,document.createElement('strong'));
      tbody(name).closest('.tbl-wrap').after(footer);
      footers.set(name,footer);
      if(name!=='transfer')observer.observe(tbody(name),{childList:true,subtree:true});
    }
    const card=byId('txn-entry-card');
    card.addEventListener('input',schedule);
    card.addEventListener('click',schedule);
    refresh();
    cleanup=()=>{
      observer.disconnect();
      cancelAnimationFrame(pending);
      card.removeEventListener('input',schedule);
      card.removeEventListener('click',schedule);
      for(const footer of footers.values())footer.remove();
      if(opened&&root.currentTxnEntryMode()===target&&!root.DBMTOutboundEdit?.active())root.selectTxnEntryMode('single');
    };
  }
  root.DBMTSheet.register({panel:'#p-transactions',grids,onToggle});
})(window);
