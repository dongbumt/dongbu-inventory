(function(){
  'use strict';

  const panel = document.getElementById('trace-meatwatch');
  if(!panel) return;
  const byId = id => document.getElementById(id);
  const kindInput = byId('trace-meatwatch-kind');
  const loadButton = byId('trace-meatwatch-load');
  const downloadButton = byId('trace-meatwatch-download');
  const container = byId('trace-meatwatch-rows');
  const message = byId('trace-meatwatch-message');
  const kinds = {
    purchase:{label:'매입', type:'입고', trade:'1', refund:'1'},
    sale:{label:'매출', type:'출고', trade:'2', refund:'1'},
    receipt:{label:'반입', type:'입고', trade:'2', refund:'2'},
    return:{label:'반품', type:'출고', trade:'1', refund:'2'}
  };
  const headers = ['매입매출일','매입매출번호','거래구분','반품구분','매출처사업자번호',
    '매입.매출처','매출 대표자명','일출창고사업자번호','입출창고번호','수입유통식별번호',
    '부위코드','부위명','매입매출박스','매입매출중량','원료육구분','상품명'];
  const str = value => String(value ?? '').trim();
  let candidates = [];
  let generation = 0;

  function invalidate(){
    generation++;
    candidates = [];
    container.replaceChildren();
    downloadButton.disabled = true;
    loadButton.disabled = false;
    message.textContent = '기간과 거래 구분을 확인한 뒤 거래를 조회하세요.';
  }

  function cell(tr, value, field){
    const td = tr.insertCell();
    if(!field){ td.textContent = value; return; }
    const input = document.createElement('input');
    input.type = 'text';
    input.value = value ?? '';
    input.name = field;
    input.setAttribute('aria-label', field);
    input.size = field === '거래처' ? 18 : 9;
    td.append(input);
  }

  function render(kind){
    const table = document.createElement('table');
    table.className = 'trace-preview-table';
    const headings = ['선택','거래일','품목','이력번호','중량(KG)','전표번호','사업자번호',
      '거래처','대표자','창고사업자번호','창고번호','부위코드','박스','원료육구분'];
    const head = table.createTHead().insertRow();
    headings.forEach(label=>{
      const th = document.createElement('th');
      th.textContent = label;
      head.append(th);
    });
    const body = table.createTBody();
    const txById = new Map((typeof transactions === 'undefined' ? [] : transactions)
      .map(tx=>[String(tx.id), tx]));
    const productById = new Map((typeof labelProducts === 'undefined' ? [] : labelProducts)
      .map(product=>[String(product.id), product]));
    candidates.forEach(row=>{
      const tx = txById.get(String(row.transactionId)) || {};
      const product = productById.get(String(tx.labelProductId || tx.productId)) || {};
      const trader = typeof getTraderInfo === 'function' ? getTraderInfo(row.trader) : {};
      const tr = body.insertRow();
      const selected = document.createElement('input');
      selected.type = 'checkbox';
      selected.setAttribute('aria-label', `${row.date} ${row.product} 선택`);
      tr.insertCell().append(selected);
      [row.date, row.product, row.lot, row.weight].forEach(value=>cell(tr, value));
      cell(tr, '', '전표번호');
      cell(tr, str(trader.regno).replace(/-/g,''), '사업자번호');
      cell(tr, trader.fullname || row.trader, '거래처');
      cell(tr, trader.ceo, '대표자');
      cell(tr, '', '창고사업자번호');
      cell(tr, '', '창고번호');
      cell(tr, tx.nationalPartCode || product.nationalPartCode, '부위코드');
      cell(tr, tx.boxCount, '박스');
      cell(tr, '2', '원료육구분');
    });
    body.addEventListener('change', ()=>{
      downloadButton.disabled = !body.querySelector('input:checked');
    });
    container.replaceChildren(table);
    message.textContent = `${kind.label} 후보 ${candidates.length}건. 해당 거래를 체크하고 전표번호와 창고번호를 확인하세요.`;
  }

  async function load(){
    if(!window.DBMTAuth?.requireAction('trace_integration','view')) return;
    invalidate();
    const request = generation;
    const from = byId('trace-preview-from').value;
    const to = byId('trace-preview-to').value;
    const kind = kinds[kindInput.value];
    if(!from || !to || from > to){
      message.textContent = '올바른 조회 기간을 선택하세요.';
      return;
    }
    const token = window.DBMTAuth.getSessionToken();
    if(!token){ message.textContent = 'ERP에 다시 로그인하세요.'; return; }
    loadButton.disabled = true;
    message.textContent = '수입육 거래를 조회하고 있습니다.';
    try{
      const result = await window.sbRpc('dbmt_erp_trace_preview', {
        p_token:token, p_from:from, p_to:to, p_provider:'meatwatch', p_status:'all', p_query:'', p_limit:500
      });
      if(request !== generation) return;
      if(!result?.ok) throw Error(result?.message || '거래 조회에 실패했습니다.');
      if(result.hasMore) throw Error('조회 결과가 500건을 초과했습니다. 조회 기간을 좁혀주세요.');
      candidates = (result.rows || []).filter(row=>row.provider === 'meatwatch' && row.transactionType === kind.type);
      render(kind);
    }catch(error){
      if(request === generation) message.textContent = error.message;
    }finally{
      if(request === generation) loadButton.disabled = false;
    }
  }

  function download(){
    if(!window.DBMTAuth?.requireAction('trace_integration','view')) return;
    const kind = kinds[kindInput.value];
    const selected = [];
    try{
      if(!window.XLSX) throw Error('엑셀 기능을 불러오지 못했습니다. 화면을 새로고침하세요.');
      const trs = container.querySelectorAll('tbody tr');
      trs.forEach((tr,index)=>{
        if(!tr.querySelector('input:checked')) return;
        const row = candidates[index];
        const read = field => str(tr.querySelector(`input[name="${field}"]`).value);
        const fail = field => { throw Error(`${index+1}행 · ${row.product}: ${field}을(를) 확인하세요.`); };
        const date = str(row.date).replace(/-/g,'');
        const number = read('전표번호');
        const regno = read('사업자번호').replace(/-/g,'');
        const trader = read('거래처');
        const warehouseNo = read('창고번호');
        const warehouseRegNo = read('창고사업자번호').replace(/-/g,'');
        const lot = str(row.lot);
        const part = read('부위코드').toUpperCase();
        const partName = typeof nationalPartNameForCode === 'function' ? nationalPartNameForCode(part) : '';
        const boxes = read('박스');
        const rawKind = read('원료육구분');
        const weight = Number(row.weight);
        if(!/^\d{8}$/.test(date)) fail('거래일');
        if(!/^\d+$/.test(number) || !Number.isSafeInteger(Number(number)) || Number(number) < 1) fail('전표번호');
        if(!/^\d{10}$/.test(regno)) fail('사업자번호');
        if(!trader) fail('거래처');
        if(warehouseRegNo && !/^\d{10}$/.test(warehouseRegNo)) fail('창고사업자번호');
        if(!warehouseNo) fail('창고번호');
        if(!/^\d{12}$/.test(lot)) fail('수입유통식별번호');
        const prefix = row.meatType === '소고기' ? 'BF' : 'PK';
        if(!part.startsWith(prefix) || !partName) fail('부위코드');
        if(!/^\d+$/.test(boxes) || !Number.isSafeInteger(Number(boxes))) fail('박스 수');
        if(!Number.isFinite(weight) || weight <= 0) fail('중량');
        if(!/^\d$/.test(rawKind)) fail('원료육구분');
        selected.push([date,Number(number),kind.trade,kind.refund,regno,trader,read('대표자'),
          warehouseRegNo,warehouseNo,lot,part,partName,Number(boxes),weight,rawKind,row.product]);
      });
      if(!selected.length) throw Error('엑셀에 넣을 거래를 선택하세요.');
      const dates = selected.map(row=>row[0]).sort();
      const from = byId('trace-preview-from').value.replace(/-/g,'');
      const to = byId('trace-preview-to').value.replace(/-/g,'');
      const name = `수입유통영업UP-${kind.label}${from}-${to}`;
      if(dates[0] < from || dates[dates.length-1] > to) throw Error('기간을 바꾼 후에는 다시 조회하세요.');
      const header = kind === kinds.sale ? headers.slice(0,14) : headers;
      const book = window.XLSX.utils.book_new();
      const sheet = window.XLSX.utils.aoa_to_sheet([header, ...selected.map(row=>kind === kinds.sale ? row.slice(0,15) : row)]);
      window.XLSX.utils.book_append_sheet(book, sheet, name);
      window.XLSX.writeFile(book, `${name}.xlsx`);
      message.textContent = `${kind.label} ${selected.length}건을 엑셀로 저장했습니다.`;
    }catch(error){
      message.textContent = error.message;
    }
  }

  for(const input of [kindInput, byId('trace-preview-from'), byId('trace-preview-to')]){
    input.addEventListener('change', invalidate);
  }
  loadButton.addEventListener('click', load);
  downloadButton.addEventListener('click', download);
})();
