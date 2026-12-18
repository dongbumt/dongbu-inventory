(function(){
  'use strict';

  const byId = id => document.getElementById(id);
  const form = byId('trace-meatwatch-form');
  if(!form) return;
  const fromInput = byId('trace-meatwatch-from');
  const toInput = byId('trace-meatwatch-to');
  const kindInput = byId('trace-meatwatch-kind');
  const downloadButton = byId('trace-meatwatch-download');
  const message = byId('trace-meatwatch-message');
  const kinds = {
    purchase:{label:'매입',type:'입고',trade:'1'},
    sale:{label:'매출',type:'출고',trade:'2'},
    receipt:{label:'반입',type:'입고',trade:'2',needsReturnCheck:true},
    return:{label:'반품',type:'출고',trade:'1',needsReturnCheck:true}
  };
  const headers = ['매입매출일','매입매출번호','거래구분','반품구분','매출처사업자번호',
    '매입.매출처','매출 대표자명','일출창고사업자번호','입출창고번호','수입유통식별번호',
    '부위코드','부위명','매입매출박스','매입매출중량','원료육구분','상품명'];
  const warehouseNumber = '11';
  const rawMeatCategory = '2';
  const str = value => String(value ?? '').trim();
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
  fromInput.value = toInput.value = today;

  function exportProductName(row, tx, product){
    const name = str(tx.product) || str(row.product);
    if(!name) return '';
    const brand = str(tx.brand) || str(product.brand);
    const origin = str(row.origin) || str(tx.origin);
    const grade = str(tx.grade) || str(product.grade);
    const contains = value => name.toLowerCase().includes(value.toLowerCase());
    const gradeInName = name.toLowerCase().split(/[\s()]+/).includes(grade.toLowerCase());
    return [
      name + (brand && !contains(brand) ? `(${brand})` : ''),
      origin && !contains(origin) ? origin : '',
      gradeInName ? '' : grade
    ].filter(Boolean).join(' ');
  }

  function exportRows(rows, kind){
    const ledger = typeof transactions === 'undefined' ? [] : transactions;
    const txById = new Map(ledger.map(tx=>[String(tx.id),tx]));
    const productById = new Map((typeof labelProducts === 'undefined' ? [] : labelProducts)
      .map(product=>[String(product.id),product]));
    const traderInfo = name => typeof getTraderInfo === 'function' ? getTraderInfo(name) : {};
    const suppliersByStock = new Map();
    const stockKey = (tx, lot) => JSON.stringify([str(tx.stockRowId),str(lot)]);
    if(kind === kinds.sale){
      for(const tx of ledger){
        if(tx.type !== '입고' || !tx.stockRowId || !tx.lot || !tx.trader) continue;
        const key = stockKey(tx,tx.lot);
        const suppliers = suppliersByStock.get(key) || new Set();
        suppliers.add(str(traderInfo(tx.trader).fullname) || str(tx.trader));
        suppliersByStock.set(key,suppliers);
      }
    }
    // The ledger does not supply a MeatWatch slip or confirmed return flag.
    const missing = new Set(['전표번호']);
    if(kind.needsReturnCheck) missing.add('반입·반품 여부');
    const values = rows.map(row=>{
      const tx = txById.get(String(row.transactionId)) || {};
      const product = productById.get(String(tx.labelProductId || tx.productId)) || {};
      const trader = traderInfo(row.trader);
      const check = (value, valid, name) => {
        if(valid) return value;
        missing.add(name);
        return '';
      };
      const date = str(row.date).replace(/-/g,'');
      const regno = str(trader.regno).replace(/-/g,'');
      const name = str(trader.fullname) || str(row.trader);
      const lot = str(row.lot);
      const locationCode = str(tx.stockLocation) || str(tx.location)
        || str(kind.type === '입고' ? row.toLocation : row.fromLocation);
      const location = typeof DBMTStockLocations === 'undefined'
        ? locationCode : DBMTStockLocations.label(locationCode);
      const suppliers = suppliersByStock.get(stockKey(tx,lot));
      // SM leaves Q blank and places the branch and purchase counterparty in untitled R/S columns.
      const supplier = kind === kinds.purchase || kind === kinds.return ? name
        : suppliers?.size === 1 ? [...suppliers][0] : '';
      const part = str(tx.nationalPartCode || product.nationalPartCode).toUpperCase();
      const partName = typeof nationalPartNameForCode === 'function' ? nationalPartNameForCode(part) : '';
      const partPrefix = row.meatType === '소고기' ? 'BF' : 'PK';
      const validPart = part.startsWith(partPrefix) && Boolean(partName);
      const boxes = str(tx.boxCount);
      const weight = Number(row.weight);
      return [
        check(date,/^\d{8}$/.test(date),'거래일'),'',
        kind.trade,kind.needsReturnCheck ? '' : '1',
        check(regno,/^\d{10}$/.test(regno),'사업자번호'),
        check(name,Boolean(name),'거래처'),str(trader.ceo),'',warehouseNumber,
        check(lot,/^\d{12}$/.test(lot),'수입유통식별번호'),
        check(part,validPart,'부위코드'),validPart ? partName : '',
        check(Number(boxes),/^\d+$/.test(boxes) && Number.isSafeInteger(Number(boxes)),'박스 수'),
        check(weight,Number.isFinite(weight) && weight > 0,'중량'),rawMeatCategory,
        exportProductName(row,tx,product),null,location,supplier
      ];
    });
    return {values,missing};
  }

  async function download(event){
    event.preventDefault();
    if(downloadButton.disabled || !window.DBMTAuth?.requireAction('trace_integration','view')) return;
    const from = fromInput.value;
    const to = toInput.value;
    const kind = kinds[kindInput.value];
    if(!from || !to || from > to){
      message.textContent = '시작일과 종료일을 확인하세요.';
      return;
    }
    const token = window.DBMTAuth.getSessionToken();
    if(!token){ message.textContent = 'ERP에 다시 로그인하세요.'; return; }
    downloadButton.disabled = true;
    const filters = [fromInput,toInput,kindInput];
    filters.forEach(input=>{ input.disabled = true; });
    message.textContent = '엑셀 자료를 준비하고 있습니다.';
    try{
      if(!window.XLSX) throw Error('엑셀 기능을 불러오지 못했습니다. 화면을 새로고침하세요.');
      const result = await window.sbRpc('dbmt_erp_trace_preview', {
        p_token:token, p_from:from, p_to:to, p_provider:'meatwatch', p_status:'all', p_query:'', p_limit:500
      });
      if(!result?.ok) throw Error(result?.message || '엑셀 자료를 조회하지 못했습니다.');
      if(result.hasMore) throw Error('조회 결과가 500건을 초과했습니다. 기간을 좁혀주세요.');
      const rows = (result.rows || []).filter(row=>row.provider === 'meatwatch' && row.transactionType === kind.type
        && row.date >= from && row.date <= to);
      if(!rows.length){
        message.textContent = `${kind.label}에 해당하는 자료가 없습니다.`;
        return;
      }
      const {values,missing} = exportRows(rows,kind);
      const dateTag = `${from.replace(/-/g,'')}-${to.replace(/-/g,'')}`;
      const name = `수입유통영업UP-${kind.label}${dateTag}`;
      const workbook = window.XLSX.utils.book_new();
      const sheet = window.XLSX.utils.aoa_to_sheet([headers,...values]);
      window.XLSX.utils.book_append_sheet(workbook,sheet,name);
      window.XLSX.writeFile(workbook,`확인용-${name}.xlsx`);
      const verifyReturn = kind.needsReturnCheck ? ` 실제 ${kind.label} 건만 남겨 주세요.` : '';
      message.textContent = `${kind.label} 후보 ${rows.length}건을 확인용 엑셀로 내려받았습니다. 업로드 전에 ${[...missing].join('·')}을(를) 확인하세요.${verifyReturn}`;
    }catch(error){
      message.textContent = error.message;
    }finally{
      filters.forEach(input=>{ input.disabled = false; });
      downloadButton.disabled = false;
    }
  }

  for(const input of [fromInput,toInput,kindInput]){
    input.addEventListener('change',()=>{ message.textContent = ''; });
  }
  form.addEventListener('submit',download);
})();
