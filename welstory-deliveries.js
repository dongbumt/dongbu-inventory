(function(root){
  'use strict';

  const host = () => document.getElementById('p-welstory-deliveries');
  const field = name => host().querySelector('[data-wd="'+name+'"]');
  const model = root.DBMTWelstoryDeliveryModel;
  const sessionToken = () => root.DBMTAuth?.getSessionToken() || '';
  const canView = () => root.DBMTAuth?.isPersonal() && root.DBMTAuth.can('welstory_management','view');
  const canSeeAmounts = () => root.DBMTAuth.can('transactions','view') || root.DBMTAuth.can('customer_ledger','view');
  const revision = () => typeof localCoreRevision==='undefined' ? null : localCoreRevision;
  const number = new Intl.NumberFormat('ko-KR',{maximumFractionDigits:2});
  const state = {session:'',amounts:false,serial:0,rows:null,revision:null};

  function mount(){
    const page = host();
    if(!page || field('form')) return;
    page.innerHTML = `
      <section class="card">
        <div class="card-title"><div class="ct-bar"></div>삼성 납품내역</div>
        <p class="wd-rule">공장 출고일을 센터 입고일로 보고 고객배송일을 계산합니다. 일반 센터는 다음 날, 김해센터는 이틀 뒤 배송하며 김해센터 금요일 입고분은 월요일 배송입니다. 토요일에는 센터 입고가 없고 일요일에는 고객배송이 없습니다.</p>
        <form class="wd-filters" data-wd="form">
          <label>조회 기준<select data-wd="basis"><option value="delivery">삼성 고객배송일</option><option value="ship">공장 출고일</option></select></label>
          <label>시작일<input type="date" data-wd="from" required></label>
          <label>종료일<input type="date" data-wd="to" required></label>
          <label>납품센터<select data-wd="center"></select></label>
          <button type="submit" class="btn btn-primary btn-sm" data-wd="query">조회</button>
        </form>
        <div class="wd-status" data-wd="status" role="status"></div>
        <div class="wd-totals" data-wd="totals" aria-live="polite"></div>
        <div class="wd-table-wrap"><table aria-label="삼성센터 납품 내역">
          <thead><tr><th>공장 출고일</th><th>삼성 고객배송일(환산)</th><th>납품센터</th><th>품목명</th><th>이력번호</th><th>박스수</th><th>출고중량(kg)</th><th data-wd="amount-heading">출고금액(원)</th></tr></thead>
          <tbody data-wd="rows"></tbody>
        </table></div>
      </section>`;
    field('form').addEventListener('submit',event=>{event.preventDefault();load();});
    field('form').addEventListener('change',event=>{
      if(event.target===field('center')) render();
      else load();
    });
    resetFilters();
  }

  function setCenterChoices(rows){
    const select = field('center');
    const selected = select.value;
    const centers = new Set([...model.centerNames,...rows.map(row=>row.center),selected].filter(Boolean));
    select.replaceChildren(new Option('전체 센터',''));
    for(const name of [...centers].sort((a,b)=>a.localeCompare(b,'ko'))) select.add(new Option(name,name));
    select.value = selected;
  }

  function resetFilters(){
    const today = root.DBMTWelstoryModel.koreaDate();
    const year = Number(today.slice(0,4)), month = Number(today.slice(5,7));
    field('basis').value = 'delivery';
    field('from').value = today.slice(0,7)+'-01';
    field('to').value = new Date(Date.UTC(year,month,0)).toISOString().slice(0,10);
    field('center').value = '';
    setCenterChoices([]);
  }

  function filters(){
    return {basis:field('basis').value,from:field('from').value,to:field('to').value,center:field('center').value};
  }

  function status(message,error=false){
    field('status').textContent = message;
    field('status').classList.toggle('error',error);
  }

  function clearResults(){
    state.rows = null;
    field('rows').replaceChildren();
    field('totals').textContent = '';
    field('amount-heading').hidden = !state.amounts;
  }

  function applyPermissions(){
    if(!host() || !field('form')) return;
    const session = sessionToken();
    const allowed = Boolean(session && canView());
    const amounts = allowed && canSeeAmounts();
    if(!allowed || state.session!==session || state.amounts!==amounts){
      state.serial++;
      state.session = session;
      state.amounts = amounts;
      state.revision = null;
      clearResults();
      resetFilters();
      status(allowed?'':'조회 권한이 없습니다.');
    }
  }

  function render(){
    if(!state.rows) return;
    const result = model.report(state.rows,filters());
    const rows = result.rows;
    const fragment = document.createDocumentFragment();
    for(const row of rows){
      const tr = document.createElement('tr');
      const values = [row.shipDate,row.deliveryDate || '센터 입고일 확인',row.center,row.product,row.lot || '—',
        row.boxCount==null?'미기록':number.format(row.boxCount),number.format(row.weight)];
      if(state.amounts) values.push(row.amount==null?'—':number.format(row.amount));
      for(const value of values) tr.insertCell().textContent = value;
      fragment.append(tr);
    }
    if(!rows.length){
      const tr = document.createElement('tr'), cell = tr.insertCell();
      cell.colSpan = state.amounts ? 8 : 7;
      cell.textContent = '조회 조건에 해당하는 삼성센터 출고 내역이 없습니다.';
      fragment.append(tr);
    }
    field('rows').replaceChildren(fragment);
    const totals = [number.format(rows.length)+'건'];
    if(rows.length){
      totals.push('출고중량 '+number.format(result.weight)+' kg');
      if(result.unknownBoxes){
        if(result.unknownBoxes<rows.length) totals.push('기록된 박스수 '+number.format(result.boxes)+'박스');
        totals.push('박스수 미기록 '+number.format(result.unknownBoxes)+'건');
      }else totals.push('박스수 '+number.format(result.boxes)+'박스');
      if(state.amounts && result.amount!=null) totals.push('출고금액 '+number.format(result.amount)+'원');
    }
    field('totals').textContent = totals.join(' · ');
  }

  async function load(){
    applyPermissions();
    const token = sessionToken();
    if(!token || !canView()) return;
    const serial = ++state.serial;
    const {basis,from,to} = filters();
    clearResults();
    if(!from || !to || from>to){
      status('시작일과 종료일을 확인해주세요.',true);
      return;
    }
    state.revision = revision();
    status('납품내역을 조회하고 있습니다.');
    const current = () => state.serial===serial && sessionToken()===token && canView() && state.amounts===canSeeAmounts();
    try{
      const rows = await model.load({token,basis,from,to});
      if(!current()) return;
      state.rows = rows;
      setCenterChoices(rows);
      render();
      status('');
    }catch(error){
      if(current()) status(error.message || '납품내역을 불러오지 못했습니다.',true);
    }
  }

  function refreshLocal(){
    if(!host()?.classList.contains('active') || !field('form')) return;
    applyPermissions();
    if(canView() && state.revision!==revision()) return load();
  }

  function open(reason='menu'){
    mount();
    if(!host()) return;
    return reason==='menu' ? load() : refreshLocal();
  }

  root.DBMTWelstoryDeliveries = Object.freeze({open,refreshLocal,applyPermissions});
})(window);
