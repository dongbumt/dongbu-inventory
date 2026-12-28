// Run with node tools/test-welstory-multi-model.cjs. No ERP or DB connection.
const assert=require('node:assert/strict');
require('../ledger-model.js');
require('../stock-ledger.js');
require('../welstory-model.js');

const products=[
  {id:'a',name:'부채살(작업)',kind:'제품',brand:'A',origin:'호주산'},
  {id:'b',name:'부채살(작업)',kind:'제품',brand:'B',origin:'미국산'},
  {id:'c',name:'부채살',kind:'원료육',origin:'호주산'},
  {id:'d',name:'부채살(작업)',kind:'제품',brand:'D',origin:'미국산'}
];
const [a,b,c,d]=products;
const spec={id:'one',trader:'거래처1',presets:['큐브','절단'],aliases:['이전값'],
  sales_product_id:'a',sales_product_name:a.name,sales_products:[a,b,c,b,{id:' a '},{id:''}]};
const legacy={id:'two',trader:'거래처2',sales_product_id:'b',sales_product_name:b.name,preset:'큐브'};
const receipt=(sku,id,weight,stockNote,extra={})=>({
  id,type:sku.kind==='제품'?'생산입고':'입고',date:'2026-12-01',product:sku.name,
  labelProductId:sku.id,origin:sku.origin,stockRowId:id,lot:'SAME',stockLocation:'가공장',
  weight,stockNote,...extra
});
const shipment=(source,id,weight,extra={})=>({
  ...source,id,date:'2026-12-02',type:'출고',weight,trader:'삼성(평택센터)',...extra
});
function calculate(specs,ledger){
  const model=DBMTWelstoryModel.prepare({products,specs,ledger});
  const report=DBMTWelstoryModel.report(model,undefined,'2026-12-15');
  return {issues:report.issues,line:id=>report.rows.find(row=>row.spec.id===id)};
}

// 14일간 140 kg 출고 → 월 300 kg, 7일분 70 kg. 연결된 두 품목의 합계로 비교합니다.
const weekly=receipt(a,'weekly',140,'큐브');
for(const [balance,expected] of [[0,true],[69.99,true],[70,true],[70.01,false]]){
  const line=calculate([spec],[weekly,shipment(weekly,'sale',140),receipt(b,'extra',balance,'큐브')]).line('one');
  assert.equal(line.usage.monthly,30000);
  assert.equal(line.lowStock,expected,'7-day projected usage with '+balance+' kg on hand');
}
const old=receipt(a,'old',671,'큐브',{date:'2026-10-01'});
const earlier=[old,shipment(old,'previous',1,{date:'2026-10-02'})];
assert.equal(calculate([{...spec,monthly_usage:500}],[]).line('one').lowStock,false,'no shipments');
assert.equal(calculate([spec],earlier).line('one').lowStock,false,'zero recent usage');
const average=calculate([spec],[...earlier,shipment(old,'recent',600)]).line('one');
assert.equal(average.usage.mode,'average');
assert.equal(average.stock,7000);
assert.equal(average.lowStock,true,'seven days at the two-month average');

const first=receipt(a,'first',40.12,'큐브 절단');
const second=receipt(b,'second',30.21,'큐브');
const raw=receipt(c,'raw',10,'이전값');
const movement={...second,id:'move',type:'재고이동',weight:5,fromLocation:'가공장',toLocation:'물류창고',
  date:'2026-12-03',labelProductId:''};
const ledger=[
  first,second,raw,movement,receipt(d,'other',60,'큐브'),
  receipt(b,'wrong-note',2,'다른 규격'),receipt(c,'no-note',3,''),
  shipment(first,'sale-a',5.05),shipment(second,'sale-b',2.01,{welstorySpecId:'one'}),
  shipment(second,'direct',3,{trader:'거래처2'}),shipment(second,'ambiguous',1),
  shipment(raw,'sale-c',4),shipment(raw,'sale-c',4)
];
const linked=calculate([spec,legacy],ledger);
const one=linked.line('one'),two=linked.line('two');
assert.deepEqual(one.spec.sales_products.map(p=>p.id),['a','b','c']);
assert.deepEqual(two.spec.sales_products,[{id:'b',name:b.name}]);
assert.equal(one.stock,6527,'35.07 + 24.20 + 6.00 kg with one split location and repeated SKU/terms');
assert.deepEqual(one.stockRows.map(row=>row.labelProductId).sort(),['a','b','b','c']);
assert.equal(two.stock,2420,'only the shared SKU contributes to the other trader');
assert.ok(one.sharedStock && two.sharedStock);
assert.deepEqual([one.usage.total,two.usage.total],[1106,300]);
assert.equal(linked.issues.find(i=>i.memo==='큐브').sales,100,'shared center delivery without customer is unresolved');

const whole=calculate([{...spec,presets:[]}],[...ledger,receipt(c,'negative',-1.77,'',{type:'재고조정'})]).line('one');
assert.equal(whole.stock,6850,'blank preset sums all linked items, including a signed adjustment');
assert.equal(whole.stockRows.length,7,'the alias also linked by whole SKU is only counted once');
assert.equal(whole.usage.total,601,'explicit plus exact-alias sales only');

const saved=receipt(a,'old',10,'큐브',{welstorySpecId:'one'});
const sales=[saved,shipment(saved,'old-sale',4),shipment(saved,'conflict',1,{labelProductId:'b'})];
const reduced=calculate([{...spec,sales_products:[b,c]}],sales).line('one');
assert.equal(reduced.spec.sales_product_id,'b');
assert.equal(reduced.stock,0,'old explicit stock link cannot count a removed item');
assert.equal(reduced.usage.total,400,'a completed tagged sale retains its spec, but conflicting SKU is rejected');
const formerSku=calculate([{...spec,sales_products:[b,c]},{...legacy,sales_product_id:'a',is_active:false}],sales);
assert.equal(formerSku.line('one').usage.total,400,'a later discontinued mapping cannot hide an explicit sale for a current spec');
const cleared=calculate([{...spec,sales_products:[]}],ledger).line('one');
assert.equal(cleared.spec.sales_product_id,'');
assert.equal(cleared.stock,0);
console.log('PASS: combined delivery items, duplicate ID and source protection, shared notes, transfers, whole stock, link removal and sale history.');

// A center receives both cube specifications from the same stock. The two
// pasta cuts also have the same unit price, so a price alone is insufficient.
const cuts=[
  {id:'bean',trader:'빈쿨룸',sales_product_id:'a',presets:['큐브','빈쿨룸'],price_kg:17000},
  {id:'pasta',trader:'파스타119',sales_product_id:'a',presets:['큐브'],price_kg:16500},
  {id:'slice',trader:'파스타119',sales_product_id:'a',presets:['슬라이스'],price_kg:16500}
];
const tagged=receipt(a,'tagged',100,'큐브',{welstorySpecId:'bean'});
const common=receipt(a,'common',80,'큐브');
const sliced=receipt(a,'sliced',40,'슬라이스');
const overlap=receipt(a,'overlap',20,'큐브 슬라이스');
const pastaPrice={welstoryPriceSpecIds:['slice','pasta']},beanPrice={welstoryPriceSpecIds:['bean']};
const records=[
  tagged,common,sliced,overlap,
  shipment(common,'bean-cube',14,beanPrice),
  shipment(tagged,'copied-production-link',20,{...pastaPrice,date:'2026-12-06'}),
  shipment(common,'common-memo',10,{...pastaPrice,date:'2026-12-07'}),
  shipment(tagged,'outbound-override',5,{...beanPrice,date:'2026-12-08',welstorySpecId:'pasta'}),
  shipment(tagged,'named-customer',2,{...beanPrice,date:'2026-12-09',trader:'파스타119'}),
  shipment(sliced,'pasta-slice',7,pastaPrice),
  shipment(common,'no-price',1),
  shipment(common,'ambiguous-price',2,{welstoryPriceSpecIds:['bean','pasta']}),
  shipment(common,'wrong-cut',3,{welstoryPriceSpecIds:['slice']}),
  shipment(overlap,'unrelated-memos',2,beanPrice),
  shipment(common,'wrong-sku',4,{...beanPrice,labelProductId:'b'})
];
const scoped=calculate(cuts,records);
const original=calculate(cuts,records.map(({welstoryPriceSpecIds,...row})=>row));
for(const {id} of cuts){
  const line=scoped.line(id);
  assert.deepEqual(line.stockRows,original.line(id).stockRows,'Sales matching must leave stock sources unchanged');
  assert.equal(line.stock,original.line(id).stock);
  assert.equal(line.sales,line.usage.total);
}
assert.ok(scoped.line('bean').sharedStock && scoped.line('pasta').sharedStock);
const usageIds=id=>scoped.line(id).usage.rows.map(row=>row.id).sort();
assert.deepEqual(usageIds('bean'),['bean-cube']);
assert.deepEqual(usageIds('pasta'),['common-memo','copied-production-link','named-customer','outbound-override']);
assert.deepEqual(usageIds('slice'),['pasta-slice']);
assert.deepEqual(cuts.map(({id})=>{
  const usage=scoped.line(id).usage;
  return [usage.mode,usage.total,usage.days,usage.monthly];
}),[['projected',1400,14,3000],['projected',3700,10,11100],['projected',700,14,1500]]);
assert.deepEqual(scoped.issues.flatMap(i=>i.saleRows.map(t=>t.id)).sort(),
  ['ambiguous-price','no-price','unrelated-memos','wrong-cut','wrong-sku']);
console.log('PASS: shared cube sales resolve within memo and SKU candidates, preserve direct and explicit sales, and project each customer independently.');

// Removing Bean before matching would make its 14 kg shipment and ambiguous
// center deliveries appear to be Pasta's despite the original customer/rate.
const pausedCuts=cuts.map(s=>s.id==='bean'?{...s,is_active:false}:s);
const paused=calculate(pausedCuts,records);
assert.equal(paused.line('bean'),undefined);
assert.equal(paused.line('pasta').sharedStock,false);
for(const id of ['pasta','slice']){
  assert.deepEqual(paused.line(id).stockRows,scoped.line(id).stockRows);
  assert.deepEqual(paused.line(id).usage,scoped.line(id).usage);
}
assert(!paused.issues.some(issue=>issue.options.some(o=>o.id==='bean')||issue.saleRows.some(row=>row.id==='bean-cube')));
const stopped=calculate(cuts.map(s=>({...s,is_active:false})),[common,shipment(common,'paused-sale',4)]);
assert.deepEqual(stopped.issues,[]);
const restored=calculate(pausedCuts.map(s=>({...s,is_active:true})),records);
assert.deepEqual(restored.line('bean').usage,scoped.line('bean').usage);
assert.deepEqual(restored.line('bean').stockRows,scoped.line('bean').stockRows);
console.log('PASS: hidden customer preserves shared receipts, historical allocation and reactivation.');

const namedCuts=[cuts[0],{...cuts[1],presets:['큐브','파스타(큐브)']},cuts[2]];
const named=receipt(a,'named',128,'파스타(큐브)',{date:'2026-11-20'});
const namedReport=DBMTWelstoryModel.report(DBMTWelstoryModel.prepare({products,specs:namedCuts,ledger:[
  named,shipment(named,'shared-customer-name',28,{date:'2026-11-20',...beanPrice}),
  shipment(named,'shared-receipt-only',30,{date:'2026-12-15',stockNote:'',...pastaPrice}),
  sliced,shipment(sliced,'slice-same-price',7,{welstoryPriceSpecIds:['pasta']})
]}),undefined,'2026-12-28');
const namedLine=id=>namedReport.rows.find(l=>l.spec.id===id);
assert.deepEqual(['bean','pasta','slice'].map(id=>namedLine(id).usage.total),[2800,3000,700]);
assert.equal(namedLine('pasta').usage.monthly,6429);
assert.equal(namedLine('bean').stock,0);
assert.equal(namedLine('pasta').stock,7000,'The exact preset still owns that stock');
assert.equal(namedLine('bean').usage.rows[0].stockNote,'파스타(큐브)');
console.log('PASS: a customer-specific stock memo containing a shared cut does not determine the center sale.');
