// Driver and office screens in Chrome. All location fixes and RPC responses are fictional.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const {chromium} = require('playwright');

const repo = path.resolve(__dirname, '..');
const day = '2026-12-02';
const timestamp = `${day}T00:42:17.000Z`;
const locationInterval = 10 * 60 * 1000;
const elapsedInterval = locationInterval + 1000;
const shift = number => ({id:`qa-shift-${number}`,work_date:day,start_at:`${day}T00:00:00Z`,start_location_text:'가상 출근지',source:'mobile'});
const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png'};

const server = http.createServer((request,response) => {
  const file = path.resolve(repo,new URL(request.url,'http://local').pathname.slice(1));
  if(!file.startsWith(repo+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){
    response.writeHead(404);response.end();return;
  }
  response.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
  fs.createReadStream(file).pipe(response);
});

async function testDriver(browser,driverUrl){
  const base = new URL('.',driverUrl), webUrl = new URL(driverUrl);
  webUrl.searchParams.set('native','1');
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const page = await context.newPage(), errors = [], requests = [], recordedLocations = [];
  page.setDefaultTimeout(9000);
  let current = null, shiftNumber = 0, rejectClockIn = true, geocodes = 0, endGate = null, allowClockOut;
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());

  try {
    await context.addInitScript(() => {
      let visible = true, online = true, deferred = null, hold = false, deny = false;
      let coords = {latitude:37.512345,longitude:127.012345,accuracy:9};
      const counts = {gps:0};
      Object.defineProperties(document,{
        hidden:{get:()=>!visible},visibilityState:{get:()=>visible?'visible':'hidden'}
      });
      Object.defineProperty(navigator,'onLine',{get:()=>online});
      Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition(success,error){
        counts.gps++;
        if(deny){deny=false;queueMicrotask(()=>error({code:1}));return;}
        const fix = {coords:{...coords},timestamp:Date.now()};
        if(hold){hold=false;deferred=()=>success(fix);}
        else queueMicrotask(()=>success(fix));
      }}});
      window.qaGps = {
        counts,
        setCoords(value){coords={...coords,...value};},
        setVisible(value){visible=value;document.dispatchEvent(new Event('visibilitychange'));},
        setOnline(value){online=value;window.dispatchEvent(new Event(value?'online':'offline'));},
        holdNext(){hold=true;},
        denyNext(){deny=true;},
        release(){const response=deferred;deferred=null;response?.();},
        held:()=>Boolean(deferred)
      };
    });
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if(url.origin===base.origin&&url.pathname.startsWith(base.pathname)&&request.method()==='GET')return route.continue();
      if(url.hostname==='api.bigdatacloud.net'){
        geocodes++;
        return route.fulfill({json:{principalSubdivision:'경기도',city:'테스트시'}});
      }
      const name = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1];
      if(!name||request.method()!=='POST')return route.abort();
      const body = request.postDataJSON();
      requests.push({name,body});
      if(name==='dbmt_driver_login')return route.fulfill({json:{ok:true,token:'qa-driver-token'}});
      if(name==='dbmt_driver_logout')return route.fulfill({json:{ok:true}});
      if(name==='dbmt_driver_state')return route.fulfill({json:{ok:true,account:{id:'qa-driver-id',employeeName:'테스트 기사'},current,weekStart:'2026-11-30',todayEvents:[],weekEntries:[]}});
      if(name==='dbmt_temperature_record_list')return route.fulfill({json:{records:[]}});
      if(name==='dbmt_driver_clock'){
        if(body.p_action==='start'&&rejectClockIn)return route.fulfill({status:400,json:{message:'테스트 출근 저장 거절'}});
        if(body.p_action==='end'&&endGate)await endGate;
        current = body.p_action==='start'?shift(++shiftNumber):null;
        return route.fulfill({json:{ok:true,message:'저장 완료'}});
      }
      if(name==='dbmt_driver_record_location'){
        const open = current?.id===body.p_attendance_id;
        if(!open)return route.fulfill({json:{ok:false,code:'inactive_shift',message:'현재 진행 중인 근무가 아닙니다.'}});
        const now=await page.evaluate(()=>Date.now());
        const previous=recordedLocations.at(-1);
        const recorded=previous?.attendanceId!==body.p_attendance_id||now-previous.time>=locationInterval;
        const time=recorded?now:previous.time;
        if(recorded)recordedLocations.push({attendanceId:body.p_attendance_id,time,latitude:body.p_latitude});
        return route.fulfill({json:{ok:true,recorded,recordedAt:new Date(time).toISOString(),
          nextRecordAt:new Date(time+locationInterval).toISOString(),retryAfterMs:time+locationInterval-now}});
      }
      errors.push(`Unexpected RPC: ${name}`);
      return route.abort();
    });

    await page.clock.install({time:new Date(timestamp)});
    await page.goto(webUrl.href);
    const records = () => requests.filter(request => request.name==='dbmt_driver_record_location');
    const gpsCount = () => page.evaluate(() => qaGps.counts.gps);
    const status = page.locator('#auto-location-status');
    const login = async () => {
      await page.locator('#login-id').fill('qa-driver');
      await page.locator('#login-password').fill('0123');
      await page.locator('#login-btn').click();
      await page.locator('#app-view').waitFor({state:'visible'});
    };
    const nextRecord = () => page.waitForResponse(response => response.url().endsWith('/dbmt_driver_record_location'));
    const expectRecord = async pending => {
      const result=await (await pending).json();
      assert.equal(result.recorded,true);
      await page.waitForFunction(value=>document.querySelector('#auto-location-status').textContent.includes(kstTime(value)),result.recordedAt);
    };
    const clockIn = async () => {
      const pending = nextRecord();
      await page.locator('#clock-btn').click();
      await expectRecord(pending);
    };

    await login();
    await page.clock.fastForward(elapsedInterval*2);
    assert.equal(await gpsCount(),0,'An authenticated off-duty driver never starts automatic GPS');
    assert.equal(records().length,0);

    await page.locator('#clock-btn').click();
    await page.waitForFunction(() => document.querySelector('#clock-message').textContent.includes('테스트 출근 저장 거절'));
    assert.equal(await gpsCount(),1,'The manual clock-in gets GPS once');
    await page.clock.fastForward(elapsedInterval*2);
    assert.equal(records().length,0,'A rejected clock-in cannot enable automatic writes');
    rejectClockIn=false;
    await clockIn();
    assert.equal(records().length,1);
    assert.deepEqual(records()[0].body,{p_token:'qa-driver-token',p_attendance_id:'qa-shift-1',p_latitude:37.512345,p_longitude:127.012345,p_accuracy_m:9});
    assert.equal(geocodes,2,'Only manual clock requests use address lookup');
    assert(await status.isVisible());

    await page.clock.fastForward(locationInterval-5000);
    assert.equal(records().length,1,'No second GPS write before ten minutes while visible');
    const scheduled = nextRecord();
    await page.evaluate(() => qaGps.setCoords({latitude:37.523456}));
    await page.clock.fastForward(6000);
    await expectRecord(scheduled);
    assert.equal(records().length,2);
    assert.equal(records().at(-1).body.p_latitude,37.523456);
    assert.equal(recordedLocations.length,2);
    assert(recordedLocations[1].time-recordedLocations[0].time>=locationInterval);

    const beforeEarlyResume=await gpsCount();
    await page.evaluate(()=>qaGps.setVisible(false));
    const earlyResume=page.waitForResponse(response=>response.url().endsWith('/dbmt_driver_state'));
    await page.evaluate(()=>qaGps.setVisible(true));
    await earlyResume;
    await page.waitForFunction(()=>document.querySelector('#auto-location-status').textContent.includes('마지막 기록'));
    await page.clock.fastForward(locationInterval/2);
    assert.equal(await gpsCount(),beforeEarlyResume,'An early visibility resume waits for the existing due time');
    assert.equal(recordedLocations.length,2);

    await page.evaluate(() => qaGps.holdNext());
    await page.clock.fastForward(locationInterval/2+1000);
    await page.waitForFunction(() => qaGps.held());
    await page.evaluate(() => {qaGps.setVisible(false);qaGps.release();});
    const hiddenCount = await gpsCount();
    await page.clock.fastForward(elapsedInterval*2);
    assert.equal(await gpsCount(),hiddenCount,'No GPS polling while the document is hidden');
    assert.equal(records().length,2,'A GPS callback delivered after hiding must be discarded');

    const resumeIndex=requests.length;
    const shown=nextRecord();
    await page.evaluate(() => qaGps.setVisible(true));
    await expectRecord(shown);
    const resume=requests.slice(resumeIndex).map(request=>request.name);
    assert(resume.indexOf('dbmt_driver_state')>=0&&resume.indexOf('dbmt_driver_state')<resume.indexOf('dbmt_driver_record_location'),
      'Returning to the visible page first rechecks the shift');

    await page.evaluate(() => qaGps.setOnline(false));
    const offlineCount = records().length, offlineGps = await gpsCount();
    await page.clock.fastForward(elapsedInterval*2);
    assert.equal(records().length,offlineCount);
    assert.equal(await gpsCount(),offlineGps,'Offline automatic samples are not collected for later upload');
    const reconnect=nextRecord();
    await page.evaluate(() => qaGps.setOnline(true));
    await expectRecord(reconnect);
    assert.equal(records().length,offlineCount+1,'Reconnection sends a fresh fix without backfilling');

    const beforeReload=recordedLocations.length;
    const reloadEarly=nextRecord();
    await page.reload();
    await page.locator('#app-view').waitFor({state:'visible'});
    const throttled=await (await reloadEarly).json();
    assert.equal(throttled.recorded,false,'A page reload cannot bypass the server cadence');
    await page.waitForFunction(()=>document.querySelector('#auto-location-status').textContent.includes('마지막 기록'));
    await page.clock.fastForward(locationInterval/2);
    assert.equal(recordedLocations.length,beforeReload,'Reload cannot add another point within ten minutes');
    const reload=nextRecord();
    await page.clock.fastForward(locationInterval/2+5000);
    await expectRecord(reload);
    assert.equal(recordedLocations.length,beforeReload+1);
    assert.equal(records().at(-1).body.p_attendance_id,'qa-shift-1','An open shift resumes after reloading');
    assert.equal(geocodes,2,'Automatic retries and resumed samples never call the address provider');

    await page.waitForFunction(() => document.querySelector('#auto-location-status').textContent.includes('마지막 기록'));
    await page.evaluate(() => qaGps.holdNext());
    await page.clock.fastForward(elapsedInterval);
    await page.waitForFunction(() => qaGps.held());
    endGate=new Promise(resolve=>{allowClockOut=resolve;});
    const endSubmitted=page.waitForRequest(request=>request.url().endsWith('/dbmt_driver_clock')&&request.postDataJSON()?.p_action==='end');
    await page.locator('#clock-btn').click();
    await endSubmitted;
    const beforeEndSave=records().length;
    await page.evaluate(() => qaGps.release());
    await page.clock.fastForward(100);
    assert.equal(records().length,beforeEndSave,'Starting clock-out discards a late GPS result before attendance is saved');
    allowClockOut();
    await page.waitForFunction(() => document.querySelector('#work-state').textContent==='퇴근 상태');
    const afterClockOut=records().length;
    await page.clock.fastForward(elapsedInterval*2);
    assert.equal(records().length,afterClockOut,'Successful clock-out stops automatic uploads');

    await clockIn();
    await page.evaluate(() => qaGps.holdNext());
    await page.clock.fastForward(elapsedInterval);
    await page.waitForFunction(() => qaGps.held());
    await page.locator('#logout-btn').click();
    const afterLogout=records().length;
    await page.evaluate(() => qaGps.release());
    await page.clock.fastForward(elapsedInterval*2);
    assert.equal(records().length,afterLogout,'Log-out discards an in-flight GPS result');

    const afterLogin = nextRecord();
    await login();
    await expectRecord(afterLogin);
    assert.equal(records().at(-1).body.p_attendance_id,'qa-shift-2');
    current=null;
    await page.evaluate(() => qaGps.setVisible(false));
    const beforeStaleResume=records().length;
    const refreshedState=page.waitForResponse(response=>response.url().endsWith('/dbmt_driver_state'));
    await page.evaluate(() => qaGps.setVisible(true));
    await refreshedState;
    await page.waitForFunction(() => document.querySelector('#work-state').textContent==='퇴근 상태');
    await page.clock.fastForward(elapsedInterval*2);
    assert.equal(records().length,beforeStaleResume,'A server-closed shift cannot restart on resume');

    await clockIn();
    const beforeDenied=records().length;
    await page.evaluate(() => qaGps.denyNext());
    await page.clock.fastForward(elapsedInterval);
    await page.waitForFunction(()=>document.querySelector('#auto-location-status').textContent.includes('위치 권한을 허용'));
    assert.equal(records().length,beforeDenied,'Permission failure does not send a point');
    current=null;
    const rejected=nextRecord();
    await page.clock.fastForward(elapsedInterval);
    assert.equal((await (await rejected).json()).code,'inactive_shift');
    await page.waitForFunction(() => document.querySelector('#work-state').textContent==='퇴근 상태');
    await page.clock.fastForward(elapsedInterval*2);
    assert.equal(records().length,beforeDenied+1,'An inactive shift response stops the current tracking run');
    assert.deepEqual(errors,[]);
    console.log('PASS: driver automatic GPS requires a confirmed open shift, visible and online state, ten-minute samples across resume/reload, no backfill, and stops on clock-out, logout or revoked access.');
  } finally {
    allowClockOut?.();
    await context.close();
  }
}

async function testNativeDriver(browser,driverUrl,platform){
  const nativeUrl = new URL(driverUrl), base = new URL('.',driverUrl);
  nativeUrl.searchParams.set('native','1');
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const page = await context.newPage(), errors = [], clockRequests = [];
  const sessionToken = 'ab'.repeat(32);
  const clockReturnsAttendanceId = platform==='android';
  const attendanceId = number => `10000000-2000-4000-8000-${String(number).padStart(12,'0')}`;
  const nativeShift = number => ({...shift(number),id:attendanceId(number)});
  page.setDefaultTimeout(9000);
  let current = null, rejectClock = true, recordRequests = 0, expired = false;
  let stateGate = null, releaseState, clockGate = null, releaseClock;
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());

  try {
    await context.addInitScript(platform=>{
      let visible = true, gps = 0;
      const messages = [];
      const bridge = {postMessage(value){messages.push(JSON.parse(value));}};
      if(platform==='android') window.DBMTDriverNative = bridge;
      else window.webkit = {messageHandlers:{DBMTDriverNative:bridge}};
      Object.defineProperty(document,'visibilityState',{get:()=>visible?'visible':'hidden'});
      Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition(success){
        gps++;
        queueMicrotask(()=>success({coords:{latitude:37.512345,longitude:127.012345,accuracy:9},timestamp:Date.now()}));
      }}});
      window.qaNative = {
        messages,
        gps:()=>gps,
        visible(value){visible=value;document.dispatchEvent(new Event('visibilitychange'));},
        showStatus(detail){window.dispatchEvent(new CustomEvent('dbmt-native-tracking-status',{detail}));}
      };
    },platform);

    await context.route('**/*', async route=>{
      const request = route.request(), url = new URL(request.url());
      if(url.origin===base.origin&&url.pathname.startsWith(base.pathname)&&request.method()==='GET')return route.continue();
      if(url.hostname==='api.bigdatacloud.net')return route.fulfill({json:{principalSubdivision:'경기도',city:'테스트시'}});
      const name = url.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1];
      if(!name||request.method()!=='POST')return route.abort();
      if(name==='dbmt_driver_login')return route.fulfill({json:{ok:true,token:sessionToken}});
      if(name==='dbmt_driver_logout')return route.fulfill({json:{ok:true}});
      if(name==='dbmt_temperature_record_list')return route.fulfill({json:{records:[]}});
      if(name==='dbmt_driver_state'){
        const snapshot=current;
        if(stateGate)await stateGate;
        if(expired)return route.fulfill({status:401,json:{code:'28000',message:'로그인이 만료되었습니다.'}});
        return route.fulfill({json:{ok:true,account:{id:'qa-driver-id',employeeName:'테스트 기사'},current:snapshot,weekStart:'2026-11-30',todayEvents:[],weekEntries:[]}});
      }
      if(name==='dbmt_driver_clock'){
        const body=request.postDataJSON();
        clockRequests.push(body);
        if(clockGate)await clockGate;
        if(rejectClock)return route.fulfill({status:400,json:{message:'테스트 근태 저장 거절'}});
        current=body.p_action==='start'?nativeShift(1):null;
        const result={ok:true,message:'저장 완료'};
        if(clockReturnsAttendanceId&&current)result.attendanceId=current.id;
        return route.fulfill({json:result});
      }
      if(name==='dbmt_driver_record_location')recordRequests++;
      else errors.push(`Unexpected native-view RPC: ${name}`);
      return route.abort();
    });

    await page.clock.install({time:new Date(timestamp)});
    await page.goto(nativeUrl.href);
    const login = async()=>{
      await page.locator('#login-id').fill('qa-driver');
      await page.locator('#login-password').fill('0123');
      await page.locator('#login-btn').click();
      await page.locator('#app-view').waitFor({state:'visible'});
    };
    const clock = page.locator('#clock-btn'), status = page.locator('#auto-location-status');
    const gps = ()=>page.evaluate(()=>qaNative.gps());
    const messages = type=>page.evaluate(type=>qaNative.messages.filter(message=>message.type===type),type);
    const waitMessage = (type,count)=>page.waitForFunction(({type,count})=>qaNative.messages.filter(message=>message.type===type).length>=count,{type,count});
    const requestState = ()=>page.waitForRequest(request=>request.url().endsWith('/dbmt_driver_state'));
    const waitClock = label=>page.waitForFunction(label=>document.querySelector('#clock-btn').textContent===label&&!document.querySelector('#clock-btn').disabled,label);

    await login();
    assert.equal((await messages('start')).length,0,'Native GPS must stay stopped while off duty');
    assert.equal(await gps(),0);
    await clock.click();
    await waitClock('출근 등록');
    assert.match(await page.locator('#clock-message').textContent(),/테스트 근태 저장 거절/);
    assert.equal((await messages('start')).length,0,'A rejected clock-in cannot start native GPS');

    rejectClock=false;
    stateGate=new Promise(resolve=>{releaseState=resolve;});
    clockGate=new Promise(resolve=>{releaseClock=resolve;});
    const confirmedStart=requestState();
    const pendingStart=page.waitForRequest(request=>request.url().endsWith('/dbmt_driver_clock')&&request.postDataJSON()?.p_action==='start');
    await clock.click();
    await pendingStart;
    assert.equal((await messages('start')).length,0,'No location collection before the ERP accepts clock-in');
    releaseClock(); clockGate=null;
    await confirmedStart;
    if(clockReturnsAttendanceId)await waitMessage('start',1);
    else assert.equal((await messages('start')).length,0,'Wait for the state RPC if clock-in does not return the confirmed shift ID');
    releaseState(); stateGate=null;
    await waitMessage('start',1);
    await waitClock('퇴근 등록');
    const start=(await messages('start')).at(-1);
    assert.equal(start.attendanceId,attendanceId(1));
    assert.equal(start.token,sessionToken);
    assert.equal(clockRequests.at(-1).p_latitude,37.512345,'The shell still records the clock-in’s manual fix');

    await page.evaluate(attendanceId=>qaNative.showStatus({state:'permission_required',attendanceId}),start.attendanceId);
    await page.locator('#auto-location-retry').click();
    await page.waitForFunction(()=>qaNative.messages.some(message=>message.type==='start'&&message.interactive===true));
    const retry=(await messages('start')).at(-1);
    assert.equal(retry.attendanceId,start.attendanceId);
    assert.equal(retry.token,start.token);
    await page.evaluate(detail=>qaNative.showStatus(detail),{state:'tracking',recordedAt:timestamp,attendanceId:start.attendanceId});
    await page.waitForFunction(()=>document.querySelector('#auto-location-status').textContent.includes('09:42'));
    assert(await status.isVisible());
    const beforeHidden=await gps(), stopsWhileWorking=(await messages('stop')).length;
    await page.evaluate(()=>{qaNative.visible(false);window.dispatchEvent(new Event('pagehide'));window.dispatchEvent(new Event('offline'));});
    await page.clock.fastForward(2*elapsedInterval);
    assert.equal((await messages('stop')).length,stopsWhileWorking,'Hiding or losing connectivity cannot stop a native shift');
    assert.equal(await gps(),beforeHidden,'Only the native collector requests automatic GPS fixes');
    assert.equal(recordRequests,0);
    await page.evaluate(()=>{window.dispatchEvent(new Event('pageshow'));qaNative.visible(true);window.dispatchEvent(new Event('online'));});
    await waitClock('퇴근 등록');

    rejectClock=true;
    await clock.click();
    await waitClock('퇴근 등록');
    assert.match(await page.locator('#clock-message').textContent(),/테스트 근태 저장 거절/);
    assert.equal((await messages('stop')).length,stopsWhileWorking,'A rejected clock-out keeps the native shift active');
    rejectClock=false;
    clockGate=new Promise(resolve=>{releaseClock=resolve;});
    const pendingEnd=page.waitForRequest(request=>request.url().endsWith('/dbmt_driver_clock')&&request.postDataJSON()?.p_action==='end');
    await clock.click();
    await pendingEnd;
    assert.equal((await messages('stop')).length,stopsWhileWorking,'Wait for clock-out to be accepted before stopping the collector');
    releaseClock(); clockGate=null;
    await waitMessage('stop',stopsWhileWorking+1);
    await waitClock('출근 등록');
    assert.equal(recordRequests,0);

    current={...nativeShift(2),source:'admin'};
    await page.reload();
    await page.locator('#app-view').waitFor({state:'visible'});
    await waitMessage('stop',1);
    assert.equal((await messages('start')).length,0,'Attendance entered by the office cannot start native collection');

    current=nativeShift(3);
    const restore=requestState();
    await page.reload();
    await restore;
    await waitMessage('start',1);
    assert.equal((await messages('start')).at(-1).attendanceId,attendanceId(3));
    const startsBeforeLogout=(await messages('start')).length, stopsBeforeLogout=(await messages('stop')).length;
    stateGate=new Promise(resolve=>{releaseState=resolve;});
    const stale=requestState();
    await page.evaluate(()=>{qaNative.visible(false);qaNative.visible(true);});
    await stale;
    await page.locator('#logout-btn').click();
    await waitMessage('stop',stopsBeforeLogout+1);
    releaseState(); stateGate=null;
    await page.locator('#login-view').waitFor({state:'visible'});
    await page.clock.fastForward(elapsedInterval);
    assert.equal((await messages('start')).length,startsBeforeLogout,'A late response cannot start a logged-out shift');

    await login();
    await waitMessage('start',startsBeforeLogout+1);
    const stopsBeforeExpiry=(await messages('stop')).length;
    expired=true;
    await page.evaluate(()=>{qaNative.visible(false);qaNative.visible(true);});
    await waitMessage('stop',stopsBeforeExpiry+1);
    await page.locator('#login-view').waitFor({state:'visible'});
    assert.equal(recordRequests,0,'The web page never writes automatic points when the native bridge is available');
    assert.deepEqual(errors,[]);
    console.log(`PASS: ${platform} native-view bridge starts only verified mobile shifts, survives hidden state, reports Seoul recording time, and stops on confirmed clock-out or session loss.`);
  } finally {
    releaseState?.();
    releaseClock?.();
    await context.close();
  }
}

async function testOffice(browser,index,officeUrl){
  const page = await browser.newPage({viewport:{width:1100,height:800}}), errors = [];
  page.setDefaultTimeout(9000);
  page.on('pageerror',error=>errors.push(error.message));
  const source = name => {
    const match=index.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`));
    assert(match,`Missing actual ERP function ${name}`);
    return match[0];
  };
  const {cards,assets}=await page.evaluate(markup=>{
    const document=new DOMParser().parseFromString(markup,'text/html');
    return {
      cards:['da-latest-location-card','da-location-history-card'].map(id=>document.getElementById(id)?.outerHTML),
      assets:[...document.querySelectorAll('script[src],link[href]')]
        .map(element=>element.getAttribute(element.tagName==='SCRIPT'?'src':'href'))
        .filter(url=>/(?:\/leaflet\.(?:js|css)|\/main\.css|driver-location-map\.(?:js|css))(?:[?#]|$)/.test(url))
    };
  },index);
  assert(cards.every(Boolean),'ERP driver menu should contain the last location and history cards');
  assert.equal(assets.length,5,'Load the map’s scripts and styles alongside the main ERP styles');
  const assetUrls = assets.map(asset=>new URL(asset,officeUrl).href);
  const tiles = [];
  let rejectTiles = false;
  const blankTile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  await page.route('**/*',route=>{
    const url = new URL(route.request().url());
    if(assetUrls.includes(url.href))return route.continue();
    if(url.hostname==='tile.openstreetmap.org'){
      tiles.push(url);
      if(rejectTiles)return route.abort();
      return route.fulfill({contentType:'image/png',body:blankTile});
    }
    return route.abort();
  });
  const locationTimeFormat=index.match(/const driverLocationTimeFormat = new Intl\.DateTimeFormat\([^]*?\n\}\);/)?.[0];
  assert(locationTimeFormat,'Missing the actual ERP location time formatter');
  await page.clock.setFixedTime(new Date('2026-12-01T15:01:00.000Z'));
  await page.setContent(`<meta charset="utf-8"><input id="da-week-start" type="date" value="2026-11-23">${cards.join('')}`);
  for(const url of assetUrls.filter(url=>new URL(url).pathname.endsWith('.css')))await page.addStyleTag({url});
  for(const url of assetUrls.filter(url=>new URL(url).pathname.endsWith('.js')))await page.addScriptTag({url});
  await page.evaluate(()=>{
    window.qaRoutePaths=[];
    L.Polyline.addInitHook(function(){
      if(this.options.className==='driver-location-route')qaRoutePaths.push(this.getLatLngs().map(point=>[point.lat,point.lng]));
    });
  });
  await page.addScriptTag({content:`
    let driverLatestLocationLoadToken=0,driverLocationHistoryLoadToken=0,driverAdminLoadToken=0,driverAdminLoading=false,driverAdminData={};
    const qa={allowed:true,personal:true,token:'qa-office-token',calls:[],next:null,release:null,fail:false,accounts:[],locations:[],history:{}};
    window.qaOffice=qa;
    window.DBMTAuth={isPersonal:()=>qa.personal,can:(menu,action)=>qa.allowed&&menu==='driver_attendance'&&action==='view',getSessionToken:()=>qa.token};
    function htmlEscape(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
    function localDateString(date){return date.toISOString().slice(0,10);}
    function requireSupabasePassword(){return qa.token;}
    function setDriverAdminStatus(){}
    function renderDriverAccountOptions(){}
    function renderDriverAccounts(){}
    function renderDriverAttendanceAccountOptions(){}
    function renderDriverAttendance(){}
    function renderDriverEvents(){}
    function renderDriverStats(){}
    function resetDriverAccountForm(){}
    function resetDriverAttendanceForm(){}
    async function sbRpc(name,args){
      qa.calls.push({name,args});
      if(name==='dbmt_erp_driver_admin_data')return {accounts:qa.accounts,attendance:[],events:[]};
      if(name==='dbmt_erp_driver_location_history'){
        const locations=qa.history[args.p_account_id]?.[args.p_date]||[];
        const next=qa.nextHistory;
        qa.nextHistory=null;
        if(next)await next;
        if(qa.fail)throw Error('QA server unavailable');
        return {locations};
      }
      if(name!=='dbmt_erp_driver_latest_locations')throw Error('Unexpected RPC: '+name);
      if(qa.next)await qa.next;
      if(qa.fail)throw Error('QA server unavailable');
      return {locations:qa.locations};
    }
    ${locationTimeFormat}
    ${['driverMapLinkHtml','driverDateTimeInputValue','driverWeekDate','driverMondayValue','driverWeekRangeLabel',
       'initDriverAdmin','shiftDriverWeek','canViewDriverLocations','driverLocationPoint','driverLocationCells','renderDriverAdmin',
       'resetDriverLatestLocations','loadDriverLatestLocations','resetDriverLocationHistory',
       'renderDriverLocationHistoryAccounts','loadDriverLocationHistory','loadDriverAdminData'].map(source).join('\n')}
  `});
  try {
    const name='테스트 기사 <img src=x onerror=alert(1)>';
    const secondTimestamp='2026-12-02T00:52:17.000Z';
    const thirdTimestamp='2026-12-02T01:02:17.000Z';
    const fourthTimestamp='2026-12-02T01:12:17.000Z';
    await page.evaluate(({name,day,timestamp,secondTimestamp,thirdTimestamp,fourthTimestamp})=>{
      qaOffice.accounts=[
        {id:'driver-1',employee_name:name,active:true},
        {id:'driver-2',employee_name:'미기록 기사',active:false}
      ];
      qaOffice.locations=[
        {account_id:'driver-1',attendance_id:'qa-shift-1',employee_name:name,latitude:37.512345,longitude:127.012345,accuracy_m:9,recorded_at:timestamp},
        {account_id:'driver-2',attendance_id:null,employee_name:'미기록 기사',latitude:null,longitude:null,accuracy_m:null,recorded_at:null}
      ];
      const first=qaOffice.locations[0];
      qaOffice.history={
        'driver-1':{[day]:[
          {...first,latitude:37.538901,longitude:127.005432,recorded_at:fourthTimestamp},
          {...first,latitude:37.523456,longitude:127.023456,recorded_at:secondTimestamp},
          first,
          {...first,recorded_at:thirdTimestamp}
        ]},
        'driver-2':{'2026-12-01':[{...first,account_id:'driver-2',attendance_id:'qa-shift-2',latitude:37.534567,recorded_at:'2026-12-01T14:59:00.000Z'}]}
      };
      initDriverAdmin();
    },{name,day,timestamp,secondTimestamp,thirdTimestamp,fourthTimestamp});
    const rows=page.locator('#da-latest-location-body tr'), status=page.locator('#da-latest-location-status');
    await rows.first().waitFor();
    assert.equal(await rows.count(),2);
    assert.equal(await rows.first().locator('td').first().textContent(),name);
    assert.equal(await rows.locator('img').count(),0,'Driver names are displayed as text');
    const link=rows.first().getByRole('link',{name:'지도'});
    assert.match(await link.getAttribute('href'),/^https:\/\/map\.kakao\.com\/link\/map\/[^/]+,37\.512345,127\.012345$/);
    assert.equal(await link.getAttribute('rel'),'noopener');
    const time=rows.first().locator('time');
    assert.equal(await time.getAttribute('datetime'),timestamp);
    assert.match(await time.textContent(),/09:42:17/,'Display the server timestamp in Seoul time');
    assert.match(await rows.nth(1).textContent(),/미기록 기사.*기록 없음/);
    assert.equal(await rows.nth(1).locator('a,time').count(),0);
    assert.deepEqual(await page.evaluate(()=>qaOffice.calls.filter(call=>call.name==='dbmt_erp_driver_latest_locations')),
      [{name:'dbmt_erp_driver_latest_locations',args:{p_token:'qa-office-token'}}]);

    await page.evaluate(()=>shiftDriverWeek(-1));
    assert.equal(await rows.count(),2,'Latest locations are independent of the selected attendance week');
    assert.equal(await page.evaluate(()=>qaOffice.calls.filter(call=>call.name==='dbmt_erp_driver_latest_locations').length),1);

    const refresh=page.locator('#da-latest-location-refresh');
    await page.evaluate(()=>{qaOffice.locations[0]={...qaOffice.locations[0],latitude:37.654321,recorded_at:'2026-12-02T00:43:28.000Z'};});
    await refresh.click();
    await page.waitForFunction(()=>document.querySelector('#da-latest-location-body time')?.dateTime==='2026-12-02T00:43:28.000Z');
    assert.match(await rows.first().getByRole('link',{name:'지도'}).getAttribute('href'),/37\.654321/);

    const historyAccount=page.locator('#da-location-history-account');
    const historyDate=page.locator('#da-location-history-date');
    const historyStatus=page.locator('#da-location-history-status');
    const historyRefresh=page.locator('#da-location-history-refresh');
    const historyRows=page.locator('#da-location-history-body tr');
    const map=page.locator('#da-location-history-map');
    const markers=map.locator('.leaflet-marker-icon');
    const popupTimes=map.locator('.leaflet-popup-content time');
    const historyCalls=()=>page.evaluate(()=>qaOffice.calls.filter(call=>call.name==='dbmt_erp_driver_location_history').map(call=>call.args));
    assert.equal(await historyDate.inputValue(),day,'The history date defaults to today in Seoul');
    assert.match(await historyStatus.textContent(),/기사와 기록일을 선택/);
    assert.deepEqual(await historyCalls(),[],'The office only loads history after a driver and date are selected');
    assert.equal(await map.isVisible(),false);
    assert.equal(await historyAccount.locator('option[value="driver-1"]').textContent(),name);
    await historyAccount.selectOption('driver-1');
    await historyRows.nth(3).waitFor();
    assert.equal(await historyStatus.textContent(),'4건');
    assert.deepEqual(await historyRows.locator('time').evaluateAll(times=>times.map(time=>time.dateTime)),[timestamp,secondTimestamp,thirdTimestamp,fourthTimestamp]);
    assert.match(await historyRows.first().locator('time').textContent(),/09:42:17/);
    assert.match(await historyRows.nth(1).locator('time').textContent(),/09:52:17/);
    assert.match(await historyRows.first().getByRole('link',{name:'지도'}).getAttribute('href'),/^https:\/\/map\.kakao\.com\/link\/map\/[^/]+,37\.512345,127\.012345$/);
    assert.match(await historyRows.nth(1).getByRole('link',{name:'지도'}).getAttribute('href'),/^https:\/\/map\.kakao\.com\/link\/map\/[^/]+,37\.523456,127\.023456$/);
    assert.deepEqual(await historyCalls(),[{p_token:'qa-office-token',p_account_id:'driver-1',p_date:day}]);
    await markers.nth(2).waitFor();
    assert.equal(await markers.count(),3,'All distinct places share one map, including repeat visits');
    assert(tiles.length>0,'The map requests background tiles');
    assert(tiles.every(tile=>/^\/\d+\/\d+\/\d+\.png$/.test(tile.pathname)&&!tile.search),'Tile requests contain only the map area and zoom');
    assert(await map.getByRole('link',{name:'OpenStreetMap'}).isVisible(),'The map credits its tile provider');
    assert(await map.locator('.driver-location-route').isVisible(),'The positions are connected by a visible line');
    assert.deepEqual(await page.evaluate(()=>qaRoutePaths.at(-1)),[
      [37.512345,127.012345],[37.523456,127.023456],[37.512345,127.012345],[37.538901,127.005432]
    ],'The line visits every saved position in timestamp order, including a return to the same spot');
    const mapBounds=await map.boundingBox();
    for(const marker of await markers.all()){
      const hit=await marker.boundingBox();
      assert(hit.x+hit.width/2>=mapBounds.x&&hit.x+hit.width/2<=mapBounds.x+mapBounds.width&&
             hit.y+hit.height/2>=mapBounds.y&&hit.y+hit.height/2<=mapBounds.y+mapBounds.height,
           'The initial map fits all of the recorded places');
    }
    const shownTimes=[];
    const popupClose=map.locator('.leaflet-popup-close-button');
    for(const marker of await markers.all()){
      await marker.click();
      await popupTimes.first().waitFor();
      shownTimes.push(...await popupTimes.evaluateAll(times=>times.map(time=>[time.dateTime,time.textContent])));
      await popupClose.click();
      await popupClose.waitFor({state:'detached'});
    }
    assert.deepEqual(shownTimes.map(([stored])=>stored).sort(),[timestamp,secondTimestamp,thirdTimestamp,fourthTimestamp]);
    assert.deepEqual(shownTimes.map(([,display])=>display.match(/\d\d:\d\d:\d\d/)?.[0]).sort(),['09:42:17','09:52:17','10:02:17','10:12:17']);
    await historyRows.nth(2).locator('.driver-location-show-point').click();
    await map.locator(`.leaflet-popup-content time[datetime="${thirdTimestamp}"]`).waitFor();

    await page.evaluate(()=>{qaOffice.nextHistory=new Promise(resolve=>qaOffice.releaseHistory=resolve);});
    await historyRefresh.click();
    assert(await historyRefresh.isDisabled());
    assert.equal(await map.isVisible(),false,'Changing a search clears the previous route');
    await historyAccount.selectOption('driver-2');
    assert.match(await historyStatus.textContent(),/선택한 날짜의 위치 기록이 없습니다/);
    assert.equal(await map.isVisible(),false,'An empty date does not leave an old route visible');
    await historyDate.fill('2026-12-01');
    await historyRows.first().waitFor();
    await page.evaluate(()=>qaOffice.releaseHistory());
    assert.equal(await historyRows.count(),1,'An older request for another driver or date cannot replace the current search');
    assert.match(await historyRows.first().locator('time').textContent(),/23:59:00/);
    assert.match(await historyRows.first().getByRole('link',{name:'지도'}).getAttribute('href'),/37\.534567/);
    await markers.first().waitFor();
    assert.equal(await markers.count(),1,'A single point still produces a map');
    assert.equal(await map.locator('.driver-location-route').count(),0,'A single point does not create a line');
    await markers.first().click();
    assert.match(await popupTimes.first().textContent(),/23:59:00/);
    assert.deepEqual((await historyCalls()).slice(1),[
      {p_token:'qa-office-token',p_account_id:'driver-1',p_date:day},
      {p_token:'qa-office-token',p_account_id:'driver-2',p_date:day},
      {p_token:'qa-office-token',p_account_id:'driver-2',p_date:'2026-12-01'}
    ]);
    rejectTiles = true;
    await page.evaluate(()=>Object.assign(qaOffice.history['driver-2']['2026-12-01'][0],{latitude:35.1,longitude:129.036}));
    await historyRefresh.click();
    const tileNotice=page.locator('#da-location-history-map-status');
    await tileNotice.waitFor();
    assert.match(await tileNotice.textContent(),/지도 배경을 일부 불러오지 못했습니다/);
    assert.equal(await markers.count(),1,'A failed background request leaves the recorded point available');
    assert.equal(await historyRows.count(),1);

    await page.evaluate(()=>{qaOffice.next=new Promise(resolve=>qaOffice.release=resolve);});
    await refresh.click();
    await page.waitForFunction(()=>document.getElementById('da-latest-location-refresh').disabled);
    await page.evaluate(()=>{qaOffice.allowed=false;qaOffice.release();qaOffice.next=null;});
    await page.waitForFunction(()=>!document.getElementById('da-latest-location-refresh').disabled);
    assert.equal(await rows.count(),0,'An old authorized response cannot render after permission is revoked');
    const authorizedCount=await page.evaluate(()=>qaOffice.calls.length);
    await refresh.click();
    await historyRefresh.click();
    assert.match(await status.textContent(),/조회 권한이 없습니다/);
    assert.match(await historyStatus.textContent(),/조회 권한이 없습니다/);
    assert.equal(await historyRows.count(),0);
    assert.equal(await map.isVisible(),false,'A search without access leaves no driver route visible');
    assert.equal(await page.evaluate(()=>qaOffice.calls.length),authorizedCount,'A user without attendance-view permission cannot fetch driver positions');
    await page.evaluate(()=>{qaOffice.allowed=true;qaOffice.fail=true;});
    await refresh.click();
    assert.match(await status.textContent(),/불러오지 못했습니다/);
    assert.equal(await rows.count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS: office last position, map link, exact Seoul timestamp, missing records, manual refresh, week independence and permission/stale-response isolation.');
    console.log('PASS: office route fits each day’s places, draws points in time order, and opens every Seoul timestamp, including repeat visits and single-point days.');
  } finally {
    await page.close();
  }
}

(async () => {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=process.env.DBMT_DRIVER_TRACKING_TEST_URL||`http://127.0.0.1:${server.address().port}/driver-attendance.html`;
  const executablePath=process.env.CHROME_PATH||[chromium.executablePath(),'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find(file=>fs.existsSync(file));
  const browser=await chromium.launch({headless:true,executablePath});
  try {
    await testDriver(browser,url);
    await testNativeDriver(browser,url,'android');
    await testNativeDriver(browser,url,'ios');
    const officeUrl=process.env.DBMT_DRIVER_TRACKING_OFFICE_URL;
    let index=fs.readFileSync(path.join(repo,'index.html'),'utf8');
    if(officeUrl){
      const response=await fetch(officeUrl,{cache:'no-store',signal:AbortSignal.timeout(15000)});
      assert(response.ok,`Hosted ERP index returned ${response.status}`);
      index=await response.text();
    }
    await testOffice(browser,index,officeUrl||`http://127.0.0.1:${server.address().port}/index.html`);
  } finally {
    await browser.close();
    await new Promise(resolve=>server.close(resolve));
  }
})().catch(error=>{console.error(error);process.exitCode=1;server.close();});
