(()=>{
  'use strict';
  const launch=document.getElementById('work-pick-print');
  const dialog=document.createElement('dialog');
  dialog.style.cssText='width:min(92vw,610px);margin:auto;border:1px solid #ccc;border-radius:8px;padding:16px;max-height:85vh;overflow:auto';
  dialog.innerHTML='<div style="display:flex;align-items:center;gap:8px"><strong style="flex:1">개봉 잔량 · 70×100 mm</strong><button>새로고침</button><button>닫기</button></div><div role="status"></div>';
  document.body.append(dialog);
  const list=dialog.lastElementChild;
  const call=(p_action,p_job=null,options)=>sbRpc('dbmt_work_pick_print',{p_pin:state.pin,p_action,p_job},options);
  let busy=false,read=null,timer=0,failures=0;
  function refreshVisible(){
    clearTimeout(timer);
    if(!document.hidden)return refresh();
  }
  function refresh(){
    if(!state.pin||busy)return;
    if(read?.pin===state.pin)return read.promise;
    clearTimeout(timer);
    read?.controller.abort();
    const job=read={pin:state.pin,controller:new AbortController()};
    job.promise=fetchQueue(job);
    return job.promise;
  }
  async function fetchQueue(request){
    const timeout=setTimeout(()=>request.controller.abort(),30000);
    const current=()=>read===request&&request.pin===state.pin&&!busy;
    try{
      const {jobs}=await call('list',null,{signal:request.controller.signal});
      if(!current())return;
      launch.textContent='잔량 라벨'+(jobs.length?' '+jobs.length:'');
      list.textContent=jobs.length?'':'출력 대기 중인 잔량이 없습니다.';
      jobs.forEach(job=>{
        const row=document.createElement('div'),text=document.createElement('div'),btn=document.createElement('button');
        row.style.cssText='display:flex;align-items:center;gap:8px;border-top:1px solid #ddd;padding:10px 0';
        text.style.cssText='flex:1;overflow-wrap:anywhere;white-space:pre-line';
        text.textContent=`${job.info.product} · ${Number(job.kg).toFixed(2)} KG\n${job.info.lot} · ${job.alias}`;
        btn.textContent='출력';btn.onclick=()=>print(job.id);
        row.append(text,btn);list.append(row);
      });
      failures=0;
    }catch(e){
      if(current()){failures++;list.textContent=e.message;}
    }finally{
      clearTimeout(timeout);
      if(read===request){
        read=null;
        if(state.pin&&!document.hidden&&!busy)timer=setTimeout(refreshVisible,30000*2**Math.min(failures,3));
      }
    }
  }
  async function print(id){
    if(busy)return;
    const win=window.open('','_blank','width=480,height=640');
    if(!win){alert('잔량 라벨 인쇄 창을 허용해주세요.');return;}
    busy=true;
    clearTimeout(timer);
    read?.controller.abort();read=null;
    let claimed=false;
    try{
      const job=await call('claim',id);claimed=true;
      const doc=win.document,info=job.info;
      doc.write(`<!doctype html><meta charset="utf-8"><title>개봉 잔량</title>
      <style>@page{size:70mm 100mm;margin:0}*{box-sizing:border-box}body{margin:0;padding:3mm 2mm 2mm 4mm;font:3.7mm "Malgun Gothic",sans-serif}
      main{width:64mm;height:94mm;border:.35mm solid;padding:2mm;display:flex;flex-direction:column;justify-content:space-between;overflow-wrap:anywhere}
      b{font-size:4.5mm}strong{font-size:7mm}svg{width:100%;height:17mm}small{text-align:center;font-size:3.5mm}</style>
      <main><b>작업용 · 개봉 잔량</b><b></b><div></div><strong></strong><div></div><div></div><div></div><div></div><svg></svg><small></small></main>`);
      doc.close();
      const el=doc.querySelector('main'),parts=el.children;
      parts[1].textContent=info.product;
      parts[2].textContent=[info.brand,info.origin,info.storage].filter(Boolean).join(' · ');
      parts[3].textContent=Number(job.kg).toFixed(2)+' KG';
      parts[4].textContent='이력번호 '+info.lot;
      parts[5].textContent='제조일 '+(info.proddate||'-');
      parts[6].textContent='소비기한 '+(info.expdate||'-');
      parts[7].textContent='개봉일 '+job.opened;
      parts[9].textContent=job.alias;
      JsBarcode(parts[8],job.alias,{format:'CODE128',displayValue:false,width:2,height:100,margin:20});
      await doc.fonts.ready;
      for(let size=4.5;el.scrollHeight>el.clientHeight&&size>=3;size-=.25)parts[1].style.fontSize=size+'mm';
      if(el.scrollHeight>el.clientHeight)throw Error('라벨 표시 범위를 초과했습니다. 품목 정보를 확인해주세요.');
      win.focus();win.print();
      const done=confirm('잔량 라벨이 정상 출력되었습니까? 취소하면 출력 대기에 남습니다.');
      await call(done?'done':'retry',id);claimed=false;
    }catch(e){
      if(claimed)await call('retry',id).catch(()=>{});
      alert('잔량 라벨 출력 확인 필요: '+e.message);
    }finally{win.close();busy=false;refreshVisible();}
  }
  const [reload,close]=dialog.querySelectorAll('button');
  reload.onclick=refresh;close.onclick=()=>dialog.close();
  launch.onclick=()=>{
    if(!state.pin){setStatus('라벨전용 화면에 먼저 연결해주세요.','warn');return;}
    list.textContent='조회 중';dialog.showModal();refresh();
  };
  window.DBMTWorkPrint={refresh:refreshVisible};
  document.addEventListener('visibilitychange',refreshVisible);
  window.addEventListener('online',refreshVisible);
  refreshVisible();
})();
