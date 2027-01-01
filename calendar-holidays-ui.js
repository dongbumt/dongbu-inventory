// 일정관리와 근태관리에서 같은 관리자 설정 창을 사용한다.
(() => {
  'use strict';

  const id = key => document.getElementById('calendar-holiday-' + key);
  const korea = {timeZone:'Asia/Seoul'};
  const today = () => new Intl.DateTimeFormat('sv-SE',korea).format(new Date());
  let api, dialog, date, name;
  let busy = false, edited = false, session = 0;
  const launchers = [];

  function message(text = '', error = false){
    id('message').textContent = text;
    id('message').classList.toggle('ch-error',error);
  }

  function describe(state){
    const day = date.value;
    if(!day || !date.validity.valid) return null;
    const automatic = state.publicDays?.[day] || api.base(day) || '';
    const custom = state.overrides?.[day];
    const effective = custom ? (custom.enabled ? custom.name : '') : automatic;
    return {automatic, custom, effective};
  }

  function showDay(state){
    const selected = describe(state);
    const ready = selected && !busy && state.loaded;
    if(!edited) name.value = selected?.custom?.enabled ? selected.custom.name : '';
    id('automatic').textContent = selected ? selected.automatic || '공휴일 아님' : '—';
    id('current').textContent = state.loaded && selected
      ? (selected.effective || '공휴일 아님') + (selected.custom ? ' · 직접 설정' : ' · 자동 적용')
      : '—';
    id('add').disabled = !ready;
    id('remove').disabled = !ready || !selected.effective;
    id('reset').disabled = !ready || !selected.custom;
  }

  function showSync(state){
    const stamp = state.lastSuccess && new Date(state.lastSuccess);
    const previous = stamp && Number.isFinite(stamp.getTime())
      ? (state.source || '공공데이터')+' 최근 반영 '+stamp.toLocaleString('ko-KR',{...korea,dateStyle:'short',timeStyle:'short'}) : '';
    const status = id('sync');
    status.classList.toggle('ch-error',state.status==='error');
    if(!state.loaded) status.textContent = busy ? '저장된 공휴일 설정 조회 중' : '저장된 공휴일 정보를 확인하지 못했습니다.';
    else if(state.status==='error') status.textContent = '공공데이터 조회 실패 · '+(previous || '기본 달력 정보 사용 중');
    else status.textContent = previous || '공공데이터 반영 대기 중';
  }

  function showOverrides(state){
    const rows = Object.entries(state.overrides || {}).sort(([a],[b])=>b.localeCompare(a));
    const list = id('overrides');
    list.replaceChildren();
    id('count').textContent = state.loaded ? rows.length+'건' : '';
    if(!rows.length) list.textContent = state.loaded ? '직접 설정한 날짜가 없습니다.' : '자료를 불러온 뒤 확인해 주세요.';
    for(const [day,entry] of rows){
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.date = day;
      button.disabled = busy || !state.loaded;
      const label = entry.enabled ? entry.name : state.publicDays?.[day] || api.base(day) || '—';
      for(const value of [day,label,entry.enabled ? '등록' : '해제','선택']){
        const span = document.createElement('span');
        span.textContent = value;
        button.append(span);
      }
      button.addEventListener('click',()=>{
        if(!discardDraft()) return;
        date.value = day;
        edited = false;
        message();
        showDay(api.getState());
        date.focus();
      });
      list.append(button);
    }
  }

  function update(){
    if(!dialog) return;
    const allowed = api.canManage();
    for(const button of launchers) button.hidden = !allowed;
    if(!allowed){ if(dialog.open) close(); return; }
    if(!dialog.open) return;
    const state = api.getState();
    date.disabled = name.disabled = id('refresh').disabled = !!busy;
    id('close').disabled = !!busy && busy!=='refresh';
    showSync(state);
    showDay(state);
    showOverrides(state);
  }

  async function run(action){
    if(busy || !dialog.open || !api.canManage()) return;
    const state = api.getState(), picked = describe(state), day = date.value;
    const value = action==='add' ? name.value.trim() : '';
    const refresh = action==='refresh';
    if(!refresh){
      if(!state.loaded || !picked || id(action).disabled) return;
      if(action==='add' && !value){
        message('등록할 공휴일명을 입력해 주세요.',true);
        name.focus();
        return;
      }
      const changes = {
        add:'「'+value+'」 공휴일로 등록',
        remove:'「'+picked.effective+'」 공휴일 해제',
        reset:'자동 적용으로 복원 ('+(picked.automatic || '공휴일 아님')+')'
      };
      if(!window.confirm(day+' · '+changes[action]+'\n일정관리와 근태관리에 함께 적용하시겠습니까?')) return;
    }
    const current = session;
    busy = action;
    message(refresh ? '저장된 설정을 불러오는 중입니다.' : '공휴일 설정을 저장하는 중입니다.');
    update();
    try{
      if(refresh){
        const result = await api.refresh();
        if(result===false || !api.getState().loaded) throw new Error('설정을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
      }else{
        await api.save(day,action,value);
      }
      if(session!==current) return;
      if(!refresh) edited = false;
      message(refresh ? '저장된 설정을 다시 불러왔습니다.' : day+' 설정을 저장했습니다.');
    }catch(error){
      if(session===current) message(error?.message || '요청을 처리하지 못했습니다. 다시 시도해 주세요.',true);
    }finally{
      if(session===current){
        busy = false;
        update();
      }
    }
  }

  function open(){
    if(!api.canManage() || dialog.open) return;
    date.value = today();
    dialog.showModal();
    update();
    if(!api.getState().loaded) run('refresh');
  }

  function discardDraft(){
    return !edited || window.confirm('저장하지 않은 공휴일명 입력을 취소하시겠습니까?');
  }

  function close(){
    if(!dialog?.open) return;
    session++;
    busy = edited = false;
    dialog.close();
    name.value = date.value = '';
    id('overrides').replaceChildren();
    for(const key of ['automatic','current','sync','count']) id(key).textContent = '';
    message();
  }

  function mount(adapter){
    api = adapter;
    if(dialog){ update(); return; }
    dialog = document.createElement('dialog');
    dialog.id = 'calendar-holiday-dialog';
    dialog.setAttribute('aria-labelledby','calendar-holiday-title');
    dialog.innerHTML = `
      <div class="ch-bar">
        <h2 id="calendar-holiday-title">공휴일 관리</h2>
        <button type="button" class="btn btn-secondary btn-sm" id="calendar-holiday-close">닫기</button>
      </div>
      <p class="ch-note">일정관리와 근태관리에 함께 적용됩니다. 직접 설정한 날짜는 자동 정보보다 우선합니다.</p>
      <div class="ch-bar ch-sync">
        <span id="calendar-holiday-sync"></span>
        <button type="button" class="btn btn-secondary btn-sm" id="calendar-holiday-refresh">설정 새로고침</button>
      </div>
      <div class="ch-fields">
        <label>날짜<input id="calendar-holiday-date" type="date" min="2000-01-01" max="2099-12-31" required autofocus></label>
        <label>공휴일명<input id="calendar-holiday-name" type="text" maxlength="80" placeholder="예) 임시공휴일" autocomplete="off"></label>
      </div>
      <dl aria-live="polite">
        <dt>자동 기준</dt><dd id="calendar-holiday-automatic"></dd>
        <dt>현재 적용</dt><dd id="calendar-holiday-current"></dd>
      </dl>
      <div class="ch-actions">
        <button type="button" class="btn btn-primary" id="calendar-holiday-add">공휴일 등록</button>
        <button type="button" class="btn btn-secondary" id="calendar-holiday-remove">공휴일 해제</button>
        <button type="button" class="btn btn-secondary" id="calendar-holiday-reset">자동 적용 복원</button>
      </div>
      <p class="ch-note">평균일일생산량에서 공휴일을 제외합니다. 공휴일을 해제해도 토요일과 일요일은 제외됩니다.</p>
      <p id="calendar-holiday-message" role="status"></p>
      <h3>직접 설정 내역 <span id="calendar-holiday-count"></span></h3>
      <div id="calendar-holiday-overrides"></div>`;
    document.body.append(dialog);
    date = id('date');
    name = id('name');
    for(const [source,buttonId] of [['sch-month','sch-holiday-manage'],['lv-cal-month','lv-holiday-manage']]){
      const parent = document.getElementById(source)?.parentElement;
      if(!parent) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.id = buttonId;
      button.className = 'btn btn-secondary btn-sm';
      button.setAttribute('aria-haspopup','dialog');
      button.setAttribute('aria-controls',dialog.id);
      button.textContent = '공휴일 관리';
      button.addEventListener('click',open);
      parent.append(button);
      launchers.push(button);
    }
    for(const action of ['add','remove','reset','refresh']) id(action).addEventListener('click',()=>run(action));
    name.addEventListener('input',()=>{edited = true;message();});
    const dateChanged = ()=>{
      message(date.validity.valid ? '' : '2000년부터 2099년 사이의 날짜를 선택해 주세요.',!date.validity.valid);
      showDay(api.getState());
    };
    date.addEventListener('input',dateChanged);
    date.addEventListener('change',dateChanged);
    const requestClose = ()=>{ if(!id('close').disabled && discardDraft()) close(); };
    id('close').addEventListener('click',requestClose);
    dialog.addEventListener('cancel',event=>{event.preventDefault();requestClose();});
    update();
  }

  window.DBMTCalendarHolidayUI = {mount,update,close};
})();
