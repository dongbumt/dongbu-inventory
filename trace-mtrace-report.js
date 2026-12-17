(function(){
  'use strict';
  const byId = id=>document.getElementById(id);
  const panel = byId('trace-mtrace-report');
  if(!panel) return;
  const kind = byId('mtrace-report-kind');
  const species = byId('mtrace-report-species');
  const connection = byId('mtrace-report-connection');
  const message = byId('mtrace-report-message');
  const list = byId('mtrace-report-rows');
  const load = byId('mtrace-report-load');
  const check = byId('mtrace-report-status');
  const form = byId('mtrace-report-form');
  const history = byId('mtrace-report-history');
  const labels = {inbound:'매입실적', bundle:'묶음번호 구성', packaging:'포장실적', outbound:'매출실적'};
  const statuses = {succeeded:'접수 완료', failed:'기관 반려', sending:'전송 중', correction_required:'접수 확인 필요'};
  const types = {inbound:['입고'], bundle:['입고','사용'], packaging:['생산입고'], outbound:['출고']};
  let choices = [];
  let revision = 0;
  let mode = null;
  let operatorCode = null;
  let sending = false;

  function rpc(action, body = {}){
    return sbFunctionRequest('mtrace-report', {sessionToken:window.DBMTAuth.getSessionToken(), action, ...body});
  }

  function sendState(){
    const button = form.querySelector('button[type=submit]');
    if(!button) return;
    button.disabled = sending || !mode || !window.DBMTAuth?.can('trace_integration','api_send');
    button.textContent = mode === 'T' ? '테스트 전송' : '이력제 신고 전송';
  }

  async function refreshStatus(){
    if(!window.DBMTAuth?.can('trace_integration','view')) return;
    check.disabled = true;
    try{
      const result = await rpc('status');
      mode = result.ready ? result.mode : null;
      operatorCode = result.operatorCode;
      connection.textContent = mode === 'R' ? '운영 전송 연결' : mode === 'T' ? '테스트 전송 연결' : '사업장 신고 API 접속 설정이 필요합니다.';
      const items = (result.history || []).map(record=>{
        const li = document.createElement('li');
        const meat = record.provider === 'domestic_cattle' ? '소' : '돼지';
        li.textContent = [meat, labels[record.kind], record.source, statuses[record.status] || record.status, record.message].filter(Boolean).join(' · ');
        return li;
      });
      history.hidden = items.length === 0;
      history.querySelector('ul').replaceChildren(...items);
    }catch{
      mode = null;
      operatorCode = null;
      connection.textContent = '신고 서비스 연결을 확인할 수 없습니다.';
    }finally{
      check.disabled = false;
      sendState();
    }
  }

  function clear(){
    revision++;
    choices = [];
    list.replaceChildren();
    form.replaceChildren();
    form.hidden = true;
    load.disabled = false;
    message.textContent = '신고할 거래를 조회하세요.';
  }

  function field(parent, label, key, value, options, type = 'text'){
    const wrapper = document.createElement('label');
    wrapper.className = 'form-group';
    wrapper.textContent = label;
    const input = document.createElement(options ? 'select' : 'input');
    input.name = key;
    if(options){
      for(const [choice, text] of options){
        const option = document.createElement('option');
        option.value = choice;
        option.textContent = text;
        input.append(option);
      }
    }else{
      input.type = type;
    }
    input.value = value ?? '';
    input.setAttribute('aria-label', label);
    wrapper.append(input);
    parent.append(wrapper);
    return input;
  }

  function buildForm(){
    const fields = document.createElement('div');
    fields.className = 'trace-preview-filters';
    form.replaceChildren(fields);
    if(kind.value === 'bundle'){
      const now = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
      const number = field(fields,'묶음번호','bundleNo','');
      number.placeholder = 'L + 숫자 14자리';
      number.maxLength = 15;
      number.required = true;
      const dateInput = field(fields,'묶음 구성일','bundleDate',now,null,'date');
      dateInput.required = true;
      const serial = field(fields,'일련번호 3자리','serial','');
      serial.inputMode = 'numeric';
      serial.maxLength = 3;
      const makeNumber = ()=>{
        if(!operatorCode || !dateInput.value || !/^\d{1,3}$/.test(serial.value) || Number(serial.value) < 1) return;
        number.value = `L${species.value === 'cattle' ? '0' : '1'}${dateInput.value.replace(/-/g,'').slice(2)}${operatorCode}${serial.value.padStart(3,'0')}`;
      };
      serial.addEventListener('input',makeNumber);
      dateInput.addEventListener('change',makeNumber);
      if(species.value === 'cattle'){
        field(fields,'쇠고기 묶음 등급 요건을 확인했습니다','confirmedGrade',null,null,'checkbox').required = true;
      }
    }else if(kind.value === 'packaging'){
      if(species.value === 'cattle'){
        field(fields,'가공 차수','processOrder','',[['','선택'],['1','1차'],['2','2차'],['3','3차']]).required = true;
      }
    }else{
      field(fields,'거래처 사업자번호','businessNo','').required = true;
      field(fields,'거래처 상호','businessName','').required = true;
      const codes = species.value === 'cattle' ? ['077001','077010','077020'] : ['503010','503020','503030'];
      field(fields,'거래처 업종','siteType','',[['','선택'],...codes.map((code,i)=>[code,['도축장','가공장','판매장'][i]])]).required = true;
      field(fields,'반품 여부','returned','',[['','선택'],['N','일반 거래'],['Y','반품']]).required = true;
      if(species.value === 'pig'){
        field(fields,'지육·정육','partType','',[['','선택'],['P','정육'],['T','지육']]).required = true;
        if(kind.value === 'inbound'){
          field(fields,'매입 구분','purchaseType','',[['','선택'],['511010','자체매입'],['511020','외부매입']]).required = true;
        }
      }
    }
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'btn btn-primary';
    form.append(submit);
    form.hidden = false;
    sendState();
  }

  function render(rows){
    const table = document.createElement('table');
    table.className = 'trace-preview-table';
    const head = table.createTHead().insertRow();
    for(const text of ['선택','일자','구분','품목','이력번호','중량(KG)','거래처','부위코드','부위명','도체번호']){
      const th = document.createElement('th');
      th.textContent = text;
      head.append(th);
    }
    const body = table.createTBody();
    const savedTx = new Map((typeof transactions === 'undefined' ? [] : transactions).map(row=>[String(row.id),row]));
    const products = new Map((typeof labelProducts === 'undefined' ? [] : labelProducts).map(row=>[String(row.id),row]));
    choices = rows.map(row=>{
      const tr = body.insertRow();
      const tx = savedTx.get(String(row.transactionId)) || {};
      const product = products.get(String(tx.labelProductId || tx.productId)) || {};
      const selected = document.createElement('input');
      selected.type = kind.value === 'bundle' ? 'checkbox' : 'radio';
      selected.name = 'mtrace-selected';
      selected.setAttribute('aria-label', `${row.date} ${row.product} ${row.lot || ''}`);
      tr.insertCell().append(selected);
      for(const value of [row.date,row.transactionType,row.product,row.lot,row.weight,row.trader]){
        tr.insertCell().textContent = value ?? '';
      }
      const code = tx.nationalPartCode || product.nationalPartCode || '';
      const partCode = field(tr.insertCell(),'부위코드','partCode',code);
      const partName = field(tr.insertCell(),'부위명','partName',tx.nationalPartName || nationalPartNameForCode(code));
      partCode.size = 8;
      partName.size = 12;
      partCode.addEventListener('change',()=>{ partName.value = nationalPartNameForCode(partCode.value) || partName.value; });
      const slaughterNo = field(tr.insertCell(),'도체번호','slaughterNo',tx.slaughterNo || '');
      slaughterNo.size = 5;
      slaughterNo.maxLength = 4;
      slaughterNo.disabled = species.value !== 'pig';
      selected.addEventListener('change',()=>{
        const related = ['inbound','outbound'].includes(kind.value);
        if(!related || !selected.checked) return;
        const trader = typeof getTraderInfo === 'function' ? getTraderInfo(row.trader) : {};
        form.elements.businessNo.value = trader.regno || '';
        form.elements.businessName.value = trader.fullname || row.trader || '';
        form.elements.siteType.value = '';
      });
      return {row,selected,partCode,partName,slaughterNo};
    });
    list.replaceChildren(table);
    buildForm();
  }

  async function query(){
    if(!window.DBMTAuth?.requireAction('trace_integration','view')) return;
    clear();
    const current = revision;
    const from = byId('trace-preview-from').value;
    const to = byId('trace-preview-to').value;
    if(!from || !to || from > to){ message.textContent = '조회 기간을 확인하세요.'; return; }
    load.disabled = true;
    message.textContent = '신고 대상 거래를 조회하고 있습니다.';
    try{
      const provider = `domestic_${species.value}`;
      const result = await window.sbRpc('dbmt_erp_trace_preview', {
        p_token:window.DBMTAuth.getSessionToken(),p_provider:'domestic',p_from:from,p_to:to,
        p_query:'',p_status:'all',p_limit:500
      });
      if(current !== revision) return;
      if(!result?.ok) throw Error(result?.message || '거래 조회에 실패했습니다.');
      if(result.hasMore) throw Error('조회 결과가 500건을 초과했습니다. 기간을 좁혀주세요.');
      const rows = (result.rows || []).filter(row=>row.provider === provider && types[kind.value].includes(row.transactionType));
      if(rows.length) render(rows);
      message.textContent = rows.length ? `${labels[kind.value]} 후보 ${rows.length}건. 전송할 거래를 선택하세요.` : '선택한 조건에 해당하는 거래가 없습니다.';
    }catch(error){
      if(current === revision) message.textContent = error.message;
    }finally{
      if(current === revision) load.disabled = false;
    }
  }

  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(sending || !mode || !window.DBMTAuth?.requireAction('trace_integration','api_send')) return;
    const entries = choices.filter(choice=>choice.selected.checked).map(choice=>({
      id:String(choice.row.transactionId),updatedAt:choice.row.updatedAt,partCode:choice.partCode.value.trim(),
      partName:choice.partName.value.trim(),slaughterNo:choice.slaughterNo.value.trim()
    }));
    if(!entries.length){ message.textContent = '신고할 거래를 선택하세요.'; return; }
    if(entries.length > 100){ message.textContent = '한 묶음에 최대 100건을 선택할 수 있습니다.'; return; }
    const options = Object.fromEntries(new FormData(form));
    options.mode = mode;
    options.returned = options.returned === 'Y';
    options.confirmedGrade = form.elements.confirmedGrade?.checked === true;
    const scope = mode === 'T' ? '테스트' : '운영';
    if(!window.confirm(`${scope} · ${labels[kind.value]} · 선택 거래 ${entries.length}건을 이력제로 전송할까요?`)) return;
    sending = true;
    sendState();
    kind.disabled = species.disabled = load.disabled = true;
    message.textContent = '기관으로 전송하고 있습니다.';
    try{
      const reply = await rpc('send',{species:species.value,kind:kind.value,entries,options});
      message.textContent = `${scope} · ${reply.message} · 관리번호 ${reply.refNo}`;
      await refreshStatus();
    }catch(error){
      message.textContent = error.message;
    }finally{
      sending = false;
      kind.disabled = species.disabled = load.disabled = false;
      sendState();
    }
  });
  for(const input of [kind,species,byId('trace-preview-from'),byId('trace-preview-to')]) input.addEventListener('change',clear);
  panel.addEventListener('toggle',()=>{ if(panel.open) refreshStatus(); });
  check.addEventListener('click',refreshStatus);
  load.addEventListener('click',query);
})();
