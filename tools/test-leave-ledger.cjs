// Synthetic data only. No ERP login, storage profile or network is used.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const L=require('../leave-ledger');
const base=path.join(__dirname,'..');
const dates=['2025-12-03','2026-04-12','2026-07-11','2026-10-08','2026-11-10','2026-12-12'];
const people=dates.map((hireDate,i)=>({id:'p'+i,name:'테스트'+i,hireDate,
  leaveBook:{rates:[{rate:12345,hours:8,from:hireDate}]}}));
const row=(i,date,days=1)=>({empId:'p'+i,id:i+'-'+date,date,days,type:days===1?'연차':'오전반차'});
const records=[row(1,'2026-06-01'),row(1,'2026-06-03'),row(1,'2026-06-05'),
  row(1,'2026-06-26',0.5),row(1,'2026-07-01'),row(1,'2026-08-01'),row(1,'2026-12-01'),
  row(1,'2027-01-14'),row(1,'2027-01-15'),row(2,'2026-11-04'),row(3,'2026-11-18'),
  row(3,'2026-12-05'),row(4,'2026-12-19')];
const deduct=[{id:'a',empId:'p1',month:'2026-06',days:2,dailyAmount:90000,amount:180000,unpaid:true}];
const at=(i,d)=>L.summary(people[i],records,deduct,d);
const jan='2027-01-01',dec='2026-12-31';
const all=(d,key)=>people.map((_,i)=>at(i,d)[key]);
assert.deepEqual(all(dec,'earned'),[13,8,5,2,1,0]);
assert.deepEqual(all(jan,'earned'),[15,11,7.5,3.5,2.5,1]);
assert.deepEqual(all(jan,'planned'),[0,3,6,9,10,11]);
assert.deepEqual(all(jan,'available'),[15,12.5,11.5,3.5,2.5,1]);
assert.equal(at(1,dec).used,4.5);
assert.equal(at(1,jan).used,0);
assert.equal(at(1,jan).reserved,2);
assert.equal(at(1,'2027-01-13').available,13.5);
assert.equal(at(1,'2027-01-18').available,13.5);
assert.equal(at(1,'2027-04-11').balance,15.5);
assert.equal(at(1,'2027-04-12').balance,11);
assert.equal(at(1,'2027-04-12').expired,4.5);
assert.equal(L.summary(people[1],records,[],dec).balance,1.5);
assert.equal(L.summary(people[1],records,[],jan).available,10.5);
assert.equal(L.summary(people[1],records,[{...deduct[0],unpaid:false}],jan).available,10.5);
assert.equal(L.summary(people[1],records,[{...deduct[0],days:12}],jan).conflict,true);
assert.equal(L.summary(people[1],[...records,{empId:'p1',date:'2026-07-09',days:0,type:'결근'}],deduct,dec).earned,7);
assert.equal(L.summary(people[1],[{empId:'p1',date:'2026',days:2.5}],[],dec).used,2.5);
assert.equal(L.price(1.5,{rate:8000,hours:5}),60000);
assert.equal(L.price(1,null),null);
assert.equal(L.fiscalGrant('2026-01-01',2027),15);
assert.equal(L.fiscalGrant('2024-01-01',2027),16);
assert.equal(L.fiscalGrant('2025-12-28',2026),1,'Do not reduce a prior year grant');
assert.equal(L.fiscalGrant('2026-12-08',2027),1);
assert.equal(L.fiscalGrant('2026-12-28',2027),0.5);
assert.equal(L.fiscalGrant('2026-12-28',2028),15);
assert.equal(L.fiscalGrant('2028-07-02',2029),7.5,'Exact half in a leap year');
const lateHire={id:'late',hireDate:'2026-12-28',leaveBook:{rates:[{rate:12000,hours:8,from:dec}]}};
const first=L.summary(lateHire,[],[],jan);
assert.equal(first.available,0.5);
assert.equal(first.planned,11);
assert.equal(L.summary(lateHire,[],[],'2027-01-28').earned,1.5);
assert.equal(L.summary(lateHire,[],[],'2027-12-31').earned,11.5);
assert.equal(L.summary(lateHire,[{empId:'late',date:jan,type:'오전반차',days:0.5}],[],jan).available,0);
assert.equal(L.payments(lateHire,first)[0].target,48000);
assert.equal(L.summary({...lateHire,leaveBook:{grants:{2027:1}}},[],[],jan).earned,1);
assert.equal(L.monthDate('2024-02-29',12),'2025-03-01');
assert.equal(L.monthDate('2026-01-31',1),'2026-03-01');
const sample=structuredClone(people[1]);
const due=L.payments(sample,at(1,dec))[0];
sample.leaveBook.payments=[{key:due.key,date:dec,amount:due.target}];
sample.leaveBook.rates.push({from:jan,rate:15000,hours:8});
assert.equal(L.payments(sample,at(1,dec))[0].delta,0);
assert.equal(L.payments(sample,at(1,'2027-01-18'))[0].delta,1.5*15000*8-due.target);
assert.equal(L.retirement(sample,records,deduct,dec).amount,0);
assert.equal(L.retirement(sample,records,deduct,'2027-04-13').extra,4);
assert.equal(L.retirement(sample,records,deduct,jan).view.used,0);
assert.equal(L.retirement({id:'t',hireDate:jan},[],[],'2027-02-01').amount,null);
console.log('Leave unit tests passed');

async function checkAttendanceRoster(page){
  const staff=[
    ['part','알바','2020-10-01'],['junior','기사','2023-01-01'],['prior','과장','2020-02-01','2025-12-31'],
    ['team','팀장','2019-01-01'],['recent','기사','2021-02-01','2026-04-15'],['rep','대표','2020-01-01'],
    ['senior',' 기사 ','2020-02-01'],['staff','사원','2020-04-01'],['lead','주임','2020-07-01']
  ].map(([id,position,hireDate,resignDate])=>({id,name:'QA-'+id,position,hireDate,resignDate}));
  await page.evaluate(rows=>{
    employees=rows;
    leaveRecs=[{id:'l',empId:'recent',date:'2026-02-02',days:1,type:'연차'}];
    weekendWorkRecs=[{id:'w',empId:'recent',date:'2026-03-07',hours:4}];
    leaveDeductRecs=[{id:'d',empId:'recent',month:'2026-04',days:1,dailyAmount:90000,amount:90000}];
    empSort('name');
    renderLeaves();
  },staff);
  const include=page.locator('#lv-include-retired');
  const active=['rep','lead','team','staff','senior','junior','part'];
  const withRecent=['rep','lead','team','staff','senior','recent','junior','part'];
  const roster=()=>page.locator('#lv-summary-tbody tr td:first-child').evaluateAll(cells=>
    cells.map(cell=>cell.innerText.split('\n')[0].trim().slice(3)));
  const months=async()=>(await page.locator('#lv-summary-thead th').allTextContents()).filter(text=>/^\d+월$/.test(text));
  const payOrder=()=>page.locator('#leave-pay-body [data-emp]').evaluateAll(buttons=>
    [...new Set(buttons.map(b=>b.dataset.emp))]);
  await page.selectOption('#lv-year-select','2026');
  assert.equal(await include.isChecked({timeout:4000}),false);
  assert.deepEqual(await roster(),active);
  assert.deepEqual(await months(),[]);
  assert.deepEqual(await payOrder(),active);
  await include.check();
  assert.deepEqual(await roster(),withRecent);
  assert.match(await page.locator('#lv-summary-tbody').innerText(),/퇴사\s*2026-04-15/);
  assert.deepEqual(await months(),['2월','3월','4월']);
  assert.deepEqual(await payOrder(),active,'The roster toggle must not change pay eligibility');
  for(const id of ['lv-emp','ww-emp','ld-emp','lv-record-emp','ww-record-emp','ld-record-emp']){
    assert.deepEqual(await page.locator('#'+id).evaluate(sel=>Array.from(sel.options,o=>o.value).filter(Boolean)),active,id);
  }
  await page.selectOption('#lv-year-select','2025');
  assert.ok(await include.isChecked());
  assert.deepEqual(await roster(),['rep','prior',...active.slice(1)]);
  assert.deepEqual(await payOrder(),['rep','prior',...withRecent.slice(1)],'Pay eligibility still follows the as-of date');
  await include.uncheck();
  assert.deepEqual(await roster(),active);
  await page.evaluate(()=>{
    const date='2026-03-07';
    document.getElementById('lv-cal-month').value='2026-03';
    leaveRecs=[{id:'a',empId:'part',date,days:1,type:'연차'},{id:'b',empId:'rep',date,days:1,type:'연차'}];
    weekendWorkRecs=['junior','senior'].map(empId=>({id:empId,date,empId,hours:3}));
    renderLeaveCalendar();
  });
  const dayNames=await page.locator('#leave-calendar td div[title]').evaluateAll(tags=>tags.map(t=>t.title.split(' - ')[0]));
  assert.deepEqual(dayNames,['QA-rep','QA-senior','QA-junior','QA-part']);
  assert.deepEqual(await page.evaluate(()=>employees.map(e=>e.id)),staff.map(e=>e.id),'Sorting must preserve source data order');
  console.log('Attendance roster, position and hire-date order, selected-year retirees and active-only controls passed');
}

async function checkBatch(page){
  const fixture=['2024-02-01','2024-05-01','2023-03-01','2025-12-03','2026-07-09']
    .map((hireDate,i)=>({name:'테스트'+i,id:'batch'+i,hireDate,position:'사원',
      leaveBook:{rates:[{from:'2026-01-01',rate:12000,hours:8},{from:jan,rate:15000,hours:8}]}}));
  const payDay='2027-01-05';
  const plan=(staff=fixture,day=payDay)=>L.batchPlan(staff,[],[],2026,day,payDay);
  const due=plan().groups;
  assert.equal(due.length,4);
  assert.equal(due.flatMap(g=>g.items).length,5);
  assert.equal(plan(fixture,dec).groups.length,1,'No advances on the expiry date');
  const sample=structuredClone(fixture[0]);
  const item=due[0].items[0];
  sample.leaveBook.payments=[{key:item.key,amount:60000,date:'2027-01-02'}];
  assert.equal(plan([sample]).groups[0].total,item.target-60000);
  assert.equal(plan([sample],jan).groups.length,0,'A later payment requires review');
  assert.equal(plan([{...sample,resignDate:dec}]).groups.length,0);
  assert.deepEqual(plan([{...sample,leaveBook:{}}]).review,[sample.name]);
  const sum=due.reduce((n,g)=>n+g.total,0);
  const money=n=>n.toLocaleString('ko-KR')+'원';
  await page.clock.setFixedTime(new Date(dec+'T12:00:00+09:00'));
  await page.evaluate(rows=>{
    employees=rows;leaveRecs=[];leaveDeductRecs=[];
    window.DBMTAuth.getSessionToken=()=> 'fixture';
    window.calls=[];
    window.sbRpc=async (name,body)=>{
      window.calls.push({name,body});
      if(window.failBatch)throw new Error('test failure');
      return {ok:true,count:body.p_changes.flatMap(g=>g.entries).length};
    };
    window.confirm=()=>window.approved;
    renderEmployees();renderLeaves();
  },fixture);
  const ui=s=>page.locator('#lp-batch-'+s);
  const open=()=>ui('open').click({timeout:4000});
  const calls=()=>page.evaluate(()=>window.calls.length);
  await open();
  assert.equal(await ui('date').inputValue(),payDay);
  assert.equal(await ui('count').innerText(),'4명 · 5건');
  assert.equal(await ui('total').innerText(),money(sum));
  assert.equal(await ui('save').isDisabled(),true);
  assert.equal(await calls(),0);
  await ui('cancel').click();
  await page.clock.setFixedTime(new Date(payDay+'T12:00:00+09:00'));
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await open();
  assert.equal(await ui('year').inputValue(),'2026');
  await ui('year').selectOption('2027');
  assert.equal(await ui('save').isDisabled(),true);
  await ui('year').selectOption('2026');
  await ui('all').uncheck();
  assert.equal(await ui('save').isDisabled(),true);
  await ui('list').getByLabel('테스트3').check();
  assert.equal(await ui('count').innerText(),'1명 · 2건');
  assert.equal(await ui('total').innerText(),money(due[3].total));
  await ui('all').check();
  await ui('save').click();
  assert.equal(await calls(),0,'Declining confirmation must not save');
  await page.evaluate(()=>{window.approved=true;employees[0].name='이름 변경';});
  await ui('save').click();
  assert.equal(await calls(),0,'A stale preview cannot save');
  await page.evaluate(()=>window.failBatch=true);
  await ui('save').click();
  assert.equal(await calls(),1);
  assert.equal(await page.evaluate(()=>employees.some(e=>e.leaveBook.payments)),false);
  await page.evaluate(()=>window.failBatch=false);
  await open();
  for(const width of [1440,375]){
    await page.setViewportSize({width,height:width===375?760:940});
    const modal=page.locator('#lp-batch');
    assert(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth));
    if(process.env.LEAVE_TEST_SHOTS)await modal.screenshot({path:path.join(process.env.LEAVE_TEST_SHOTS,'batch-'+width+'.png')});
  }
  await page.setViewportSize({width:1440,height:940});
  await ui('save').click();
  const saved=await page.evaluate(()=>({call:window.calls.at(-1),rows:employees}));
  assert.equal(await calls(),2);
  assert.equal(saved.call.name,'dbmt_erp_record_leave_batch');
  assert.equal(saved.call.body.p_date,payDay);
  assert.equal(saved.call.body.p_changes.length,4);
  const checks=saved.rows.flatMap(e=>e.leaveBook.payments||[]);
  assert.equal(checks.length,5);
  assert(checks.every(p=>p.terms.rate===12000 && p.date===payDay && p.type==='정산'));
  assert.equal(checks.reduce((s,p)=>s+p.amount,0),sum);
  assert.equal(plan(saved.rows).groups.length,0);
  assert.deepEqual(saved.rows[4],fixture[4]);
  await open();
  assert.equal(await ui('save').isDisabled(),true);
  await ui('cancel').click();
  await page.evaluate(()=>{window.DBMTAuth.can=(menu,action)=>action==='view';renderLeaves();});
  assert.equal(await ui('open').isVisible(),false);
  console.log('Batch preview, expiry dates, selection, stale data, permissions, failure and payment history passed');
}

async function browserTest(){
  const {chromium}=require('playwright');
  const browser=await chromium.launch({channel:process.env.TEST_BROWSER||'msedge',headless:true});
  try{
    const page=await browser.newPage({timezoneId:'Asia/Seoul',viewport:{width:1440,height:940}});
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('dialog',d=>d.accept(d.type()==='prompt'?'테스트':undefined));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!=='http://localhost')return route.abort();
      if(url.pathname==='/m02-auth.js')return route.fulfill({contentType:'application/javascript',body:''});
      const file=path.resolve(base,'.'+url.pathname);
      if(!file.startsWith(base+path.sep)||!fs.existsSync(file))return route.abort();
      return route.fulfill({path:file});
    });
    await page.clock.setFixedTime(new Date(dec+'T23:59:51+09:00'));
    await page.goto('http://localhost/index.html',{waitUntil:'domcontentloaded'});
    await page.evaluate(({people,records,deduct})=>{
      // Mock session and persistence for the local fixture, never load a real session.
      window.DBMTAuth={can:()=>true,isPersonal:()=>false,getSessionToken:()=>'',auditIdentity:()=>({userName:'테스트'})};
      window.gsSaveAppData=()=>{};
      window.queueAppDataChangeDetail=()=>{};
      window.toast=message=>window.testToast=message;
      employees=people; leaveRecs=records; leaveDeductRecs=deduct;
      weekendWorkRecs=[];
      document.body.append(document.getElementById('p-leaves'));
      document.getElementById('p-leaves').classList.add('active');
      const css=document.createElement('style');
      css.textContent='body> :not(#p-leaves):not(script){display:none!important}#p-leaves{display:block!important;position:relative;z-index:10}';
      document.head.append(css);
      renderEmployees();renderLeaves();
    },{people,records,deduct});
    assert.deepEqual(errors,[]);
    const value=id=>page.locator('#'+id).inputValue();
    const click=async selector=>page.locator(selector).first().click({timeout:4000});
    const act=a=>click('[data-action="'+a+'"]');
    const detail=()=>click('[data-emp="p1"]');
    assert.equal(await value('lv-asof'),dec);
    await detail();
    await act('pay');
    assert.equal(await page.evaluate(()=>employees[1].leaveBook.payments[0].amount),due.target);
    await act('close');
    assert.equal(await page.evaluate(()=>LeaveUI.unlocked('p1','2026-06-04')),false);
    await act('dismiss');
    await click('button[onclick="LeaveUI.preview()"]');
    assert.equal(await value('lv-asof'),jan);
    assert.match(await page.locator('#lv-summary-tbody tr').nth(1).innerText(),/12\.5일/);
    const halfRow=page.locator('#lv-summary-tbody tr').filter({hasText:'테스트2'}).locator('td');
    assert.equal(await halfRow.nth(2).innerText(),'7.5일');
    assert.equal(await halfRow.nth(7).innerText(),'11.5일');
    await page.clock.setFixedTime(new Date(jan+'T00:00:10+09:00'));
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    assert.equal(await value('lv-year-select'),'2027');
    assert.match(await page.locator('#emp-tbody').textContent(),/12\.5일/);
    await page.clock.setFixedTime(new Date('2027-03-15T10:00:00+09:00'));
    await page.selectOption('#lv-year-select','2026');
    assert.equal(await value('lv-asof'),dec);
    assert.match(await page.locator('#lv-summary-tbody tr').nth(1).innerText(),/8일/);
    await detail();await act('unlock');await act('dismiss');
    await page.evaluate(()=>{editLeaveDeduction('a');document.getElementById('ld-unpaid').checked=false;saveLeaveDeduction();});
    assert.equal(await page.evaluate(()=>LeaveUI.ledger(employees[1],'2026-12-31').used),6.5);
    await page.evaluate(()=>editLeaveDeduction('a'));
    await page.check('#ld-unpaid');
    await page.check('#ld-by-month');
    await click('#ld-save-btn');
    assert.equal(await page.evaluate(()=>LeaveUI.ledger(employees[1],'2027-01-01').available),12.5);
    await page.evaluate(()=>editLeaveDeduction('a'));
    await page.uncheck('#ld-by-month');
    await page.check('#ld-unpaid');
    await page.locator('#ld-links input').nth(0).check();
    await page.locator('#ld-links input').nth(1).check();
    await click('#ld-save-btn');
    assert.equal(await page.evaluate(()=>LeaveUI.ledger(employees[1],'2026-12-31').used),4.5);
    await detail();
    await act('today');
    await page.fill('#lp-rate','13700.25');
    await act('rate');
    assert.equal(await page.evaluate(()=>DBMTLeave.termsAt(employees[1],localDateString()).rate),13700.25);
    assert.equal(await page.evaluate(()=>DBMTLeave.termsAt(employees[1],'2026-12-31').rate),12345);
    await act('dismiss');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('dbmt_employees'))[1].leaveBook.payments.length),1);
    await page.evaluate(()=>{editEmployee('p1');saveEmployee();});
    assert.equal(await page.evaluate(()=>employees[1].leaveBook.payments.length),1);
    await page.evaluate(()=>{employees[2].leaveBook={};openResignModal('p2')});
    assert.equal(await value('rs-leavepay'),'');
    await page.evaluate(()=>{saveResignation();closeResignModal()});
    assert.equal(await page.evaluate(()=>!!employees[2].resignDate),false);
    await page.evaluate(()=>openResignModal('p1'));
    assert.ok(await value('rs-leavepay'));
    assert.equal(await page.evaluate(()=>document.getElementById('rs-leavepay').readOnly),true);
    await page.evaluate(()=>closeResignModal());
    await checkAttendanceRoster(page);
    await checkBatch(page);
    await page.evaluate(()=>{window.DBMTAuth.can=()=>false;LeaveUI.sessionChanged()});
    assert.equal(await page.locator('#leave-pay-body tr').count(),0);
    assert.deepEqual(errors,[]);
    console.log('ERP DOM rollover / settlement / unpaid / retirement passed');
  }finally{await browser.close();}
}
if(process.argv.includes('--browser'))browserTest().catch(e=>{console.error(e);process.exitCode=1;});
