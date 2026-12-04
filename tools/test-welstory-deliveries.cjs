/* Fictional center shipments, including rows without any SKU/spec mapping. */
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

function shipment(id, trader, date, extra = {}){
  return {id, type:'출고', trader, date, product:'가상 제품 '+id, lot:'LOT-'+id,
    price:1250, weight:10, boxCount:1, amount:12500, ...extra};
}

const transactions = [
  shipment('month', '삼성(용인센터)', '2026-11-30', {boxCount:null, amount:12345}),
  shipment('gimhae', '삼성웰스토리（ 김해센터 ）', '2026-11-30', {weight:2.35}),
  shipment('weekend', '삼성(광주센터)', '2026-12-04'),
  shipment('pyeongtaek', '삼성(평택센터)', '2026-12-01'),
  shipment('osan', '삼성(오산센터)', '2026-12-01'),
  shipment('waegwan', '삼성(왜관센터)', '2026-12-01'),
  shipment('year', '삼성(김해센터)', '2026-12-31'),
  shipment('leap', '삼성(김해센터)', '2024-02-28'),
  shipment('new-center', '삼성(인천센터)', '2026-12-01'),
  shipment('other', '일반업체', '2026-11-30'),
  shipment('similar', '가상삼성(용인센터)물류', '2026-11-30'),
  shipment('unclear', '삼성웰스토리', '2026-11-30'),
  shipment('receipt', '삼성(용인센터)', '2026-12-01', {type:'입고'}),
  shipment('transfer', '삼성(용인센터)', '2026-12-01', {type:'재고이동'}),
  shipment('deleted', '삼성(용인센터)', '2026-12-01', {deleted_at:'2026-12-01'}),
  shipment('legacy-deleted', '삼성(용인센터)', '2026-12-01', {deletedAt:'2026-12-01'}),
  shipment('provisional', '삼성(용인센터)', '2026-12-01', {_pdaProvisional:true}),
  shipment('production', '삼성(용인센터)', '2026-12-01', {_isProdOut:true}),
  shipment('invalid-date', '삼성(용인센터)', '2026-02-30')
];

require('../ledger-model.js');
require('../welstory-model.js');
require('../welstory-delivery-model.js');
const model = globalThis.DBMTWelstoryDeliveryModel;
const weekdays = ['2026-12-03','2026-12-04','2026-12-05','2026-12-06','2026-12-07'];
const standardWeek = ['2026-12-04','2026-12-05','','2026-12-07','2026-12-08'];
const gimhaeWeek = ['2026-12-05','2026-12-07','','2026-12-08','2026-12-09'];
const weeklyShipments = model.centerNames.flatMap(center=>weekdays.map(date=>
  shipment(center+'-'+date,'삼성('+center+')',date)));
const week = model.prepare(weeklyShipments);
for(const center of model.centerNames){
  assert.deepEqual(week.filter(row=>row.center===center).map(row=>row.deliveryDate),
    center==='김해센터' ? gimhaeWeek : standardWeek, center+' weekly intake and delivery dates');
}
const oneDay = (basis,date,center='')=>model.report(week,{basis,from:date,to:date,center});
assert.equal(oneDay('ship','2026-12-05').rows.length,6,'Keep all Saturday factory shipments in the shipment ledger');
assert.equal(oneDay('delivery','2026-12-06').rows.length,0,'Samsung has no Sunday customer delivery');
assert.equal(oneDay('delivery','2026-12-07').rows.length,6);
assert.equal(oneDay('delivery','2026-12-07').weight,60,'Saturday exceptions must not enter the delivery total');
assert.equal(oneDay('delivery','2026-12-07','김해센터').rows[0].shipDate,'2026-12-04');

const original = structuredClone(transactions);
const rows = model.prepare(transactions);
const projected = Object.fromEntries(rows.map(r=>[r.id, [r.center, r.shipDate, r.deliveryDate]]));
assert.deepEqual(projected, {
  month:['용인센터','2026-11-30','2026-12-01'], gimhae:['김해센터','2026-11-30','2026-12-02'],
  weekend:['광주센터','2026-12-04','2026-12-05'], pyeongtaek:['평택센터','2026-12-01','2026-12-02'],
  osan:['오산센터','2026-12-01','2026-12-02'], waegwan:['왜관센터','2026-12-01','2026-12-02'],
  year:['김해센터','2026-12-31','2027-01-02'], leap:['김해센터','2024-02-28','2024-03-01'],
  'new-center':['인천센터','2026-12-01','2026-12-02']
});
assert.deepEqual(transactions, original, 'Reconciliation must preserve the original outbound transactions');

const report = (basis, from, to, center='')=>model.report(rows,{basis,from,to,center});
const firstDay = report('delivery','2026-12-01','2026-12-01');
assert.deepEqual(firstDay.rows.map(r=>r.id), ['month']);
assert.equal(firstDay.rows[0].product, '가상 제품 month');
assert.equal(firstDay.rows[0].boxCount, null);
assert.equal(firstDay.unknownBoxes,1);
assert.equal(firstDay.amount,12345,'Use the recorded outbound amount for comparison');
assert.equal(report('ship','2026-12-01','2026-12-01').rows.length,4);
const gimhae = report('delivery','2026-12-01','2026-12-03','김해센터');
assert.deepEqual(gimhae.rows.map(r=>r.id),['gimhae']);
assert.equal(gimhae.weight,2.35);
assert.equal(gimhae.boxes,1);
const unpaid = model.prepare([shipment('free','삼성(용인센터)','2026-11-30',{amount:0})]);
assert.equal(unpaid[0].amount,0);
const amountRedacted = model.prepare([shipment('redacted','삼성(용인센터)','2026-11-30',{amount:null,price:null})]);
assert.equal(amountRedacted[0].amount,null);
assert.equal(model.report([...unpaid,...amountRedacted],{basis:'delivery',from:'2026-12-01',to:'2026-12-01',center:''}).amount,null);

async function browserCheck(){
  const { chromium } = require('playwright');
  const browser = await chromium.launch({headless:true, executablePath:process.env.CHROME_PATH ||
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page = await browser.newPage({viewport:{width:1280,height:900},timezoneId:'Asia/Seoul'});
    await page.clock.setFixedTime(new Date('2026-12-04T03:00:00Z'));
    const errors=[];
    page.on('pageerror', error=>errors.push(error.message));
    await page.setContent('<main class="tab-panel active" id="p-welstory-deliveries"></main>');
    await page.evaluate(records=>{
      window.allowed=true;
      window.showMoney=false;
      window.session='qa';
      window.DBMTAuth={getSessionToken:()=>window.session,isPersonal:()=>true,
        can:(menu,action)=>window.allowed && action==='view' && (menu==='welstory_management' || menu==='transactions' && window.showMoney)};
      window.activePageId=()=>'p-welstory-deliveries';
      window.calls=[];
      window.sbRpc=async(name,args)=>{
        window.calls.push({name,args});
        if(name!=='dbmt_erp_get_welstory_deliveries' || args.p_token!==window.session)throw Error('Unexpected request');
        if(window.suspendRead) await new Promise(resolve=>{window.resumeRead=resolve;});
        return {ok:true,transactions:records.filter(row=>row.date>=args.p_from && row.date<=args.p_to)};
      };
    },[...transactions,...weeklyShipments,
      shipment('month-friday','삼성(김해센터)','2027-01-29')]);
    for(const file of ['ledger-model.js','welstory-model.js','welstory-delivery-model.js','welstory-deliveries.js']){
      await page.addScriptTag({path:path.join(root,file)});
    }
    await page.evaluate(()=>DBMTWelstoryDeliveries.open());
    const control = name=>page.locator(`[data-wd="${name}"]`);
    const visibleRows = control('rows');
    const detail = lot=>visibleRows.getByText(lot,{exact:true});
    await detail('LOT-month').waitFor();
    await detail('LOT-gimhae').waitFor();
    assert.equal(await control('basis').inputValue(),'delivery');
    assert.equal(await control('from').inputValue(),'2026-12-01');
    assert.equal(await control('amount-heading').isVisible(),false);
    const initial = await page.evaluate(()=>window.calls[0].args);
    assert.ok(initial.p_from <= '2026-11-29','December lookup includes November shipments to Gimhae');
    await control('center').selectOption('김해센터');
    await detail('LOT-month').waitFor({state:'hidden'});
    const gimhaeRow = visibleRows.locator('tr').filter({hasText:'LOT-gimhae'});
    assert.match(await gimhaeRow.innerText(),/2026[-./]11[-./]30/);
    assert.match(await gimhaeRow.innerText(),/2026[-./]12[-./]02/);
    await control('basis').selectOption('ship');
    await detail('LOT-gimhae').waitFor({state:'hidden'});
    await page.waitForFunction(()=>window.calls.at(-1).args.p_from==='2026-12-01');
    await control('center').selectOption('');
    await detail('LOT-osan').waitFor();
    const saturdayShipment = visibleRows.locator('tr').filter({hasText:'LOT-김해센터-2026-12-05'});
    assert.match(await saturdayShipment.innerText(),/센터 입고일 확인/);
    await control('basis').selectOption('delivery');
    await detail('LOT-month').waitFor();
    await page.evaluate(()=>{window.showMoney=true; return DBMTWelstoryDeliveries.open();});
    assert.equal(await control('amount-heading').isVisible(),true);
    assert.match(await visibleRows.locator('tr').filter({hasText:'LOT-month'}).innerText(), /12,345/);
    const callsBefore = await page.evaluate(()=>window.calls.length);
    await control('from').fill('2027-01-01');
    assert.match(await control('status').innerText(), /시작일과 종료일/);
    assert.equal(await page.evaluate(()=>window.calls.length),callsBefore);
    await control('from').fill('2026-12-01');
    await detail('LOT-month').waitFor();
    await control('to').fill('2027-02-01');
    await control('from').fill('2027-02-01');
    await detail('LOT-month-friday').waitFor();
    await page.waitForFunction(()=>{
      const {p_from,p_to} = window.calls.at(-1).args;
      return p_from==='2027-01-29' && p_to==='2027-02-01';
    });
    assert.equal(await visibleRows.locator('tr').count(),1,'Monday customer-date lookup includes the previous month’s Friday shipment to Gimhae');
    assert.match(await visibleRows.innerText(),/2027-02-01/);
    await page.evaluate(()=>{window.suspendRead=true; window.oldRead=DBMTWelstoryDeliveries.open();});
    await page.waitForFunction(()=>typeof window.resumeRead==='function');
    await page.evaluate(async()=>{
      window.session='next'; window.allowed=false; DBMTWelstoryDeliveries.applyPermissions();
      window.resumeRead(); await window.oldRead;
    });
    await detail('LOT-month-friday').waitFor({state:'hidden'});
    assert.equal(await visibleRows.locator('tr').count(),0);
    assert.deepEqual(await page.evaluate(()=>[...new Set(window.calls.map(call=>call.name))]),['dbmt_erp_get_welstory_deliveries']);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
}
browserCheck().then(()=>console.log('PASS: center intake and delivery weekdays, Saturday exceptions, Monday lookback across months, posted rows and totals, and date/center filters.'))
  .catch(error=>{console.error(error);process.exitCode=1;});
