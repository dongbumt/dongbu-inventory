(function(){
  'use strict';

  let previewRows = [];
  let previewLoading = false;
  let previewInitialized = false;
  let loadedProvider = '';
  const displayLimit = 500;
  const queryLimit = 1000;
  const dayMs = 86400000;

  const byId = id => document.getElementById(id);
  const esc = value => typeof window.htmlEscape === 'function'
    ? window.htmlEscape(value == null ? '' : String(value))
    : String(value == null ? '' : value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

  function localIsoDate(date){
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function monthStartIso(){
    const now = new Date();
    return localIsoDate(new Date(now.getFullYear(), now.getMonth(), 1));
  }

  function statusLabel(status){
    return ({
      ready:'준비 완료', review:'확인 필요', excluded:'제외',
      registered:'대기 등록', sent:'전송 완료'
    })[status] || '확인 필요';
  }

  function statusClass(status){
    return ['ready','review','excluded','registered','sent'].includes(status) ? status : 'review';
  }

  function setStatus(message, isError=false){
    const el = byId('trace-preview-status-text');
    if(!el) return;
    el.textContent = message || '';
    el.classList.toggle('error', Boolean(isError));
  }

  function formatWeight(value){
    return `${Number(value || 0).toLocaleString('ko-KR', {minimumFractionDigits:0, maximumFractionDigits:2})} KG`;
  }

  function renderSummary(summary={}){
    const el = byId('trace-preview-summary');
    if(!el) return;
    const total = Number(summary.total || 0);
    const ready = Number(summary.ready || 0);
    const review = Number(summary.review || 0);
    const excluded = Number(summary.excluded || 0);
    const registered = Number(summary.registered || 0);
    const sent = Number(summary.sent || 0);
    el.innerHTML = `
      <div class="trace-preview-stat"><span>조회대상</span><strong>${total.toLocaleString()}건</strong></div>
      <div class="trace-preview-stat"><span>준비 완료</span><strong>${ready.toLocaleString()}건</strong></div>
      <div class="trace-preview-stat"><span>확인 필요</span><strong>${review.toLocaleString()}건</strong></div>
      <div class="trace-preview-stat"><span>제외</span><strong>${excluded.toLocaleString()}건</strong></div>
      <div class="trace-preview-stat"><span>대기·완료</span><strong>${(registered + sent).toLocaleString()}건</strong></div>`;
  }

  function movementText(row){
    if(row.transactionType === '재고이동'){
      return [row.fromLocation, row.toLocation].map(v=>DBMTStockLocations.label(v) || '-').join(' → ');
    }
    return row.trader || '-';
  }

  function renderRows(){
    const body = byId('trace-preview-body');
    if(!body) return;
    const kind = loadedProvider === 'domestic' ? byId('trace-domestic-kind')?.value : 'all';
    const rows = kind && kind !== 'all' ? previewRows.filter(row=>row.reportType === kind) : previewRows;
    if(!rows.length){
      body.innerHTML = '<tr><td colspan="11" class="trace-preview-empty">조건에 맞는 이력연계 자료가 없습니다.</td></tr>';
      return;
    }
    body.innerHTML = rows.map(row => {
      const key = String(row.idempotencyKey || '');
      const shortKey = key ? key.slice(0, 12) : '-';
      const productMeta = [row.productCode, row.meatType, row.origin].filter(Boolean).join(' · ');
      const reason = row.reason || '전송 준비자료 확인 완료';
      const workIndex = row.reportType === 'packaging' && String(row.sourceKey).startsWith('prod:')
        ? previewRows.indexOf(row) : -1;
      return `<tr>
        <td class="trace-preview-nowrap">${esc(row.date || '-')}</td>
        <td class="trace-preview-nowrap">${esc(row.transactionType || '-')}</td>
        <td class="trace-preview-nowrap">${esc(row.providerLabel || '-')}</td>
        <td class="trace-preview-nowrap">${esc(row.reportTypeLabel || '-')}</td>
        <td><strong>${esc(row.product || '-')}</strong><small>${esc(productMeta)}</small></td>
        <td class="trace-preview-lot">${esc(row.lot || '-')}</td>
        <td>${esc(movementText(row))}</td>
        <td class="trace-preview-number">${esc(formatWeight(row.weight))}</td>
        <td><span class="trace-preview-badge ${statusClass(row.status)}">${esc(statusLabel(row.status))}</span></td>
        <td class="trace-preview-reason" title="${esc(reason)}">${esc(reason)}
          ${workIndex >= 0 ? `<button type="button" class="btn btn-secondary btn-sm" data-trace-work="${workIndex}">작업 상세</button>` : ''}</td>
        <td><button type="button" class="trace-preview-key" title="${esc(key)}" onclick="copyTraceIntegrationKey('${esc(key)}')">${esc(shortKey)}</button></td>
      </tr>`;
    }).join('');
  }

  function showProductionTrace(index){
    const detail = byId('trace-domestic-production');
    const selected = previewRows[index];
    if(!detail || !selected || !String(selected.sourceKey).startsWith('prod:')) return;
    const workId = String(selected.sourceKey).slice(5);
    const loadedTransactions = typeof transactions === 'undefined' ? [] : transactions;
    const rows = loadedTransactions.filter(tx=>String(tx._prodId || tx.prodId || '') === workId &&
      (tx.type === '사용' || tx.type === '생산입고') && !tx.deletedAt && !tx.deleted_at);
    const title = document.createElement('strong');
    title.textContent = '원육 · 포장육 이력번호';
    const list = document.createElement('ul');
    for(const tx of rows){
      const item = document.createElement('li');
      item.textContent = `${tx.type === '사용' ? '원육 투입' : '포장육 생산'} · ${tx.product || '-'} · 이력번호 ${tx.lot || '미기록'} · ${formatWeight(tx.weight)}`;
      list.append(item);
    }
    const roles = new Set(rows.map(tx=>tx.type));
    if(roles.size < 2){
      const note = document.createElement('p');
      note.textContent = '이 작업의 투입·생산 이력을 ERP 거래자료에서 모두 찾지 못했습니다.';
      detail.replaceChildren(title, list, note);
    }else{
      detail.replaceChildren(title, list);
    }
    detail.hidden = false;
    detail.scrollIntoView({block:'nearest'});
  }

  function validateRange(){
    const from = byId('trace-preview-from')?.value || '';
    const to = byId('trace-preview-to')?.value || '';
    if(!from || !to) throw new Error('조회 시작일과 종료일을 선택해주세요.');
    if(from > to) throw new Error('조회 시작일은 종료일보다 늦을 수 없습니다.');
    const fromDate = new Date(`${from}T00:00:00`);
    const toDate = new Date(`${to}T00:00:00`);
    if((toDate - fromDate) / 86400000 > 370) throw new Error('조회 기간은 최대 1년까지 선택할 수 있습니다.');
    return {from, to};
  }

  async function initTraceIntegrationPage(){
    if(!previewInitialized){
      const from = byId('trace-preview-from');
      const to = byId('trace-preview-to');
      if(from && !from.value) from.value = monthStartIso();
      if(to && !to.value) to.value = localIsoDate(new Date());
      previewInitialized = true;
    }
    if(!previewRows.length && !previewLoading) await loadTraceIntegrationPreview();
  }

  async function requestPreview(params){
    const result = await window.sbRpc('dbmt_erp_trace_preview', params);
    if(!result?.ok) throw new Error(result?.message || '신고대상 조회에 실패했습니다.');
    return result;
  }

  async function queryTransactionType(params, type){
    const summary = {total:0,ready:0,review:0,excluded:0,registered:0,sent:0,matched:0};
    const rows = [];
    async function collect(from, to){
      const result = await requestPreview({...params,p_from:from,p_to:to,p_status:'all',p_limit:queryLimit});
      if(result.hasMore){
        // Read complete date ranges so the top 500 across all types cannot hide matching rows.
        if(from === to) throw new Error(`${from} 조회 자료가 1,000건을 초과했습니다. 연계 구분이나 검색어로 범위를 좁혀주세요.`);
        const start = Date.parse(from);
        const middle = start + Math.floor((Date.parse(to) - start) / dayMs / 2) * dayMs;
        const iso = time => new Date(time).toISOString().slice(0,10);
        await collect(iso(middle + dayMs),to);
        await collect(from,iso(middle));
        return;
      }
      for(const row of result.rows || []){
        if(row.transactionType !== type) continue;
        summary.total++;
        summary[statusClass(row.status)]++;
        if(params.p_status !== 'all' && row.status !== params.p_status) continue;
        summary.matched++;
        if(rows.length < displayLimit) rows.push(row);
      }
    }
    await collect(params.p_from,params.p_to);
    return {rows,summary,hasMore:summary.matched > displayLimit};
  }

  async function loadTraceIntegrationPreview(){
    if(previewLoading) return;
    if(typeof window.DBMTAuth !== 'object' || !window.DBMTAuth.requireAction('trace_integration', 'view')) return;
    try{
      const range = validateRange();
      const token = window.DBMTAuth.getSessionToken();
      if(!token) throw new Error('개인 사용자 로그인이 만료되었습니다. 다시 로그인해주세요.');
      previewLoading = true;
      const provider = byId('trace-preview-provider')?.value || 'all';
      const type = byId('trace-preview-transaction-type')?.value || 'all';
      byId('trace-domestic-production').hidden = true;
      const body = byId('trace-preview-body');
      if(body) body.innerHTML = '<tr><td colspan="11" class="trace-preview-empty">신고대상을 확인하고 있습니다.</td></tr>';
      setStatus('거래자료에서 이력연계 대상을 확인하고 있습니다.');
      const params = {
        p_token:token,
        p_from:range.from,
        p_to:range.to,
        p_provider:provider,
        p_status:byId('trace-preview-status')?.value || 'all',
        p_query:(byId('trace-preview-query')?.value || '').trim(),
        p_limit:displayLimit
      };
      const result = type === 'all' ? await requestPreview(params) : await queryTransactionType(params,type);
      previewRows = Array.isArray(result.rows) ? result.rows : [];
      loadedProvider = provider;
      byId('trace-domestic-filters').hidden = provider !== 'domestic';
      renderSummary(result.summary || {});
      renderRows();
      const matched = Number(result.summary?.matched ?? previewRows.length);
      const typeLabel = type === 'all' ? '' : ` · ${type}`;
      setStatus(`${range.from} ~ ${range.to}${typeLabel} · ${matched.toLocaleString()}건${result.hasMore ? ' (최대 500건 표시)' : ''} · 기관 전송은 수행하지 않았습니다.`);
    }catch(error){
      previewRows = [];
      loadedProvider = '';
      byId('trace-domestic-filters').hidden = true;
      renderSummary({});
      renderRows();
      setStatus(String(error?.message || error || '신고대상 조회에 실패했습니다.'), true);
    }finally{
      previewLoading = false;
    }
  }

  function exportTraceIntegrationPreviewCSV(){
    if(typeof window.DBMTAuth !== 'object' || !window.DBMTAuth.requireAction('trace_integration', 'view')) return;
    if(!previewRows.length){
      if(typeof window.toast === 'function') window.toast('CSV로 저장할 조회 결과가 없습니다.');
      return;
    }
    const header = ['거래일','거래구분','연계구분','예정신고','품목명','제품코드','육종','원산지','이력번호','거래처/이동','중량(KG)','준비상태','확인내용','중복방지키'];
    const rows = previewRows.map(row => [
      row.date || '', row.transactionType || '', row.providerLabel || '', row.reportTypeLabel || '',
      row.product || '', row.productCode || '', row.meatType || '', row.origin || '', row.lot || '',
      movementText(row), Number(row.weight || 0), statusLabel(row.status), row.reason || '', row.idempotencyKey || ''
    ]);
    const from = byId('trace-preview-from')?.value || '';
    const to = byId('trace-preview-to')?.value || '';
    window.downloadCSV([header, ...rows], `이력연계_신고대상_${from}_${to}.csv`);
  }

  async function copyTraceIntegrationKey(key){
    if(!key) return;
    try{
      await navigator.clipboard.writeText(key);
      if(typeof window.toast === 'function') window.toast('중복방지키를 복사했습니다.');
    }catch(_){
      window.prompt('중복방지키를 복사하세요.', key);
    }
  }

  window.initTraceIntegrationPage = initTraceIntegrationPage;
  window.loadTraceIntegrationPreview = loadTraceIntegrationPreview;
  window.exportTraceIntegrationPreviewCSV = exportTraceIntegrationPreviewCSV;
  window.copyTraceIntegrationKey = copyTraceIntegrationKey;
  byId('trace-domestic-kind')?.addEventListener('change', ()=>{
    byId('trace-domestic-production').hidden = true;
    renderRows();
  });
  byId('trace-preview-body')?.addEventListener('click', event=>{
    const button = event.target.closest('[data-trace-work]');
    if(button) showProductionTrace(Number(button.dataset.traceWork));
  });
})();
