(function(root){
  'use strict';
  const menu='welstory_management';
  const model=root.DBMTWelstoryModel;
  const text=v=>String(v??'');
  const esc=v=>text(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number=v=>v==null||v===''?'—':Number(v).toLocaleString('ko-KR',{maximumFractionDigits:6});
  const qty=cents=>number(cents/100);
  const can=action=>Boolean(root.DBMTAuth?.isPersonal()&&DBMTAuth.can(menu,action));
  const canEditMaterial=()=>can('update')&&DBMTAuth.can('product_specs','view')&&DBMTAuth.can('product_specs','update');
  const token=()=>root.DBMTAuth?.getSessionToken()||'';
  const page=()=>document.getElementById('p-welstory-management');
  const el=name=>page()?.querySelector('[data-ws-el="'+name+'"]');
  const state={session:'',serial:0,data:null,report:null,busy:false,saving:false,editor:null,detail:null,issueOpen:false,revision:null,editable:false};
  let tradersSelectedByDefault=true;
  const traderExceptions=new Set();
  let dayTimer,specRevision=0;
  const label=(caption,control)=>'<label>'+caption+control+'</label>';
  const btn=(action,caption,attrs='')=>'<button type="button" class="btn btn-secondary btn-sm" data-ws="'+action+'" '+attrs+'>'+caption+'</button>';
  const options=(values,selected,all)=>'<option value="">'+esc(all)+'</option>'+values.map(v=>
    '<option value="'+esc(v)+'"'+(v===selected?' selected':'')+'>'+esc(v)+'</option>').join('');
  const distinct=values=>[...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ko',{numeric:true}));
  const lotText=r=>r.lot||'—';
  const location=r=>root.DBMTStockLocations?.label(r.stockLocation)||r.stockLocation||'가공장';
  function message(value='',error=false){
    const box=el('message');if(!box)return;
    box.textContent=value;box.classList.toggle('error',error);
  }
  function mount(){
    const host=page();
    if(!host || host.dataset.welstoryReady)return;
    host.dataset.welstoryReady='1';
    host.innerHTML='<div class="card ws-card"><div class="section-header"><div class="card-title"><div class="ct-bar"></div>거래처,품목 재고</div>'+
      btn('refresh','새로고침')+'</div><div class="ws-filters">'+
      label('영업담당','<select data-ws-el="rep"></select>')+
      '<div class="ws-trader-field"><span id="ws-trader-label">거래처</span><details class="ws-trader-picker" data-ws-el="trader-picker">'+
      '<summary data-ws-el="trader-toggle" aria-labelledby="ws-trader-label ws-selected-traders"><span id="ws-selected-traders" data-ws-el="trader-summary">전체 거래처</span></summary>'+
      '<div class="ws-trader-menu"><div class="ws-trader-actions">'+btn('traders-all','전체 선택')+btn('traders-none','전체 해제')+
      '</div><div class="ws-trader-options" data-ws-el="trader-options" role="group" aria-label="거래처 선택"></div></div></details></div>'+
      label('검색','<input type="search" data-ws-el="query" placeholder="원재료·제품명·스펙·비고 검색">')+
      '</div><div data-ws-el="message" class="ws-message" role="status" aria-live="polite"></div>'+
      '<div data-ws-el="editor" class="ws-panel" hidden></div>'+
      '<div class="ws-list-head"><strong>거래처별 납품 현황</strong><span data-ws-el="count"></span><span data-ws-el="period"></span>'+
      '<label class="ws-low-stock-filter" title="현재 비축재고가 평균 월사용량의 7일분 이하인 품목 (30일 기준)"><input type="checkbox" data-ws-el="low-stock-only">재고 부족만 보기</label>'+
      btn('print','인쇄 (A4)','data-ws-el="print" disabled')+'</div>'+
      '<div class="ws-table-wrap"><table class="ws-overview"><thead><tr><th>거래처</th><th>영업담당</th><th>원재료</th><th>제품명</th><th>세절·포장 스펙</th>'+
      '<th class="ws-num">단가</th><th class="ws-num">예상월사용량</th><th class="ws-num">평균 월사용량</th><th class="ws-num">현재 비축재고</th><th>관리</th></tr></thead><tbody data-ws-el="rows"></tbody></table></div>'+
      '<dialog data-ws-el="detail-dialog" class="ws-detail-dialog" aria-labelledby="ws-detail-title">'+
      '<div data-ws-el="detail"></div></dialog></div>'+
      '<div class="card ws-card" data-ws-el="issues-card" hidden><div class="ws-list-head"><strong>연결 확인</strong><span data-ws-el="issue-count"></span>'+
      btn('issues','펼치기','aria-expanded="false"')+'</div><div data-ws-el="issues" hidden></div></div>';
    el('rep').innerHTML=options([],'','전체 담당자');
    const dialog=el('detail-dialog');
    dialog.addEventListener('cancel',event=>{event.preventDefault();closeDetail();});
    dialog.addEventListener('click',event=>{if(event.target===dialog)closeDetail();});
    const picker=el('trader-picker');
    document.addEventListener('click',event=>{
      if(picker.open&&!picker.contains(event.target))picker.open=false;
    });
    picker.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&picker.open){picker.open=false;el('trader-toggle').focus();event.preventDefault();}
    });
    picker.addEventListener('focusout',event=>{
      if(event.relatedTarget&&!picker.contains(event.relatedTarget))picker.open=false;
    });
    host.addEventListener('click',handleClick);
    host.addEventListener('input',event=>{
      if(event.target===el('query'))renderRows();
      if(event.target===el('material-query'))fillMaterial();
      if(event.target.matches('[data-ws-sku-query]'))fillProducts(event.target.closest('.ws-sku-row'));
      if(event.target.matches('[data-ws-preset]')||event.target===el('aliases'))showSharedNotes();
    });
    host.addEventListener('change',event=>{
      if(event.target===el('rep')){syncFilterChoices();renderRows();}
      else if(event.target===el('low-stock-only'))renderRows();
      else if(event.target===el('material'))el('save-material').disabled=!event.target.value;
      else if(event.target.matches('[data-ws-trader]')){
        setTraderSelected(event.target.value,event.target.checked);syncTraderChecks();renderRows();
      }
      else if(event.target.matches('[data-ws-sku]'))refreshProducts();
    });
  }
  function clear(){
    clearTimeout(dayTimer);
    Object.assign(state,{serial:state.serial+1,data:null,report:null,busy:false,saving:false,editor:null,detail:null,issueOpen:false,revision:null});
    if(!el('rows'))return;
    closeDetail();
    el('rows').replaceChildren();el('count').textContent='';el('period').textContent='';
    el('rep').innerHTML=options([],'','전체 담당자');
    traderExceptions.clear();tradersSelectedByDefault=true;el('trader-picker').open=false;
    el('trader-options').replaceChildren();syncTraderChecks();el('print').disabled=true;
    el('query').value='';
    el('low-stock-only').checked=false;
    for(const name of ['editor','issues']){el(name).replaceChildren();el(name).hidden=true;}
    el('editor').inert=false;
    el('issues-card').hidden=true;el('issue-count').textContent='';
    message();
  }
  function applyPermissions(){
    if(!page())return;
    if(!can('view')||token()!==state.session){
      clear();state.session=token();
    }else if(state.data && state.editable!==can('update')){
      if(!can('update'))closeEditor();
      renderRows();renderIssues();
    }
    if(state.editor?.mode==='mapping' && Boolean(el('material'))!==canEditMaterial())renderMaterial();
    state.editable=can('update');
  }
  function syncFilterChoices(){
    const specs=state.data?.specs||[],rep=el('rep').value;
    el('rep').innerHTML=options(distinct(specs.map(s=>s.sales_rep)),rep,'전체 담당자');
    const currentRep=el('rep').value;
    const names=[...new Set(specs.filter(s=>!currentRep||s.sales_rep===currentRep).map(s=>text(s.trader).trim()))].sort((a,b)=>a.localeCompare(b,'ko',{numeric:true}));
    el('trader-options').innerHTML=names.map(name=>'<label><input type="checkbox" data-ws-trader value="'+esc(name)+'"><span>'+esc(name||'거래처 미입력')+'</span></label>').join('')||
      '<span class="ws-no-traders">등록된 거래처가 없습니다.</span>';
    syncTraderChecks();
  }
  function isTraderSelected(name){
    return traderExceptions.has(name)?!tradersSelectedByDefault:tradersSelectedByDefault;
  }
  function setTraderSelected(name,checked){
    if(checked===tradersSelectedByDefault)traderExceptions.delete(name);
    else traderExceptions.add(name);
  }
  function syncTraderChecks(){
    const boxes=el('trader-options').querySelectorAll('[data-ws-trader]'),selected=[];
    for(const box of boxes){
      box.checked=isTraderSelected(box.value);
      if(box.checked)selected.push(box.value||'거래처 미입력');
    }
    el('trader-summary').textContent=!boxes.length||selected.length===boxes.length?'전체 거래처':
      !selected.length?'선택 없음':selected.length===1?selected[0]:selected.length+'개 거래처 선택';
  }
  function setAllTraders(checked){
    if(el('rep').value){
      for(const box of el('trader-options').querySelectorAll('[data-ws-trader]'))setTraderSelected(box.value,checked);
    }else{
      tradersSelectedByDefault=checked;traderExceptions.clear();
    }
    syncTraderChecks();renderRows();
  }
  function renderReport(){
    if(!state.data)return;
    state.report=model.report(state.data);
    const {start,end}=state.report.period;
    el('period').textContent='사용량 산정 기간 '+start+' ~ '+end;
    renderRows();renderIssues();
    clearTimeout(dayTimer);
    dayTimer=setTimeout(refreshLocal,Math.max(1,Date.parse(end+'T24:00:00+09:00')-Date.now()));
  }
  function visibleRows(){
    const rep=el('rep').value,q=model.key(el('query').value);
    const lowOnly=el('low-stock-only').checked;
    return (state.report?.rows||[]).filter(({spec:s,productNames,lowStock})=>(!lowOnly||lowStock)&&
      (!rep||s.sales_rep===rep)&&isTraderSelected(text(s.trader).trim())&&
      (!q||[s.trader,s.sales_rep,...productNames,...s.sales_products.map(p=>p.name),s.material,s.brand,s.origin,...s.presets,...(s.aliases||[]),s.cutting_spec,s.inner_packaging_spec,s.outer_packaging_spec].some(v=>model.key(v).includes(q))));
  }
  function renderRows(){
    const rows=visibleRows();
    syncPrintButton(rows);
    el('count').textContent=rows.length+'개 스펙';
    el('rows').innerHTML=rows.map(({spec:s,productNames,usage,stock,stockRows,wholeItemStock,sharedStock,lowStock})=>{
      const id='data-id="'+esc(s.id)+'"';
      const stockCell=!stockRows.length&&!s.sales_product_id?'—':'<button type="button" class="ws-qty'+(lowStock?' ws-low-stock':'')+'" data-ws="stock" aria-haspopup="dialog" '+
        (lowStock?'title="재고 부족 · 7일 사용량 이하" ':'')+id+'>'+qty(stock)+' kg</button>';
      const count=s.sales_products.length;
      const stockInfo=[count>1?count+'개 품목 합계':'',wholeItemStock&&count===1?'품목 전체 재고':sharedStock?'공유 재고 포함':''].filter(Boolean);
      const usageCell=usage.monthly===null?'<span aria-label="출고 이력 없음" title="기준일까지 연결된 출고 이력이 없습니다.">—</span>':
        '<button type="button" class="ws-qty" data-ws="sales" aria-haspopup="dialog" '+id+'>'+qty(usage.monthly)+' kg/월</button>'+
        (usage.mode==='projected'?'<small>30일 환산</small>':'');
      const price=[s.price_kg!=null?number(s.price_kg)+'원/kg':'',s.price_box!=null?number(s.price_box)+'원/BOX':''].filter(Boolean);
      const rep=can('update')?'<button type="button" class="ws-qty" data-ws="edit-rep" '+id+' title="거래처 영업담당 변경">'+
        esc(s.sales_rep||'담당자 지정')+'</button>':esc(s.sales_rep||'—');
      return '<tr><td>'+esc(s.trader)+'</td><td>'+rep+'</td><td><strong>'+esc(s.material||'—')+'</strong>'+
        '<small>'+esc([s.brand,s.origin].filter(Boolean).join(' · '))+'</small></td>'+
        '<td class="ws-product-names">'+(productNames.map(esc).join('<br>')||'—')+'</td><td>'+esc(s.cutting_spec||'—')+
        '<small>'+esc([s.inner_packaging_spec,s.outer_packaging_spec].filter(Boolean).join(' / '))+'</small></td><td class="ws-num">'+(price.join('<br>')||'—')+
        '</td><td class="ws-num">'+(s.monthly_usage==null?'—':number(s.monthly_usage)+' kg')+'</td><td class="ws-num">'+usageCell+
        '</td><td class="ws-num">'+stockCell+stockInfo.map(t=>'<small>'+t+'</small>').join('')+'</td><td>'+ (can('update')?
          btn('settings',s.sales_product_id?'설정':'연결',id):esc(s.sales_product_id?s.presets.join(' / ')||'연결됨':'미연결'))+'</td></tr>';
    }).join('')||'<tr><td colspan="10" class="ws-empty">'+(el('low-stock-only').checked?
      '선택한 조건에 맞는 재고 부족 품목이 없습니다.':'표시할 삼성웰스토리 제품스펙이 없습니다.')+'</td></tr>';
    if(state.detail&&!rows.some(({spec})=>String(spec.id)===state.detail.id))state.detail=null;
    renderDetail();
  }
  function syncPrintButton(rows=visibleRows()){
    el('print').disabled=!rows.length||state.busy||state.saving||!can('view');
  }
  async function printReport(){
    const session=state.session,serial=state.serial;
    if(state.busy||state.saving||!isCurrent(session,serial))return;
    const rows=visibleRows();
    if(!rows.length)return;
    try{
      await root.DBMTWelstoryPrint.print(rows,{asOf:state.report.period.end,period:el('period').textContent});
    }catch(error){if(isCurrent(session,serial))message(error.message||'납품현황을 인쇄하지 못했습니다.',true);}
  }
  async function fillStockDocuments(tr,stock,defaultOrigin,session){
    const numberCell=tr.cells[3],dateCell=tr.cells[4];
    if(!stock.lot){numberCell.textContent='이력번호 없음';return;}
    const stillVisible=()=>tr.isConnected&&session===token()&&can('view')&&
      (typeof activePageId!=='function'||activePageId()==='p-welstory-management');
    if(!session||!stillVisible())return;
    const origin=root.normalizeOriginName(stock.origin||defaultOrigin);
    let result;
    try{
      result=await root.DBMTWelstoryStockDocuments.lookup({lot:stock.lot,origin,product:stock.product},session,stillVisible);
    }catch{result={status:'unavailable'};}
    if(!stillVisible())return;
    if(result.records?.length){
      const records=origin==='국내산'?result.records.slice(0,1):result.records;
      numberCell.textContent=records.map(record=>record.number||'—').join('\n');
      dateCell.textContent=records.map(record=>record.date||'—').join('\n');
    }else{
      const messages={empty:'조회 결과 없음',unsupported:'조회 대상 아님',unavailable:'조회 실패'};
      numberCell.textContent=messages[result.status]||'조회 결과 없음';
      if(result.message)numberCell.title=result.message;
    }
  }
  function productCaption(product){
    return [product.name,product.productCode,product.brand,product.origin,product.packunit,product.grade].filter(Boolean).join(' · ');
  }
  function stockBreakdown(line,products){
    const totals=new Map(line.spec.sales_products.map(p=>[p.id,0]));
    for(const row of line.stockRows){
      totals.set(row.labelProductId,totals.get(row.labelProductId)+Math.round(Number(row.stock)*100));
    }
    return '<div class="ws-stock-totals">'+line.spec.sales_products.map(item=>
      '<span>'+esc(productCaption(products.get(item.id)||item))+' <b>'+qty(totals.get(item.id))+' kg</b></span>').join('')+
      '<span>합계 <b>'+qty(line.stock)+' kg</b></span></div>';
  }
  function closeDetail(){
    const dialog=el('detail-dialog'),info=state.detail;
    state.detail=null;
    if(!dialog.open)return;
    dialog.close();
    // Detach old rows so late document lookups cannot update a reopened dialog.
    el('detail').replaceChildren();
    if(info){
      // A live refresh can replace the button originally focused by the browser.
      const source=el('rows').querySelector('[data-ws="'+info.type+'"][data-id="'+CSS.escape(info.id)+'"]');
      source?.focus({preventScroll:true});
    }
  }
  function renderDetail(){
    const info=state.detail,dialog=el('detail-dialog');
    const line=info&&state.report.rows.find(r=>String(r.spec.id)===info.id);
    const stock=info?.type==='stock';
    if(!line||(!stock&&line.usage.monthly===null)){closeDetail();return;}
    const box=el('detail'),usage=line.usage;
    const rows=stock?line.stockRows:usage.rows.slice().sort((a,b)=>b.date.localeCompare(a.date));
    const multi=line.spec.sales_products.length>1;
    const products=new Map(state.data.products.map(p=>[String(p.id),p]));
    const fields=stock?['보관 지점','입고일(생산일)','이력번호','발급번호(B/L)','등록일자','재고 비고','박스수','현재 중량']:['출고일','출고 거래처','이력번호','재고 비고','박스수','출고중량'];
    if(multi)fields.splice(fields.length-3,0,'납품 품목');
    function cells(r){
      const values=stock?[location(r),root.DBMTStockReceiptView.displayDate(r)||'—',lotText(r),'조회 중…','—',r.stockNote||'—',number(r.stockBoxes),number(r.stock)+' kg']:
        [r.date,r.trader,lotText(r),r.stockNote||'—',number(r.boxCount),number(r.weight)+' kg'];
      if(multi){
        const p=products.get(text(r.labelProductId||r.productId));
        values.splice(values.length-3,0,p?productCaption(p):r.product||'—');
      }
      return '<tr>'+values.map((v,i)=>'<td data-label="'+fields[i]+'">'+esc(v)+'</td>').join('')+'</tr>';
    }
    const detailTitle=stock?(line.wholeItemStock?'품목 전체 재고':'현재 비축재고'):'평균 월사용량 산출 내역';
    const formula=stock?'':usage.start+' ~ '+usage.end+' · 출고 합계 '+qty(usage.total)+' kg ÷ '+
      (usage.mode==='projected'?usage.days+'일 × 30일':'2개월')+' = '+qty(usage.monthly)+' kg/월';
    const caption=[!multi&&line.productNames.filter(n=>n!==line.spec.material).join(', '),line.spec.cutting_spec,
      line.spec.inner_packaging_spec,line.spec.outer_packaging_spec].filter(Boolean).join(' · ');
    const total=stock?'합계 '+qty(line.stock)+' kg':qty(usage.monthly)+' kg/월';
    const priced=stock?[]:rows.filter(r=>r.welstoryMatchedByPrice);
    const matchedInfo=priced.length?'공유 재고에서 출고단가 '+number(line.spec.price_kg)+'원/kg으로 구분한 '+
      priced.length+'건('+qty(priced.reduce((n,r)=>n+Math.round(Number(r.weight)*100),0))+' kg)이 포함됩니다.':'';
    box.innerHTML='<div class="ws-list-head"><strong id="ws-detail-title">'+esc(line.spec.trader+' · '+line.spec.material+' · '+detailTitle)+'</strong>'+
      '<span class="ws-detail-total">'+total+'</span>'+btn('close-detail','닫기')+'</div>'+
      (caption?'<p class="ws-rule-scope">'+esc(caption)+'</p>':'')+(formula?'<p class="ws-rule-scope">'+esc(formula)+'</p>':'')+
      (matchedInfo?'<p class="ws-rule-scope">'+esc(matchedInfo)+'</p>':'')+
      (stock&&multi?stockBreakdown(line,products):'')+
      '<div class="ws-table-wrap"><table'+(stock?' class="ws-stock-detail"':'')+'><thead><tr>'+fields.map(c=>'<th>'+c+'</th>').join('')+'</tr></thead><tbody>'+
      rows.map(cells).join('')+
      (rows.length?'':'<tr><td colspan="'+fields.length+'" class="ws-empty">해당 내역이 없습니다.</td></tr>')+'</tbody></table></div>'+
      (stock?'<p class="ws-rule-scope">수입육 선하증권번호·수입연월일은 <a href="https://www.meatwatch.go.kr/" target="_blank" rel="noopener noreferrer">미트워치</a>, 국내산 등급판정서 확인서번호·발급일자는 <a href="https://www.data.go.kr/data/15057101/openapi.do" target="_blank" rel="noopener noreferrer">축산물품질평가원</a>에서 조회합니다.</p>':'');
    if(!dialog.open)dialog.showModal();
    else box.querySelector('[data-ws="close-detail"]').focus({preventScroll:true});
    if(stock){
      const tableRows=box.querySelector('tbody').rows;
      rows.forEach((row,index)=>{
        const product=products.get(text(row.labelProductId||line.spec.sales_product_id));
        fillStockDocuments(tableRows[index],row,product?.origin||line.spec.origin||'',state.session);
      });
    }
  }
  function renderIssues(){
    const list=state.report?.issues||[],card=el('issues-card'),box=el('issues');
    card.hidden=!list.length;
    if(!list.length){box.replaceChildren();return;}
    el('issue-count').textContent=list.length+'건 · 전체 거래처 기준';
    const toggle=card.querySelector('[data-ws="issues"]');toggle.textContent=state.issueOpen?'접기':'펼치기';toggle.setAttribute('aria-expanded',String(state.issueOpen));
    box.hidden=!state.issueOpen;if(box.hidden)return;
    box.innerHTML='<div class="ws-table-wrap"><table><thead><tr><th>제품</th><th>미연결 재고 비고</th><th>이달 센터 출고</th><th>현재 재고</th><th>연결할 스펙</th></tr></thead><tbody>'+
      list.map((issue,i)=>{
        const valid=can('update')&&issue.memo&&(!issue.ambiguous||issue.overlappingPresets)&&!issue.explicit&&issue.options.length;
        const control=valid?(issue.overlappingPresets?'여러 스펙과 일치 · ':'')+'<select aria-label="연결할 스펙 선택" data-ws-issue="'+i+'"><option value="">선택</option>'+
          issue.options.map(s=>'<option value="'+esc(s.id)+'">'+esc(specLabel(s))+'</option>').join('')+'</select> '+btn('review','별칭 검토','data-index="'+i+'"'):
          (issue.ambiguous?'여러 스펙과 일치':!issue.options.length?'납품 품목 연결 필요':!issue.memo?'원본 비고 확인':'연결 확인 필요');
        return '<tr><td>'+esc(issue.productName||'—')+'</td><td>'+esc(issue.memo||'비고 없음')+'</td><td>'+qty(issue.sales)+' kg</td><td>'+qty(issue.stock)+' kg</td><td>'+control+'</td></tr>';
      }).join('')+'</tbody></table></div>';
  }
  function specLabel(s){return [s.trader,s.material,s.cutting_spec,s.inner_packaging_spec,s.outer_packaging_spec].filter(Boolean).join(' · ');}
  const skuRows=()=>Array.from(el('skus').querySelectorAll('.ws-sku-row'));
  const selectedIds=()=>skuRows().map(row=>row.querySelector('select').value);
  function productOptions(query,selected,used=new Set()){
    const list=state.data.products.filter(p=>String(p.id)===selected ||
      (!used.has(String(p.id)) && p.isActive!==false && (!query || [p.name,p.productCode,p.brand,p.origin,p.packunit,p.grade,p.kind,
        p.kind==='원료육'?'원물':''].some(v=>model.key(v).includes(query)))));
    return list.map(p=>'<option value="'+esc(p.id)+'">['+esc(p.kind)+'] '+esc(
      [p.name,p.productCode,p.brand,p.origin,p.packunit,p.grade,p.isActive===false?'중지':''].filter(Boolean).join(' · '))+'</option>').join('');
  }
  function renderMaterial(){
    const s=state.editor.spec;
    const current=[s.material,s.brand,s.origin].filter(Boolean).join(' · ');
    const box=el('material-section');
    box.innerHTML='<strong>원재료</strong><span>현재 원재료 · '+esc(current)+'</span>';
    if(!canEditMaterial()){
      box.insertAdjacentHTML('beforeend','<small>원재료를 변경하려면 제품스펙 수정 권한이 필요합니다.</small>');
      return;
    }
    box.insertAdjacentHTML('beforeend','<div class="ws-material-row">'+
      '<input type="search" data-ws-el="material-query" aria-label="원재료 검색" placeholder="원재료명·코드·브랜드 검색">'+
      '<select data-ws-el="material" aria-label="원재료 선택"></select>'+
      btn('save-material','원재료 저장','data-ws-el="save-material" disabled')+'</div>'+
      '<small>선택한 품목의 이름·브랜드·원산지가 제품스펙에 반영됩니다. 제품명과 재고 연결은 유지됩니다.</small>');
    fillMaterial();
  }
  function fillMaterial(){
    const select=el('material'),selected=select.value;
    select.innerHTML='<option value="">현재 원재료 유지</option>'+productOptions(model.key(el('material-query').value),selected);
    select.value=selected;
  }
  function fillProducts(row,selected=row.querySelector('select').value,used=new Set(selectedIds())){
    const query=model.key(row.querySelector('input').value);
    const select=row.querySelector('select');
    select.innerHTML='<option value="">납품 품목 선택</option>'+productOptions(query,selected,used);
    select.value=selected;
    if(selected&&!select.value){
      const saved=state.editor.spec.sales_products.find(p=>p.id===selected);
      select.add(new Option(saved?.name||selected,selected,false,true));
    }
  }
  function refreshProducts(){
    const used=new Set(selectedIds());
    skuRows().forEach((row,index)=>{
      const input=row.querySelector('input'),select=row.querySelector('select');
      input.setAttribute('aria-label','납품 품목 검색 '+(index+1));
      select.setAttribute('aria-label','납품 품목 '+(index+1));
      row.querySelector('button').setAttribute('aria-label','납품 품목 '+(index+1)+' 삭제');
      if(index===0){input.dataset.wsEl='sku-query';select.dataset.wsEl='sku';}
      fillProducts(row,select.value,used);
    });
    fillObserved();
  }
  function addProduct(id=''){
    const row=document.createElement('div');
    row.className='ws-sku-row';
    row.innerHTML='<input data-ws-sku-query type="search" placeholder="품목명·코드·브랜드">'+
      '<select data-ws-sku></select>'+btn('delete-product','×');
    if(id)row.querySelector('select').add(new Option('',id));
    el('skus').append(row);
    return row.querySelector('input');
  }
  function deleteProduct(button){
    const row=button.closest('.ws-sku-row');
    const next=row.nextElementSibling||row.previousElementSibling;
    if(next)row.remove();
    else{row.querySelector('input').value='';row.querySelector('select').value='';}
    refreshProducts();
    (next||row).querySelector('input').focus();
  }
  function fillObserved(){
    const ids=new Set(selectedIds().filter(Boolean));
    const registered=state.data.specs.filter(s=>s.sales_products.some(p=>ids.has(p.id))).flatMap(s=>s.presets);
    const observed=[...state.data.stocks,...state.data.sales].filter(e=>ids.has(e.link.productId)).map(e=>e.link.memo);
    const notes=distinct([...registered,...observed]);
    el('observed').innerHTML=notes.map(note=>'<option value="'+esc(note)+'"></option>').join('');
    showSharedNotes();
  }
  const presetInputs=()=>Array.from(el('presets').querySelectorAll('[data-ws-preset]'));
  const presetValues=()=>presetInputs().map(input=>input.value.trim()).filter(Boolean);
  const aliasValues=()=>el('aliases').value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  function showSharedNotes(){
    const keys=new Set([...presetValues(),...aliasValues()].map(model.key));
    const ids=new Set(selectedIds());
    const traders=distinct(state.data.specs.filter(s=>s.sales_products.some(p=>ids.has(p.id)) &&
      String(s.id)!==state.editor.id && [...s.presets,...(s.aliases||[])].some(v=>keys.has(model.key(v)))).map(s=>s.trader));
    const hint=el('shared');
    hint.hidden=!traders.length;
    hint.textContent=traders.length?'같은 비고를 사용하는 거래처 · '+traders.join(', '):'';
  }
  function addPreset(value=''){
    const count=presetInputs().length;
    if(count>=40)return;
    const row=document.createElement('div');
    row.className='ws-preset-row';
    row.innerHTML='<input data-ws-preset list="ws-observed-notes" aria-label="표준 재고 비고" maxlength="160" placeholder="비고 입력 또는 선택">'+
      btn('delete-preset','×','aria-label="표준 재고 비고 삭제"');
    const input=row.querySelector('input');
    input.value=value;
    if(!count)input.dataset.wsEl='preset';
    el('presets').append(row);
    el('add-preset').disabled=count+1>=40;
    return input;
  }
  function deletePreset(button){
    const row=button.closest('.ws-preset-row');
    if(presetInputs().length===1)row.querySelector('input').value='';
    else row.remove();
    const first=presetInputs()[0];
    first.dataset.wsEl='preset';
    first.focus();
    el('add-preset').disabled=false;
    showSharedNotes();
  }
  function openEditor(id,alias,mode='mapping'){
    if(!can('update')||state.saving||state.busy)return;
    if(!discardEditor())return;
    const s=state.data.specs.find(s=>String(s.id)===id);if(!s)return;
    state.editor={id,mode,spec:s};
    const box=el('editor');box.hidden=false;box.inert=false;
    if(mode==='rep'){
      box.innerHTML='<div class="ws-list-head"><strong>'+esc(s.trader)+' 영업담당</strong>'+btn('close-editor','닫기')+'</div>'+
        '<div class="ws-rep-line">'+label('영업담당','<input maxlength="100" data-ws-el="rep-input" value="'+esc(s.sales_rep||'')+'">')+btn('save-rep','담당자 저장')+'</div>';
      box.scrollIntoView?.({block:'nearest'});el('rep-input').focus();return;
    }
    const aliases=[...(s.aliases||[])];
    if(alias&&!aliases.some(a=>model.key(a)===model.key(alias)))aliases.push(alias);
    box.innerHTML='<div class="ws-list-head"><strong data-ws-el="editor-title">'+esc(specLabel(s))+'</strong>'+btn('close-editor','닫기')+'</div>'+
      '<div class="ws-material" data-ws-el="material-section"></div>'+
      '<div class="ws-edit-grid"><div class="ws-presets ws-products"><span>제품명 (납품 품목)</span><div data-ws-el="skus"></div>'+
      btn('add-product','+ 납품 품목 추가')+'</div>'+
      '<div class="ws-presets"><span>표준 재고 비고 (선택)</span><div data-ws-el="presets"></div>'+
      '<datalist id="ws-observed-notes" data-ws-el="observed"></datalist>'+btn('add-preset','+ 비고 추가','data-ws-el="add-preset"')+'</div>'+
      label('기존 비고 별칭 (한 줄에 하나)','<textarea rows="2" maxlength="6440" data-ws-el="aliases" placeholder="예: 푸드박스제육">'+esc(aliases.join('\n'))+'</textarea>')+
      '</div><p class="ws-rule-scope">선택한 모든 품목에 같은 비고 조건을 적용합니다. 표준 비고가 하나라도 포함된 재고를 한 번씩 합산하며, 표준 비고를 비우면 선택한 품목의 전체 재고를 합산합니다.</p>'+
      '<p class="ws-rule-scope" data-ws-el="shared" hidden></p>'+
      (alias?'<p class="ws-rule-scope">이 별칭을 저장하면 선택한 납품 품목에서 같은 비고로 기록된 재고와 출고가 이 스펙에 연결됩니다.</p>':'')+
      '<div class="ws-actions">'+btn('save-map','제품명·비고 저장')+
      (s.sales_product_id?btn('remove-map',s.sales_products.length>1?'제품명 전체 연결 해제':'제품명 연결 해제'):'')+'</div>';
    renderMaterial();
    for(const p of s.sales_products)addProduct(p.id);
    if(!s.sales_products.length)addProduct();
    for(const value of s.presets.length?s.presets:[''])addPreset(value);
    refreshProducts();
    box.scrollIntoView?.({block:'nearest'});(alias?el('aliases'):el('sku-query')).focus();
  }
  function closeEditor(){
    state.editor=null;el('editor').hidden=true;el('editor').inert=false;el('editor').replaceChildren();
  }
  function discardEditor(){
    if(!state.editor)return true;
    const s=state.editor.spec;
    const dirty=state.editor.mode==='rep' ? el('rep-input').value!==text(s.sales_rep) :
      el('material')?.value||JSON.stringify(selectedIds().filter(Boolean))!==JSON.stringify(s.sales_products.map(p=>p.id))||JSON.stringify(presetValues())!==JSON.stringify(s.presets)||el('aliases').value!==(s.aliases||[]).join('\n');
    return !dirty || root.confirm('저장하지 않은 변경을 닫을까요?');
  }
  function isCurrent(session,serial){return state.serial===serial && token()===session && can('view');}
  async function load(){
    mount();applyPermissions();if(!can('view')||state.saving)return;
    const session=token(),serial=++state.serial,requestedSpecs=specRevision;state.session=session;state.busy=true;el('print').disabled=true;message('조회 중…');
    try{
      const data=await sbRpc('dbmt_erp_get_welstory_management',{p_token:session});
      if(!isCurrent(session,serial))return;
      if(!data?.ok||!Array.isArray(data.specs)||!Array.isArray(data.products)||!Array.isArray(data.ledger)){
        throw Error(data?.message||'삼성웰스토리 자료를 불러오지 못했습니다.');
      }
      state.data=model.prepare(data);state.revision=typeof localCoreRevision==='undefined'?null:localCoreRevision;
      state.specRevision=requestedSpecs;
      closeEditor();syncFilterChoices();renderReport();message();
      return true;
    }catch(error){
      if(isCurrent(session,serial))message((state.data?'이전 조회 결과입니다. ':'')+(error.message||'조회에 실패했습니다.'),true);
    }finally{if(isCurrent(session,serial)){state.busy=false;syncPrintButton();}}
  }
  function materialRecord(s,product){
    // The product-spec RPC replaces these fields. Omit stock_qty, which this report never reads.
    const {trader,cutting_spec,inner_packaging_spec,price_kg,price_box,note}=s;
    return {trader,cutting_spec,inner_packaging_spec,price_kg,price_box,note,
      material_product_id:String(product.id),material:product.name,brand:product.brand||'',
      origin:typeof normalizeOriginName==='function'?normalizeOriginName(product.origin):product.origin||''};
  }
  function restoreMaterialDraft(editor,materialId){
    const s=state.data.specs.find(row=>String(row.id)===editor.id);
    if(!s||!canEditMaterial()||s.revision!==editor.spec.revision||
       !state.data.products.some(p=>String(p.id)===materialId&&p.isActive!==false)){
      message('제품명·비고는 저장했습니다. 원재료 정보가 변경되어 원재료를 다시 선택해주세요.',true);
      return;
    }
    openEditor(editor.id);
    el('material').value=materialId;
    el('save-material').disabled=false;
    message('제품명·비고를 저장했습니다. 선택한 원재료는 별도로 저장해주세요.');
  }
  async function save(action){
    if(state.busy||state.saving||!can('update')||!state.editor)return;
    const session=token(),serial=state.serial,editor=state.editor;
    const rep=action==='save-rep',remove=action==='remove-map',material=action==='save-material';
    const materialId=el('material')?.value;
    let rpc='dbmt_erp_save_welstory_mapping_v3';
    const args={p_token:session};
    if(material){
      if(!canEditMaterial()){message('제품스펙 수정 권한이 필요합니다.',true);return;}
      const product=state.data.products.find(p=>String(p.id)===materialId&&p.isActive!==false);
      if(!product){message('사용 가능한 원재료를 선택해주세요.',true);return;}
      rpc='dbmt_erp_save_product_spec';
      args.p_id=editor.id;args.p_revision=editor.spec.revision;
      args.p_record=materialRecord(editor.spec,product);
    }else if(rep){
      rpc='dbmt_erp_save_welstory_rep';
      args.p_spec_id=editor.id;args.p_rep=el('rep-input').value.trim();args.p_revision=editor.spec.rep_revision;
    }else{
      args.p_spec_id=editor.id;
      if(remove&&!root.confirm('이 스펙의 모든 납품 품목과 비고 연결을 해제할까요?'))return;
      args.p_product_ids=remove?[]:selectedIds();
      if(!remove && args.p_product_ids.includes('')){
        message('납품 품목을 선택하거나 빈 행을 삭제해주세요.',true);
        skuRows()[args.p_product_ids.indexOf('')].querySelector('select').focus();return;
      }
      if(new Set(args.p_product_ids).size!==args.p_product_ids.length){message('같은 납품 품목은 한 번만 선택해주세요.',true);return;}
      args.p_presets=remove?[]:presetValues();
      args.p_aliases=remove?[]:aliasValues();
      const notes=[...args.p_presets,...args.p_aliases];
      if(new Set(notes.map(model.key)).size!==notes.length){message('이 스펙의 표준 비고와 별칭에 중복된 값이 있습니다.',true);return;}
      args.p_revision=editor.spec.mapping_revision;
    }
    state.saving=true;el('print').disabled=true;el('editor').inert=true;message('저장 중…');
    try{
      const result=await sbRpc(rpc,args);
      if(!isCurrent(session,serial))return;
      if(!result?.ok)throw Error(result?.message||'저장하지 못했습니다.');
      if(material){
        // Keep unsaved delivery selections and notes in the editor.
        const {material_product_id,material:name,brand,origin,revision}=result.spec;
        Object.assign(editor.spec,{material_product_id,material:name,brand,origin,revision});
        renderReport();
        if(state.editor===editor){
          el('editor-title').textContent=specLabel(editor.spec);
          renderMaterial();
        }
        message('원재료를 제품스펙에 저장했습니다. 제품명과 비고는 변경하지 않았습니다.');
        return;
      }
      state.saving=false;
      if(await load() && materialId && token()===session)restoreMaterialDraft(editor,materialId);
    }catch(error){if(isCurrent(session,serial))message(error.message||'저장하지 못했습니다.',true);}
    finally{if(token()===session){state.saving=false;el('editor').inert=false;syncPrintButton();}}
  }
  function handleClick(event){
    const button=event.target.closest('[data-ws]');if(!button||state.saving)return;
    switch(button.dataset.ws){
      case 'refresh':if(discardEditor())load();break;
      case 'traders-all':setAllTraders(true);break;
      case 'traders-none':setAllTraders(false);break;
      case 'print':printReport();break;
      case 'settings':openEditor(button.dataset.id);break;
      case 'edit-rep':openEditor(button.dataset.id,null,'rep');break;
      case 'close-editor':if(discardEditor())closeEditor();break;
      case 'add-product':{
        const blank=skuRows().find(row=>!row.querySelector('select').value);
        if(blank){blank.querySelector('input').focus();break;}
        const input=addProduct();refreshProducts();input.focus();break;
      }
      case 'delete-product':deleteProduct(button);break;
      case 'add-preset':addPreset()?.focus();break;
      case 'delete-preset':deletePreset(button);break;
      case 'save-material':case 'save-map':case 'save-rep':case 'remove-map':save(button.dataset.ws);break;
      case 'sales':case 'stock':
        state.detail={type:button.dataset.ws,id:button.dataset.id};renderDetail();break;
      case 'close-detail':closeDetail();break;
      case 'issues':state.issueOpen=!state.issueOpen;renderIssues();break;
      case 'review':{
        const index=Number(button.dataset.index),issue=state.report.issues[index];
        const value=el('issues').querySelector('[data-ws-issue="'+index+'"]')?.value;
        if(value&&issue?.options.some(s=>String(s.id)===value))openEditor(value,issue.memo);
        else {message('이 비고를 연결할 스펙을 먼저 선택해주세요.',true);}
        break;
      }
    }
  }
  function refreshLocal(){
    if(!state.data||!can('view')||token()!==state.session)return;
    if(typeof activePageId==='function'&&activePageId()!=='p-welstory-management')return;
    if(state.report?.period.end!==model.koreaDate())renderReport();
    const changed=state.specRevision!==specRevision || (typeof localCoreRevision!=='undefined'&&localCoreRevision!==state.revision);
    if(changed&&!state.busy&&!state.saving&&!state.editor)return load();
  }
  root.DBMTWelstoryManagement=Object.freeze({load,applyPermissions,refreshLocal,invalidateSpecs(){specRevision++;}});
})(window);
