/* Browser regression check with fictional attendance records and no server writes. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);

const employees = [{id:'first',name:'테스트 직원 A',position:'사원',hireDate:'2021-03-01'},
  {id:'second',name:'테스트 직원 B',position:'과장',hireDate:'2023-02-01'}];
const legacy = {id:'legacy',empId:'first',date:'2026-12-05',hours:6.5,reason:'기존 특근'};

(async()=>{
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page = await browser.newPage({viewport:{width:1280,height:1024},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    const errors = [];
    page.on('pageerror', error=>errors.push(error.message));
    page.on('dialog', dialog=>dialog.accept());
    await page.clock.setFixedTime(new Date('2026-12-31T12:00:00+09:00'));
    await page.route('**/*', route=>{
      const url = new URL(route.request().url());
      if(url.origin!=='http://attendance.test' || route.request().method()!=='GET')return route.abort();
      if(url.pathname==='/m02-auth.js')return route.fulfill({contentType:'application/javascript',body:''});
      const file = path.resolve(root, '.'+url.pathname);
      if(!file.startsWith(root+path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile())return route.abort();
      return route.fulfill({path:file});
    });

    async function mount(records){
      await page.goto('http://attendance.test/index.html',{waitUntil:'domcontentloaded'});
      await page.evaluate(({people,records})=>{
        // The ERP clears the browser cache at startup. Supply the saved fixture
        // in place of the authenticated server response on every page load.
        window.DBMTAuth={can:()=>true,isPersonal:()=>false,getSessionToken:()=>''};
        employees=people;
        weekendWorkRecs=records;
        localStorage.setItem('dbmt_weekend_work', JSON.stringify(records));
        const panel = document.getElementById('p-leaves');
        document.body.append(panel);
        panel.classList.add('active');
        panel.querySelector('#ww-record-month').value = '2026-12';
        panel.querySelector('#lv-cal-month').value = '2026-12';
        window.testSaves = [];
        window.testToasts = [];
        window.gsSaveAppData = ()=>window.testSaves.push(JSON.parse(localStorage.getItem('dbmt_weekend_work')));
        window.toast = message=>window.testToasts.push(message);
        renderEmployees();renderWeekendWorkRecords();renderLeaveCalendar();renderLeaves();
      }, {people:employees,records});
      await page.addStyleTag({content:'body> :not(#p-leaves):not(script){display:none!important}#p-leaves{display:block!important;position:relative;z-index:10}'});
    }

    await mount([legacy]);

    const hours = page.locator('#ww-hours');
    const inbound = page.locator('#ww-inbound-count');
    const rows = page.locator('#ww-record-body tr');
    const totals = page.locator('#ww-record-count');
    const calendar = page.locator('#leave-calendar');
    const annualHeader = page.locator('#lv-summary-thead th');
    const annualRows = page.locator('#lv-summary-tbody tr');
    const save = ()=>page.locator('#ww-save-btn').click();
    const saved = ()=>page.evaluate(()=>JSON.parse(localStorage.getItem('dbmt_weekend_work')));
    const record = date=>rows.filter({hasText:date});
    assert.match(await record(legacy.date).innerText(), /6\.5시간/);
    assert.deepEqual(await saved(), [legacy]);

    await page.locator('#ww-emp').selectOption('first');
    await page.locator('#ww-date').fill('2026-12-06');
    for(const invalidCount of ['', '-2', '1.5']){
      await inbound.fill(invalidCount);
      await save();
      assert.deepEqual(await saved(), [legacy], 'Incomplete or invalid counts must not create a record');
    }

    await inbound.fill('2');
    await save();
    const countOnly = (await saved()).find(row=>row.date==='2026-12-06');
    assert.equal(countOnly?.inboundCount, 2);
    assert.equal(Number(countOnly.hours || 0), 0);
    assert.equal(await inbound.inputValue(), '');
    assert.match(await record(countOnly.date).innerText(), /2회/);
    assert.match(await calendar.innerText(), /입고알바\s*2회/);

    await page.locator('#ww-emp').selectOption('second');
    await page.locator('#ww-date').fill('2026-12-12');
    await hours.fill('3');
    await inbound.fill('1');
    await save();
    const both = (await saved()).find(row=>row.date==='2026-12-12');
    assert.equal(both?.hours, 3);
    assert.equal(both?.inboundCount, 1);
    assert.match(await record(both.date).innerText(), /3시간/);
    assert.match(await record(both.date).innerText(), /1회/);
    assert.match(await totals.innerText(), /9\.5시간/);
    assert.match(await totals.innerText(), /입고알바\s*3회/);
    assert.deepEqual(await page.evaluate(()=>testSaves.at(-1)), await saved(), 'All fields are passed to the existing app-data save');

    const annualLabels = await annualHeader.allTextContents();
    const countColumn = annualLabels.findIndex(label=>label.includes('입고알바'));
    const overtimeColumn = annualLabels.findIndex(label=>label.trim()==='주말출근');
    assert(countColumn >= 0, 'The employee summary has a separate inbound work column');
    assert(overtimeColumn >= 0, 'The existing overtime tally remains available');
    const firstEmployee = annualRows.filter({hasText:'테스트 직원 A'}).locator('td');
    assert.match(await firstEmployee.nth(countColumn).innerText(), /2회/);
    assert.equal(await firstEmployee.nth(overtimeColumn).innerText(), '1회', 'Inbound-only work does not add an overtime visit');
    assert.match(await annualRows.filter({hasText:'테스트 직원 B'}).locator('td').nth(countColumn).innerText(), /1회/);

    await page.locator('#ww-record-emp').selectOption('second');
    assert.equal(await rows.count(), 1);
    assert.match(await totals.innerText(), /입고알바\s*1회/);
    await page.locator('#ww-record-emp').selectOption('');

    await record(countOnly.date).getByRole('button',{name:'수정',exact:true}).click();
    assert.equal(await inbound.inputValue(), '2');
    await inbound.fill('4');
    await save();
    assert.equal((await saved()).find(row=>row.id===countOnly.id).inboundCount, 4);
    assert.deepEqual((await saved()).find(row=>row.id===legacy.id), legacy);

    await mount(await saved());
    assert.match(await record(countOnly.date).innerText(), /4회/);
    assert.match(await totals.innerText(), /입고알바\s*5회/);
    await record(both.date).getByRole('button',{name:'수정',exact:true}).click();
    await inbound.fill('');
    await save();
    const cleared = (await saved()).find(row=>row.id===both.id);
    assert.equal(cleared.hours, 3);
    assert.equal(Number(cleared.inboundCount || 0), 0);
    assert.match(await totals.innerText(), /입고알바\s*4회/);

    await record(countOnly.date).getByRole('button',{name:'삭제',exact:true}).click();
    assert.equal((await saved()).length, 2);
    assert.doesNotMatch(await calendar.innerText(), /입고알바\s*4회/);

    await mount([{...legacy,date:'2027-02-07',inboundCount:2}]);
    await page.evaluate(()=>{
      leaveRecs=[{id:'holiday-leave',empId:'second',date:'2027-02-07',type:'연차',days:1}];
      renderLeaves();
    });
    const snapshot=()=>page.evaluate(()=>JSON.stringify([leaveRecs,weekendWorkRecs,leaveDeductRecs,testSaves]));
    const prior=await snapshot(), summary=await annualRows.allTextContents();
    const month=page.locator('#lv-cal-month');
    const dateCell=date=>calendar.locator('[data-leave-date="'+date+'"]');
    const holiday=async(date,name)=>{
      const tag=dateCell(date).locator('.lv-holiday');
      assert.equal(await tag.count(),name?1:0,date);
      if(name)assert.equal(await tag.innerText(),name,date);
    };
    const calendarButton=text=>page.locator('#p-leaves').getByRole('button',{name:text,exact:true}).click();
    await holiday('2026-12-25','성탄절');
    await calendarButton('다음달 ▶');
    assert.equal(await month.inputValue(),'2027-01');
    await holiday('2027-01-01','신정');
    await calendarButton('◀ 이전달');
    assert.equal(await month.inputValue(),'2026-12');
    await month.fill('2027-02');
    await holiday('2027-02-06','설날 연휴');
    await holiday('2027-02-07','설날');
    await holiday('2027-02-09','설날 대체공휴일');
    await holiday('2027-02-10','');
    const combined=await dateCell('2027-02-07').innerText();
    for(const label of ['테스트 직원 A 6.5시간','입고알바 2회','테스트 직원 B 연차'])assert(combined.includes(label),label);
    await month.fill('2027-05');
    await holiday('2027-05-03','근로자의날 대체공휴일');
    await holiday('2027-05-13','부처님오신날');
    await month.fill('2027-06');
    await holiday('2027-06-06','현충일');
    await holiday('2027-06-07','');
    await month.fill('2027-07');
    await holiday('2027-07-19','제헌절 대체공휴일');
    await month.fill('2028-10');
    await holiday('2028-10-03','개천절·추석');
    await holiday('2028-10-05','추석 대체공휴일');
    await month.fill('2024-02');
    await holiday('2024-02-12','설날 대체공휴일');
    await month.fill('2025-01');
    await holiday('2025-01-27','임시공휴일');
    await month.fill('2026-06');
    await holiday('2026-06-03','지방선거일');
    await month.fill('2029-05');
    await holiday('2029-05-20','부처님오신날');
    await holiday('2029-05-21','부처님오신날 대체공휴일');
    await month.fill('2029-09');
    await holiday('2029-09-22','추석');
    await holiday('2029-09-24','추석 대체공휴일');
    await calendarButton('이번달');
    assert.equal(await month.inputValue(),'2026-12');
    assert.equal(await snapshot(),prior,'Holiday display must not write attendance records');
    assert.deepEqual(await annualRows.allTextContents(),summary);
    console.log('PASS: calendar holidays by year, month navigation, lunar dates, substitute days and preserved attendance');
    assert.deepEqual(errors, []);
    console.log('PASS: weekend overtime compatibility, inbound-only/mixed counts, validation, filters, summaries, save/reload, edit and delete');
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
