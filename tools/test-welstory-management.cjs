// Fictional inventory and a stub RPC exercise the production report, editor and permission changes.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const repo=path.resolve(__dirname,'..');
require('../ledger-model.js');
require('../stock-ledger.js');
require('../welstory-model.js');
const product={id:'p',name:'목전지(작업)',productCode:'QA1',origin:'미국산',kind:'제품'};
const spec=(id,variant)=>({id,trader:'가상급식',material:'목전지('+variant+')',cutting_spec:variant,
  sales_product_id:'p',sales_product_name:product.name,preset:'가상급식('+variant+')',aliases:[],
  monthly_usage:100,price_kg:6000,price_box:60000,mapping_revision:1,sales_rep:'가상담당',rep_revision:1});
const specs=[spec('spicy','제육'),spec('rib','갈비'),{...spec('unmapped','큐브'),trader:'다른가상업체',
  sales_product_id:'',sales_product_name:'',preset:'',mapping_revision:0}];
const tx=(id,type,source,weight,memo,other={})=>({id,type,date:'2026-12-01',product:product.name,labelProductId:'p',
  stockRowId:source,stockLocation:'가공장',lot:'SAMEL0T',weight,stockNote:memo,boxCount:1,price:2000,...other});
const sale=(id,source,kg,memo,extra={})=>tx(id,'출고',source,kg,memo,{trader:'삼성(평택센터)',...extra});
const ledger=[
  tx('in1','생산입고','src1',80,'가상  급식 ( 제육 )',{welstorySpecId:'spicy'}),
  tx('in2','생산입고','src2',60,'12월 가상급식(갈비) 납품분'),
  tx('in3','생산입고','src3',20,'가상급식제육'),
  sale('s1','src1',15,'가상 급식 ( 제육 )'),
  sale('s2','src2',6,'12월 가상급식(갈비) 납품분'),
  sale('s3','src2',5,'가상급식(갈비)',{trader:'일반 판매처'}),
  sale('s4','src2',3,'가상급식(갈비)',{date:'2026-11-30'}),
  sale('s5','src3',2,'가상급식제육'),
  sale('s1','src1',15,'가상 급식 ( 제육 )'),
  sale('deleted','src1',9,'가상급식(제육)',{deletedAt:'2026-12-02'}),
  sale('draft','src1',9,'가상급식(제육)',{_pdaProvisional:true}),
  tx('move','재고이동','src1',10,'',{date:'2026-12-02',fromLocation:'가공장',toLocation:'물류창고'})
];
const snapshot={ok:true,products:[product,{id:'p2',name:product.name,productCode:'QA2',origin:'스페인산',kind:'제품'}],specs,ledger};
function calculate(data,month='2026-12',today='2026-12-02'){
  const model=DBMTWelstoryModel.prepare(data),report=DBMTWelstoryModel.report(model,month,today);
  return {model,report,line:id=>report.rows.find(r=>r.spec.id===id)};
}
const {line,report}=calculate(snapshot);
assert.equal(line('spicy').sales,1500);
assert.equal(line('spicy').stock,6500);
assert.equal(line('spicy').stockRows.length,2);
assert.equal(line('rib').stock,4600);
assert.equal(line('rib').sales,600);
assert.equal(report.issues.length,1);
assert.equal(report.issues[0].memo,'가상급식제육');
assert.equal(report.issues[0].stock,1800);
assert.equal(report.issues[0].sales,200);
const changed=structuredClone(snapshot);
changed.specs[0].aliases.push('가상급식제육');
assert.equal(calculate(changed).line('spicy').stock,8300);
assert.equal(calculate(changed).line('spicy').sales,1700);
assert.equal(calculate(changed,'2026-11').line('rib').stock,4600);
assert.equal(calculate(changed,'2026-11').line('rib').sales,300);
const legacy=structuredClone(snapshot);
legacy.ledger=[tx('in','생산입고','legacy',12,'가상급식(제육)',{labelProductId:''}),
  sale('out','legacy',1,'가상급식(제육)',{labelProductId:''})];
assert.equal(calculate(legacy).line('spicy').sales,0,'same-name SKU without identifiers remains unresolved');
legacy.ledger[0].origin='미국산';
assert.equal(calculate(legacy).line('spicy').sales,100);
const tagged=structuredClone(snapshot);
tagged.ledger=[tx('r','생산입고','src',10,'표준 비고 이전 값',{welstorySpecId:'spicy'}),
  sale('s','src',1,'출고 전 메모',{welstorySpecId:'rib'})];
assert.equal(calculate(tagged).line('spicy').stock,900);
assert.equal(calculate(tagged).line('rib').sales,100,'recorded sale has its own historical classification');
tagged.ledger[1].labelProductId='p2';
assert.equal(calculate(tagged).line('rib').sales,0,'a conflicting sale SKU must not override its source');
const pooled=structuredClone(snapshot);
pooled.ledger=[tx('li1','입고','',10,'가상급식(제육)'),tx('li2','입고','',20,'가상급식(갈비)')];
assert.equal(calculate(pooled).line('spicy').stock,0,'mixed notes within a legacy aggregate must not attribute its entire stock to one spec');
assert.equal(calculate(pooled).report.issues[0].stock,3000);

const mixedMemo='가상급식(제육) / 가상급식(갈비) 납품';
const substringSpecs=[
  {...specs[0],aliases:['구형제육']},
  specs[1],
  {...spec('secondSku','제육'),sales_product_id:'p2'}
];
function checkMemo(memo,expected,{rules=substringSpecs,metadata={},ambiguous=false}={}){
  const data={...snapshot,specs:rules,ledger:[
    tx('in','생산입고','source',10,memo,metadata),
    sale('out','source',2,memo,metadata)
  ]};
  const {report}=calculate(data);
  for(const row of report.rows){
    const selected=row.spec.id===expected;
    assert.deepEqual([row.stock,row.sales],selected?[800,200]:[0,0],memo+' / '+row.spec.id);
  }
  const issues=report.issues.map(i=>[i.ambiguous,i.stock,i.sales]);
  assert.deepEqual(issues,expected?[]:[[ambiguous,800,200]],memo);
}
checkMemo('12월 가상 급식（ 제육 ） 납품분','spicy');
checkMemo('12월 가상급식(제육) 납품분','secondSku',{metadata:{labelProductId:'p2'}});
checkMemo('12월 구형제육 납품분',null);
checkMemo(mixedMemo,null,{ambiguous:true});
checkMemo(mixedMemo,'rib',{metadata:{welstorySpecId:'rib'}});
checkMemo(mixedMemo,'rib',{rules:[specs[0],{...specs[1],aliases:[mixedMemo]}]});
checkMemo('가상급식(갈비)','rib',{rules:[{...specs[0],preset:'가상급식'},specs[1]]});
console.log('PASS: normalized standard memo substring, exact aliases, overlapping rules, explicit selection, SKU scoping, remaining stock and monthly center deliveries.');

const sharedSnapshot={...snapshot,specs:[
  {...spec('pasta','큐브'),trader:'파스타119',preset:'큐브',presets:['큐브','공용 절단'],aliases:['구규격']},
  {...spec('bean','큐브'),trader:'빈쿨룸',preset:'빈쿨룸',presets:['빈쿨룸','큐 브','공용 절단'],aliases:['구규격']},
  {...spec('other','큐브'),trader:'다른 거래처',sales_product_id:'p2',preset:'큐브'}
],ledger:[
  tx('a','생산입고','a',50,'큐브',{welstorySpecId:'pasta'}),
  tx('b','생산입고','b',20,'20mm 큐브 공용절단 추가'),
  tx('c','생산입고','c',14,'빈쿨룸'),
  tx('d','입고','d',2,'구규격'),
  sale('a-out','a',8,'큐브',{welstorySpecId:'pasta'}),
  sale('b-out','b',3,'20mm 큐브 공용절단 추가',{trader:'빈쿨룸'}),
  sale('b-center','b',1,'20mm 큐브 공용절단 추가'),
  tx('move-a','재고이동','a',10,'',{date:'2026-12-02',fromLocation:'가공장',toLocation:'물류창고'})
]};
const shared=calculate(sharedSnapshot);
assert.deepEqual(shared.report.issues.map(i=>[i.stock,i.sales]),[[0,100]],'A shared memo alone cannot identify a center shipment customer');
assert.deepEqual([shared.line('pasta').stock,shared.line('bean').stock,shared.line('other').stock],[6000,7400,0]);
assert.deepEqual([shared.line('pasta').sales,shared.line('bean').sales],[800,300]);
assert.deepEqual([shared.line('pasta').usage.total,shared.line('bean').usage.total],[800,300]);
assert.equal(shared.line('pasta').stockRows.length,4,'Both locations once, plus one partial match and one exact alias');
assert(shared.line('bean').sharedStock && shared.line('pasta').sharedStock);
const editedSnapshot={...sharedSnapshot,ledger:[
  tx('e','생산입고','e',30,'빈쿨룸',{_stockNoteEdited:true,_stockNoteBeforeEdit:'큐브',_welstorySpecIdBeforeEdit:'pasta'}),
  sale('old','e',5,''),sale('new','e',2,'빈쿨룸',{_stockNoteEdited:true})
]};
const edited=calculate(editedSnapshot);
assert.deepEqual([edited.line('pasta').stock,edited.line('bean').stock],[0,2300]);
assert.deepEqual([edited.line('pasta').sales,edited.line('bean').sales],[500,200]);
const cleared=calculate({...sharedSnapshot,ledger:[tx('clear','입고','clear',1,'',{_stockNoteEdited:true,note:'큐브'})]});
assert.deepEqual([cleared.line('pasta').stock,cleared.line('bean').stock],[0,0]);
console.log('PASS: shared memo and alias, multiple matches per receipt, original production selection, separate sales, edits and cleared notes.');

const wholeSku=structuredClone(snapshot);
wholeSku.products.push({...product,id:'raw',kind:'원료육'});
wholeSku.specs.push({...spec('all','전체재고'),preset:'',aliases:['가상급식제육']},
  {...spec('all2','다른 납품처'),trader:'가상거래처2',preset:''});
wholeSku.ledger.push(
  tx('unmarked','생산입고','src4',9,''),
  sale('historical','src4',2,'',{welstorySpecId:'all'}),
  sale('unspecified','src4',1,''),
  tx('adjust','재고조정','adjust-only',-3,''),
  tx('raw-in','입고','other-item',100,'',{labelProductId:'raw'})
);
const whole=calculate(wholeSku);
// Three existing sources contribute 65, 46 and 18 kg. Unmarked stock adds 6 kg,
// and an independent negative adjustment takes 3 kg off the on-hand total.
for(const id of ['all','all2']){
  const row=whole.line(id);
  assert.equal(row.stock,13200,id+' includes all locations, notes and signed balances for its SKU');
  assert.equal(row.stockRows.reduce((kg,r)=>kg+r.stock,0),132,'detail and overview agree');
  assert(row.stockRows.some(r=>r.stock===-3),'negative adjustment without a receipt still belongs to the registered SKU');
  assert.equal(calculate(wholeSku,'2026-11').line(id).stock,13200);
}
assert.equal(whole.line('all').sales,400,'only alias-linked and historically tagged deliveries');
assert.equal(whole.line('all2').sales,0,'a blank preset cannot capture unassigned center shipments');
assert.equal(whole.line('spicy').stock,6500);
assert.equal(whole.line('rib').stock,4600);
assert.equal(whole.line('rib').sales,600);
const legacyPool={...wholeSku,ledger:structuredClone(pooled.ledger)};
assert.equal(calculate(legacyPool).line('all').stock,3000,'one legacy SKU can have several delivery memos');
legacyPool.ledger[1].labelProductId='raw';
assert.equal(calculate(legacyPool).line('all').stock,0,'a legacy bucket containing contradictory SKU IDs must not be assigned to either item');

const shipment=(id,date,kg,variant='제육')=>sale(id,id,kg,'가상급식('+variant+')',{date});
const usageSnapshot={...snapshot,specs:[...specs,spec('old','과거'),spec('future','예정')],ledger:[
  shipment('opening','2026-10-03',40.11),shipment('closing','2026-12-02',20.02),
  shipment('zero','2026-10-01',0,'갈비'),
  shipment('new','2026-11-23',30,'갈비'),shipment('repeat','2026-12-02',10,'갈비'),
  shipment('tomorrow','2026-12-03',900),shipment('later','2026-12-16',400,'예정'),
  shipment('outside','2026-10-02',9,'과거'),shipment('unknown','2026-12-01',300,'미연결')
]};
const usageReport=calculate(usageSnapshot);
assert.equal(usageReport.report.period.start,'2026-10-03');
assert.equal(usageReport.report.period.end,'2026-12-02');
const average=usageReport.line('spicy').usage,projected=usageReport.line('rib').usage;
assert.deepEqual([average.mode,average.total,average.monthly],['average',6013,3007],'two-month total is divided then rounded once');
assert.deepEqual(average.rows.map(r=>r.id).sort(),['closing','opening']);
assert.deepEqual([projected.mode,projected.start,projected.end,projected.days,projected.total,projected.monthly],
  ['projected','2026-11-23','2026-12-02',10,4000,12000],'non-shipping days count from first shipment through today');
assert.deepEqual(projected.rows.map(r=>r.id).sort(),['new','repeat']);
assert.equal(usageReport.line('spicy').sales,2002,'selected-month actuals exclude future dates and remain distinct from averages');
assert.equal(usageReport.line('old').usage.monthly,0,'a mature item with no recent shipments averages zero');
assert.equal(usageReport.line('future').usage.monthly,null);
assert.equal(usageReport.line('unmapped').usage.monthly,null);
assert(usageReport.report.issues.some(i=>i.sales===30000),'unmatched shipments stay in the review list');
const historical=calculate(usageSnapshot,'2026-11');
assert.equal(historical.report.period.start,'2026-10-01');assert.equal(historical.report.period.end,'2026-11-30');
assert.deepEqual([historical.line('rib').usage.days,historical.line('rib').usage.monthly],[8,11250]);
assert.equal(historical.line('spicy').stock,usageReport.line('spicy').stock);
const leap=calculate({...snapshot,ledger:[shipment('start','2024-01-01',60),shipment('last','2024-02-29',20),
  shipment('first-day','2024-02-29',12,'갈비'),shipment('outside','2024-03-01',10)]},'2024-02');
assert.equal(leap.report.period.start,'2024-01-01');assert.equal(leap.report.period.end,'2024-02-29');
assert.equal(leap.line('spicy').usage.monthly,4000);
assert.deepEqual([leap.line('rib').usage.days,leap.line('rib').usage.monthly],[1,36000]);
assert.equal(calculate(snapshot,'2024-04','2024-04-29').report.period.start,'2024-02-29','shorter start month clamps to leap day');
console.log('PASS: rolling two calendar months, inclusive first-day projections, cutoff and leap dates, no shipments and inactive items.');

async function checkDeliverySelection(page,button,el){
  const first='가상급식',second='다른가상업체',third='서부 & <납품처>';
  // 갈비 has 35 - 14 = 21 kg left, exactly seven days at its projected 90 kg/month.
  const data={...snapshot,ledger:ledger.map(row=>row.id==='in2'?{...row,weight:35}:row),
    specs:[{...specs[0],brand:'가상브랜드',origin:'미국산',sales_product_name:'변경 전 이름'},
    ...specs.slice(1),{...spec('west','얇은 제육'),trader:third,sales_rep:'서부담당',
      sales_product_id:'legacy',sales_product_name:'기존 <제육> & 갈비'}]};
  await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},data);
  const clients=()=>el('rows').locator('tr td:first-child:not([colspan])').allTextContents();
  const openChoices=async()=>{
    if(await el('trader-picker').getAttribute('open')===null)await el('trader-toggle').click();
  };
  const closeChoices=async()=>{
    if(await el('trader-picker').getAttribute('open')!==null)await el('trader-toggle').click();
  };
  const choice=name=>el('trader-picker').getByRole('checkbox',{name,exact:true});
  await openChoices();
  for(const name of [first,second,third])assert(await choice(name).isChecked());
  assert.equal((await clients()).length,4,'all clients and all their specs start selected');
  await choice(second).uncheck();
  assert.deepEqual((await clients()).sort(),[first,first,third].sort(),'unchecking one client excludes only that client');
  await page.evaluate(()=>DBMTWelstoryManagement.load());
  assert.deepEqual((await clients()).sort(),[first,first,third].sort(),'an ordinary refresh preserves exclusions');
  await openChoices();await button('traders-none').click();
  assert.deepEqual(await clients(),[]);
  assert.equal(await el('rows').locator('td.ws-empty').getAttribute('colspan'),'10');
  assert(await button('print').isDisabled(),'an empty selection cannot print');
  await openChoices();await choice(first).check();await choice(third).check();await closeChoices();
  await el('query').fill(product.name);
  assert.deepEqual(await clients(),[first,first],'search includes the current name even after a product was renamed');
  await el('query').fill('제육');
  assert.deepEqual((await clients()).sort(),[first,third].sort(),'search intersects the selected clients');
  await el('rep').selectOption('가상담당');
  assert.deepEqual(await clients(),[first],'sales rep, clients and item query all apply together');
  await el('rep').selectOption('');
  assert.deepEqual((await clients()).sort(),[first,third].sort(),'selections survive switching representative');
  await page.evaluate(()=>{
    const open=window.open;
    window.open=function(...args){
      const popup=open.apply(window,args);
      popup.print=()=>{popup.document.documentElement.dataset.printInvoked='yes';};
      return popup;
    };
  });
  assert.deepEqual(await page.locator('.ws-overview thead th').allTextContents(),
    ['거래처','영업담당','원재료','제품명','세절·포장 스펙','단가','예상월사용량','평균 월사용량','현재 비축재고','관리']);
  const screenRows=await el('rows').locator('tr').evaluateAll(rows=>rows.map(row=>
    [row.cells[0].textContent,row.cells[2].innerText.trim(),row.cells[3].innerText]));
  const [printPage]=await Promise.all([page.waitForEvent('popup'),button('print').click()]);
  try{
    await printPage.waitForFunction(()=>document.documentElement.dataset.printInvoked==='yes');
    assert.deepEqual(await printPage.locator('thead th').allTextContents(),
      ['거래처','원재료','제품명','세절·포장 스펙','단가','예상월사용량','평균 월사용량','현재 비축재고']);
    assert.doesNotMatch(await printPage.locator('body').innerText(),/가상담당|서부담당|변경 전 이름/);
    const printed=await printPage.locator('tbody tr').evaluateAll(rows=>rows.map(row=>
      Array.from(row.cells,cell=>cell.innerText)));
    assert.deepEqual(printed.map(row=>row.slice(0,3)),screenRows,'trader, material details and product names match the filtered overview');
    const spicy=printed.find(row=>row[0]===first);
    assert.equal(spicy[1],specs[0].material+'\n가상브랜드 · 미국산');
    assert.equal(spicy[2],product.name,'use the current product name');
    assert.equal(printed.find(row=>row[0]===third)[2],'기존 <제육> & 갈비','retain the saved name for a missing product');
    assert.match(spicy[4],/6,000/);assert.match(spicy[4],/60,000/);
    assert.match(spicy[5],/100/);assert.match(spicy[6],/225/);assert.match(spicy[7],/65/);
    assert.match(spicy[6],/30일 환산/);
    assert.deepEqual(printed.find(row=>row[0]===third).slice(6),['—','0 kg']);
    assert.equal(await printPage.locator('button, input, select').count(),0);
  }finally{await printPage.close();}
  await el('query').fill('없는납품품목');assert(await button('print').isDisabled());
  await openChoices();await button('traders-all').click();await closeChoices();await el('query').fill('');
  assert.deepEqual((await clients()).sort(),[first,first,second,third].sort());
  await el('query').fill('큐브');
  assert.equal(await el('rows').locator('td:nth-child(4)').innerText(),'—');
  const [unlinked]=await Promise.all([page.waitForEvent('popup'),button('print').click()]);
  try{
    await unlinked.waitForFunction(()=>document.documentElement.dataset.printInvoked==='yes');
    assert.equal(await unlinked.locator('tbody td:nth-child(3)').innerText(),'—');
  }finally{await unlinked.close();}
  await el('query').fill('');
  const lowOnly=el('low-stock-only');
  assert.equal(await lowOnly.isChecked(),false);
  assert.deepEqual(await el('rows').locator('button.ws-low-stock').evaluateAll(nodes=>nodes.map(n=>n.dataset.id)),['rib']);
  const style=await button('stock','rib').evaluate(node=>{
    const css=getComputedStyle(node);
    return {rgb:css.color.match(/\d+/g).map(Number),weight:Number(css.fontWeight)};
  });
  assert(style.rgb[0]>Math.max(style.rgb[1],style.rgb[2]) && style.weight>=700,'low stock is red and bold');
  await lowOnly.check();
  assert.deepEqual(await clients(),[first]);
  assert.equal(await button('stock','rib').innerText(),'21 kg');
  const [lowPrint]=await Promise.all([page.waitForEvent('popup'),button('print').click()]);
  try{
    await lowPrint.waitForFunction(()=>document.documentElement.dataset.printInvoked==='yes');
    assert.equal(await lowPrint.locator('tbody tr').count(),1);
    assert.match(await lowPrint.locator('tbody td:nth-child(2)').innerText(),/갈비/);
    assert.equal(await lowPrint.locator('tbody .ws-low-stock').innerText(),'21 kg');
  }finally{await lowPrint.close();}
  await openChoices();await choice(first).uncheck();
  assert.deepEqual(await clients(),[],'excluded clients stay hidden in the low stock list');
  await choice(first).check();await closeChoices();
  assert.deepEqual(await clients(),[first]);
  await el('rep').selectOption('서부담당');
  assert.deepEqual(await clients(),[],'the representative filter also applies to low stock');
  await el('rep').selectOption('');
  await el('query').fill('제육');
  assert.deepEqual(await clients(),[]);
  assert(await button('print').isDisabled());
  await lowOnly.uncheck();
  assert.deepEqual((await clients()).sort(),[first,third].sort(),'clearing low stock preserves the query');
  await el('query').fill('');
  await el('rep').selectOption('서부담당');await openChoices();await button('traders-none').click();
  await closeChoices();await el('rep').selectOption('');
  assert.deepEqual((await clients()).sort(),[first,first,second].sort(),'bulk changes under one rep leave other clients selected');
  await openChoices();await button('traders-all').click();await closeChoices();
  await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},snapshot);
  console.log('PASS: client selection, reload, seven-day stock highlighting, combined filters and printed A4 report rows.');
}

async function checkStockDocuments(page,button,el){
  const data={...snapshot,ledger:[
    tx('import','생산입고','import',10,'가상급식(제육)',{lot:'IMPORT',date:'2026-11-28'}),
    tx('move-import','재고이동','import',10,'',{lot:'IMPORT',fromLocation:'가공장',toLocation:'물류창고'}),
    tx('domestic','생산입고','domestic',5,'가상급식(갈비)',{lot:'DOMESTIC',origin:'국내산'}),
    tx('undated','생산입고','undated',2,'가상급식(갈비)',{lot:'UNDATED',origin:'국내산'}),
    tx('empty','입고','empty',3,'가상급식(갈비)',{lot:'EMPTY'}),
    tx('failed','입고','failed',1,'가상급식(갈비)',{lot:'FAILED'}),
    tx('no-lot','입고','no-lot',1,'가상급식(갈비)',{lot:''})
  ]};
  await page.evaluate(data=>{
    window.docCalls=[];
    window.DBMTWelstoryStockDocuments={lookup:async(row,session,stillVisible)=>{
      docCalls.push({...row,session});
      if(row.lot==='IMPORT')return new Promise(resolve=>{window.finishImport=resolve;window.importStillVisible=stillVisible;});
      if(row.lot==='EMPTY')return {status:'empty',records:[]};
      if(row.lot==='FAILED')throw Error('Source temporarily unavailable');
      return {status:'found',records:[
        {number:'<확인서01>',date:row.lot==='UNDATED'?'':'2026-11-27'},{number:'확인서02',date:'2026-12-01'}
      ]};
    }};
    window.remote=data;return DBMTWelstoryManagement.load();
  },data);
  assert.equal(await page.evaluate(()=>docCalls.length),0,'Look up documents only when the detail is open');
  const detail=el('detail'),dialog=el('detail-dialog');
  await button('stock','spicy').click();
  assert(await dialog.evaluate(d=>d.matches(':modal')));
  assert.equal(await detail.locator('#ws-detail-title').textContent(),'가상급식 · 목전지(제육) · 현재 비축재고');
  assert.equal(await detail.locator('.ws-detail-total').textContent(),'합계 10 kg');
  assert.deepEqual(await detail.locator('th').allTextContents(),
    ['보관 지점','입고일(생산일)','이력번호','발급번호(B/L)','등록일자','재고 비고','박스수','현재 중량']);
  assert.deepEqual((await detail.locator('tbody td').allTextContents()).slice(0,3),
    ['물류창고','2026-12-01 (2026-11-28)','IMPORT'],'Show the transfer arrival followed by the original production date');
  assert.equal(await detail.getByRole('link',{name:'미트워치'}).getAttribute('href'),'https://www.meatwatch.go.kr/');
  assert.equal(await detail.getByRole('link',{name:'축산물품질평가원'}).getAttribute('href'),'https://www.data.go.kr/data/15057101/openapi.do');
  assert.match(await detail.innerText(),/조회 중/);
  await page.keyboard.press('Escape');
  assert(await dialog.isHidden());
  assert(await button('stock','spicy').evaluate(b=>b===document.activeElement));
  await button('stock','rib').click();
  const domestic=detail.locator('tbody tr').filter({has:page.getByText('DOMESTIC',{exact:true})});
  assert.equal(await domestic.locator('td:nth-child(2)').textContent(),'2026-12-01','Do not repeat identical arrival and production dates');
  assert.deepEqual((await domestic.locator('td').allTextContents()).slice(3,5),
    ['<확인서01>','2026-11-27'],'Display the first domestic certificate and its own issue date');
  const undated=detail.locator('tbody tr').filter({has:page.getByText('UNDATED',{exact:true})});
  assert.deepEqual((await undated.locator('td').allTextContents()).slice(3,5),
    ['<확인서01>','—'],'A missing first issue date must not be filled from the next certificate');
  assert.match(await detail.innerText(),/이력번호 없음/);
  assert.match(await detail.innerText(),/조회 결과 없음/);
  assert.match(await detail.innerText(),/조회 실패/);
  assert.equal(await page.evaluate(()=>importStillVisible()),false,'Pending lookups can skip a closed detail');
  await page.evaluate(()=>finishImport({status:'found',records:[{number:'OLD-BL',date:'2026-11-29'}]}));
  assert.doesNotMatch(await detail.innerText(),/OLD-BL/,'A late result must not appear in a different product');
  const calls=await page.evaluate(()=>docCalls);
  assert(calls.every(row=>row.session==='a'&&row.product===product.name&&row.lot));
  assert.equal(calls.find(row=>row.lot==='IMPORT').origin,product.origin,'Use linked product origin if the receipt lacks one');
  assert.equal(calls.find(row=>row.lot==='DOMESTIC').origin,'국내산','Use the lot’s actual origin when available');
  await checkDialogSize(page,dialog,'stock');
  await page.mouse.click(4,4);
  assert(await dialog.isHidden());
  await button('stock','spicy').click();
  await page.evaluate(()=>finishImport({status:'found',records:[
    {number:'SAMPLE-BL',date:'2026-11-29'},{number:'SECOND-BL',date:'2026-11-30'}
  ]}));
  const imported=detail.locator('tbody tr').filter({has:page.getByText('IMPORT',{exact:true})});
  assert.deepEqual((await imported.locator('td').allTextContents()).slice(3,5),
    ['SAMPLE-BL\nSECOND-BL','2026-11-29\n2026-11-30'],'Display all imported bills of lading and their paired dates');
  await button('close-detail').click();
  assert.equal(await detail.textContent(),'');
  await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},snapshot);
  console.log('PASS: first domestic certificate, missing issue date, multiple imported bills of lading, and stale detail lookups.');
}

async function checkMaterialSettings(page,button,el){
  const raw={id:'raw',kind:'원료육',name:'목전지',brand:'샘플브랜드',origin:'미국산',productCode:'QA-RAW'};
  const data={...snapshot,products:[...snapshot.products,raw,{...raw,id:'old',isActive:false}],
    specs:[specs[0],specs[2]].map(s=>({...s,revision:7,material_product_id:null,distribution:'삼성웰스토리',
      inner_packaging_spec:'1kg 진공',outer_packaging_spec:'10팩',note:'기존 비고'}))};
  await page.evaluate(data=>{window.remote=data;window.calls=[];return DBMTWelstoryManagement.load();},data);
  await button('settings','spicy').click();
  assert.equal(await button('save-material').count(),0);
  assert(await el('sku').isEnabled(),'Welstory editors can set products without product spec edit rights');
  await page.evaluate(()=>{specRights.update=true;return DBMTWelstoryManagement.load();});
  await button('settings','spicy').click();
  const material=el('material'),search=el('material-query');
  await search.fill(raw.productCode);
  assert.deepEqual(await material.locator('option').evaluateAll(os=>os.map(o=>o.value)),['','raw']);
  await material.selectOption(raw.id);
  await el('sku').selectOption('p2');await el('preset').fill('비고 초안');
  await button('save-material').click();
  const writes=()=>page.evaluate(()=>calls.filter(c=>c.name.startsWith('dbmt_erp_save_')));
  const saved=await writes();
  assert.deepEqual(saved.map(c=>c.name),['dbmt_erp_save_product_spec']);
  const {p_record:record,p_id,p_revision}=saved[0].args;
  assert.deepEqual([p_id,p_revision],['spicy',7]);
  assert.deepEqual([record.material_product_id,record.material,record.brand,record.origin],[raw.id,raw.name,raw.brand,raw.origin]);
  for(const key of ['trader','cutting_spec','inner_packaging_spec','price_kg','price_box','note'])assert.equal(record[key],data.specs[0][key]);
  assert(!('stock_qty' in record),'unavailable stock quantities must not be overwritten');
  assert.equal(await button('stock','spicy').textContent(),'65 kg');
  const row=el('rows').locator('tr').filter({has:button('stock','spicy')});
  assert.match(await row.locator('td:nth-child(3)').innerText(),/샘플브랜드 · 미국산/);
  assert.equal(await el('sku').inputValue(),'p2');assert.equal(await el('preset').inputValue(),'비고 초안');
  await search.fill('');await material.selectOption('p2');
  await button('save-map').click();
  assert.deepEqual((await writes()).map(c=>c.name),['dbmt_erp_save_product_spec','dbmt_erp_save_welstory_mapping_v3']);
  assert.deepEqual(await page.evaluate(()=>[remote.specs[0].material_product_id,remote.specs[0].sales_product_id]),['raw','p2']);
  assert.equal(await material.inputValue(),'p2','saving the product keeps a pending material choice');
  await page.evaluate(()=>remote.specs[0].revision++);
  await button('save-material').click();
  assert.equal((await writes()).at(-1).args.p_revision,8);
  assert.match(await el('message').innerText(),/충돌/);
  assert.equal(await material.inputValue(),'p2');
  assert.equal(await page.evaluate(()=>remote.specs[0].material_product_id),raw.id);
  await page.evaluate(()=>DBMTWelstoryManagement.load());
  await button('settings','unmapped').click();
  await material.selectOption(raw.id);await button('save-material').click();
  assert.deepEqual(await page.evaluate(()=>[remote.specs[1].material_product_id,remote.specs[1].sales_product_id]),['raw','']);
  await page.evaluate(()=>{specRights.update=false;});
  console.log('PASS: independent material and product saves, permissions, draft retention, unlinked specs and stale revisions.');
}

async function checkScrolledList(page,button,el){
  const extra=Array.from({length:30},(_,i)=>({...spec('extra'+i,'테스트'+i),trader:'가게'+i}));
  await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},{...snapshot,specs:[...extra,...specs]});
  await el('query').fill('목전지');
  const position=()=>el('rows').evaluate(rows=>[window.scrollY,rows.closest('.ws-table-wrap').scrollTop]);
  for(const type of ['stock','sales']){
    const source=button(type,'rib');
    await source.scrollIntoViewIfNeeded();
    const before=await position();
    assert(before[1]>0);
    await source.click();
    assert(await el('detail-dialog').isVisible());
    assert.deepEqual(await position(),before);
    await button('close-detail').click();
    assert.deepEqual(await position(),before);
    assert.equal(await el('query').inputValue(),'목전지');
    assert(await source.evaluate(b=>b===document.activeElement));
  }
  await el('query').fill('');
  await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},snapshot);
  console.log('PASS: both detail dialogs preserve the scrolled list, filter and focus.');
}

async function checkDialogSize(page,dialog,key){
  const viewport=page.viewportSize();
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:780});
    assert(await dialog.evaluate(d=>[d,d.querySelector('.ws-table-wrap')].every(e=>e.scrollWidth<=e.clientWidth+1)));
    const close=await dialog.locator('[data-ws="close-detail"]').boundingBox();
    assert(close&&close.y>=0&&close.y+close.height<=780&&close.x+close.width<=width);
    if(process.env.WS_ARTIFACTS)await page.screenshot({path:path.join(process.env.WS_ARTIFACTS,key+'-'+width+'.png')});
  }
  await page.setViewportSize(viewport);
}

async function browserCheck(){
  const {chromium}=require('playwright');
  const browser=await chromium.launch({headless:true,executablePath:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},timezoneId:'America/Los_Angeles'});
    await page.clock.setFixedTime(new Date('2026-12-02T03:00:00Z'));
    const source=fs.readFileSync(path.join(repo,'index.html'),'utf8');
    const section=source.match(/<div class="tab-panel" id="p-welstory-management"><\/div>/)?.[0];
    assert(section);await page.setContent(section);
    await page.locator('#p-welstory-management').evaluate(p=>p.classList.add('active'));
    await page.addStyleTag({path:path.join(repo,'styles/main.css')});
    await page.evaluate(data=>{
      window.remote=data;window.session='a';window.rights={view:true,update:true};
      window.specRights={view:true,update:false};
      window.DBMTAuth={isPersonal:()=>!!window.session,can:(menu,act)=>menu==='product_specs'?specRights[act]:
        menu==='welstory_management'&&window.rights[act],getSessionToken:()=>window.session};
      window.activePageId=()=>'p-welstory-management';window.localCoreRevision=1;
      window.normalizeOriginName=value=>String(value||'').trim();
      window.confirm=()=>true;window.calls=[];
      window.sbRpc=async(name,args)=>{
        window.calls.push({name,args});
        if(name==='dbmt_erp_get_welstory_management')return structuredClone(window.remote);
        if(name==='dbmt_erp_save_product_spec'){
          const spec=remote.specs.find(s=>s.id===args.p_id);
          if(!specRights.view||!specRights.update)throw Error('권한 없음');
          if(args.p_revision!==spec.revision)throw Error('충돌');
          Object.assign(spec,args.p_record,{revision:spec.revision+1});
          return {ok:true,spec:structuredClone(spec)};
        }
        const s=window.remote.specs.find(s=>s.id===args.p_spec_id);
        if(name==='dbmt_erp_save_welstory_mapping_v3'){
          if(args.p_revision!==s.mapping_revision)throw Error('충돌');
          const products=args.p_product_ids.map(id=>({id,name:window.remote.products.find(p=>p.id===id).name}));
          Object.assign(s,{preset:args.p_presets[0]||'',presets:args.p_presets,aliases:args.p_aliases,
            sales_products:products,sales_product_id:products[0]?.id||'',sales_product_name:products[0]?.name||'',mapping_revision:s.mapping_revision+1});
        }else if(name==='dbmt_erp_save_welstory_rep'){
          window.remote.specs.filter(o=>o.trader===s.trader).forEach(o=>{o.sales_rep=args.p_rep;o.rep_revision++});
        }else throw Error('Unexpected RPC');
        return {ok:true};
      };
    },snapshot);
    for(const file of ['ledger-model.js','stock-ledger.js','stock-receipt-view.js','welstory-model.js','welstory-print.js','welstory-management.js'])await page.addScriptTag({path:path.join(repo,file)});
    await page.addStyleTag({path:path.join(repo,'styles/welstory-management.css')});
    await page.evaluate(()=>DBMTWelstoryManagement.load());
    const button=(action,id)=>page.locator('[data-ws="'+action+'"]'+(id?'[data-id="'+id+'"]':''));
    const el=name=>page.locator('[data-ws-el="'+name+'"]');
    await checkStockDocuments(page,button,el);
    await checkScrolledList(page,button,el);
    await checkDeliverySelection(page,button,el);
    await checkMaterialSettings(page,button,el);
    const priced=structuredClone(sharedSnapshot);
    priced.specs[0].price_kg=16500;
    priced.specs[1].price_kg=17000;
    priced.ledger=[
      tx('r','생산입고','pool',40,'큐브'),
      sale('p','pool',10,'',{welstoryPriceSpecIds:['pasta']}),
      sale('b','pool',4,'큐브',{welstoryPriceSpecIds:['bean']})
    ];
    await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},priced);
    for(const [id,amount,rate] of [['pasta',10,'16,500'],['bean',4,'17,000']]){
      assert.equal(await button('stock',id).textContent(),'26 kg');
      assert.equal(await button('sales',id).textContent(),amount*15+' kg/월');
      await button('sales',id).click();
      const detail=await el('detail').textContent();
      assert(detail.includes('출고단가 '+rate+'원/kg으로 구분한 1건('+amount+' kg)'));
      assert.equal(await el('detail').locator('tbody tr').count(),1);
      assert.equal(await el('detail').locator('tbody td').nth(3).textContent(),'큐브');
      await button('close-detail').click();
    }
    const setBeanActive=value=>page.evaluate(enabled=>{
      window.remote.specs.find(s=>s.id==='bean').is_active=enabled;
      DBMTWelstoryManagement.invalidateSpecs();
      return DBMTWelstoryManagement.refreshLocal();
    },value);
    await setBeanActive(false);
    assert.equal(await button('settings','bean').count(),0);
    assert.equal(await button('stock','bean').count(),0);
    assert.doesNotMatch(await el('trader-options').textContent(),/빈쿨룸/);
    assert.equal(await button('stock','pasta').textContent(),'26 kg');
    assert.equal(await button('sales','pasta').textContent(),'150 kg/월');
    await setBeanActive(true);
    assert.equal(await button('stock','bean').textContent(),'26 kg');
    assert.equal(await button('sales','bean').textContent(),'60 kg/월');
    assert.match(await el('trader-options').textContent(),/빈쿨룸/);
    const initial=structuredClone(sharedSnapshot);
    initial.specs[1].presets=['빈쿨룸'];
    initial.specs[1].aliases=[];
    await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},initial);
    await button('settings','bean').click();
    await button('add-preset').click();
    const presets=page.locator('[data-ws-preset]');
    await presets.nth(1).fill('빈 쿨룸');
    await button('save-map').click();
    assert.match(await el('message').innerText(),/중복/);
    await presets.nth(1).fill('큐브');
    assert.match(await el('shared').innerText(),/파스타119/);
    await button('add-preset').click();
    await presets.nth(2).fill('공용 절단');
    await el('aliases').fill('구규격');
    await button('save-map').click();
    assert.equal(await button('stock','bean').textContent(),'74 kg');
    assert.equal(await button('stock','pasta').textContent(),'60 kg');
    await el('query').fill('공용절단');
    assert.equal(await el('rows').locator('tr').count(),2);
    await el('query').fill('');
    await button('settings','bean').click();
    assert.deepEqual(await presets.evaluateAll(fields=>fields.map(f=>f.value)),['빈쿨룸','큐브','공용 절단']);
    await button('delete-preset').first().click();
    await button('save-map').click();
    assert.equal(await button('stock','bean').textContent(),'60 kg');
    await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},snapshot);
    assert.equal(await button('stock','spicy').textContent(),'65 kg');
    await button('stock','spicy').click();assert.equal(await el('detail').locator('tbody tr').count(),2);
    await button('close-detail').click();
    assert.equal(await button('stock','rib').textContent(),'46 kg');
    assert.equal(await button('sales','rib').textContent(),'90 kg/월');
    await button('sales','rib').click();assert.match(await el('detail').textContent(),/삼성\(평택센터\)/);
    assert(await el('detail-dialog').evaluate(d=>d.matches(':modal')));
    assert.equal(await el('detail').locator('#ws-detail-title').textContent(),'가상급식 · 목전지(갈비) · 평균 월사용량 산출 내역');
    assert.equal(await el('detail').locator('.ws-detail-total').textContent(),'90 kg/월');
    assert.deepEqual(await el('detail').locator('th').allTextContents(),['출고일','출고 거래처','이력번호','재고 비고','박스수','출고중량']);
    assert.deepEqual(await el('detail').locator('tbody td:first-child').allTextContents(),['2026-12-01','2026-11-30']);
    await checkDialogSize(page,el('detail-dialog'),'usage');
    await page.keyboard.press('Escape');
    assert(await el('detail-dialog').isHidden());
    assert(await button('sales','rib').evaluate(b=>b===document.activeElement));
    await button('issues').click();await page.locator('[data-ws-issue]').selectOption('spicy');
    await button('review').click();assert.equal(await el('aliases').inputValue(),'가상급식제육');
    await button('save-map').click();await page.waitForFunction(()=>document.querySelector('[data-ws="stock"][data-id="spicy"]').textContent==='83 kg');
    await button('edit-rep','spicy').click();await el('rep-input').fill('변경담당');await button('save-rep').click();
    await el('rep').selectOption('변경담당');assert.equal(await el('rows').locator('tr').count(),2);
    await el('rep').selectOption('');await button('settings','unmapped').click();
    await el('sku-query').fill('QA2');await el('sku').selectOption('p2');await el('preset').fill('다른업체(큐브)');
    await button('save-map').click();assert.equal(await page.evaluate(()=>remote.specs[2].sales_product_id),'p2');
    const overlaps={...snapshot,ledger:[
      tx('r','생산입고','a',10,mixedMemo),sale('s','a',2,mixedMemo),
      sale('conflicting-sku','a',1,mixedMemo,{labelProductId:'p2'}),
      tx('mixed1','입고','',11,'가상급식(제육)'),tx('mixed2','입고','',12,'가상급식(갈비)')
    ]};
    await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},overlaps);
    const issues=el('issues').locator('tbody tr');
    assert.equal(await issues.count(),3,'overlapping presets, conflicting shipment SKU and mixed legacy receipts stay separate');
    assert.equal(await button('review').count(),1,'only the overlapping presets can be resolved by alias');
    await page.locator('[data-ws-issue]').selectOption('rib');
    await button('review').click();assert.equal(await el('aliases').inputValue(),mixedMemo);
    await button('save-map').click();
    await page.waitForFunction(()=>document.querySelector('[data-ws="sales"][data-id="rib"]')?.textContent==='30 kg/월');
    assert.equal(await button('stock','rib').textContent(),'7 kg');
    assert.equal(await issues.count(),2);
    assert.equal(await button('review').count(),0);
    const raw={id:'raw',kind:'원료육',name:'돈등심',productCode:'QA-RAW',brand:'테스트브랜드'};
    const finished={id:'finished',kind:'제품',name:raw.name,productCode:'QA-FIN'};
    const note='원물 납품처';
    const rawSnapshot={ok:true,products:[raw,finished,{...raw,id:'retired',productCode:'QA-OLD',isActive:false}],
      specs:[{...specs[2],id:'rawSpec'},{...specs[1],sales_product_id:finished.id,sales_product_name:finished.name,preset:note}],
      ledger:[
        tx('raw-in','입고','raw-source',100,'',{product:raw.name,labelProductId:'',productId:raw.id,note}),
        sale('raw-out','raw-source',22,'',{product:raw.name,labelProductId:''}),
        tx('fin-in','생산입고','finished-source',10,note,{product:finished.name,labelProductId:finished.id}),
        sale('fin-out','finished-source',4,note,{product:finished.name,labelProductId:finished.id})
      ]};
    await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},rawSnapshot);
    await button('settings','rawSpec').click();await el('sku-query').fill(raw.name);
    assert.deepEqual((await el('sku').locator('option').evaluateAll(os=>os.map(o=>o.value))).sort(),['','finished','raw']);
    assert.match(await el('sku').locator('[value="raw"]').textContent(),/원료육|원물/);
    assert.match(await el('sku').locator('[value="finished"]').textContent(),/제품/);
    await el('sku-query').fill('원물');
    assert.deepEqual(await el('sku').locator('option').evaluateAll(os=>os.map(o=>o.value)),['','raw']);
    await el('sku-query').fill(raw.productCode);await el('sku').selectOption(raw.id);await el('preset').fill(note);
    await button('save-map').click();
    assert.equal(await page.evaluate(()=>remote.specs[0].sales_product_id),raw.id);
    assert.equal(await button('stock','rawSpec').textContent(),'78 kg');
    assert.equal(await button('sales','rawSpec').textContent(),'330 kg/월');
    assert.equal(await button('stock','rib').textContent(),'6 kg');
    assert.equal(await button('sales','rib').textContent(),'60 kg/월');
    const multi=structuredClone(rawSnapshot);
    multi.specs=[multi.specs[1]];
    multi.products[1].name='가공 돈등심';
    multi.specs[0].sales_product_name=multi.products[1].name;
    multi.products[0].name='원물 돈등심';
    multi.ledger.push(tx('extra','입고','extra-raw',1.25,'다른 용도',{product:raw.name,labelProductId:raw.id}));
    await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},multi);
    await button('settings','rib').click();
    const fields=page.locator('[data-ws-sku]');
    const choices=()=>fields.evaluateAll(selects=>selects.map(s=>s.value));
    await button('add-product').click();
    assert.deepEqual(await choices(),['finished','']);
    await button('save-map').click();assert.match(await el('message').textContent(),/빈 행/);
    assert.equal(await fields.nth(1).locator('option[value="finished"]').count(),0,'Do not offer an already selected SKU twice');
    await page.locator('[data-ws-sku-query]').nth(1).fill('QA-RAW');
    await fields.nth(1).selectOption(raw.id);
    assert.equal(await fields.first().locator('option[value="raw"]').count(),0);
    assert.deepEqual(await choices(),['finished','raw']);
    for(const width of [390,1440]){
      await page.setViewportSize({width,height:870});
      assert(await el('editor').evaluate(box=>box.scrollWidth<=box.clientWidth+1));
      if(process.env.WS_ARTIFACTS)await el('editor').screenshot({path:path.join(process.env.WS_ARTIFACTS,'products-'+width+'.png')});
    }
    await button('save-map').click();
    assert.equal(await button('stock','rib').textContent(),'84 kg');
    assert.match(await el('rows').textContent(),/2개 품목 합계/);
    await el('query').fill('원물 돈등심');assert.equal(await button('stock','rib').count(),1);
    assert.equal(await el('rows').locator('td:nth-child(4)').innerText(),'가공 돈등심\n원물 돈등심');
    const [preview]=await Promise.all([page.waitForEvent('popup'),button('print').click()]);
    try{
      await preview.waitForFunction(()=>document.documentElement.dataset.printInvoked==='yes');
      assert.equal(await preview.locator('tbody tr').count(),1);
      assert.equal(await preview.locator('tbody td:nth-child(3)').innerText(),'가공 돈등심\n원물 돈등심');
      assert.match(await preview.locator('tbody td').last().innerText(),/84 kg\s+2개 품목 합계/);
    }finally{await preview.close();}
    await el('query').fill('');
    await button('stock','rib').click();
    const totals=el('detail').locator('.ws-stock-totals');
    assert.match(await totals.textContent(),/QA-FIN.*6 kg.*QA-RAW.*78 kg.*합계 84 kg/);
    assert.equal(await el('detail').locator('tbody tr').count(),2);
    assert.match(await el('detail').locator('thead').textContent(),/납품 품목/);
    await button('close-detail').click();
    await button('settings','rib').click();
    assert.deepEqual(await choices(),['finished','raw']);
    await el('preset').fill('');await button('save-map').click();
    assert.equal(await button('stock','rib').textContent(),'85.25 kg','Blank memo includes all connected inventory');
    await button('settings','rib').click();await button('delete-product').first().click();
    assert.deepEqual(await choices(),['raw']);
    assert.equal(await el('sku').inputValue(),'raw');
    await button('save-map').click();
    assert.equal(await button('stock','rib').textContent(),'79.25 kg');
    await button('settings','rib').click();await button('remove-map').click();
    assert.equal(await button('stock','rib').count(),0);
    console.log('PASS: add, save, reload, duplicate exclusion, combined reserve, per-item detail, remove and unlink.');
    const beforeBlank=structuredClone(wholeSku);
    beforeBlank.specs.find(s=>s.id==='all').preset='가상급식(전체재고)';
    await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},beforeBlank);
    await button('settings','all').click();await el('preset').fill('  ');
    await button('save-map').click();
    assert.deepEqual(await page.evaluate(()=>{
      const s=remote.specs.find(s=>s.id==='all');return [s.sales_product_id,s.preset,s.aliases];
    }),['p','',['가상급식제육']],'clearing the memo must keep the selected item and existing aliases');
    for(const id of ['all','all2']){
      assert.equal(await button('stock',id).textContent(),'132 kg');
    }
    await button('stock','all').click();
    assert.match(await el('detail').locator('strong').textContent(),/품목 전체 재고/);
    assert.equal(await el('detail').locator('tbody tr').count(),whole.line('all').stockRows.length);
    await button('close-detail').click();
    assert.equal(await button('sales','all').textContent(),'60 kg/월');
    await page.evaluate(data=>{window.remote=data;return DBMTWelstoryManagement.load();},usageSnapshot);
    assert.equal(await page.locator('#p-welstory-management input[type=month]').count(),0);
    assert.match(await el('rows').locator('..').locator('thead').textContent(),/평균\s*월\s*사용량/);
    assert.equal(await button('sales','spicy').textContent(),'30.07 kg/월');
    await button('sales','spicy').click();
    assert.equal(await el('detail').locator('tbody tr').count(),2);
    assert.match(await el('detail').textContent(),/60\.13/);
    await button('close-detail').click();
    assert.equal(await button('sales','rib').textContent(),'120 kg/월');
    await button('sales','rib').click();
    assert.match(await el('detail').textContent(),/10\s*일/);
    assert.match(await el('detail').textContent(),/30\s*일/);
    const startingStock=await button('stock','spicy').textContent();
    await page.clock.setFixedTime(new Date('2026-12-02T15:00:00Z'));
    await page.evaluate(()=>DBMTWelstoryManagement.refreshLocal());
    await page.waitForFunction(()=>document.querySelector('[data-ws="sales"][data-id="spicy"]')?.textContent==='460.01 kg/월');
    assert.equal(await button('sales','rib').textContent(),'109.09 kg/월');
    assert.equal(await el('detail').locator('.ws-detail-total').textContent(),'109.09 kg/월');
    await button('close-detail').click();
    assert(await button('sales','rib').evaluate(b=>b===document.activeElement));
    await button('sales','spicy').click();assert.match(await el('detail').textContent(),/2026-12-03/);
    await page.clock.setFixedTime(new Date('2026-12-31T15:00:00Z'));
    await page.evaluate(()=>DBMTWelstoryManagement.refreshLocal());
    await page.waitForFunction(()=>document.querySelector('[data-ws="sales"][data-id="rib"]')?.textContent==='30 kg/월');
    assert.equal(await button('sales','future').textContent(),'705.88 kg/월');
    assert.equal(await button('stock','spicy').textContent(),startingStock);
    await page.evaluate(()=>{window.rights.update=false;return DBMTWelstoryManagement.load();});
    assert.equal(await button('settings').count(),0);
    assert(await button('print').isEnabled(),'view-only users can print the report');
    await page.evaluate(()=>{window.session='';DBMTWelstoryManagement.applyPermissions();});
    assert.equal(await el('rows').textContent(),'');
    assert(await el('detail-dialog').isHidden());
    assert.equal(await el('detail').textContent(),'');
    console.log('PASS: browser report, sales/stock drilldown, alias review, rep filter, SKU selection, whole-SKU stock, Korea date and year rollover, permissions.');
  }finally{await browser.close();}
}
browserCheck().catch(error=>{console.error(error);process.exitCode=1;});
