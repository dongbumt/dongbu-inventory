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
    purchase:{label:'매입',type:'입고',trade:'1',status:'1'},
    sale:{label:'매출',type:'출고',trade:'2',status:'1'},
    receipt:{label:'반입',type:'입고',trade:'2',status:'2'},
    return:{label:'반품',type:'출고',trade:'1',status:'2'}
  };
  const headers = [
    '매입.매출일자','매입.매출번호','거래구분','반품구분','매입.매출처\n사업자등록번호 또는 교부번호',
    '매입.매출처명','매입.매출처\n대표자명','입출고창고\n사업자등록번호','입출고연계\n번호','이력번호',
    '부위코드','부위명(제품명)','매입.매출\n수량(박스)','매입.매출\n중량(Kg)','제품구분'
  ];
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

  function transactionKind(tx){
    if(tx.type !== '입고' && tx.type !== '출고') return null;
    const inbound = tx.type === '입고';
    if(tx._pdaAction === 'return') return inbound ? kinds.receipt : kinds.return;
    const note = str(tx.note);
    const tag = (note.match(/^\[([^\]]+)\]/)?.[1] || note).replace(/\s+/g,'');
    if(inbound && (['반입','반품','매출반품','반입(매출반품)'].includes(tag) || tx.trader === '제품 반입')){
      return kinds.receipt;
    }
    if(!inbound && ['반품','매입반품','반품반출','반출(반품)'].includes(tag)) return kinds.return;
    return inbound ? kinds.purchase : kinds.sale;
  }

  function registrationTime(tx){
    return Number(window.transactionRegistrationTimes?.[String(tx.id)]) || 0;
  }

  function previousSale(tx, shipments){
    const returnTime = registrationTime(tx);
    const prior = (shipments.get(str(tx._pdaLabelId)) || [])
      .filter(sale=>sale.date < tx.date ||
        (sale.date === tx.date && (!returnTime || !registrationTime(sale) || registrationTime(sale) < returnTime)))
      .sort((a,b)=>b.date.localeCompare(a.date) || registrationTime(b)-registrationTime(a));
    const [first,next] = prior;
    if(!first) return null;
    if(first.date === tx.date && (!registrationTime(first) || !returnTime)) return null;
    if(next?.date === first.date && (!registrationTime(next) || registrationTime(next) === registrationTime(first))) return null;
    return first;
  }

  function exportRows(rows, kind, ledger){
    const txById = new Map(ledger.map(tx=>[str(tx.id),tx]));
    const productById = new Map((typeof labelProducts === 'undefined' ? [] : labelProducts)
      .map(product=>[String(product.id),product]));
    const shipments = new Map();
    if(kind === kinds.receipt){
      for(const tx of ledger){
        if(tx.type !== '출고' || tx._pdaAction !== 'ship' || !tx._pdaLabelId || !tx.trader || !tx.date) continue;
        const label = str(tx._pdaLabelId);
        const sales = shipments.get(label) || [];
        sales.push(tx);
        shipments.set(label,sales);
      }
    }
    const missing = new Set();
    const values = [];
    let unclassified = 0;
    for(const row of rows){
      const tx = txById.get(str(row.transactionId));
      if(!tx || tx.type !== row.transactionType || str(tx.date) !== row.date){
        unclassified++;
        continue;
      }
      if(transactionKind(tx) !== kind) continue;
      const product = productById.get(String(tx.labelProductId || tx.productId)) || {};
      const traderKey = kind === kinds.receipt && row.trader === '제품 반입'
        ? str(previousSale(tx,shipments)?.trader) : str(row.trader);
      const trader = typeof getTraderInfo === 'function' ? getTraderInfo(traderKey) : {};
      const check = (value, valid, name) => {
        if(valid) return value;
        missing.add(name);
        return '';
      };
      const date = str(row.date).replace(/-/g,'');
      // PDA checkout/receipt batches already identify a document. A PDA return may span customers.
      const documentId = str(kind.status === '1' && (tx._pdaRequestId || tx._pdaRawRequestId) || tx.id);
      const document = /^[1-9]\d{0,14}$/.test(documentId) ? Number(documentId) : documentId;
      const regno = str(trader.regno).replace(/-/g,'');
      const name = str(trader.fullname) || traderKey;
      const lot = str(row.lot);
      const representative = str(trader.ceo);
      const part = str(tx.nationalPartCode || product.nationalPartCode).toUpperCase();
      const partName = typeof nationalPartNameForCode === 'function' ? nationalPartNameForCode(part) : '';
      const partPrefix = row.meatType === '소고기' ? 'BF' : row.meatType === '돼지고기' ? 'PK' : '';
      const validPart = Boolean(partPrefix && part.startsWith(partPrefix) && partName);
      const productName = kind === kinds.sale ? exportProductName(row,tx,product) : '';
      const boxes = str(tx.boxCount);
      const weight = Number(Number(row.weight).toFixed(2));
      values.push([
        check(date,/^\d{8}$/.test(date),'거래일'),document,
        kind.trade,kind.status,
        check(regno,/^\d{10,11}$/.test(regno),'사업자등록번호 또는 교부번호'),
        check(name,Boolean(name),'거래처'),check(representative,Boolean(representative),'대표자명'),'',warehouseNumber,
        check(lot,/^(?:\d{12}|\d{24})$/.test(lot),'이력번호'),
        check(part,validPart,'부위코드'),productName || (validPart ? partName : ''),
        check(Number(boxes),/^\d+$/.test(boxes) && Number.isSafeInteger(Number(boxes)),'박스 수'),
        check(weight,Number.isFinite(weight) && weight > 0,'중량'),rawMeatCategory
      ]);
    }
    return {values,missing,unclassified};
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
      const ledger = typeof transactions === 'undefined' ? [] : transactions;
      const {values,missing,unclassified} = exportRows(rows,kind,ledger);
      const skipped = unclassified ? ` ERP 원본을 확인하지 못한 ${unclassified}건은 제외했습니다.` : '';
      if(!values.length){
        message.textContent = `${kind.label}으로 확인된 자료가 없습니다.${skipped}`;
        return;
      }
      const dateTag = `${from.replace(/-/g,'')}-${to.replace(/-/g,'')}`;
      const name = `수입유통영업UP-${kind.label}${dateTag}`;
      const xlsx = window.XLSX;
      const workbook = xlsx.utils.book_new();
      const sheet = xlsx.utils.aoa_to_sheet([headers,...values]);
      values.forEach((row,index)=>{
        if(typeof row[13] === 'number') sheet[`N${index+2}`].z = '0.00';
      });
      xlsx.utils.book_append_sheet(workbook,sheet,name);
      xlsx.writeFile(workbook,`${name}.xls`,{bookType:'biff8'});
      const review = missing.size ? ` 업로드 전 확인 항목: ${[...missing].join('·')}.` : '';
      message.textContent = `${kind.label} ${values.length}건을 제출 양식(.xls)으로 내려받았습니다.${review}${skipped}`;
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
