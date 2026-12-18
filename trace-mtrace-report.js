(function(){
  'use strict';
  const byId = id=>document.getElementById(id);
  const panel = byId('trace-mtrace-report');
  if(!panel) return;
  const tabs = [...panel.querySelectorAll('[data-mtrace-kind]')];
  const presets = [...panel.querySelectorAll('[data-mtrace-days]')];
  const dateFrom = byId('mtrace-report-from');
  const dateTo = byId('mtrace-report-to');
  const species = byId('mtrace-report-species');
  const connection = byId('mtrace-report-connection');
  const message = byId('mtrace-report-message');
  const list = byId('mtrace-report-rows');
  const detail = byId('mtrace-report-detail');
  const workspace = detail.parentElement;
  const selection = byId('mtrace-report-selection');
  const load = byId('mtrace-report-load');
  const check = byId('mtrace-report-status');
  const form = byId('mtrace-report-form');
  const history = byId('mtrace-report-history');
  const labels = {inbound:'매입실적', bundle:'묶음번호 구성', packaging:'포장실적', outbound:'매출실적'};
  const statuses = {succeeded:'접수 완료', failed:'기관 반려', sending:'전송 중', correction_required:'접수 확인 필요'};
  const types = {inbound:['입고'], packaging:['생산입고'], outbound:['출고']};
  let kind = 'inbound';
  let groups = [];
  let active = null;
  let receipts = new Map();
  let revision = 0;
  let loadedRange = null;
  let mode = null;
  let sending = false;

  function koreaToday(){
    return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
  }

  function setPeriod(days){
    const today = koreaToday();
    const start = new Date(`${today}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - days + 1);
    dateFrom.value = start.toISOString().slice(0,10);
    dateTo.value = today;
  }

  setPeriod(1);

  function rpc(action, body = {}){
    return sbFunctionRequest('mtrace-report', {sessionToken:window.DBMTAuth.getSessionToken(), action, ...body});
  }

  function sendState(){
    const button = form.querySelector('button[type=submit]');
    if(!button) return;
    button.disabled = sending || !mode || !selectedCount() || !window.DBMTAuth?.can('trace_integration','apiSend');
    button.textContent = mode === 'T' ? '선택 건 테스트 전송' : '선택 건 실적신고 전송';
  }

  async function refreshStatus(){
    if(!window.DBMTAuth?.can('trace_integration','view')) return;
    if(check.disabled) return;
    check.disabled = true;
    try{
      const result = await rpc('status');
      const nextMode = result.ready ? result.mode : null;
      if(mode !== nextMode) receipts.clear();
      mode = nextMode;
      for(const record of result.history || []){
        if(record.source.startsWith('tx:')) receipts.set(`${record.provider}:${record.kind}:${record.source.slice(3)}`,record);
      }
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
      connection.textContent = '신고 서비스 연결을 확인할 수 없습니다.';
    }finally{
      check.disabled = false;
      updateSelection();
    }
  }

  function clear(){
    revision++;
    loadedRange = null;
    groups = [];
    active = null;
    workspace.classList.remove('report-inbound-workspace');
    list.replaceChildren();
    detail.replaceChildren();
    selection.hidden = true;
    byId('mtrace-report-issues')?.remove();
    form.replaceChildren();
    form.hidden = true;
    load.disabled = false;
    message.textContent = '신고할 거래를 조회하세요.';
  }

  function field(parent, label, key, value, options, type = 'text'){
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
    if(parent.tagName === 'TD'){
      parent.append(input);
    }else{
      const wrapper = document.createElement('label');
      wrapper.className = 'form-group';
      wrapper.append(label,input);
      parent.append(wrapper);
    }
    return input;
  }

  function buildForm(settings = {}){
    const fields = document.createElement('div');
    fields.className = 'trace-preview-filters';
    const heading = document.createElement('p');
    heading.textContent = kind === 'bundle' ? '선택한 원육의 묶음 정보' : `${active.date} · ${active.name} 신고 정보`;
    form.replaceChildren(heading,fields);
    if(kind === 'bundle'){
      heading.textContent = `생산입고 묶음번호 ${active.bundleNo} · 구성일 ${active.bundleDate}`;
      if(species.value === 'cattle'){
        field(fields,'쇠고기 묶음 등급 요건을 확인했습니다','confirmedGrade',null,null,'checkbox').required = true;
      }
    }else if(kind === 'packaging'){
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
        if(kind === 'inbound'){
          field(fields,'매입 구분','purchaseType','',[['','선택'],['511010','자체매입'],['511020','외부매입']]).required = true;
        }
      }
    }
    for(const [key,value] of Object.entries(settings)){
      const input = form.elements.namedItem(key);
      if(!input) continue;
      if(input.type === 'checkbox') input.checked = value === true;
      else input.value = value;
    }
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'btn btn-primary';
    form.append(submit);
    form.hidden = false;
    sendState();
  }

  function tableFor(tableClass, columns, label){
    const table = document.createElement('table');
    table.className = `trace-preview-table report-table ${tableClass}`;
    table.setAttribute('aria-label',label);
    const colgroup = document.createElement('colgroup');
    table.append(colgroup);
    const head = table.createTHead().insertRow();
    for(const [text,width] of columns){
      const col = document.createElement('col');
      if(width) col.style.width = `${width}px`;
      colgroup.append(col);
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = text;
      head.append(th);
    }
    return {table,body:table.createTBody()};
  }

  function saveSettings(){
    if(!active || form.hidden) return;
    active.settings = {...Object.fromEntries(new FormData(form)),confirmedGrade:form.elements.confirmedGrade?.checked === true};
    active.valid = form.checkValidity();
  }

  function selectedCount(){
    return groups.flatMap(group=>group.items).filter(item=>item.check.checked && !item.check.disabled).length;
  }

  function updateSelection(){
    for(const group of groups){
      let count = 0;
      let available = 0;
      const state = new Set();
      for(const item of group.items){
        const receipt = kind === 'bundle' ? null : receipts.get(`domestic_${species.value}:${kind}:${item.row.transactionId}`);
        item.check.disabled = !!receipt;
        if(receipt) item.check.checked = false;
        if(receipt) state.add(statuses[receipt.status] || receipt.status);
        else available++;
        if(item.check.checked) count++;
        item.statusCell.textContent = receipt ? (statuses[receipt.status] || receipt.status) : '접수 미확인';
      }
      group.check.checked = available > 0 && count === available;
      group.check.indeterminate = count > 0 && count !== available;
      group.check.disabled = available === 0;
      group.statusCell.title = group.statusCell.textContent = state.size
        ? [...state, ...(available ? ['미확인 포함'] : [])].join(' · ') : '접수 미확인';
    }
    byId('mtrace-report-count').textContent = `품목 ${selectedCount()}건 선택`;
    sendState();
  }

  function setGroup(group, value){
    for(const item of group.items) if(!item.check.disabled) item.check.checked = value;
  }

  function inboundDetail(group){
    const [item] = group.items;
    if(item.details) return item.details;
    const card = document.createElement('section');
    card.className = 'report-inbound-detail';
    card.setAttribute('aria-label','선택한 입고 품목 상세');
    const heading = document.createElement('h3');
    heading.textContent = item.productName;
    const context = document.createElement('p');
    context.textContent = `${group.date} · ${group.name}`;
    const fields = document.createElement('dl');
    const columns = [[6,'이력번호'],[2,'산지'],[3,'등급'],[4,'박스'],[5,'중량(kg)'],[10,'접수 상태'],
      [7,'부위코드'],[8,'부위명'],[9,'도체번호']];
    for(const [index,label] of columns){
      const entry = document.createElement('div');
      const term = document.createElement('dt');
      term.textContent = label;
      const value = document.createElement('dd');
      const cell = item.element.cells[index];
      value.append(...cell.childNodes);
      if(!value.childNodes.length) value.textContent = '—';
      if(index === 10) item.statusCell = value;
      entry.append(term,value);
      fields.append(entry);
    }
    const selectionLabel = document.createElement('label');
    selectionLabel.className = 'report-inbound-pick';
    selectionLabel.append(item.check,' 이 품목 선택');
    card.append(heading,context,fields,selectionLabel);
    item.details = card;
    return card;
  }

  function displayGroup(group){
    if(active === group) return;
    saveSettings();
    if(active) active.element.classList.remove('report-active');
    active = group;
    group.element.classList.add('report-active');
    if(kind === 'inbound'){
      detail.replaceChildren(inboundDetail(group));
    }else{
      const {table,body} = tableFor('report-items',[
        ['선택',44],['품목'],['산지',96],['등급',68],['박스',48],['중량(kg)',78],
        ['이력번호',143],['부위코드',88],['부위명',126],['도체번호',78],['접수 상태',120]
      ],`${group.date} ${group.name} 품목`);
      body.append(...group.items.map(item=>item.element));
      detail.replaceChildren(table);
    }
    buildForm(group.settings);
  }

  function render(rows){
    const bundle = kind === 'bundle';
    const inbound = kind === 'inbound';
    workspace.classList.toggle('report-inbound-workspace',inbound);
    const summaryClass = bundle ? 'report-summary report-bundle-summary'
      : inbound ? 'report-summary report-inbound-summary' : 'report-summary';
    const summaryColumns = inbound ? [
      ['선택',44],['입고일',96],['거래처',115],['품목 · 이력번호'],['중량(kg)',76],['접수 상태',94]
    ] : [
      ['선택',44],[bundle ? '생산일' : '거래일',110],[bundle ? '생산작업' : '거래처·작업'],
      ...(bundle ? [['묶음번호',150]] : []),['건수',62],['총중량(kg)',100],['접수 상태',155]
    ];
    const {table,body} = tableFor(summaryClass,summaryColumns,
      bundle ? '생산작업과 묶음번호' : inbound ? '매입 품목 목록' : '거래처 및 생산작업');
    const savedTx = new Map((typeof transactions === 'undefined' ? [] : transactions).map(row=>[String(row.id),row]));
    const products = new Map((typeof labelProducts === 'undefined' ? [] : labelProducts).map(row=>[String(row.id),row]));
    const workProducts = new Map();
    for(const tx of savedTx.values()){
      const workId = String(tx._prodId || tx.prodId || '');
      if(tx.type !== '생산입고' || !workId || !tx.product || tx.deletedAt || tx.deleted_at) continue;
      if(!workProducts.has(workId)) workProducts.set(workId,new Set());
      workProducts.get(workId).add(tx.product);
    }
    const grouped = new Map();
    for(const row of rows){
      const tx = savedTx.get(String(row.transactionId)) || {};
      const product = products.get(String(row.labelProductId || tx.labelProductId || tx.productId)) || {};
      const work = String(row.sourceKey || '').startsWith('prod:') ? row.sourceKey : '';
      const key = bundle ? work : inbound ? String(row.transactionId) : JSON.stringify([row.date,row.trader || '',work]);
      if(!grouped.has(key)){
        const trader = typeof getTraderInfo === 'function' ? getTraderInfo(row.trader) : {};
        grouped.set(key,{date:row.workDate || row.date,name:row.trader || (work ? `작업 ${work.slice(5)}` : '거래처 미등록'),work,
          bundleNo:row.bundleNo,bundleDate:row.bundleDate,outputProducts:row.outputProducts,
          valid:kind === 'packaging' && species.value === 'pig',
          items:[],settings:{businessNo:trader.regno || '',businessName:trader.fullname || row.trader || ''}});
      }
      const tr = document.createElement('tr');
      const checked = document.createElement('input');
      checked.type = 'checkbox';
      const productName = row.product || tx.product || '품목명 미기록';
      checked.setAttribute('aria-label', `${productName} ${row.lot || ''} 선택`);
      checked.addEventListener('change',updateSelection);
      tr.insertCell().append(checked);
      const grades = row.livestockGrades ?? tx.livestockGrades;
      for(const value of [productName,row.origin,Array.isArray(grades) ? grades.join(', ') : grades,row.boxCount ?? tx.boxCount,row.weight,row.lot]){
        const cell = tr.insertCell();
        cell.title = cell.textContent = value ?? '';
      }
      const code = row.partCode || tx.nationalPartCode || product.nationalPartCode || '';
      const partCode = field(tr.insertCell(),'부위코드','partCode',code);
      const partName = field(tr.insertCell(),'부위명','partName',row.partName || tx.nationalPartName || nationalPartNameForCode(code));
      partCode.addEventListener('change',()=>{ partName.value = nationalPartNameForCode(partCode.value) || partName.value; });
      const slaughterNo = field(tr.insertCell(),'도체번호','slaughterNo',row.slaughterNo || tx.slaughterNo || '');
      slaughterNo.maxLength = 4;
      slaughterNo.disabled = species.value !== 'pig';
      grouped.get(key).items.push({row,productName,element:tr,check:checked,partCode,partName,slaughterNo,statusCell:tr.insertCell()});
    }
    groups = [...grouped.values()].sort((a,b)=>String(a.date).localeCompare(String(b.date)) || a.name.localeCompare(b.name,'ko'));
    const workCounts = new Map();
    for(const group of groups){
      if(group.work){
        const ordinal = (workCounts.get(group.date) || 0) + 1;
        workCounts.set(group.date,ordinal);
        const names = group.outputProducts?.length ? new Set(group.outputProducts)
          : workProducts.get(group.work.slice(5)) || new Set(group.items.map(item=>item.row.product).filter(Boolean));
        const [first] = names;
        group.name = `생산작업 ${ordinal}${first ? ` · ${first}` : ''}${names.size > 1 ? ` 외 ${names.size - 1}개` : ''}`;
      }
      const tr = body.insertRow();
      group.element = tr;
      const checked = document.createElement('input');
      checked.type = 'checkbox';
      const [firstItem] = group.items;
      const itemLabel = inbound ? ` ${firstItem.productName} ${firstItem.row.lot || ''}` : '';
      checked.setAttribute('aria-label',`${group.date} ${group.name}${itemLabel} 선택`);
      checked.addEventListener('change',()=>{ setGroup(group,checked.checked); updateSelection(); });
      tr.insertCell().append(checked);
      group.check = checked;
      tr.insertCell().textContent = group.date || '';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-secondary btn-sm';
      button.title = button.textContent = group.name;
      button.addEventListener('click',()=>displayGroup(group));
      tr.insertCell().append(button);
      if(bundle) tr.insertCell().textContent = group.bundleNo;
      if(inbound){
        const productCell = tr.insertCell();
        const lot = document.createElement('small');
        lot.textContent = firstItem.row.lot || '—';
        productCell.title = `${firstItem.productName} · ${lot.textContent}`;
        productCell.append(firstItem.productName,lot);
        tr.addEventListener('click',event=>{
          if(!event.target.closest('button,input')) displayGroup(group);
        });
      }else{
        tr.insertCell().textContent = group.items.length;
      }
      tr.insertCell().textContent = group.items.reduce((sum,item)=>sum + (Number(item.row.weight)||0),0).toFixed(2);
      group.statusCell = tr.insertCell();
    }
    list.replaceChildren(table);
    selection.hidden = false;
    byId('mtrace-report-select-all').textContent = bundle ? '이 작업 전체선택' : '전체선택';
    displayGroup(groups[0]);
    updateSelection();
  }

  async function query(){
    if(sending || !window.DBMTAuth?.requireAction('trace_integration','view')) return;
    clear();
    const current = revision;
    const from = dateFrom.value;
    const to = dateTo.value;
    if(!from || !to){ message.textContent = '신고 시작일과 종료일을 입력하세요.'; return; }
    if(from > to){ message.textContent = '신고 시작일은 종료일보다 늦을 수 없습니다.'; return; }
    if((Date.parse(to) - Date.parse(from)) / 86400000 > 370){
      message.textContent = '조회 기간을 1년 이내로 좁혀주세요.';
      return;
    }
    load.disabled = true;
    message.textContent = '신고 대상 거래를 조회하고 있습니다.';
    try{
      const bundle = kind === 'bundle';
      const provider = `domestic_${species.value}`;
      const result = bundle ? await rpc('bundle-list',{species:species.value,from,to}) : await window.sbRpc('dbmt_erp_trace_preview', {
        p_token:window.DBMTAuth.getSessionToken(),p_provider:'domestic',p_from:from,p_to:to,
        p_query:'',p_status:'all',p_limit:500
      });
      if(current !== revision || dateFrom.value !== from || dateTo.value !== to) return;
      if(bundle ? !Array.isArray(result?.rows) : !result?.ok) throw Error(result?.message || '거래 조회에 실패했습니다.');
      if(result.hasMore) throw Error('조회 결과가 500건을 초과했습니다. 기간을 좁혀주세요.');
      const rows = bundle ? result.rows : (result.rows || []).filter(row=>row.provider === provider && types[kind].includes(row.transactionType)
        && row.date >= from && row.date <= to);
      loadedRange = {from,to};
      if(rows.length) render(rows);
      message.textContent = bundle
        ? `${from} ~ ${to} · 새 묶음 ${groups.length}건 · 투입 원육 ${rows.length}건`
        : `${from} ~ ${to} · ${labels[kind]} 후보 ${rows.length}건`;
    }catch(error){
      if(current === revision) message.textContent = error.message;
    }finally{
      if(current === revision) load.disabled = false;
    }
  }

  form.noValidate = true;
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(sending || !mode || !window.DBMTAuth?.requireAction('trace_integration','apiSend')) return;
    if(!loadedRange || loadedRange.from !== dateFrom.value || loadedRange.to !== dateTo.value){
      message.textContent = '신고 기간이 바뀌었습니다. 거래를 다시 조회하세요.';
      return;
    }
    byId('mtrace-report-issues')?.remove();
    saveSettings();
    const selected = groups.map(group=>({group,items:group.items.filter(item=>item.check.checked && !item.check.disabled)}))
      .filter(group=>group.items.length);
    const count = selectedCount();
    if(!count){ message.textContent = '신고할 거래를 선택하세요.'; return; }
    if(kind === 'bundle' && count > 100){ message.textContent = '한 묶음에 최대 100건을 선택할 수 있습니다.'; return; }
    if(kind === 'bundle' && (selected.length !== 1 || selected[0].group !== active || selected[0].items.length !== active.items.length)){
      message.textContent = '신고할 생산작업 한 건을 열고 그 작업의 원육을 모두 선택하세요.';
      return;
    }
    if(kind === 'bundle' && !active.valid){
      form.reportValidity();
      message.textContent = '묶음 구성에 필요한 항목을 확인하세요.';
      return;
    }
    const toEntry = item=>({
      id:String(item.row.transactionId),updatedAt:item.row.updatedAt,partCode:item.partCode.value.trim(),
      partName:item.partName.value.trim(),slaughterNo:item.slaughterNo.value.trim()
    });
    const rawEntries = selected.flatMap(({group,items})=>items.map(item=>({group,entry:toEntry(item)})));
    const issues = [];
    const eligible = rawEntries.filter(({group,entry})=>{
      const reason = kind !== 'bundle' && !group.valid ? '신고 필수 항목 미입력'
        : !entry.partCode || !entry.partName ? '부위코드·부위명 누락' : '';
      if(reason) issues.push(`${group.name} (${entry.id}) · ${reason}`);
      return !reason;
    });
    if(!eligible.length || (kind === 'bundle' && issues.length)){
      message.textContent = `전송할 수 없습니다. ${issues.slice(0,3).join(' / ')}`;
      return;
    }
    const makeOptions = settings=>({...settings,mode,returned:settings.returned === 'Y'});
    const jobs = kind === 'bundle'
      ? [{entries:eligible.map(item=>item.entry),options:makeOptions(active.settings),name:active.bundleNo}]
      : eligible.map(({group,entry})=>({entries:[entry],options:makeOptions(group.settings),name:group.name}));
    const requestKind = kind;
    const requestSpecies = species.value;
    const scope = mode === 'T' ? '테스트' : '운영';
    const confirmSend = bundle=>window.confirm(`${scope} · ${labels[requestKind]}\n신고 기간: ${loadedRange.from} ~ ${loadedRange.to}${bundle ? `\n묶음번호: ${bundle.bundleNo} (구성일 ${bundle.bundleDate})` : ''}\n품목 ${eligible.length}건 전송${issues.length ? ` (입력 확인 ${issues.length}건 제외)` : ''}`);
    if(requestKind !== 'bundle' && !confirmSend()) return;
    sending = true;
    sendState();
    const controls = [...tabs,...presets,species,load,dateFrom,dateTo];
    if(requestKind === 'bundle'){
      controls.push(byId('mtrace-report-select-all'),byId('mtrace-report-select-none'),
        ...list.querySelectorAll('button,input'),...detail.querySelectorAll('input'),...form.querySelectorAll('input'));
    }
    const locked = controls.filter(input=>!input.disabled);
    locked.forEach(input=>{ input.disabled = true; });
    let received = 0;
    let attempted = 0;
    try{
      if(requestKind === 'bundle'){
        const [job] = jobs;
        message.textContent = '생산입고의 묶음번호를 확인하고 있습니다.';
        try{
          const resolved = await rpc('bundle-preview',{species:requestSpecies,kind:requestKind,entries:job.entries,options:job.options});
          if(resolved.bundleNo !== job.name) throw Error('생산입고 묶음번호가 변경되었습니다. 거래를 다시 조회하세요.');
          message.textContent = `생산입고 묶음번호 ${resolved.bundleNo} · 구성일 ${resolved.bundleDate}`;
          if(!confirmSend(resolved)) return;
          job.name = resolved.bundleNo;
          job.options.expectedBundleNo = resolved.bundleNo;
        }catch(error){
          message.textContent = error.message;
          return;
        }
      }
      for(const job of jobs){
        attempted++;
        message.textContent = `${scope} 전송 ${attempted}/${jobs.length} · ${job.name}`;
        try{
          const reply = await rpc('send',{species:requestSpecies,kind:requestKind,entries:job.entries,options:job.options});
          if(requestKind !== 'bundle'){
            receipts.set(`domestic_${requestSpecies}:${requestKind}:${job.entries[0].id}`,reply);
            updateSelection();
          }
          if(reply.status !== 'succeeded') throw Error(`${reply.message} · 관리번호 ${reply.refNo}`);
          received++;
          if(jobs.length === 1 && !issues.length) message.textContent = `${scope} · ${reply.message} · 관리번호 ${reply.refNo}`;
        }catch(error){
          issues.push(`${job.name} (${job.entries[0].id}) · ${error.message}`);
        }
      }
      if(jobs.length > 1 || issues.length){
        message.textContent = `${scope} · ${received}건 접수 완료${issues.length ? ` · 확인 필요 ${issues.length}건` : ''}`;
        if(issues.length){
          const issueList = document.createElement('ul');
          for(const issue of issues){
            const li = document.createElement('li');
            li.textContent = issue;
            issueList.append(li);
          }
          message.after(issueList);
          issueList.id = 'mtrace-report-issues';
        }
      }
    }finally{
      sending = false;
      locked.forEach(input=>{ input.disabled = false; });
      await refreshStatus();
      sendState();
    }
  });
  species.addEventListener('change',clear);
  for(const input of [dateFrom,dateTo]){
    input.addEventListener('input',clear);
    input.addEventListener('keydown',event=>{
      if(event.key === 'Enter') query();
    });
  }
  for(const preset of presets){
    preset.addEventListener('click',()=>{
      if(sending) return;
      setPeriod(Number(preset.dataset.mtraceDays));
      query();
    });
  }
  for(const tab of tabs){
    tab.addEventListener('click',()=>{
      if(sending || tab.dataset.mtraceKind === kind) return;
      kind = tab.dataset.mtraceKind;
      tabs.forEach(button=>button.setAttribute('aria-pressed',String(button === tab)));
      query();
    });
  }
  byId('mtrace-report-select-all').addEventListener('click',()=>{
    groups.forEach(group=>setGroup(group,kind !== 'bundle' || group === active));
    updateSelection();
  });
  byId('mtrace-report-select-none').addEventListener('click',()=>{ groups.forEach(group=>setGroup(group,false)); updateSelection(); });
  panel.addEventListener('toggle',()=>{ if(panel.open) refreshStatus(); });
  check.addEventListener('click',refreshStatus);
  load.addEventListener('click',query);
})();
