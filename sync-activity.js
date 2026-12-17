// No network traffic or permanent timer. Wake the pollers once after a long pause.
(function(global){
  'use strict';
  const IDLE_MS=5*60*1000;
  let lastInput=Date.now();
  const idle=()=>Date.now()-lastInput>=IDLE_MS;
  function active(){
    if(document.hidden)return;
    const wake=idle();
    lastInput=Date.now();
    if(wake)global.dispatchEvent(new Event('dbmt-sync-active'));
  }
  for(const name of ['pointerdown','keydown','wheel','touchstart','focus']){
    global.addEventListener(name,active,{passive:true});
  }
  document.addEventListener('visibilitychange',active);
  global.DBMTSyncActivity={idle};
})(window);
