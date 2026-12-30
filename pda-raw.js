(function(){
  'use strict';
  const API='https://hdwjwtmbsxfjrlvicgnn.supabase.co/rest/v1/rpc/';
  const KEY='sb_publishable_40Sg1P9a5KKA-2pXtzXJZA_qSXDqPZg';
  const SESSION='dbmt_pda_session_token',PENDING='dbmt_pda_raw_pending_batch_';
  const $=id=>document.getElementById(id),esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const kg=value=>Number(value||0).toFixed(2);
  const factory='가공장',warehouse='물류창고';
  const locationLabel=DBMTStockLocations.label;
  const direction=DBMTPdaTransferRoutes.createPicker($('transfer-direction'));
  const transferRoute=DBMTPdaTransferRoutes.format;
  const state={token:'',user:null,epoch:0,mode:'inbound',products:[],partners:[],sources:[],items:[],queue:[],busy:false,saving:false,pending:null,canSave:false,sourceRequest:0,selection:null,reselect:false,lastManual:[],history:[]};
  // This value belongs only to the next unpaired scan. A queued box owns
  // its own copy, even when the previous lookup is still in flight.
  let boxLot='';
  const boxMode=()=>state.mode==='inbound'&&$('receive-kind').value==='new'&&$('lot-mode-box').checked;
  const inputLot=()=>boxMode()?boxLot:$('lot').value.trim();
  const unfinishedPair=()=>boxMode()&&(!!boxLot||!!$('barcode').value.trim());
  function resetBoxPair(){
    boxLot='';
    $('barcode').value='';
  }
  function renderLotStep(){
    const perBox=boxMode(),waiting=perBox&&!boxLot;
    $('lot-modes').hidden=state.mode!=='inbound'||$('receive-kind').value!=='new';
    $('lot-field').hidden=perBox;
    $('lot-step').hidden=!perBox||!!state.pending;
    $('lot-prompt').textContent=boxLot?'이력번호 '+boxLot:'박스마다 이력번호 → 박스 바코드 순서로 스캔하세요.';
    $('lot-reset').hidden=!boxLot;
    $('scan-label').textContent=perBox?(waiting?'① 이력번호':'② 원료육 박스 바코드'):state.mode==='inbound'?'원료육 박스 바코드':'박스 바코드';
    $('scan-submit').textContent=waiting?'다음':'조회';
    $('barcode').placeholder=perBox?(waiting?'이력번호 스캔 또는 직접입력':'박스 바코드 스캔 또는 직접입력'):'';
  }
  const requestedMode=new URLSearchParams(location.search).get('mode');
  if(['outbound','transfer'].includes(requestedMode))state.mode=requestedMode;
  let rulePicker=null,bindOpen=false;
  const isProduct=item=>item.kind==='product';
  const kindText=item=>isProduct(item)?item.productionPending?'제품 가출고 · 원가 미확정':'제품':'원료육';
  const allProducts=()=>state.items.length>0&&state.items.every(isProduct);
  const sourceId=item=>String(item.stockRowId||'');
  const cents=item=>Math.round(item.labelWeight*100);
  const storage={get(key){try{return sessionStorage.getItem(key)||'';}catch(_){return '';}},set(key,value){sessionStorage.setItem(key,value);},remove(key){try{sessionStorage.removeItem(key);}catch(_){}}};
  const today=()=>{const parts=Object.fromEntries(new Intl.DateTimeFormat('en',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(part=>[part.type,part.value]));return `${parts.year}-${parts.month}-${parts.day}`;};
  function uuid(){const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;const s=[...bytes].map(b=>b.toString(16).padStart(2,'0')).join('');return s.slice(0,8)+'-'+s.slice(8,12)+'-'+s.slice(12,16)+'-'+s.slice(16,20)+'-'+s.slice(20);}
  function manualCode(){return 'DR1'+[...crypto.getRandomValues(new Uint8Array(26))].map(b=>b%10).join('');}
  function manualKg(value,unit){
    const text=String(value).trim();if(!/^(\d+(\.\d{0,6})?|\.\d{1,6})$/.test(text)||!['KG','LB'].includes(unit))return null;
    const [whole,decimal='']=text.split('.'),micro=BigInt(whole||'0')*1000000n+BigInt(decimal.padEnd(6,'0'));
    const factor=unit==='LB'?45359237n:100000000n,denominator=100000000000000n;
    return Number((micro*factor*100n+denominator/2n)/denominator)/100;
  }
  function status(message,kind=''){ $('status').textContent=message;$('status').className=kind; }
  function sound(kind){window.DBMTPdaSound?.play(kind);}
  async function rpc(name,params){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
    try{
      const response=await fetch(API+name,{method:'POST',headers:{apikey:KEY,'Content-Type':'application/json'},body:JSON.stringify(params||{}),signal:controller.signal});
      const data=await response.json();
      if(!response.ok||data?.ok===false){const error=Error(data.message||'요청을 처리하지 못했습니다.');error.session=['28000','42501','session_expired'].includes(data.code);error.definite=Boolean(data.code&&(/^[0-9A-Z]{5}$/.test(data.code)||data.code.startsWith('PGRST')));throw error;}
      return data;
    }catch(error){if(error.name==='AbortError')throw Error('응답 시간이 초과되었습니다.');throw error;}
    finally{clearTimeout(timer);}
  }
  function focusScan(){if(!state.pending&&!state.saving&&!document.querySelector('dialog[open]')&&!$('workspace').hidden)$('barcode').focus({preventScroll:true});}
  function selectedProduct(){return state.products.find(p=>String(p.id)===$('product').value);}
  function selectedSource(){return state.sources.find(source=>String(source.id)===$('source').value);}
  function transferWeightError(source,extra=null){
    const items=state.items.filter(item=>!isProduct(item)&&sourceId(item)===String(source.id));
    if(extra)items.push(extra);
    if(items.reduce((sum,item)=>sum+cents(item),0)>Math.round(source.available*100))return `이동 중량이 ${locationLabel(direction.from)} 현재 재고보다 큽니다.`;
    if(items.filter(item=>!item.registered).reduce((sum,item)=>sum+cents(item),0)>Math.round(source.unlinkedWeight*100))return '새로 연결할 박스의 중량이 미연결 재고보다 큽니다.';
    return '';
  }
  function manualInput(){const unit=document.querySelector('[name="manual-unit"]:checked').value,value=$('damaged-weight').value;return {unit,value,weight:manualKg(value,unit)};}
  function renderManualWeight(){const entry=manualInput();$('damaged-weight-label').textContent=entry.unit==='LB'?'박스 중량(lb)':'박스 중량(KG)';$('damaged-kg').textContent=`${kg(entry.weight)} KG`;$('damaged-error').textContent='';}
  $('damaged-open').addEventListener('click',()=>{
    const transfer=state.mode==='transfer';
    if(!state.canSave||state.mode==='outbound'||state.busy||state.queue.length||state.saving||state.pending||!navigator.onLine)return;
    if(!selectedProduct()||!inputLot()||(transfer?!selectedSource():$('receive-kind').value==='bind'?!$('source').value:!$('partner').value)){
      $('settings-panel').open=true;
      status(transfer?`이동할 원료육 품목과 ${locationLabel(direction.from)} 재고를 먼저 선택해주세요.`:'입고 품목·거래처(또는 연결 재고)·이력번호를 먼저 선택해주세요.','error');return;
    }
    $('damaged-meta').textContent=`${selectedProduct().name} · 이력번호 ${inputLot()}`;
    $('damaged-weight').value='';renderManualWeight();$('damaged-dialog').showModal();$('damaged-weight').focus();
  });
  $('damaged-weight').addEventListener('input',renderManualWeight);
  for(const radio of document.querySelectorAll('[name="manual-unit"]'))radio.addEventListener('change',renderManualWeight);
  $('damaged-close').addEventListener('click',()=>$('damaged-dialog').close());
  $('damaged-dialog').addEventListener('close',focusScan);
  $('damaged-form').addEventListener('submit',event=>{
    event.preventDefault();
    const transfer=state.mode==='transfer';
    if(!$('damaged-dialog').open||!state.canSave||state.mode==='outbound'||state.busy||state.queue.length||state.saving||state.pending||!navigator.onLine)return;
    const entry=manualInput(),product=selectedProduct(),source=transfer?selectedSource():null;
    if(!product||!inputLot()||(transfer&&!source)){ $('damaged-error').textContent=transfer?`${locationLabel(direction.from)} 재고를 다시 선택해주세요.`:'입고 품목·이력번호를 확인해주세요.';return; }
    if(entry.weight===null||entry.weight<=0||entry.weight>1000||Number(entry.value)>10000){$('damaged-error').textContent='박스 중량은 환산 후 0 초과~1,000KG, 소수점 6자리 이내로 입력해주세요.';return;}
    if(state.items.length>=200){$('damaged-error').textContent='200박스까지 처리할 수 있습니다. 먼저 저장해주세요.';return;}
    if(transfer){const error=transferWeightError(source,{labelWeight:entry.weight});if(error){$('damaged-error').textContent=error;return;}}
    const code=manualCode(),description=transfer?'박스 중량 직접입력':'바코드 훼손 수기입고';
    state.items.push({id:'manual:'+code,code,rule:description,ruleKey:'manual:v1',revision:0,
      product:product.name,origin:product.origin,lot:inputLot(),weight:entry.weight,labelWeight:entry.weight,calculatedWeight:entry.weight,
      productId:product.id,stockRowId:source?.id,manualWeight:Number(entry.value),manualUnit:entry.unit});
    if(boxMode())resetBoxPair();
    $('settings-panel').open=false;render();$('damaged-dialog').close();status(`${product.name} · ${transfer?'중량 직접입력':'수기입고'} ${entry.value} ${entry.unit==='LB'?'lb':'KG'} · ${kg(entry.weight)}KG`,'ok');sound('success');
  });
  function printableManual(row){return (row.result.items||[]).filter(item=>item.entryKind==='manual'&&
    (['receive','bind'].includes(item.action)||(item.action==='transfer'&&item.newlyLinked))&&!(row.result.cancelledTransactionIds||[]).includes(item.transactionId));}
  function showManualLabels(items){
    $('manual-labels-title').textContent=items.some(item=>item.action==='transfer')?'재고이동 내부 바코드':'수기입고 바코드';
    $('manual-label-list').innerHTML=items.map(item=>`<section class="raw-manual-label"><strong>${esc(item.product)} · ${kg(item.weight)} KG</strong><small>이력번호 ${esc(item.lot)}</small><small>${item.action==='transfer'?'재고이동':'수기입고'} · ${esc(item.manualWeight)} ${item.manualUnit==='LB'?'lb':'KG'}</small><svg data-code="${esc(item.barcode)}" role="img" aria-label="${esc(item.barcode)}"></svg></section>`).join('');
    for(const svg of $('manual-label-list').querySelectorAll('svg'))JsBarcode(svg,svg.dataset.code,{format:'CODE128',width:2,height:72,fontSize:16,margin:20,displayValue:true});
    $('manual-labels-dialog').showModal();
  }
  $('manual-labels-open').addEventListener('click',()=>showManualLabels(state.lastManual));
  $('manual-labels-close').addEventListener('click',()=>$('manual-labels-dialog').close());
  $('manual-labels-dialog').addEventListener('close',focusScan);
  $('manual-labels-print').addEventListener('click',()=>{
    if(!$('manual-label-list').children.length)return;
    const popup=window.open('','_blank');if(!popup){status('인쇄창 팝업을 허용해주세요.','error');return;}
    popup.document.write('<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>원료육 수기입고 바코드</title><style>@page{size:80mm 50mm;margin:0}*{box-sizing:border-box}body{margin:0;color:#000;background:#fff;font:12px "Malgun Gothic",Arial,sans-serif}.raw-manual-label{width:80mm;height:50mm;padding:4mm;break-after:page;overflow-wrap:anywhere}.raw-manual-label:last-child{break-after:auto}strong,small{display:block}strong{font-size:14px}small{font-size:11px}svg{display:block;width:72mm;height:auto;max-height:24mm;margin-top:2mm}</style></head><body>'+$('manual-label-list').innerHTML+'</body></html>');
    popup.document.close();popup.document.fonts.ready.then(()=>{if(!popup.closed){popup.focus();popup.print();}});
  });
  function resetRule(){state.selection=null;state.reselect=false;$('rule-meta').textContent='';}
  function codeFamily(code){const v=String(code).trim().replace(/^\](C0|C1|d2|Q3|I0)/,'');return /^\d+$/.test(v)?`${v.length}:${v.slice(0,6)}`:'';}
  function resolveParams(code,rule=null,reselect=state.reselect){
    const transfer=state.mode==='transfer',bind=state.mode==='inbound'&&$('receive-kind').value==='bind';
    return {p_token:state.token,p_code:code,p_mode:transfer?'inbound':state.mode,p_product_id:$('product').value||null,
      p_trader_id:transfer||bind?null:$('partner').value||null,p_rule:rule,p_format:$('rule').value||'auto',p_source:$('rule-source').value,p_reselect:reselect};
  }
  function renderCandidates(){
    if(!rulePicker)return;
    const q=$('rule-search').value.trim().toLowerCase(),rows=rulePicker.rows.filter(row=>!q||[row.manuId,row.name,row.shortName,row.country].join(' ').toLowerCase().includes(q));
    $('rule-candidates').innerHTML=rows.map(row=>`<label class="raw-rule-option"><input type="radio" name="sm-candidate" value="${esc(row.key)}" ${row.enabled?'':'disabled'}><span>[${esc(row.manuId)}] ${esc(row.name||row.shortName)}</span><strong>${row.enabled?`${esc(Number(row.smWeight))} KG`:'-'}</strong><small>${esc(row.source)} · ${esc(row.length)} / ${esc(row.start)}(${esc(row.digits)}.${esc(row.decimals)}) / ×${esc(row.factor)} / 반올림 ${esc(row.rounding)}<br>허용 ${esc(row.min)}~${esc(row.max)}KG${row.enabled&&Number(row.smWeight)!==Number(row.weight)?` · ERP ${kg(row.weight)}KG`:''}</small>${row.enabled?'':`<small class="raw-rule-error">${esc(row.reason)}</small>`}</label>`).join('')||'<p class="raw-help">해당 형식이 없습니다.</p>';
    $('rule-count').textContent=`${rows.length}개 형식 · 적용 가능 ${rows.filter(row=>row.enabled).length}개`;
    $('rule-checked').checked=false;$('rule-choose').disabled=true;
  }
  function chooseRule(data){
    return new Promise(resolve=>{rulePicker={rows:data.candidates||[],code:data.code,resolve,request:0};$('rule-code').textContent=data.code;$('rule-search').value='';renderCandidates();$('rule-dialog').showModal();});
  }
  $('rule-search').addEventListener('input',renderCandidates);
  $('rule-candidates').addEventListener('change',()=>{$('rule-checked').checked=false;$('rule-choose').disabled=true;});
  $('rule-checked').addEventListener('change',()=>{$('rule-choose').disabled=!$('rule-checked').checked||!$('rule-candidates').querySelector('input:checked');});
  $('rule-choose').addEventListener('click',()=>{
    const key=$('rule-candidates').querySelector('input:checked')?.value,picker=rulePicker;
    if(!picker||!key||!$('rule-checked').checked)return;
    rulePicker=null;$('rule-dialog').close();picker.resolve(key);
  });
  $('rule-cancel').addEventListener('click',()=>$('rule-dialog').close());
  $('rule-dialog').addEventListener('close',()=>{const picker=rulePicker;rulePicker=null;if(picker){if(!boxMode())state.queue=[];picker.resolve(null);}});
  $('rule-source').addEventListener('change',async()=>{
    const picker=rulePicker;if(!picker)return;const request=++picker.request;picker.rows=[];renderCandidates();$('rule-count').textContent='조회 중';
    try{const data=await rpc('dbmt_pda_raw_resolve',resolveParams(picker.code,null,true));if(rulePicker!==picker||request!==picker.request)return;picker.rows=data.candidates||[];renderCandidates();}
    catch(error){if(rulePicker===picker&&request===picker.request)$('rule-count').textContent=error.message;}
  });
  function renderProducts(){
    const selected=$('product').value,match=DBMTPdaSearch.matcher($('product-search').value);
    $('product').innerHTML='<option value="">품목 선택</option>'+state.products.filter(p=>String(p.id)===selected||match(p.name,[p.name,p.productCode,p.brand,p.factoryNo,p.origin].join(' '))).map(p=>`<option value="${esc(p.id)}">${esc([p.productCode,p.name,p.brand,p.factoryNo,p.origin,p.storage,p.packunit].filter(Boolean).join(' · '))}</option>`).join('');
    $('product').value=selected;renderProductMeta();
  }
  function renderProductMeta(){const p=selectedProduct();$('product-meta').textContent=p?[p.name,p.brand||'브랜드 -',p.factoryNo||'공장번호 -',p.origin,p.storage,p.packunit].filter(Boolean).join(' · '):'';}
  function renderPartners(){
    const selected=$('partner').value,match=DBMTPdaSearch.matcher($('partner-search').value),kind=state.mode==='outbound'?'매출':'매입';
    $('partner').innerHTML='<option value="">거래처 선택</option>'+state.partners.filter(p=>[kind,'매입/매출'].includes(p.tradeType)&&(match(p.name)||p.id===selected)).map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');$('partner').value=selected;
  }
  function renderSources(rows,selected=''){
    state.sources=rows;
    $('source').innerHTML='<option value="">재고 선택</option>'+rows.map(row=>{
      const quantity=state.mode==='transfer'?`${kg(row.available)}KG · ${Number(row.price||0).toLocaleString('ko-KR')}원/KG`:`미연결 ${kg(row.available)}KG`;
      return `<option value="${esc(row.id)}">${esc(row.date)} · LOT ${esc(row.lot)} · ${quantity}</option>`;
    }).join('');
    $('source').value=selected;
  }
  function renderTransferSource(){
    const source=selectedSource();
    $('lot').value=source?.lot||'';
    $('transfer-source-meta').textContent=source?`잔량 ${kg(source.available)}KG · 미연결 ${kg(source.unlinkedWeight)}KG · 연결 ${source.linkedBoxes||0}박스`:'';
  }
  async function loadSources(){
    const request=++state.sourceRequest,epoch=state.epoch,transfer=state.mode==='transfer',product=$('product').value;
    const origin=transfer?direction.from:$('location').value;
    renderSources([]);
    if(transfer)renderTransferSource();
    if(!product||(transfer&&!bindOpen)||(!transfer&&($('receive-kind').value!=='bind'||state.mode!=='inbound')))return;
    if(transfer)$('transfer-source-meta').textContent=`${locationLabel(origin)} 재고 조회 중`;
    try{
      const data=transfer
        ? await rpc('dbmt_pda_raw_transfer_sources',{p_token:state.token,p_product_id:product,p_from_location:origin})
        : await rpc('dbmt_pda_raw_sources',{p_token:state.token,p_product_id:product,p_location:origin});
      if(request!==state.sourceRequest||epoch!==state.epoch)return;
      renderSources(data.rows||[]);
      if(transfer)$('transfer-source-meta').textContent=state.sources.length?'':`이동 가능한 ${locationLabel(origin)} 재고가 없습니다.`;
    }catch(error){
      if(request!==state.sourceRequest||epoch!==state.epoch)return;
      if(transfer)$('transfer-source-meta').textContent=`${locationLabel(origin)} 재고를 조회하지 못했습니다. 품목을 다시 선택해주세요.`;
      status(error.message,'error');
    }
  }
  function summaries(){
    const rows=new Map();
    for(const item of state.items){
      const key=JSON.stringify([kindText(item),item.product,item.origin,item.lot,item.stockRowId]);
      const row=rows.get(key)||{item,n:0,amount:0};
      row.n++;row.amount+=cents(item);rows.set(key,row);
    }
    return [...rows.values()].map(({item,n,amount})=>`<div class="pda-summary"><div>${kindText(item)} · ${esc(item.product)}<br><span>${esc(item.lot)}</span></div><strong>${n}박스 · ${kg(amount/100)} KG</strong></div>`).join('');
  }
  function render(){
    const locked=state.saving||!!state.pending,busy=locked||state.busy||state.queue.length>0;
    const transfer=state.mode==='transfer',outbound=state.mode==='outbound',bind=$('receive-kind').value==='bind';
    if(!state.items.length)state.refreshError='';
    $('receipt-kind').hidden=transfer||outbound;
    $('bind-toggle').hidden=!transfer;$('bind-toggle').disabled=busy;
    $('bind-toggle').setAttribute('aria-expanded',String(bindOpen));
    $('bind-toggle').textContent=bindOpen?'미등록 재고 연결 닫기':'미등록·훼손 박스 재고 연결';
    document.querySelector('.raw-format-setting').hidden=outbound||(transfer&&!bindOpen);
    renderScanControls();
    $('refresh-items').hidden=!transfer&&!outbound;
    $('refresh-items').disabled=busy||!state.items.length||state.items.some(x=>!x.registered&&!isProduct(x));
    $('groups').hidden=(!transfer&&!outbound)||state.items.length<2;
    $('summary').innerHTML=$('groups').hidden?'':summaries();
    if(!$('groups').hidden){
      const n=state.items.filter(isProduct).length;
      $('group-title').textContent='품목별 합계 · 제품 '+n+' / 원료육 '+(state.items.length-n)+'박스';
    }else $('groups').open=false;
    $('items').innerHTML=state.items.map((item,index)=>`<li><div class="scan-product">${transfer||outbound?`<small class="${item.productionPending?'provisional':isProduct(item)?'product':''}">${kindText(item)}</small>`:''}${esc(item.product)}</div><strong class="scan-weight">${kg(item.labelWeight)} KG</strong><div class="scan-meta">이력번호 ${esc(item.lot)} · ${esc(item.origin||'')}<br>${isProduct(item)?(transfer?'재고이동 · ':'')+'소비기한 '+esc(item.expdate||'-'):esc(item.rule)}${item.ruleKey==='manual:v1'&&item.manualWeight!=null?` · 입력 ${esc(item.manualWeight)} ${item.manualUnit==='LB'?'lb':'KG'}`:''}${item.calculatedWeight!=null&&item.labelWeight!==item.calculatedWeight?` · 계산 ${kg(item.calculatedWeight)}KG / 라벨 대조`:''}${item.state==='used'?'<br>생산 사용 자동연결 · 출고 허용, 부족분은 마이너스 재고 반영':''}</div><div class="scan-code">${esc(item.code.replaceAll(String.fromCharCode(29),'|'))}</div><button class="scan-remove" type="button" data-remove="${index}" aria-label="목록에서 제외" ${busy?'disabled':''}>×</button></li>`).join('');
    $('item-count').textContent=state.items.length;$('total').textContent=`${state.items.length}박스 · ${kg(state.items.reduce((sum,item)=>sum+item.labelWeight,0))} KG`;
    $('save-detail').textContent=state.pending?'저장 응답 확인 필요':state.busy?'바코드 조회 중':
      transfer?direction.label:outbound&&$('partner').value?$('partner').selectedOptions[0].textContent:'';
    $('save').textContent=state.saving?'저장 확인 중':state.pending?'같은 요청 재시도':transfer?'재고이동 확인':outbound?'출고 확인':bind?'재고 연결 확인':'입고 확인';
    for(const el of document.querySelectorAll('.settings input,.settings select,.mode-tabs input'))el.disabled=busy||state.items.length>0;
    for(const id of ['barcode','scan-submit','manual-entry','note'])$(id).disabled=locked;
    $('damaged-open').hidden=outbound||(transfer&&!bindOpen);
    $('damaged-open').textContent=$('damaged-title').textContent=transfer?'박스 중량 직접입력':'바코드 훼손 수기입고';
    $('manual-labels-open').hidden=!state.lastManual.length;
    $('manual-labels-open').textContent=state.lastManual.some(item=>item.action==='transfer')?'재고이동 내부 바코드':'수기입고 바코드';
    $('clear-items').disabled=busy||!state.items.length;$('logout').disabled=state.saving||state.busy;$('inbound-fields').hidden=outbound||(transfer&&!bindOpen);
    if(transfer||outbound){
      for(const el of document.querySelectorAll('#partner-fields input,#partner-fields select,#inbound-fields input,#inbound-fields select,.raw-format-setting select'))el.disabled=busy;
      $('work-date').disabled=busy;
      if(transfer&&state.items.length)for(const el of document.querySelectorAll('#inbound-fields input,#inbound-fields select'))el.disabled=busy||state.items.some(i=>!isProduct(i)&&sourceId(i)===String($('source').value));
    }
    $('rule-reset').disabled=busy||outbound;
    $('partner-fields').hidden=transfer||(!outbound&&bind);$('partner-label').textContent=outbound?'출고 거래처':'입고 거래처';
    $('location-field').hidden=transfer;$('transfer-route').hidden=!transfer;$('receive-kind-field').hidden=transfer;
    $('source-field').hidden=!transfer&&!bind;$('price-field').hidden=transfer||bind;
    $('source-label').textContent=transfer?`${locationLabel(direction.from)} 재고`:'기존 입고 재고';
    $('transfer-source-meta').hidden=!transfer;
    $('lot').readOnly=transfer;$('lot').placeholder=transfer?'재고 선택 시 자동 입력':'별도 이력번호 바코드 스캔 또는 직접 입력';
    document.querySelector(`input[name="mode"][value="${state.mode}"]`).checked=true;
    $('settings-summary').textContent=[$('work-date').value,transfer?direction.label:locationLabel($('location').value),transfer?'재고이동':outbound?$('partner').selectedOptions[0]?.textContent||'출고':bind?'기존 재고 연결':boxMode()?'박스별 이력번호':'신규 원료육 입고'].filter(Boolean).join(' · ');
  }
  function renderSaveButton(){
    $('save').disabled=!state.canSave||state.saving||!navigator.onLine||
      (!state.pending&&(state.busy||!!state.queue.length||!state.items.length||unfinishedPair()));
  }
  function renderScanControls(){
    renderLotStep();
    renderSaveButton();
    $('damaged-open').disabled=!state.canSave||state.saving||!!state.pending||state.busy||
      !!state.queue.length||!navigator.onLine||(boxMode()&&!boxLot);
  }
  async function openWorkspace(session){
    resetBoxPair();$('lot-mode-shared').checked=true;
    if(state.user?.id!==session.user.id){state.lastManual=[];state.history=[];$('manual-label-list').replaceChildren();$('history-list').replaceChildren();}
    const epoch=++state.epoch;state.user=session.user;state.token=storage.get(SESSION);
    const data=await rpc('dbmt_pda_raw_bootstrap',{p_token:state.token});if(epoch!==state.epoch)return;
    state.products=data.products||[];state.partners=data.partners||[];state.canSave=data.canSave===true;
    DBMTPdaTransferRoutes.showLocations($('location'),data.locations||[]);$('location').value='가공장';
    direction.select(warehouse,factory);
    resetRule();$('rule').value='';
    renderProducts();renderPartners();$('work-date').value=today();$('work-date').max=today();
    $('user-name').textContent=state.user.displayName||state.user.loginId;$('login-form').hidden=true;
    $('operations').hidden=$('workspace').hidden=$('save-bar').hidden=$('history-open').hidden=$('logout').hidden=false;
    const saved=storage.get(PENDING+state.user.id);
    if(saved){
      try{const pending=JSON.parse(saved);if(pending.userId!==state.user.id||!pending.body||!['inbound','outbound','transfer'].includes(pending.body.p_mode)||!Array.isArray(pending.items))throw Error();
        if(pending.body.p_mode==='transfer'){
          const from=pending.body.p_from_location??pending.body.p_location??warehouse,to=pending.body.p_to_location??factory;
          direction.select(from,to);
        }
        state.pending=pending.body;state.items=pending.items;state.mode=pending.body.p_mode;
        if(state.mode==='inbound'&&state.pending.p_items?.some(item=>Object.hasOwn(item,'lot')))$('lot-mode-box').checked=true;
        bindOpen=state.mode==='transfer'&&!!pending.source;
        if(state.mode!=='transfer'){$('location').value=pending.body.p_location;$('receive-kind').value=pending.body.p_source_id?'bind':'new';}
        $('work-date').value=pending.body.p_date;
        $('product').value=pending.body.p_product_id||'';$('lot').value=pending.body.p_lot||'';$('unit-price').value=pending.body.p_price||0;$('note').value=pending.body.p_note||'';
        if(state.mode==='transfer'&&pending.source&&pending.source.id===pending.body.p_source_id){renderSources([pending.source],pending.body.p_source_id);renderTransferSource();}
        renderPartners();$('partner').value=pending.body.p_trader_id||'';renderProductMeta();status('이전 저장의 응답을 확인하지 못했습니다. 같은 요청 재시도로 결과를 확인해주세요.','error');
      }catch(_){state.canSave=false;status('임시 저장 정보를 확인할 수 없습니다. 사무실에서 처리이력을 확인해주세요.','error');}
    }else status(state.canSave?'':'PDA 입출고 등록 권한이 없어 조회만 가능합니다.',state.canSave?'':'error');
    render();focusScan();
  }
  $('login-form').addEventListener('submit',async event=>{
    event.preventDefault();$('login-submit').disabled=true;
    try{const session=await rpc('dbmt_erp_login',{p_login_id:$('login-id').value.trim(),p_login_password:$('login-password').value});if(!session.token||!session.user)throw Error('로그인 응답을 확인해주세요.');storage.set(SESSION,session.token);$('login-password').value='';await openWorkspace(session);}
    catch(error){status(error.message,'error');}finally{$('login-submit').disabled=false;}
  });
  $('logout').addEventListener('click',async()=>{
    if((state.pending||state.items.length)&&!confirm('저장 여부가 불명확한 요청은 같은 계정의 처리이력에서 확인해주세요. 로그아웃할까요?'))return;
    const token=state.token;state.epoch++;state.token='';state.user=null;state.mode='inbound';state.items=[];state.queue=[];state.pending=null;state.lastManual=[];state.history=[];$('manual-label-list').replaceChildren();$('history-list').replaceChildren();
    resetBoxPair();$('lot').value='';$('lot-mode-shared').checked=true;
    storage.remove(SESSION);$('operations').hidden=$('workspace').hidden=$('save-bar').hidden=$('history-open').hidden=$('logout').hidden=true;
    $('login-form').hidden=false;$('user-name').textContent='';status('');
    rpc('dbmt_erp_logout',{p_token:token}).catch(()=>{});
  });
  for(const link of document.querySelectorAll('.pda-kind-mini a,.pda-operations a'))link.addEventListener('click',event=>{
    if(state.saving||state.busy||(state.items.length||state.pending)&&!confirm('저장하지 않은 스캔 목록은 비워집니다. 화면을 이동할까요? 저장 응답 확인 중인 요청은 같은 계정으로 이 화면에서 재시도해주세요.'))event.preventDefault();
  });
  for(const radio of document.querySelectorAll('[name="mode"]'))radio.addEventListener('change',event=>{
    if(state.busy||state.saving||state.pending||state.items.length){render();return;}
    const previous=state.mode;
    resetBoxPair();$('lot-mode-shared').checked=true;
    state.mode=event.target.value;bindOpen=false;state.lastManual=[];resetRule();status('');
    $('partner-search').value='';$('note').value='';$('barcode').value='';
    $('settings-panel').open=true;
    history.replaceState(null,'','?mode='+state.mode+'&v=20261230box1');
    renderPartners();render();
    if(previous==='transfer'||state.mode==='transfer'){
      $('lot').value='';loadSources();$('settings-panel').open=true;
    }
    focusScan();
  });
  $('bind-toggle').addEventListener('click',()=>{
    bindOpen=!bindOpen;resetRule();render();loadSources();
    if(bindOpen)$('product-search').focus();else focusScan();
  });
  $('product-search').addEventListener('input',renderProducts);$('partner-search').addEventListener('input',renderPartners);
  for(const id of ['product','partner','location','work-date'])$(id).addEventListener('change',()=>{
    if(!unfinishedPair())return;
    resetBoxPair();renderScanControls();status('입고 정보가 변경되었습니다. 이력번호를 다시 스캔해주세요.');
  });
  $('product').addEventListener('change',()=>{resetRule();renderProductMeta();loadSources();});
  $('partner').addEventListener('change',()=>{resetRule();render();focusScan();});$('rule').addEventListener('change',resetRule);
  $('rule-reset').addEventListener('click',()=>{resetRule();state.reselect=true;$('rule-meta').textContent='다음 비규격 바코드의 형식 재선택';focusScan();});
  $('receive-kind').addEventListener('change',()=>{
    resetBoxPair();$('lot-mode-shared').checked=true;
    resetRule();render();loadSources();
  });
  $('lot-modes').addEventListener('change',()=>{
    resetBoxPair();$('lot').value='';status('');render();
    if(boxMode()){$('barcode').focus();}else $('lot').focus();
  });
  $('lot-reset').addEventListener('click',()=>{
    resetBoxPair();status('');renderScanControls();focusScan();
  });
  $('barcode').addEventListener('input',()=>{if(boxMode())renderSaveButton();});
  $('location').addEventListener('change',()=>{render();loadSources();});$('work-date').addEventListener('change',render);
  $('transfer-direction').addEventListener('change',()=>{resetRule();render();loadSources();});
  $('source').addEventListener('change',()=>{
    if(state.mode==='transfer'){renderTransferSource();if(selectedSource())focusScan();return;}
    const source=selectedSource();if(source)$('lot').value=source.lot||'';
  });
  $('lot').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();focusScan();}});
  $('manual-entry').addEventListener('change',()=>{$('barcode').inputMode=$('manual-entry').checked?'text':'none';focusScan();});
  const productBarcode=code=>/^(98\d{20}|DB\d{10}-[0-9A-Z]{1,6})$/.test(code.replace(/^\]C[01]/,''));
  async function lookupProduct(code){
    const {item}=await rpc('dbmt_pda_lookup',{p_token:state.token,p_code:code});
    const transfer=state.mode==='transfer';
    if(transfer&&item.productionPending)throw Error('생산완료 후 재고이동할 수 있습니다.');
    if(item.state==='shipped')throw Error('이미 출고된 라벨입니다.');
    if(transfer&&item.state!=='in_stock')throw Error('이동 가능한 제품 재고를 확인해주세요.');
    if(item.location!==(transfer?direction.from:$('location').value))throw Error(`현재 재고 지점은 ${locationLabel(item.location)}입니다.`);
    return {...item,kind:'product',id:'product:'+item.labelId,labelWeight:Number(item.weight)};
  }
  function checkRawLocation(item){
    const transfer=state.mode==='transfer';
    if(!item.registered)throw Error('원료육 입고 또는 기존 재고 연결을 먼저 해주세요.');
    if(item.state!=='in_stock'&&(transfer||item.state!=='used'))throw Error(transfer?'이동 가능한 원료육 재고를 확인해주세요.':'이미 출고된 원료육 박스입니다.');
    if(item.location!==(transfer?direction.from:$('location').value))throw Error(`현재 재고 지점은 ${locationLabel(item.location)}입니다.`);
    if(transfer&&(!item.productId||!item.stockRowId||!item.lot))throw Error('박스의 품목·이력번호·입고 재고 연결을 확인해주세요.');
  }
  $('refresh-items').addEventListener('click',async()=>{
    if(state.pending||state.saving||state.busy||state.queue.length)return;
    state.busy=true;render();const epoch=state.epoch;
    try{
      const refreshed=[];
      for(const item of state.items){
        let next;
        if(isProduct(item))next=await lookupProduct(item.code);
        else{
          next=(await rpc('dbmt_pda_raw_resolve',{p_token:state.token,p_code:item.code,p_mode:'outbound'})).item;
          checkRawLocation(next);next.labelWeight=Number(next.weight);
        }
        if(next.id!==item.id||next.product!==item.product||next.lot!==item.lot||next.labelWeight!==item.labelWeight)
          throw Error('박스 정보가 변경됐습니다. 목록에서 제외한 후 다시 스캔해주세요.');
        refreshed.push(next);
      }
      state.refreshError='';state.items=refreshed;status('현재 처리 상태를 다시 조회했습니다.','ok');
    }catch(error){state.refreshError=error.message;status(error.message,'error');}
    finally{if(epoch===state.epoch){state.busy=false;render();focusScan();scanLoop();}}
  });
  async function scanLoop(){
    if(state.busy)return;state.busy=true;const epoch=state.epoch;render();
    const failed=[];
    try{while(state.queue.length&&epoch===state.epoch){
      const {code,lot}=state.queue.shift();
      try{
        const transfer=state.mode==='transfer',source=transfer&&bindOpen?selectedSource():null;
        const origin=transfer?direction.from:$('location').value;
        if(state.mode!=='inbound'&&productBarcode(code)){
          const item=await lookupProduct(code);
          if(epoch!==state.epoch)return;
          if(state.items.some(row=>row.id===item.id))throw Error('이미 목록에 있는 라벨입니다.');
          if(state.items.length>=200)throw Error('200박스까지 처리할 수 있습니다. 먼저 저장해주세요.');
          state.items.push(item);$('settings-panel').open=false;
          status(`${item.product} · ${kg(item.labelWeight)} KG · ${kindText(item)}`,'ok');sound('success');continue;
        }
        if(state.mode==='inbound'&&!lot)throw Error('제품 바코드와 별도로 이력번호 바코드를 읽거나 이력번호를 입력해주세요.');
        const selected=state.selection?.family===codeFamily(code)?state.selection.key:null;
        const params=state.mode==='outbound'||(transfer&&!source)
          ?{p_token:state.token,p_mode:'outbound',p_code:code,p_format:'auto'}
          :resolveParams(code,selected);
        let data;
        try{data=await rpc('dbmt_pda_raw_resolve',params);}
        catch(error){
          if(transfer&&!source&&/입고 또는 기존 재고 연결|등록되지 않은/.test(error.message)){
            $('settings-panel').open=true;
            throw Error('미등록 박스입니다. 미등록·훼손 박스 재고 연결에서 이동할 재고를 선택해주세요.');
          }
          throw error;
        }if(epoch!==state.epoch)return;
        if(data.needsRule){
          const rule=await chooseRule(data);if(epoch!==state.epoch)return;
          if(!rule){
            if(boxMode())throw Error('형식 선택을 취소했습니다.');
            status('형식 선택을 취소했습니다.');continue;
          }
          data=await rpc('dbmt_pda_raw_resolve',resolveParams(code,rule));if(epoch!==state.epoch)return;
        }
        const item=data.item;if(state.items.some(row=>row.id===item.id))throw Error('이미 목록에 있는 박스입니다.');
        if(state.items.length>=200)throw Error('200박스까지 처리할 수 있습니다. 먼저 저장해주세요.');
        if(state.mode==='outbound'||(transfer&&item.registered))checkRawLocation(item);
        if(state.mode==='inbound'&&item.registered)throw Error('이미 등록한 원료육 바코드입니다. 중복 입고하지 않습니다.');
        if(item.registered&&item.location!==origin)throw Error(`현재 재고 지점은 ${locationLabel(item.location)}입니다.`);
        if(item.ruleKey==='gs1'){
          const parsed=parseBarcode(item.code).parsedCodeItems,weights=parsed.filter(part=>/^(310|320)[0-5]$/.test(part.ai));
          if(weights.length!==1||Math.abs(Math.round(Number(weights[0].data)*(weights[0].ai.startsWith('320')?.45359237:1)*100)/100-item.calculatedWeight)>.001)throw Error('GS1 중량 판독 결과를 다시 확인해주세요.');
        }
        if(state.mode==='inbound'){
          if(!$('product').value&&item.productId){$('product-search').value='';renderProducts();$('product').value=item.productId;renderProductMeta();await loadSources();}
          const product=selectedProduct();if(!product)throw Error('입고할 원료육 품목을 먼저 선택해주세요.');
          if(item.productId&&String(item.productId)!==String(product.id))throw Error('GTIN에 연결된 품목과 선택한 품목이 다릅니다.');
          item.product=product.name;item.origin=product.origin;item.lot=lot;
          if(!item.lot)throw Error('제품 바코드와 별도로 이력번호 바코드를 읽거나 이력번호를 입력해주세요.');
          if($('receive-kind').value==='bind'&&!$('source').value)throw Error('연결할 기존 입고 재고를 선택해주세요.');
        }
        item.labelWeight=Number(item.weight);
        if(transfer&&source&&item.registered&&sourceId(item)!==String(source.id))throw Error('선택한 재고와 다른 박스입니다. 미등록 재고 연결을 닫고 다시 스캔해주세요.');
        if(transfer&&!item.registered){
          const product=selectedProduct();
          if(!product||!source){$('settings-panel').open=true;throw Error('미등록 박스는 연결할 입고 재고를 먼저 선택해주세요.');}
          if(item.productId&&String(item.productId)!==String(product.id))throw Error('바코드에 연결된 품목과 선택한 품목이 다릅니다.');
          item.product=product.name;item.origin=product.origin;item.lot=source.lot;
          item.productId=product.id;item.stockRowId=source.id;
        }
        if(transfer&&source&&sourceId(item)===String(source.id)){
          const error=transferWeightError(source,item);if(error)throw Error(error);
        }
        if(state.mode!=='outbound'&&!item.registered&&item.ruleKey.startsWith('sm2:v1:')){state.selection={family:codeFamily(item.code),key:item.ruleKey};state.reselect=false;$('rule-meta').textContent=item.rule;}
        if(epoch!==state.epoch)return;state.items.push(item);$('settings-panel').open=false;status(`${item.product} · 이력번호 ${item.lot} · ${kg(item.labelWeight)}KG`,'ok');sound('success');
      }catch(error){
        if(epoch!==state.epoch)return;
        if(boxMode()){
          // Never overwrite the next pair when a slow lookup fails.
          if(!state.queue.length&&!boxLot&&!$('barcode').value)boxLot=lot;
          failed.push('이력번호 '+lot+' · '+error.message);
        }
        status(error.message,'error');sound('error');
      }
    }}finally{
      if(epoch===state.epoch&&failed.length)status('추가되지 않은 박스 '+failed.length+'건\n'+failed.join('\n'),'error');
      state.busy=false;render();focusScan();
    }
  }
  function takeBoxLot(code){
    const lot=code.replace(/^\](C0|C1|d2|Q3|I0)/,'');
    if(!$('partner').value){
      $('settings-panel').open=true;$('partner').focus();
      status('먼저 입고 거래처를 선택해주세요.','error');sound('error');return;
    }
    if(!lot||lot.length>100||lot.trim()!==lot||/[\x00-\x1f\x7f]/.test(lot)){
      status('이력번호를 1~100자로 다시 입력해주세요.','error');sound('error');return;
    }
    if(productBarcode(lot)||/^DR1\d{26}$/.test(lot)||/^\d{24,}$/.test(lot)||
       /^(?:01|02)\d{14}(?:310|320|11|13|15|17|21)/.test(lot)||state.items.some(item=>item.code===lot)){
      status('박스 바코드가 먼저 읽혔습니다. 이력번호부터 스캔해주세요.','error');sound('error');return;
    }
    boxLot=lot;status('');sound('success');
  }
  function enqueue(value){
    if(state.pending||state.saving||document.querySelector('dialog[open]'))return;const code=String(value||'').trim();
    if(!code){status(boxMode()&&!boxLot?'이력번호를 읽어주세요.':'원료육 박스 바코드를 읽어주세요.','error');sound('error');return;}
    if(!navigator.onLine){status('인터넷 연결 후 다시 읽어주세요.','error');sound('error');return;}
    $('barcode').value='';
    if(boxMode()&&!boxLot){
      if(state.items.length+state.queue.length>=200){status('200박스까지 처리할 수 있습니다. 먼저 저장해주세요.','error');sound('error');}
      else takeBoxLot(code);
      renderScanControls();focusScan();return;
    }
    const lot=inputLot();
    if(boxMode()&&lot===code.replace(/^\](C0|C1|d2|Q3|I0)/,'')){
      status('이력번호가 다시 읽혔습니다. 박스 바코드를 스캔해주세요.','error');sound('error');focusScan();return;
    }
    state.queue.push({code,lot});
    if(boxMode()){boxLot='';renderScanControls();}
    scanLoop();focusScan();
  }
  $('scan-form').addEventListener('submit',event=>{event.preventDefault();enqueue($('barcode').value);});
  $('barcode').addEventListener('paste',event=>{const code=event.clipboardData?.getData('text');if(code){event.preventDefault();enqueue(code);}});
  $('barcode').addEventListener('keydown',event=>{
    if(event.ctrlKey&&event.key===']'){event.preventDefault();$('barcode').setRangeText('|',$('barcode').selectionStart,$('barcode').selectionEnd,'end');}
    if(boxMode()&&!event.isComposing&&((event.key==='Tab'&&!event.shiftKey&&$('barcode').value)||event.key==='Enter')){
      event.preventDefault();if($('barcode').value)enqueue($('barcode').value);
    }
  });
  $('items').addEventListener('click',event=>{const button=event.target.closest('[data-remove]');if(button&&!button.disabled){state.items.splice(Number(button.dataset.remove),1);render();focusScan();}});
  $('clear-items').addEventListener('click',()=>{if(confirm('저장하지 않은 스캔 목록을 비울까요?')){state.items=[];if(boxMode())resetBoxPair();render();focusScan();}});
  $('save').addEventListener('click',()=>{
    if(state.pending){savePending();return;}if(!state.canSave||state.saving||state.busy||state.queue.length||!state.items.length||!navigator.onLine)return;
    if(state.refreshError){status(state.refreshError,'error');return;}
    const transfer=state.mode==='transfer',bind=state.mode==='inbound'&&$('receive-kind').value==='bind';
    if(!transfer&&!bind&&!$('partner').value){$('settings-panel').open=true;status('거래처를 선택해주세요.','error');$('partner').focus();return;}
    if(!$('work-date').value){status('작업일을 선택해주세요.','error');return;}
    if(transfer&&state.items.some(i=>!isProduct(i)&&(!i.productId||!i.stockRowId||!i.lot))){status('재고 연결을 확인해주세요.','error');return;}
    if(state.mode==='inbound'&&(!selectedProduct()||(bind&&!$('source').value))){status('입고 품목과 연결 재고를 선택해주세요.','error');return;}
    if(boxMode()&&(unfinishedPair()||state.items.some(item=>!item.lot))){
      status('입력 중인 이력번호와 박스 바코드를 확인해주세요.','error');focusScan();return;
    }
    if(state.mode==='inbound'&&!boxMode()&&!inputLot()){status('제품 바코드와 별도로 이력번호 바코드를 읽거나 이력번호를 입력해주세요.','error');return;}
    if(state.mode==='inbound'){
      const price=Number($('unit-price').value);if(!Number.isFinite(price)||price<0||price>1000000000){status('입고 단가를 확인해주세요.','error');return;}
      startSave();return;
    }
    $('confirm-title').textContent=transfer?'재고이동 확정':'출고 확정';
    $('confirm-items').innerHTML=state.items.map(item=>`<li><div>${kindText(item)} · ${esc(item.product)} · 이력번호 ${esc(item.lot)}</div><div class="scan-code">${esc(item.code.replaceAll(String.fromCharCode(29),'|'))}</div><div class="raw-confirm-line"><strong>${kg(item.labelWeight)} KG</strong><span>${isProduct(item)?'제품':esc(item.rule)}</span></div></li>`).join('');
    const route=transfer?direction.label:`${locationLabel($('location').value)}\n${$('partner').selectedOptions[0]?.textContent||''}`;
    $('confirm-summary').textContent=`${$('work-date').value} · ${route}\n${$('total').textContent}`;
    $('confirm-checked').closest('label').hidden=allProducts();
    $('confirm-checked').checked=allProducts();$('confirm-save').disabled=!allProducts();$('confirm-dialog').showModal();
  });
  $('confirm-checked').addEventListener('change',()=>{$('confirm-save').disabled=!$('confirm-checked').checked;});
  $('confirm-cancel').addEventListener('click',()=>{$('confirm-dialog').close();focusScan();});
  $('confirm-dialog').addEventListener('close',focusScan);
  $('confirm-save').addEventListener('click',()=>{
    if(state.saving||state.pending||!$('confirm-checked').checked)return;
    $('confirm-dialog').close();
    startSave();
  });
  function startSave(){
    if(state.saving||state.pending||state.busy||state.queue.length||!state.canSave||!state.items.length||!navigator.onLine||unfinishedPair())return;
    if(state.items.some(item=>!Number.isFinite(Number(item.labelWeight))||Number(item.labelWeight)<=0||Number(item.labelWeight)>1000)){
      status('스캔 중량을 다시 조회해주세요.','error');return;
    }
    const transfer=state.mode==='transfer',inbound=state.mode==='inbound';
    const raw=state.items.filter(item=>!isProduct(item));
    const productsOnly=allProducts();
    const multi=!productsOnly&&(state.items.length!==raw.length||(transfer&&new Set(raw.map(sourceId)).size>1));
    const source=transfer&&!multi&&!productsOnly?raw[0]:null;
    const items=state.items.map(item=>{
      const line={barcode:item.code,revision:item.revision};
      if(isProduct(item))return multi?{...line,kind:'product'}:line;
      return {...line,rule:item.ruleKey,labelWeight:item.labelWeight,checked:true,
        ...(boxMode()?{lot:item.lot}:{}),
        ...(item.ruleKey==='manual:v1'&&(inbound||(transfer&&!item.registered))?{manualWeight:item.manualWeight,manualUnit:item.manualUnit}:{}),
        ...(multi?{kind:'raw'}:{}),
        ...(multi&&transfer?{sourceId:item.stockRowId,productId:String(item.productId),lot:item.lot}:{})};
    });
    const common={p_request_id:uuid(),p_mode:state.mode,p_date:$('work-date').value,p_items:items,p_note:$('note').value};
    // Mixed requests are always replayed with the same parent UUID. Legacy
    // raw-only requests retain their endpoint and receipt-level identifiers.
    state.pending=productsOnly?{...common,...(transfer?{p_from_location:direction.from,p_to_location:direction.to}:
      {p_location:$('location').value,p_trader_id:$('partner').value})}:multi?{...common,p_location:transfer?direction.from:$('location').value,
      p_to_location:transfer?direction.to:null,p_trader_id:transfer?null:$('partner').value}:
      {...common,p_product_id:transfer?String(source.productId):inbound?$('product').value:null,
      p_lot:transfer?source.lot:inbound&&!boxMode()?inputLot():'',
      p_source_id:transfer?source.stockRowId:inbound&&$('receive-kind').value==='bind'?$('source').value:null,
      ...(transfer?{p_from_location:direction.from,p_to_location:direction.to}:{p_location:$('location').value,p_trader_id:$('partner').value||null,p_price:inbound?Number($('unit-price').value)||0:0})};
    try{storage.set(PENDING+state.user.id,JSON.stringify({userId:state.user.id,body:state.pending,items:state.items,...(source&&selectedSource()?.id===source.stockRowId?{source:selectedSource()}:{})}));savePending();}
    catch(error){state.pending=null;status('임시 저장을 사용할 수 없어 저장하지 않았습니다. 브라우저 저장 권한을 확인해주세요.','error');render();}
  }
  async function savePending(){
    if(state.saving||!state.pending||!state.canSave||!navigator.onLine)return;state.saving=true;render();
    try{
      const params={...state.pending,p_token:state.token},transfer=params.p_mode==='transfer';
      const from=transfer?(params.p_from_location??params.p_location??warehouse):null,to=transfer?(params.p_to_location??factory):null;
      const mixed=params.p_items.some(i=>i.kind);
      if(transfer&&!mixed)delete params.p_mode;
      const endpoint=mixed?'dbmt_pda_mixed_commit':allProducts()?(transfer?'dbmt_pda_transfer':'dbmt_pda_commit'):
        (transfer?'dbmt_pda_raw_transfer':'dbmt_pda_raw_commit');
      const result=await rpc(endpoint,params);
      if(result.requestId!==state.pending.p_request_id||result.count!==state.items.length||
        (mixed&&Math.round(result.weight*100)!==state.items.reduce((n,item)=>n+cents(item),0)))throw Error('저장 응답을 확인할 수 없습니다.');
      if(boxMode()&&!result.cancelledTransactionIds?.length){
        const saved=result.items;
        if(!Array.isArray(saved)||saved.length!==state.items.length||
          Math.round(result.weight*100)!==state.items.reduce((sum,item)=>sum+cents(item),0)||
          state.items.some((item,i)=>{
            const row=saved[i];
            return !row||row.lot!==item.lot||Math.round(row.weight*100)!==cents(item)||
              (item.ruleKey==='manual:v1'?row.barcode!==item.code:row.id!==item.id);
          }))throw Error('저장된 박스별 이력번호와 중량을 확인할 수 없습니다.');
      }
      if(transfer&&((result.fromLocation&&result.fromLocation!==from)||(result.toLocation&&result.toLocation!==to)))throw Error('저장 응답의 이동 방향을 확인할 수 없습니다.');
      storage.remove(PENDING+state.user.id);state.pending=null;state.items=[];$('settings-panel').open=true;
      if(result.cancelledTransactionIds?.length){status(state.mode==='outbound'?'ERP에서 일부 또는 전체 출고가 취소된 요청입니다. 처리이력을 확인해주세요.':'ERP에서 일부 또는 전체 입고가 삭제된 요청입니다. 처리이력을 확인한 후 다시 스캔해주세요.','error');sound('error');}
      else{
        if(state.mode==='inbound'||transfer)state.lastManual=printableManual({result});
        const negative=(result.negativeStock||[]).map(row=>`${row.product} · LOT ${row.lot||'-'} · ${kg(row.weight)}KG`).join('\n');
        status(`${transfer?`${transferRoute(from,to)} · `:state.mode==='outbound'?'저장 완료 · ':''}${result.count}박스 · ${kg(result.weight)}KG ${transfer?'재고이동':'처리'} 완료${negative?'\n마이너스 재고\n'+negative:''}`,negative?'warning':'ok');sound('success');
      }
      await loadSources();
    }catch(error){
      if(error.definite&&!error.session){storage.remove(PENDING+state.user.id);state.pending=null;}
      status(`${error.message}${state.pending?'\n같은 요청 재시도로 결과를 확인해주세요.':''}`,'error');sound('error');
    }finally{state.saving=false;render();focusScan();}
  }
  $('history-open').addEventListener('click',async()=>{
    const epoch=state.epoch;
    $('history-dialog').showModal();$('history-list').textContent='조회 중';
    try{
      const data=await rpc(state.mode==='inbound'?'dbmt_pda_raw_history':'dbmt_pda_mixed_history',{p_token:state.token});if(epoch!==state.epoch)return;
      state.history=data.rows||[];
      $('history-list').innerHTML=state.history.map((row,index)=>{
        const transfer=row.request.mode==='transfer',route=transfer?transferRoute(row.request.location||warehouse,row.request.toLocation||factory):locationLabel(row.request.location);
        const operation=transfer?'재고이동':row.request.mode==='outbound'?'출고':row.request.sourceId?'기존 재고 연결':'입고';
        const cancelled=row.result.cancelledTransactionIds||[];
        return `<details class="history-row"><summary>${esc(row.request.date)} · ${row.kind==='mixed'?'통합 ':row.kind==='product'?'제품 ':'원료육 '}${operation} · ${row.result.count}박스 · ${kg(row.result.weight)}KG${cancelled.length?(row.request.mode==='outbound'?' · 출고 취소 '+cancelled.length+'개':' · 입고 삭제 내역 있음'):''}</summary><small>${esc(row.id)} · ${esc(route)}</small><ul>${(row.result.items||[]).map(item=>`<li>${item.kind==='product'?'제품 · ':item.kind==='raw'?'원료육 · ':''}${esc(item.product)} · LOT ${esc(item.lot)} · ${kg(item.weight)}KG${item.entryKind==='manual'?` · ${transfer?'중량 직접입력':'수기입고'} ${esc(item.manualWeight)} ${item.manualUnit==='LB'?'lb':'KG'}`:''}${item.code?' · '+esc(item.code):''}${cancelled.includes(item.transactionId)?row.request.mode==='outbound'?' · 출고 취소':' · 삭제됨':''}</li>`).join('')}</ul>${printableManual(row).length?`<button type="button" data-manual-history="${index}">${transfer?'재고이동 내부 바코드':'수기입고 바코드'}</button>`:''}</details>`;
      }).join('')||'처리이력이 없습니다.';
    }catch(error){if(epoch===state.epoch)$('history-list').textContent=error.message;}
  });
  $('history-close').addEventListener('click',()=>$('history-dialog').close());
  $('history-list').addEventListener('click',event=>{const button=event.target.closest('[data-manual-history]');if(button)showManualLabels(printableManual(state.history[Number(button.dataset.manualHistory)]));});
  window.addEventListener('online',render);window.addEventListener('offline',()=>{status('인터넷 연결이 끊겼습니다. 저장 응답 확인이 필요한 요청은 연결 후 같은 요청으로 재시도해주세요.','error');render();});
  const token=storage.get(SESSION);
  if(token){state.token=token;rpc('dbmt_erp_session',{p_token:token}).then(session=>{if(!session.user)throw Error('다시 로그인해주세요.');return openWorkspace(session);}).catch(error=>{status(error.message,'error');});}
})();
