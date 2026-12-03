/* Browser regression check with fictional attendance records and no server writes. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);

function sourceBetween(start, end){
  const first = html.indexOf(start);
  const last = html.indexOf(end, first + start.length);
  assert(first >= 0 && last > first, `Missing attendance source between ${start} and ${end}`);
  return html.slice(first, last);
}

const helpers = ['localDateString', 'localMonthString', 'htmlEscape', 'parseAppNumber', 'usedLeave', 'renderEmployees', 'leaveDeductionYearKey', 'formatLeaveDeductionDays'].map(name=>{
  const match = html.match(new RegExp(`function ${name}\\([^]*?\\n\\}`));
  assert(match, `Missing ${name}`);
  return match[0];
});
const attendanceSource = [
  ...helpers,
  sourceBetween('let employees   =', 'const DEFAULT_MONTHLY_SALARY'),
  sourceBetween('const LV_TYPE_COLOR =', 'function leaveDaysForType('),
  sourceBetween('function leaveDeductionDays(', "window.addEventListener('beforeunload'")
].join('\n');

const employees = [{id:'first',name:'테스트 직원 A'}, {id:'second',name:'테스트 직원 B'}];
const legacy = {id:'legacy',empId:'first',date:'2026-12-05',hours:6.5,reason:'기존 특근'};

(async()=>{
  const browser = await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page = await browser.newPage({viewport:{width:1280,height:1024},timezoneId:'Asia/Seoul'});
    const errors = [];
    page.on('pageerror', error=>errors.push(error.message));
    page.on('dialog', dialog=>dialog.accept());
    await page.route('http://attendance.test/**', route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ko"><head><meta charset="utf-8"></head><body><main></main></body></html>'}));

    async function mount(){
      await page.goto('http://attendance.test/');
      await page.evaluate(markup=>{
        const template = document.createElement('template');
        template.innerHTML = markup;
        const panel = template.content.querySelector('#p-leaves');
        panel.classList.add('active');
        const employeeTable = document.createElement('table');
        employeeTable.append(template.content.querySelector('#emp-tbody'));
        employeeTable.hidden = true;
        document.querySelector('main').append(panel, employeeTable);
        panel.querySelector('#ww-record-month').value = '2026-12';
        panel.querySelector('#lv-cal-month').value = '2026-12';
        panel.querySelector('#lv-year-select').add(new Option('2026년', '2026'));
        window.testSaves = [];
        window.testToasts = [];
        window.gsSaveAppData = ()=>window.testSaves.push(JSON.parse(localStorage.getItem('dbmt_weekend_work')));
        window.toast = message=>window.testToasts.push(message);
      }, html);
      await page.addStyleTag({content:fs.readFileSync(path.join(root,'styles/main.css'),'utf8')});
      await page.addScriptTag({content:attendanceSource});
      await page.evaluate(()=>{renderEmployees();renderWeekendWorkRecords();renderLeaveCalendar();renderLeaves();});
    }

    await page.goto('http://attendance.test/');
    await page.evaluate(({employees,legacy})=>{
      localStorage.setItem('dbmt_employees', JSON.stringify(employees));
      localStorage.setItem('dbmt_weekend_work', JSON.stringify([legacy]));
    }, {employees,legacy});
    await mount();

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

    await mount();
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
    assert.deepEqual(errors, []);
    console.log('PASS: weekend overtime compatibility, inbound-only/mixed counts, validation, filters, summaries, save/reload, edit and delete');
  } finally {
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
