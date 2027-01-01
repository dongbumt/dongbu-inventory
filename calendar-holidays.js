// The default calendar remains available while the ERP reads the shared snapshot.
(() => {
  'use strict';
  const ui = window.DBMTCalendarHolidayUI;
  const empty = () => ({loaded:false, publicDays:{}, overrides:{}, revision:0, lastSuccess:null, status:'pending', source:''});
  let state=empty(), session='', read=null, writing=false, requestId=0, nextRead=0;
  const merged=new Map();
  const validDate=/^20\d\d-\d\d-\d\d$/;
  const auth=()=>window.DBMTAuth;
  const token=()=>auth()?.getSessionToken?.() || '';
  const canRead=()=>!!token() && (auth().can?.('schedule','view') || auth().can?.('attendance','view'));
  const canManage=()=>canRead() && auth().auditIdentity?.()?.roleCode==='system_admin';
  const base=day=>calendarHolidaysForYear(Number(day.slice(0,4))).get(day) || '';

  function forYear(year){
    const days=calendarHolidaysForYear(year);
    if(!state.loaded || session!==token()) return days;
    if(!merged.has(year)){
      const map=new Map(days), prefix=year+'-';
      for(const [day,name] of Object.entries(state.publicDays)){
        if(day.startsWith(prefix)) map.set(day,name);
      }
      for(const [day,entry] of Object.entries(state.overrides)){
        if(day.startsWith(prefix)){
          if(entry.enabled) map.set(day,entry.name);
          else map.delete(day);
        }
      }
      merged.set(year,map);
    }
    return merged.get(year);
  }

  function paint(){
    merged.clear();
    ui?.update();
    if(auth()?.can?.('schedule','view') && document.querySelector('#sch-calendar .sch-day')) renderScheduleCalendar();
    if(auth()?.can?.('attendance','view') && document.querySelector('#leave-calendar table')) renderLeaveCalendar();
  }

  function accept(payload){
    if(!payload?.ok) throw new Error(payload?.message || '공휴일 정보를 확인하지 못했습니다.');
    if(!payload.overrides || !payload.publicDays || !Number.isSafeInteger(payload.revision)) throw new Error('공휴일 자료를 다시 확인해 주세요.');
    const publicDays={};
    for(const [day,label] of Object.entries(payload.publicDays)){
      if(validDate.test(day) && typeof label==='string' && label.trim()){
        // A generic notice must not replace a more specific designation such as 선거일.
        publicDays[day]=base(day) || label;
      }
    }
    const previous=state;
    state={...payload,loaded:true,publicDays};
    nextRead=Date.now()+60000;
    if(!previous.loaded || previous.revision!==state.revision || previous.lastSuccess!==state.lastSuccess) paint();
    else ui?.update();
  }

  function sessionChanged(){
    const current=canRead()?token():'';
    if(current!==session){
      ui?.close();
      session=current;
      requestId++;
      read=null;
      writing=false;
      nextRead=0;
      merged.clear();
      state=empty();
    }
    ui?.update();
  }

  function refresh(){
    sessionChanged();
    if(!session || writing) return Promise.resolve(false);
    if(read) return read;
    const id=++requestId;
    const current=session;
    nextRead=Date.now()+15000;
    read=sbRpc('dbmt_erp_read_calendar_holidays',{p_token:current},{signal:AbortSignal.timeout(5000)})
      .then(data=>{
        if(id!==requestId || token()!==current || !canRead()) return false;
        accept(data);
        return true;
      })
      .catch(()=>false)
      .finally(()=>{ if(id===requestId) read=null; });
    return read;
  }

  async function save(day,action,name){
    if(!canManage() || !state.loaded || session!==token() || writing) throw new Error('관리자 권한과 공휴일 설정을 다시 확인해 주세요.');
    const id=++requestId, current=session;
    writing=true;
    read=null;
    try{
      const data=await sbRpc('dbmt_erp_set_calendar_holiday',{
        p_token:current,p_date:day,p_action:action,p_name:name,p_revision:state.revision
      },{signal:AbortSignal.timeout(10000)}).catch(()=>{
        throw new Error('저장 결과를 확인하지 못했습니다. 새로고침 후 확인해 주세요.');
      });
      if(id!==requestId || token()!==current || !canManage()) throw new Error('로그인이 변경되었습니다.');
      accept(data);
    }finally{
      if(id===requestId) writing=false;
    }
  }

  function ensure(){
    if(!canRead()) return;
    if(session!==token()) sessionChanged();
    if(Date.now()>=nextRead && !writing && !read) void refresh();
  }
  function visibleCalendar(){
    if(!document.hidden && document.querySelector('#p-schedule.active,#p-leaves.active')) ensure();
  }
  window.DBMTCalendarHolidays={forYear,ensure,refresh,sessionChanged};
  ui?.mount({canManage,base,refresh,save,getState:()=>state});
  document.addEventListener('visibilitychange',visibleCalendar);
  window.addEventListener('focus',visibleCalendar);
  window.addEventListener('online',visibleCalendar);
  setInterval(visibleCalendar,300000);
})();
