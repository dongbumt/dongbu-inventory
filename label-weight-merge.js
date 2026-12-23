(function(global){
  'use strict';
  // Use the same authentication, printer and inventory update as weight splits.
  function init({auth,authKey,readable,writable,request,applyPosting,printLogs,kg,esc,cents}){
    const launch=document.getElementById('label-merge-open');
    if(!launch)return;
    const el=id=>document.getElementById('lwm-'+id);
    const dialog=document.createElement('dialog');
    dialog.id='lwm-dialog';
    dialog.setAttribute('aria-labelledby','lwm-title');
    dialog.innerHTML=`
      <div class="lws-head"><h2 id="lwm-title">라벨 중량합치기</h2><div>
        <button type="button" id="lwm-history-button">합치기 이력</button>
        <button type="button" id="lwm-close" aria-label="중량합치기 닫기">×</button>
      </div></div>
      <form class="lws-search" id="lwm-search">
        <label>재고 지점<select id="lwm-location"></select></label>
        <label>바코드 전체 스캔 / 끝자리 조회<input id="lwm-query" type="search" autocomplete="off" maxlength="100" placeholder="스캔 또는 끝 6자리 이상"></label>
        <label>제품명<input id="lwm-product" type="search" autocomplete="off" maxlength="100" placeholder="선택 입력"></label>
        <button type="submit" id="lwm-search-button">조회</button>
      </form>
      <div id="lwm-message" class="lws-message" role="status"></div>
      <section id="lwm-results" hidden>
        <div class="lws-table-wrap"><table class="lws-table">
          <thead><tr><th>선택</th><th>제품 · 이력번호 · 바코드</th><th>중량</th><th>생산일</th></tr></thead>
          <tbody id="lwm-rows"></tbody>
        </table></div>
        <div class="lws-pager"><span id="lwm-count"></span><div><button type="button" id="lwm-prev">이전</button><button type="button" id="lwm-next">다음</button></div></div>
      </section>
      <section id="lwm-basket">
        <div id="lwm-info" class="lws-selected"></div>
        <ol id="lwm-items"></ol>
        <div class="lws-actions"><strong id="lwm-total" class="lws-totals"></strong>
          <div><button id="lwm-clear" type="button">전체 해제</button><button id="lwm-save" class="primary" type="button">합치기 저장</button></div>
        </div>
      </section>
      <section id="lwm-saved" hidden></section>
      <section id="lwm-history" hidden></section>`;
    document.body.append(dialog);

    const barcode=r=>r.printCode||DBMTLabelLayout.encodePrintCode(r.code);
    const dateFormat=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'});
    const full=/^(?:98\d{20}|DB\d{10}-[0-9A-Z]{1,6})$/;
    let session,epoch=0,items=[],pending=null,storageKey,rows=[],offset=0,count=0,queue=[],searching=false,busy=false,ready=false;
    const valid=token=>token===epoch&&dialog.open&&session===authKey()&&readable();
    const total=()=>items.reduce((sum,r)=>sum+cents(r.weight),0);
    function notice(text='',error=false){
      el('message').textContent=text;
      el('message').classList.toggle('error',error);
    }
    function sync(){
      const locked=!ready||busy||searching||!!pending;
      el('location').disabled=locked||!!items.length;
      el('query').disabled=!ready||busy||!!pending;
      el('product').disabled=locked;
      el('search-button').disabled=locked;
      el('history-button').disabled=locked||!!items.length;
      el('clear').disabled=locked||!items.length;
      el('close').disabled=ready&&busy;
      el('prev').disabled=locked||!offset;
      el('next').disabled=locked||offset+50>=count;
      el('save').disabled=!ready||busy||searching||items.length<2||!writable();
      el('save').textContent=pending?'같은 요청 재시도':'합치기 저장';
      for(const b of dialog.querySelectorAll('[data-add],[data-drop]'))b.disabled=locked;
      for(const b of dialog.querySelectorAll('[data-print-merge]'))b.disabled=locked||!writable();
    }
    function render(){
      const first=items[0];
      el('info').innerHTML=first?`<strong>${esc(first.product)}</strong>
        <p>${esc(DBMTStockLocations.label(first.location))} · 이력번호 ${esc(first.lot)} · 생산일 ${esc(first.mfgdate)} · 소비기한 ${esc(first.expdate)}</p>
        <p>${[first.origin,first.storage,first.grade,first.useSpec||'용도및스펙 표시 안 함'].filter(Boolean).map(esc).join(' · ')}</p>`:
        '같은 생산 재고에 속하고 라벨 표시사항이 일치하는 외포장 2~50개를 선택하세요. 전체 바코드는 스캔 후 자동 추가됩니다.';
      el('items').innerHTML=items.map((r,i)=>`<li><code>${esc(barcode(r))}</code><b>${kg(r.weight)} KG</b>
        <button type="button" data-drop="${i}" aria-label="${i+1}번 라벨 제외">제외</button></li>`).join('');
      el('total').textContent=items.length?`합계 ${kg(total()/100)} KG · ${items.length}박스`+(items.length>1?' → 1박스':''):'선택 0박스';
      sync();
    }
    function add(row){
      const first=items[0];
      if(!row?.code||!row.labelId||!row.mergeKey||!cents(row.weight)||row.location!==el('location').value||
        row.state!=='in_stock'||row.productionPending||!Number.isInteger(row.revision))throw Error('현재 지점의 생산완료 재고만 추가할 수 있습니다.');
      if(items.some(item=>item.code===row.code||item.labelId===row.labelId))throw Error('이미 추가한 바코드입니다.');
      if(first&&row.mergeKey!==first.mergeKey)throw Error('첫 라벨과 재고 또는 표시사항이 다릅니다. 품목·이력번호·생산일·소비기한·스펙을 확인해주세요.');
      if(items.length>=50)throw Error('한 번에 50박스까지 선택할 수 있습니다.');
      items.push(row);
      el('results').hidden=true;
      el('basket').hidden=false;
      render();
      el('items').scrollTop=el('items').scrollHeight;
      el('query').focus();
    }
    function showRows(data,start){
      rows=data.rows;offset=start;count=data.count;
      el('results').hidden=false;
      el('rows').innerHTML=rows.map((row,i)=>`<tr><td><button type="button" data-add="${i}">추가</button></td>
        <td><strong>${esc(row.product)}</strong><small>이력번호 ${esc(row.lot)} ${esc(row.useSpec||'')}</small><code>${esc(barcode(row))}</code></td>
        <td>${kg(row.weight)} KG</td><td>${esc(row.mfgdate)}<small>소비기한 ${esc(row.expdate)}</small></td></tr>`).join('');
      el('count').textContent=`${count}건 · ${offset+1}~${offset+rows.length}`;
    }
    // Keep scanner input enabled while queued full barcodes are looked up in order.
    async function search(start=0){
      if(!ready||!valid(epoch)||busy||pending)return;
      const input=el('query'),code=input.value.trim().replace(/^\]C[01]/,'');
      if(!code){notice('전체 바코드 또는 끝 6자리 이상을 입력해주세요.',true);input.focus();return;}
      const scan=full.test(code);
      if(searching&&!scan){notice('조회 완료 후 끝자리 검색을 해주세요.',true);return;}
      if(scan)input.value='';
      queue.push({code,scan,start});
      if(searching)return;
      const token=epoch,errors=[];
      searching=true;
      el('history').hidden=el('saved').hidden=el('results').hidden=true;
      el('basket').hidden=false;
      sync();
      while(queue.length){
        const job=queue.shift();
        notice(`재고 라벨 조회 중 · 대기 ${queue.length}건`);
        try{
          const data=await request('dbmt_label_merge_search',{...auth(),p_query:job.code,p_location:el('location').value,p_product:el('product').value.trim(),p_offset:job.start});
          if(!valid(token))return;
          if(!data?.ok||!data.rows?.length)throw Error(data?.message||'해당 지점에서 합칠 수 있는 라벨이 없습니다.');
          if(job.scan){
            if(data.rows.length!==1||![data.rows[0].code,barcode(data.rows[0])].includes(job.code))throw Error('조회된 바코드가 일치하지 않습니다.');
            add(data.rows[0]);
          }else if(input.value.trim()===job.code)showRows(data,job.start);
        }catch(error){
          if(!valid(token))return;
          errors.push(`…${job.code.slice(-6)} · ${error.message}`);
        }
      }
      searching=false;
      notice(errors.join('\n')||(scan?'추가했습니다. 다음 바코드를 스캔하세요.':''),!!errors.length);
      sync();
    }
    function finish(){
      pending=null;
      try{sessionStorage.removeItem(storageKey);}catch(_){}
      items=[];render();
    }
    async function save(){
      if(!valid(epoch)||busy||searching||!writable()||items.length<2)return;
      if(!pending){
        const first=items[0],location=el('location').value;
        if(!confirm(`${first.product} · 이력번호 ${first.lot} · ${DBMTStockLocations.label(location)}\n${items.length}박스 → 1박스 · ${kg(total()/100)} KG\n기존 바코드 ${items.length}개는 사용할 수 없게 됩니다. 한 박스로 합칠까요?`))return;
        const body={p_request_id:crypto.randomUUID(),p_location:location,p_items:items.map(({code,revision,weight,mergeKey})=>({code,revision,weight,mergeKey}))};
        try{sessionStorage.setItem(storageKey,JSON.stringify({body,items}));pending=body;}
        catch(_){notice('임시 저장을 사용할 수 없어 합치지 않았습니다.',true);return;}
      }
      const token=epoch;
      busy=true;sync();notice('재고를 다시 확인하고 합치는 중입니다.');
      try{
        const res=await request('dbmt_label_weight_merge',{...auth(),...pending});
        if(!valid(token))return;
        const label=res?.labels?.[0];
        if(!res?.ok||res.requestId!==pending.p_request_id||res.labels?.length!==1||!label?.code||
          cents(label.labelWeight)!==total()||items.some(r=>r.code===label.code)||!res.transaction?.id)
          throw Error('저장 결과를 확인할 수 없습니다.');
        const product=items[0].product,n=items.length;
        finish();
        el('basket').hidden=el('results').hidden=true;
        el('saved').hidden=false;
        el('saved').innerHTML=`<h3>${esc(product)} · ${n}박스 → 1박스 · ${kg(label.labelWeight)} KG</h3>
          <p>신규 바코드 <code>${esc(barcode(label))}</code></p>
          <button class="primary" type="button" data-print-merge="${esc(res.requestId)}">합친 라벨 인쇄</button>`;
        notice('합치기 저장 완료 · 기존 바코드를 제거하고 신규 라벨을 부착해주세요.');
        try{applyPosting(res.transaction);}catch(_){notice('저장 완료 · ERP 재고를 새로고침해주세요.');}
      }catch(error){
        if(!valid(token))return;
        if(['P0001','22023'].includes(error.code)){
          finish();el('results').hidden=true;notice(`${error.message}\n재고 라벨을 다시 조회해주세요.`,true);
        }else notice(`${error.message} 같은 요청으로 재시도해주세요.`,true);
      }finally{if(valid(token)){busy=false;sync();}}
    }
    async function history(id=null){
      if(!valid(epoch)||busy||pending||searching||items.length||(id&&!writable()))return;
      const token=epoch;
      busy=true;sync();notice(id?'신규 라벨 재고 확인 중':'합치기 이력 조회 중');
      try{
        const data=await request('dbmt_label_merge_history',{...auth(),p_request_id:id});
        if(!valid(token))return;
        if(!data?.ok||!Array.isArray(data.rows))throw Error('합치기 이력을 조회할 수 없습니다.');
        if(id){
          const log=data.rows.find(r=>r.id===id)?.labels;
          if(log?.length!==1||!log[0]?.code)throw Error('현재 재고로 남아 있는 합치기 라벨이 없습니다.');
          if(!writable())return;
          await printLogs(log);
          if(valid(token))notice('1장 인쇄 요청 · 실제 출력 여부를 확인해주세요.');
          return;
        }
        el('history').hidden=false;
        el('results').hidden=el('saved').hidden=el('basket').hidden=true;
        el('history').innerHTML=data.rows.map(({id,created_at,result,labels})=>`<details class="lws-history-row">
          <summary>${esc(dateFormat.format(new Date(created_at)))} · ${esc(result.product)} · ${result.inputs.length}박스 → 1박스 · ${kg(result.weight)} KG</summary>
          <p>${esc(DBMTStockLocations.label(result.location))} · 이력번호 ${esc(result.lot)}</p>
          <ul>${result.inputs.map(r=>`<li>기존 <code>${esc(barcode(r))}</code> · ${kg(r.weight)} KG</li>`).join('')}</ul>
          <p>신규 <code>${esc(barcode({code:result.mergedCode}))}</code></p>
          ${labels.length?`<button type="button" data-print-merge="${esc(id)}">재고 라벨 인쇄</button>`:'현재 재인쇄할 수 없는 라벨입니다.'}</details>`).join('')||'합치기 이력이 없습니다.';
        notice();
      }catch(error){if(valid(token))notice(error.message,true);}
      finally{if(valid(token)){busy=false;sync();}}
    }
    function reset(){
      epoch++;pending=null;items=[];queue=[];rows=[];ready=busy=searching=false;
      el('location').replaceChildren();
      for(const id of ['rows','items','saved','history','info','total','message'])el(id).replaceChildren();
      for(const id of ['saved','history','results'])el(id).hidden=true;
      el('query').value=el('product').value='';
    }
    function applyPermissions(){
      launch.disabled=!readable();
      if(!dialog.open)return;
      if(!valid(epoch)){dialog.close();reset();return;}
      sync();
    }
    async function open(){
      if(!readable()||dialog.open)return;
      reset();
      const token=epoch;
      session=authKey();
      storageKey='dbmt_label_merge_pending_'+(auth().p_pin?'pin':DBMTAuth.auditIdentity().userId);
      el('basket').hidden=false;
      busy=true;render();dialog.showModal();notice('재고 지점 조회 중');
      try{
        const data=await request('dbmt_label_merge_search',{...auth(),p_location:'가공장',p_product:'',p_query:'',p_offset:0});
        if(!valid(token))return;
        if(!data?.ok||!data.locations?.length)throw Error('재고 지점을 조회할 수 없습니다.');
        const locations=[...new Set(data.locations.map(DBMTStockLocations.key).filter(Boolean))];
        el('location').replaceChildren(...locations.map(value=>new Option(DBMTStockLocations.label(value),value)));
        el('location').value=locations.includes('가공장')?'가공장':locations[0];
        const saved=JSON.parse(sessionStorage.getItem(storageKey)||'null');
        if(saved){
          pending=saved.body;items=saved.items;el('location').value=pending.p_location;
          notice('이전 합치기의 저장 결과를 같은 요청으로 확인해주세요.',true);
        }else notice();
        ready=true;
      }catch(error){if(valid(token))notice(error.message+' 창을 닫고 다시 열어주세요.',true);}
      finally{if(valid(token)){busy=false;render();el('query').focus();}}
    }
    el('search').onsubmit=e=>{e.preventDefault();search();};
    el('query').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();search();}};
    el('prev').onclick=()=>search(offset-50);
    el('next').onclick=()=>search(offset+50);
    el('search').oninput=()=>{
      el('results').hidden=el('saved').hidden=el('history').hidden=true;
      el('basket').hidden=false;
      if(!searching)notice();
    };
    el('rows').onclick=e=>{
      const b=e.target.closest('[data-add]');if(!b||b.disabled)return;
      try{add(rows[Number(b.dataset.add)]);el('query').value='';notice();}
      catch(error){notice(error.message,true);}
    };
    el('items').onclick=e=>{
      const b=e.target.closest('[data-drop]');if(!b||b.disabled)return;
      items.splice(Number(b.dataset.drop),1);render();el('query').focus();notice();
    };
    el('clear').onclick=()=>{items=[];render();el('query').focus();notice();};
    el('save').onclick=save;
    el('history-button').onclick=()=>history();
    dialog.addEventListener('click',e=>{
      const b=e.target.closest('[data-print-merge]');if(b&&!b.disabled)history(b.dataset.printMerge);
    });
    el('close').onclick=()=>dialog.close();
    dialog.oncancel=e=>{if(ready&&busy)e.preventDefault();};
    dialog.onclose=()=>{if(!dialog.open)reset();};
    launch.innerHTML='<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M4 20V16L12 8L20 16V20M12 8V3M8 7L12 3L16 7"/></svg>중량합치기';
    launch.onclick=open;
    return {applyPermissions};
  }
  global.DBMTLabelWeightMerge={init};
})(window);
