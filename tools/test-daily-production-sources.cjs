// Synthetic production and transaction snapshots. No ERP access.
const assert=require('node:assert/strict');
require('../daily-production-sources.js');
const {build}=globalThis.DBMTDailySources;
const date='2026-12-19';
const product='돈등심(작업)';
const output={product,productId:'one',qty:10,price:7000,origin:'미국산',packunit:'5KG',brand:'A',stockRowId:'stock-1'};
const job={date:'2026/12/19',id:'job-1',job_type:'생산',outputs:[output]};
const sale={id:'sale',type:'출고',date,product,weight:2,price:8100,trader:'갑'};
const run=(props={})=>build({date,entries:[job],...props});
const only=options=>{
  const {rows}=run(options);
  assert.equal(rows.length,1);
  return rows[0];
};

assert.throws(()=>build({date:'2026-02-30'}),/작업일/);
assert.deepEqual(run({entries:[]}),{rows:[],workCount:0,skippedBundles:0,excludedKg:0,warnings:[]});
assert.equal(only({entries:[{...job,date:'2026/12/16',work_date:date}]}).kg,10);
const fixture={
  entries:[job,job,{...job,id:'bundle',job_type:'묶음'},{...job,id:'next',date:'2026/12/20'},
    {...job,id:'del',deleted_at:date},{...job,id:'trash',_deletedAt:date},
    {date:'2026-12-19T08:00:00',outputs:[{...output,qty:2.55,amount:'18,502',price:7255,stockRowId:'stock-2'}]}],
  transactions:[{...sale,type:'생산입고',id:'receipt',stockRowId:'stock-1'},
    {...sale,date:'2026/11/20',amount:'16,000'},sale,{...sale,id:'more',weight:8,price:9200},
    ...[{date:'2026/11/19'},{date:'2026/12/20'},{deletedAt:date},{deleted_at:date},{_isProdUse:true},
      {_pdaSummaryRows:[sale]},{type:'사용'},{type:'재고이동'},{_prodId:job.id},{weight:0},{amount:0},
      {amount:'oops'},{amount:-10},{packunit:'10KG'},{product:'돈등심'},{origin:'호주산'},
      {labelProductId:'different'},{brand:'B'}].map((change,i)=>({...sale,id:'skip-'+i,price:1234,...change}))],
  prices:[{product,price:4000}]
};
const snapshot=JSON.stringify(fixture);
const result=run(fixture);
const [row]=result.rows;
assert.equal(result.rows.length,1);
assert.equal(result.workCount,2);
assert.equal(result.skippedBundles,1);
assert.equal(row.workCount,2);
assert.equal(row.name,product);
assert.equal(row.kg,12.55);
assert.equal(row.material,88502);
assert.equal(row.sell,8960);
assert.match(row.sellSource,/30일.*2건/);
assert.equal(JSON.stringify(fixture),snapshot);
assert.deepEqual(run(fixture),result);
console.log('PASS: work dates, bundles, deleted/duplicate rows, saved amounts, 30-day weighted sales and snapshot isolation');

const used={...output,qty:2,amount:14000};
const second={...job,id:'job-2',inputs:[used],outputs:[{product:'세절',qty:1.5,price:9334,stockRowId:'stock-2'}]};
const partial=run({entries:[second,job]});
assert.equal(partial.excludedKg,2);
assert.equal(partial.rows.find(r=>r.name===product).kg,8);
assert.equal(partial.rows.find(r=>r.name===product).material,56000);
assert.equal(partial.rows.find(r=>r.name==='세절').material,14001);
assert.equal(only({entries:[job,{...second,inputs:[output]}]}).name,'세절');
assert.equal(run({entries:[job,{...second,inputs:[{...used,stockRowId:'yesterday'}]}]}).excludedKg,0);
assert.equal(run({entries:[job,{...second,inputs:[{...used,stockRowId:''}]}]}).excludedKg,0);
const partialLegacy=run({entries:[{...job,outputs:[{...output,stockRowId:''}]},second]});
assert.match(partialLegacy.warnings.join(),/재투입 여부/);
const unclear=run({entries:[job,{...job,id:'another'},second]});
assert.equal(unclear.excludedKg,0);
assert.match(unclear.warnings.join(),/중복/);
const missing={...job,outputs:[{product:'불고기',qty:10}],inputs:[{qty:12,price:6000}]};
assert.equal(only({entries:[missing]}).material,72000,'loss is included in the unit cost');
const split=run({entries:[{...missing,outputs:[...missing.outputs,{...output,qty:2}]}]});
assert.equal(split.rows.find(r=>r.name==='불고기').material,58000);
assert.equal(only({entries:[{...missing,inputs:[]}]}).material,null);
for(const change of [{price:0},{price:-1},{price:'7,00'},{_productionCostStatus:'pending'},{amount:'bad'}]){
  assert.equal(only({entries:[job,{...job,id:'other',outputs:[{...output,...change}]}]}).material,null);
}
assert.equal(only({entries:[{...job,inputs:[{...used,amount:0}]}]}).material,null);
console.log('PASS: same-day rework, partial allocation, unknown input/output cost, manual unit values and yield');

const products=[{id:'one',name:product,packunit:'5KG',origin:'미국산',brand:'A'},
  {id:'two',name:product,packunit:'5KG',origin:'미국산',brand:'B'}];
const quote={product,origin:'미국',price:8530};
assert.equal(only({products,transactions:[sale],prices:[quote]}).sell,null);
assert.equal(only({products,transactions:[{...sale,stockRowId:'stock-1'}]}).sell,8100);
assert.equal(only({products,transactions:[{...sale,labelProductId:'one',packunit:'5 kg'}]}).sell,8100);
assert.equal(only({products,transactions:[{...sale,stockRowId:'stock-1',labelProductId:'two'}]}).sell,null);
const variations=run({entries:[{...job,outputs:[output,{...output,productId:'two',brand:'B',stockRowId:'stock-b'}]}],
  products,transactions:[{...sale,brand:'B'},{...sale,id:'ambiguous'}]});
assert.equal(variations.rows.length,2);
assert.equal(variations.rows.find(r=>r.brand==='B').sell,8100);
assert.equal(variations.rows.find(r=>r.brand==='A').sell,null);
assert.equal(only({prices:[quote]}).sell,8530);
assert.equal(only({prices:[{...quote,trader:'을'},quote]}).sell,8530);
assert.equal(only({prices:[quote,{...quote,trader:'을',price:8531}]}).sell,null);
assert.equal(only({prices:[{...quote,origin:'국내산'},{...quote,product:'돈등심'}]}).sell,null);
assert.equal(only({prices:[{...quote,price:0}]}).sell,null);
assert.equal(only({prices:[{...quote,date:'2026-12-20'}]}).sell,null);
assert.equal(only({transactions:[{...sale,erpRawOutbound:true}]}).sell,null);
assert.equal(only({transactions:[{...sale,_pdaRawRequestId:'raw'}]}).sell,null);
assert.equal(only({transactions:[{...sale,productCode:'other'}],
  entries:[{...job,outputs:[{...output,productCode:'001'}]}]}).sell,null);
const staleNames=[{...sale,id:'linked',product:'old name',stockRowId:'ref'},
  {type:'생산입고',stockRowId:'ref',labelProductId:'one'}];
assert.equal(only({products,transactions:staleNames}).sell,8100);
assert.equal(only({products,transactions:staleNames.concat({type:'입고',stockRowId:'ref',labelProductId:'two'})}).sell,null);
console.log('PASS: identity, source links, brand/packing/origin, ambiguous product and price table fallbacks');
