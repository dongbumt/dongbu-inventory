(function(root){
  'use strict';
  const units={KG:'kg',BOX:'박스',PAC:'팩'};
  const fmt=new Intl.NumberFormat('ko-KR',{maximumFractionDigits:2});
  const stamp=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const kg=v=>v==null?'중량 미확인':fmt.format(v)+'kg';
  const lotBoxes=v=>Number.isSafeInteger(v)&&v>=0?fmt.format(v)+'박스':'박스 수량 미확인';
  const when=v=>v&&Number.isFinite(Date.parse(v))?stamp.format(new Date(v)):'—';
  const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
  const make=(tag,cl,value)=>{
    const el=document.createElement(tag);if(cl)el.className=cl;
    if(value!=null)el.textContent=value;
    return el;
  };
  function row(list,title,amount,details=[],tag=''){
    const el=make('div','row'),top=make('div','row-top'),meta=make('div','meta');
    const name=make('div','row-title');
    if(tag)name.append(make('span','',title),make('span','wm-included',tag));
    else name.textContent=title;
    top.append(name,make('div','row-value',amount));
    for(const detail of details.filter(Boolean))meta.append(make('span','',detail));
    el.append(top);if(meta.childNodes.length)el.append(meta);
    list.append(el);
    return el;
  }
  function historyHeading(history,title,count,note){
    const head=make('div','wm-history-head');
    head.append(make('h2','',title),make('span','',count+'건'));
    history.append(head,make('p','wm-history-note',note));
  }
  function create({rpc,getToken,active}){
    const panels=['stock','dispatch'].map(x=>document.getElementById('view-welstory-'+x));
    const get=(panel,key)=>panel.querySelector('[data-wm="'+key+'"]');
    const token=()=>getToken()||'';
    let panel=null,job=null,snapshot=null,stock=null,downloading=false;
    function reset(){
      job?.controller.abort();job=null;panel=null;snapshot=null;stock=null;downloading=false;
      for(const p of panels){
        for(const k of ['list','history','message'])get(p,k)?.replaceChildren();
        if(get(p,'excel'))get(p,'excel').disabled=true;
      }
    }
    function drawStock(){
      if(!panel||!stock)return;
      const list=get(panel,'list'),query=root.DBMTWelstoryModel.key(get(panel,'search').value);
      list.replaceChildren();
      const items=stock.rows.filter(x=>root.DBMTWelstoryModel.key([x.spec.trader,x.spec.material,x.spec.cutting_spec,...x.productNames].join(' ')).includes(query));
      const shown=items.slice(0,200);
      // The report aggregate is in hundredths of a kg; individual lot rows are already in kg.
      for(const {spec,stock:amount,productNames,stockRows,sharedStock,wholeItemStock} of shown){
        const card=row(list,spec.trader+' · '+(spec.material||productNames.join(', ')||'—'),
          !stockRows.length&&!spec.sales_product_id?'미연결':kg(amount/100),[
          spec.cutting_spec,productNames.join(', '),sharedStock?'공유 재고 포함':wholeItemStock?'품목 전체 재고':'']);
        if(stockRows.length){
          const breakdown=make('details',''),head=make('summary','','이력번호별 재고');
          breakdown.append(head);
          for(const r of stockRows)row(breakdown,r.product||'품목',kg(r.stock)+' · '+lotBoxes(r.stockBoxes),[r.stockLocation,r.origin,r.lot?'LOT '+r.lot:'이력번호 없음']);
          card.append(breakdown);
        }
      }
      if(!items.length)list.append(make('div','empty','조건에 맞는 재고가 없습니다.'));
      if(items.length>shown.length)list.append(make('div','more','검색 조건을 좁히면 나머지 '+(items.length-shown.length)+'항목을 볼 수 있습니다.'));
      get(panel,'message').textContent=items.length+'항목 · 공유 재고는 거래처별로 중복 표시될 수 있습니다.';
    }
    function drawDispatch(data){
      const list=get(panel,'list'),history=get(panel,'history'),message=get(panel,'message');
      list.replaceChildren();history.replaceChildren();
      if(!data){message.textContent='이 날짜에 확인된 출고요청서가 아직 없습니다.';return;}
      message.textContent='최종 확인 '+when(data.checkedAt)+' · 총중량 '+kg(data.totalKg)+' · 직송 제외';
      get(panel,'excel').disabled=!data.hasExcel;
      const rounds=data.morning?.rounds||[],events=data.morning?.events||[];
      // Additions are already included in the current totals. Morning history replaces this comparison.
      const additions=rounds.length?[]:(data.additions||[]);
      const itemKey=item=>JSON.stringify([item.name,item.unit]);
      const added=new Set(additions.map(itemKey));
      for(const item of data.summary||[]){
        row(list,item.name,fmt.format(item.qty)+' '+(units[item.unit]||item.unit),
          [item.pack,item.unit!=='KG'?kg(item.kg):'',item.allocations],added.has(itemKey(item))?'추가 포함':'');
      }
      if(!data.summary?.length)list.append(make('div','empty','출고 예정 발주가 없습니다.'));
      if(additions.length){
        historyHeading(history,'추가 발주 내역',additions.length,'추가 수량은 위 출고 목록에 이미 포함됐습니다.');
        for(const e of additions){
          row(history,e.name,'추가 '+fmt.format(e.qty)+' '+(units[e.unit]||e.unit),[e.center,e.store]);
        }
      }
      const groups=rounds.slice(1).reverse()
        .map(round=>({round,changes:events.filter(e=>e.slot===round.slot)})).filter(group=>group.changes.length);
      if(groups.length){
        historyHeading(history,'회차별 변경 이력',groups.reduce((n,g)=>n+g.changes.length,0),'최종 출고 수량은 위 출고 목록에서 확인하세요.');
      }
      for(const {round,changes} of groups){
        const box=make('details','row'),minutes=420+round.slot*30;
        const label=String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');
        box.append(make('summary','row-title',label+' 회차 · '+when(round.checkedAt)+' 확인 · 변경 '+changes.length+'건'));
        for(const e of changes){
          row(box,e.name,({added:'추가',changed:'변경',removed:'제외'})[e.kind]||'변경',
            [e.center,e.store,fmt.format(e.before??0)+' → '+fmt.format(e.after??0)+' '+(units[e.unit]||e.unit)]);
        }
        history.append(box);
      }
    }
    async function show(view){
      reset();
      if(!active())return;
      panel=panels[view==='welstory-stock'?0:1];
      const p=panel,t=token(),message=get(p,'message');
      if(!t){message.textContent='모바일 관리자 로그인이 필요합니다.';return;}
      const date=get(p,'date');
      if(date&&!date.value)date.value=today();
      const selected=date?.value;
      const task=job={controller:new AbortController()};
      const current=()=>active()&&panel===p&&job===task&&token()===t&&(!date||date.value===selected);
      const timer=setTimeout(()=>task.controller.abort(),30000);
      message.textContent='불러오는 중…';
      try{
        const reply=await rpc(date?'dbmt_mobile_admin_welstory_dispatch':'dbmt_mobile_admin_welstory_stock',
          date?{p_token:t,p_ship_date:selected}:{p_token:t},{signal:task.controller.signal});
        if(!current())return;
        if(reply?.ok!==true){
          message.textContent=reply?.code==='permission_denied'?'이 모바일 관리자 계정에는 삼성웰스토리 조회 권한이 없습니다.':'모바일 관리자 로그인 상태를 확인해 주세요.';
          return;
        }
        if(date){snapshot=reply.snapshot;drawDispatch(snapshot);}
        else{stock=root.DBMTWelstoryModel.report(root.DBMTWelstoryModel.prepare(reply));drawStock();}
      }catch(e){
        if(current())message.textContent='자료를 불러오지 못했습니다. 다시 조회해 주세요.';
      }finally{clearTimeout(timer);}
    }
    async function download(){
      if(!active()||!snapshot?.hasExcel||downloading)return;
      const p=panel,s=snapshot,t=token(),d=get(p,'date').value;
      const button=get(p,'excel');downloading=true;button.disabled=true;
      const current=()=>active()&&panel===p&&snapshot===s&&token()===t&&get(p,'date').value===d;
      try{
        const r=await rpc('dbmt_mobile_admin_welstory_dispatch',{p_token:t,p_ship_date:d,p_excel:true});
        if(!current())return;
        if(!r?.ok||!r.excel||r.snapshot?.observedAt!==s.observedAt){
          await show('welstory-dispatch');return;
        }
        const bytes=Uint8Array.from(atob(r.excel),x=>x.charCodeAt(0));
        const url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
        const a=make('a');a.href=url;a.download=String(r.filename||'출고요청서_'+d+'.xlsx').replace(/[\\/:*?"<>|]/g,'_');a.click();
        setTimeout(()=>URL.revokeObjectURL(url),30000);
      }catch(e){if(current())get(p,'message').textContent='엑셀을 다운로드하지 못했습니다. 다시 시도해 주세요.';}
      finally{if(current()){downloading=false;button.disabled=false;}}
    }
    for(const [i,p] of panels.entries()){
      const view='welstory-'+(i?'dispatch':'stock');
      get(p,'refresh').addEventListener('click',()=>show(view));
      get(p,'date')?.addEventListener('change',()=>show(view));
    }
    get(panels[0],'search').addEventListener('input',drawStock);
    get(panels[1],'excel').addEventListener('click',download);
    return Object.freeze({show,reset});
  }
  root.DBMTMobileWelstory=Object.freeze({create});
})(globalThis);
