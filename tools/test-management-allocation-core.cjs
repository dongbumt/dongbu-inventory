// Fictional monthly shipment and expense data only. No browser or database required.
const assert=require('node:assert/strict');
require('../ledger-model.js');
require('../management-profit-core.js');
const profit=globalThis.DBMTManagementProfitCore;
const tx=(id,overrides={})=>({
  id,date:'2026-12-10',type:'출고',trader:'가공 급식',businessPartnerId:'tr-1',
  product:'돈등심',labelProductId:'item-1',brand:'A',packunit:'5KG',origin:'국내산',
  weight:10,price:8000,stockUnitPrice:6000,processed:true,...overrides
});
const transactions=[
  tx('1'),tx('2',{weight:5,price:4000,stockUnitPrice:3200,processed:false,brand:'B',labelProductId:'item-2'}),
  tx('3',{weight:5,price:6000,stockUnitPrice:4400,trader:'나 유통',businessPartnerId:'tr-2'}),
  tx('4',{weight:10,price:7000,_productionCostStatus:'pending',trader:'나 유통',businessPartnerId:'tr-2'}),
  tx('5',{weight:10,price:0,processed:false,product:'전지',labelProductId:'item-3',brand:'C'})
];
const rows=profit.analyze(transactions).rows;
assert.deepEqual(rows.map(r=>r.processed),[true,false,true,true,false]);
assert.deepEqual(rows.map(r=>r.partnerId),['tr-1','tr-1','tr-2','tr-2','tr-1']);
assert.deepEqual(rows.map(r=>r.productId),['item-1','item-2','item-1','item-1','item-3']);
for(const filters of [{},{trader:'가공급'},{product:'b'},{trader:'나유',product:'5 kg'},{product:'없는품목'}]){
  assert.deepEqual(profit.filterRows(rows,filters),profit.analyze(transactions,filters).rows);
}
require('../management-allocation-core.js');
const {targetKey,allocate,summarize,group}=globalThis.DBMTManagementAllocationCore;
const charge=(id,amount,kind,basis,traderKey='',productKey='')=>({
  id,amount,kind,basis,traderKey,productKey,source:'expense'
});
const expenses=[
  charge('운송비',4000,'delivery','kg'),
  charge('사무비',2000,'admin','sales'),
  {...charge('가공 인건비',2500,'processing','processedKg'),source:'manual'},
  charge('전용 운송비',2500,'delivery','kg','id:tr-1'),
  charge('수수료',1000,'commission','sales','id:tr-2'),
  charge('제품 포장비',2500,'other','kg','','id:item-1'),
  charge('거래처별 제품비',1500,'other','kg','id:tr-2','id:item-1'),
  charge('취소',-100,'other','kg','id:tr-1','id:item-2'),
  charge('확인 대기',1200,'review','sales'),
  charge('원가 포함분',3177,'exclude','kg'),
  charge('거래 없음',500,'delivery','kg','id:other'),
  charge('대상 매출 0',-200,'commission','sales','','id:item-3'),
  charge('가공품 없음',-50,'processing','processedKg','','id:item-2'),
  charge('미지원 기준',100,'other','unknown')
];
const before=JSON.stringify({rows,expenses});
const result=allocate(rows,expenses),t=result.totals;
assert.equal(JSON.stringify({rows,expenses}),before,'Allocation must not change either input');
assert.deepEqual(t,{review:1200,reviewCount:1,excluded:3177,assigned:15900,
  unallocated:350,unallocatedCount:4,held:5400,direct:4700,common:5800});
assert.deepEqual(result.rows.map(r=>r.common),[2800,700,1300,0,1000]);
assert.deepEqual(result.rows.map(r=>r.direct),[2000,400,1300,0,1000]);
assert.deepEqual(result.rows.map(r=>r.held),[0,0,0,5400,0]);
assert.deepEqual(result.rows.map(r=>r.operating),[15200,2900,5400,null,-62000]);
assert.deepEqual(result.expenses.map(e=>e.held),[1000,700,1000,0,700,1000,1000,0,0,0,0,0,0,0]);
const sum=(items,key)=>items.reduce((n,r)=>n+r[key],0);
assert.equal(sum(result.expenses,'allocated'),t.assigned);
assert.equal(sum(result.expenses,'unallocated'),t.unallocated);
assert.equal(sum(result.expenses,'held'),t.held);
assert.equal(t.held+t.direct+t.common,t.assigned);
assert.equal(t.assigned+t.review+t.excluded+t.unallocated,sum(expenses,'amount'));
const summary=summarize(result.rows);
assert.deepEqual(summary,{...profit.summarize(rows),direct:4700,common:5800,held:5400,operating:-38500,
  kinds:{delivery:5500,commission:300,processing:1500,admin:1300,other:1900},
  operatingMargin:-38500/130000*100,operatingPerKg:-38500/30});
assert.deepEqual(result.rows[3].kinds,{delivery:0,commission:0,processing:0,admin:0,other:0});
for(const r of result.rows)assert.equal(Object.values(r.kinds).reduce((a,b)=>a+b,0),r.direct+r.common);
for(const dimension of ['trader','product']){
  const groups=group(result.rows,dimension);
  const nested=groups.flatMap(g=>group(g.rows,dimension==='trader'?'product':'trader'));
  for(const field of ['sales','cost','profit','direct','common','operating','held']){
    assert.equal(sum(groups,field),summary[field]);
    assert.equal(sum(nested,field),summary[field]);
  }
  for(const k of Object.keys(summary.kinds))assert.equal(sum(groups.map(g=>g.kinds),k),summary.kinds[k]);
}
const filtered=profit.filterRows(result.rows,{trader:'가공',product:'돈등심'});
assert.equal(summarize(filtered).common,3500,'Filtering after allocation keeps the original shares');
assert.equal(summarize(filtered).operating,18100);
assert.equal(summarize([result.rows[3]]).operatingMargin,null);
assert.equal(summarize([result.rows[3]]).operatingPerKg,null);
assert.equal(summarize([result.rows[4]]).operatingMargin,null);
assert.equal(summarize([result.rows[4]]).operatingPerKg,-6200);
assert.deepEqual(allocate(result.rows,expenses),result,'Recalculation replaces all previous allocations');
console.log('PASS: monthly delivery, processing, overhead, direct commissions, filters, pending shares and both group totals');

const legacy=profit.analyze([tx('x',{businessPartnerId:'',labelProductId:''}),tx('y')]).rows;
assert.equal(targetKey(legacy[0],'trader'),'name:'+legacy[0].traderKey);
assert.equal(targetKey(legacy[0],'product'),'name:'+legacy[0].productKey);
assert.equal(targetKey(legacy[1],'product'),'id:item-1');
assert.equal(targetKey(legacy[1],'trader'),'id:tr-1');
assert.throws(()=>targetKey(legacy[0],'other'),/배분/);
const custom=charge('특정 제품',40,'other','kg',targetKey(legacy[0],'trader'),targetKey(legacy[0],'product'));
assert.deepEqual(allocate(legacy,[custom]).rows.map(r=>r.direct),[40,0]);
assert.deepEqual(allocate(legacy.map(r=>({...r,trader:'새 상호',product:'새 품명'})),
  [charge('특정 제품',40,'other','kg','id:tr-1','id:item-1')]).rows.map(r=>r.direct),[0,40]);
assert.equal(allocate([],expenses).totals.unallocated,16250);
assert.equal(allocate(rows,[]).rows[0].operating,20000);
const noCost=allocate(profit.analyze([tx('zero',{stockUnitPrice:0})]).rows,[charge('운송',100,'delivery','kg')]);
assert.equal(noCost.rows[0].cost,null);
assert.equal(noCost.rows[0].operating,null);
assert.equal(noCost.totals.held,100);
assert.equal(summarize(noCost.rows).kinds.delivery,0);
assert.throws(()=>allocate(rows,[charge('오류',.5,'other','kg')]),/정수/);

const tiny=profit.analyze(['z','a','c'].map(id=>tx(id,{weight:0.01,amount:0}))).rows;
const two=charge('나머지',2,'delivery','kg');
assert.deepEqual(allocate(tiny,[two]).rows.map(r=>r.common),[0,1,1]);
assert.deepEqual(allocate([...tiny].reverse(),[two]).rows.map(r=>r.common),[1,1,0]);
assert.deepEqual(allocate(tiny,[two,{...two,id:'환불',amount:-2}]).rows.map(r=>r.common),[0,0,0]);
assert.equal(allocate(tiny,[{...two,basis:'sales'}]).totals.unallocated,2,'No KG fallback on zero revenue');
const precise=profit.analyze([tx('a',{weight:.1}),tx('b',{weight:.2}),tx('c',{weight:.3})]).rows;
assert.deepEqual(allocate(precise,[{...two,amount:100}]).rows.map(r=>r.common),[17,33,50]);
assert.deepEqual(allocate(precise,[{...two,amount:-100}]).rows.map(r=>r.common),[-17,-33,-50]);
const large=allocate(precise,[{...two,amount:1234567890123}]);
assert.equal(sum(large.rows,'common'),1234567890123);
console.log('PASS: stable target identities, largest remainder by ID, negative refunds, zero denominator and large won amounts');
