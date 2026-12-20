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

  function appendPartCodeSheet(xlsx, workbook, meatType, name){
    const codes = parseNationalPartSource(SM_IMPORT_PART_CODE_SOURCE[meatType]);
    const base = codes.filter(({code})=>code.length === 5);
    const detailHeadingRow = meatType === '소고기' ? 16 : 14;
    const sections = [
      ['부위'], ['부위코드','부위명'],
      ...base.map(({code,name})=>[code,name]),
      ...Array.from({length:detailHeadingRow - base.length - 2},()=>[]), ['상세 부위'],
      ...base.map(({code})=>[
        code,
        ...codes.filter(part=>part.code.length === 6 && part.code.startsWith(code))
          .map(part=>`${part.code}|${part.name}`)
      ])
    ];
    const sheet = xlsx.utils.aoa_to_sheet(sections);
    const lastColumn = xlsx.utils.decode_range(sheet['!ref']).e.c;
    sheet['!merges'] = [
      xlsx.utils.decode_range('A1:B1'),
      {s:{r:detailHeadingRow,c:0},e:{r:detailHeadingRow,c:lastColumn}}
    ];
    xlsx.utils.book_append_sheet(workbook,sheet,name);
  }

  function exportRows(rows, kind){
    const ledger = typeof transactions === 'undefined' ? [] : transactions;
    const txById = new Map(ledger.map(tx=>[String(tx.id),tx]));
    const productById = new Map((typeof labelProducts === 'undefined' ? [] : labelProducts)
      .map(product=>[String(product.id),product]));
    // The ledger does not supply a MeatWatch slip or confirmed return flag.
    const missing = new Set(['전표번호']);
    if(kind.needsReturnCheck) missing.add('반입·반품 여부');
    const values = rows.map(row=>{
      const tx = txById.get(String(row.transactionId)) || {};
      const product = productById.get(String(tx.labelProductId || tx.productId)) || {};
      const trader = typeof getTraderInfo === 'function' ? getTraderInfo(row.trader) : {};
      const check = (value, valid, name) => {
        if(valid) return value;
        missing.add(name);
        return '';
      };
      const date = str(row.date).replace(/-/g,'');
      const regno = str(trader.regno).replace(/-/g,'');
      const name = str(trader.fullname) || str(row.trader);
      const lot = str(row.lot);
      const representative = str(trader.ceo);
      const part = str(tx.nationalPartCode || product.nationalPartCode).toUpperCase();
      const partName = typeof nationalPartNameForCode === 'function' ? nationalPartNameForCode(part) : '';
      const partPrefix = row.meatType === '소고기' ? 'BF' : row.meatType === '돼지고기' ? 'PK' : '';
      const validPart = Boolean(partPrefix && part.startsWith(partPrefix) && partName);
      const productName = kind === kinds.sale ? exportProductName(row,tx,product) : '';
      const boxes = str(tx.boxCount);
      const weight = Number(Number(row.weight).toFixed(2));
      return [
        check(date,/^\d{8}$/.test(date),'거래일'),'',
        kind.trade,kind.needsReturnCheck ? '' : '1',
        check(regno,/^\d{10,11}$/.test(regno),'사업자등록번호 또는 교부번호'),
        check(name,Boolean(name),'거래처'),check(representative,Boolean(representative),'대표자명'),'',warehouseNumber,
        check(lot,/^(?:\d{12}|\d{24})$/.test(lot),'이력번호'),
        check(part,validPart,'부위코드'),productName || (validPart ? partName : ''),
        check(Number(boxes),/^\d+$/.test(boxes) && Number.isSafeInteger(Number(boxes)),'박스 수'),
        check(weight,Number.isFinite(weight) && weight > 0,'중량'),rawMeatCategory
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
      const xlsx = window.XLSX;
      const workbook = xlsx.utils.book_new();
      const sheet = xlsx.utils.aoa_to_sheet([headers,...values]);
      values.forEach((row,index)=>{
        if(typeof row[13] === 'number') sheet[`N${index+2}`].z = '0.00';
      });
      xlsx.utils.book_append_sheet(workbook,sheet,'Sheet1');
      appendPartCodeSheet(xlsx,workbook,'소고기','쇠고기부위');
      appendPartCodeSheet(xlsx,workbook,'돼지고기','돼지고기부위');
      xlsx.writeFile(workbook,`확인용-${name}.xls`,{bookType:'biff8'});
      const verifyReturn = kind.needsReturnCheck ? ` 실제 ${kind.label} 건만 남기고 D열에 2를 입력하세요.` : '';
      message.textContent = `${kind.label} 후보 ${rows.length}건을 제출 양식(.xls)으로 내려받았습니다. 업로드 전 확인 항목: ${[...missing].join('·')}.${verifyReturn}`;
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
