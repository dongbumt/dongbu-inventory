// Real ERP shell, isolated browser context and fictional RPCs only. No live data or writes.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {loadErp}=require('./test-workspace-tabs.cjs');

async function exercise(page){
  await page.evaluate(()=>{
    const original=window.sbRpc;
    qa.menus.push('attendance');
    qa.writes=[];
    qa.days={ok:true,revision:0,overrides:{},lastSuccess:'2029-01-29T19:00:00Z',status:'ok',source:'가상 공공데이터',
      publicDays:{'2029-02-01':'임시공휴일','2029-02-16':'특별 <b>휴일</b>'}};
    window.sbRpc=async(fn,args,...rest)=>{
      if(fn==='dbmt_erp_session'){
        const session=await original(fn,args,...rest);
        session.user.roleCode=qa.role;
        return session;
      }
      if(fn!=='dbmt_erp_read_calendar_holidays' && fn!=='dbmt_erp_set_calendar_holiday')return original(fn,args,...rest);
      if(args.p_token!=='fictional-session')throw Error('잘못된 세션');
      if(qa.offline)throw Error('공휴일 서버 연결 실패');
      if(fn==='dbmt_erp_set_calendar_holiday'){
        const {p_date:date,p_action:action,p_name:name,p_revision:revision}=args;
        if(qa.role!=='system_admin')throw Error('권한 없음');
        if(revision!==qa.days.revision)return {ok:false,message:'다른 화면에서 변경했습니다.'};
        if(qa.failSave)return {ok:false,message:'공휴일 저장 실패'};
        if(action==='reset')delete qa.days.overrides[date];
        else qa.days.overrides[date]={enabled:action==='add',name:name||''};
        qa.writes.push([date,action,revision]);
        qa.days.revision++;
      }
      return structuredClone(qa.days);
    };
    userProdEntries=[
      {date:'2029-02-01',inputs:[{qty:900}]},
      {date:'2029-02-02',inputs:[{qty:100}]}
    ];
    document.getElementById('lv-cal-month').value='2029-02';
  });
  const q=sel=>page.locator(sel);
  const field=key=>q('#calendar-holiday-'+key);
  const role=code=>page.evaluate(async value=>{
    qa.role=value;
    await DBMTAuth.initializeSession(true);
    await DBMTCalendarHolidays.sessionChanged();
    await DBMTCalendarHolidays.refresh();
  },code);
  async function open(menu){
    if(await q('#p-'+menu).isVisible())return;
    const item=q('#nav-'+menu);
    if(!await item.isVisible())await q('.nav-group').filter({has:item}).locator('.nav-group-title').click();
    await item.click();
    await q('#p-'+menu).waitFor({state:'visible'});
  }
  async function verify(first,second,average){
    for(const menu of ['schedule','leaves']){
      await open(menu);
      const schedule=menu==='schedule';
      const cell=day=>q('[data-'+(schedule?'schedule':'leave')+'-date="2029-02-'+day+'"]');
      for(const [day,name] of [['01',first],['02',second],['16','특별 <b>휴일</b>']]){
        const el=cell(day);
        assert.equal(await el.locator('b').count(),0,menu+' must escape holiday names');
        if(name)assert((await el.innerText()).includes(name),menu+' day '+day+' missing '+name);
        else assert.doesNotMatch(await el.innerText(),/임시공휴일|수기 휴일/);
      }
      if(schedule){
        const title=await q('#sch-calendar-title').innerText();
        assert.match(title,/생산일 2일 · 생산중량 1000\.00KG/);
        assert(title.includes('평균일일생산량 '+average),title);
        assert.match(await cell('01').innerText(),/생산량 900\.00 KG/);
      }
    }
  }
  async function manage(menu,date){
    await open(menu);
    await q(menu==='schedule'?'#sch-holiday-manage':'#lv-holiday-manage').click();
    await field('date').fill('2029-02-'+date);
  }
  async function save(action){
    await field(action).click();
    await field('message').getByText(/저장했습니다/).waitFor();
    await field('close').click();
  }

  await role('viewer');
  await q('#sch-month').fill('2029-02');
  await verify('임시공휴일','','100.00KG');
  for(const id of ['sch','lv'])assert(await q('#'+id+'-holiday-manage').evaluate(el=>el.hidden));
  await role('system_admin');
  await manage('schedule','01');
  assert.equal(await field('automatic').innerText(),'임시공휴일');
  await save('remove');
  await verify('','','500.00KG');
  // A failed public sync must leave the last successful source and the override intact.
  await page.evaluate(()=>{qa.days.status='error';qa.days.revision++});
  await manage('leaves','01');
  await field('refresh').click();
  await field('sync').getByText(/조회 실패/).waitFor();
  assert.equal(await field('automatic').innerText(),'임시공휴일');
  assert.match(await field('current').innerText(),/공휴일 아님/);
  await save('reset');
  await verify('임시공휴일','','100.00KG');

  const custom='수기 휴일 <b>검증</b>';
  await manage('leaves','02');
  await field('name').fill(custom);
  await page.evaluate(()=>{qa.failSave=true});
  await field('add').click();
  await q('#calendar-holiday-message.ch-error').waitFor();
  assert.equal(await field('name').inputValue(),custom);
  await page.evaluate(()=>{qa.failSave=false});
  await save('add');
  await verify('임시공휴일',custom,'—');

  await manage('schedule','02');
  assert.equal(await field('overrides').locator('b').count(),0);
  assert((await field('overrides').innerText()).includes(custom));
  await page.evaluate(()=>{qa.offline=true});
  await field('refresh').click();
  await q('#calendar-holiday-message.ch-error').waitFor();
  await field('close').click();
  await verify('임시공휴일',custom,'—');
  await page.evaluate(()=>{qa.offline=false});
  await manage('leaves','02');
  await role('viewer');
  assert(await field('dialog').isHidden(),'Permission revocation closes an open administrator dialog');
  assert.deepEqual(await page.evaluate(()=>qa.writes),[
    ['2029-02-01','remove',0],['2029-02-01','reset',2],['2029-02-02','add',3]
  ]);
  assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1366,height:850},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('dialog',dialog=>dialog.accept());
    page.setDefaultTimeout(5000);
    await loadErp(page);
    await exercise(page);
    assert.deepEqual(errors,[]);
    console.log('PASS: shared holiday calendars, production average, administrator add/remove/reset, permissions, escaping and offline retention');
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
