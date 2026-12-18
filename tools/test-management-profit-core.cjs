// Fictional sales only. Exercise the same product resolver as the ERP ledgers.
const assert=require('node:assert/strict');
require('../ledger-model.js');
require('../management-profit-core.js');
const {analyze,summarize,group}=globalThis.DBMTManagementProfitCore;
const sale=(id,more={})=>({id,type:'출고',date:'2026-12-18',trader:'A유통',product:'돈등심',brand:'A',
  origin:'미국산',packunit:'5KG',weight:2,price:5000,stockUnitPrice:4000,...more});
const data=[
  sale('a',{date:'2026/12/1',weight:'2.50',price:9999,amount:'12,500',stockUnitPrice:'4,000'}),
  sale('b',{date:'2026-12-31T23:45:00+09:00',trader:' A유통 ',weight:7.5,price:7000,stockUnitPrice:6000}),
  sale('c',{_pdaRequestId:'qa',_productionCostStatus:'pending',productionCostAmount:2}),
  sale('d',{_pdaProvisional:true}),
  sale('e',{trader:'B급식',brand:'B',amount:0,stockUnitPrice:5500}),
  sale('f',{trader:'B급식',brand:'B',price:7500,stockUnitPrice:''}),
  sale('g',{date:'2026-11-30'}),sale('h',{date:'2027-01-01'}),
  sale('a'),sale('i',{deletedAt:'x'}),sale('j',{deleted_at:'x'}),sale('k',{_deletedAt:'x'}),
  sale('l',{_isProdUse:true}),sale('m',{_isProdOut:true}),sale('n',{_prodId:'p'}),
  ...['입고','생산입고','사용','재고이동','재고조정','박스기준','수금','지급'].map(type=>sale(type,{type})),
  sale('o',{weight:0,boxCount:2,amount:0,_erpRawOutbound:true}),
  sale('p',{date:'2026-02-30'}),sale('q',{date:''}),
  sale('r',{amount:'',price:null}),sale('s',{amount:'bad',price:4000})
];
const filters={from:'2026-12-01',to:'2026-12-31'};
const before=JSON.stringify(data);
const report=analyze(data,filters);
assert.equal(report.undatedCount,2);
assert.equal(report.unavailableSalesCount,2);
assert.deepEqual(report.rows.map(r=>r.id),['a','b','c','d','e','f']);
assert.deepEqual(report.rows.map(r=>r.cost),[10000,45000,null,null,11000,null]);
assert.deepEqual(report.rows.map(r=>r.sales),[12500,52500,10000,10000,0,15000]);
assert.deepEqual(summarize(report.rows),{count:6,kg:18,sales:100000,confirmedKg:12,confirmedSales:65000,
  cost:66000,profit:-1000,margin:-1000/65000*100,perKg:-1000/12,pendingCount:3,pendingSales:35000,pendingKg:6});
const traders=group(report.rows,'trader'),products=group(report.rows,'product');
assert.equal(traders.length,2);
assert.equal(traders[0].name,'A유통');
assert.equal(traders[0].profit,10000);
assert.equal(traders[0].perKg,1000);
assert.equal(traders[0].margin,10000/65000*100);
assert.equal(traders[1].margin,null);
assert.equal(traders[1].perKg,-5500);
assert.equal(products.length,2);
assert.match(products[0].name,/돈등심.*A.*5KG.*미국산/);
for(const keys of [['trader','product'],['product','trader']]){
  const detail=group(report.rows,keys[0]).flatMap(g=>group(g.rows,keys[1]));
  for(const metric of ['count','kg','sales','confirmedSales','pendingSales','profit','cost']){
    assert.equal(detail.reduce((sum,r)=>sum+r[metric],0),summarize(report.rows)[metric]);
  }
}
assert.equal(JSON.stringify(data),before);
assert.deepEqual(analyze(data,{...filters,trader:'b 급',product:'등 심'}).rows.map(r=>r.id),['e','f']);
assert.equal(analyze(data,{...filters,trader:'B급'}).undatedCount,0);
assert.equal(analyze(data,{...filters,product:'b'}).rows.length,2);
assert.equal(analyze(data,{from:'2027-01-01'}).rows.length,1);
assert.equal(analyze(data,{to:'2026-11-30'}).rows.length,1);
assert.throws(()=>analyze(data,{from:'2026-02-30'}),/기간/);
assert.throws(()=>analyze(data,{from:filters.to,to:filters.from}),/기간/);
assert.equal(summarize([]).margin,null);
assert.equal(summarize([]).perKg,null);
console.log('PASS: sale dates, internal/deleted/duplicate exclusions, posted amounts, zero sales, two-way groups and weighted profit on confirmed rows only');

const snapshot=[
  sale('in',{type:'생산입고',productId:'p-A',stockRowId:'sku',price:6000}),
  sale('pending',{stockRowId:'sku',brand:'',stockUnitPrice:null}),
  sale('z',{stockUnitPrice:0}),sale('negative',{stockUnitPrice:-100}),
  sale('invalid',{stockUnitPrice:'1,1'}),sale('nonNumeric',{stockUnitPrice:true}),
  sale('miss',{weight:1,stockUnitPrice:undefined,productionCostAmount:''}),
  sale('provisional',{stockRowId:'stock_pending_1'})
];
const catalog=[{id:'p-A',name:'돈등심',brand:'A',origin:'미국산',packunit:'5KG',price:9000},
  {id:'p-B',name:'돈등심',brand:'B',origin:'미국산',packunit:'5KG',productCode:'B1'}];
const pending=analyze(snapshot,{products:catalog}).rows;
assert.equal(pending[0].brand,'A');
assert.equal(pending.length,7);
assert(pending.every(r=>r.cost===null && r.reason));
assert.equal(summarize(pending).margin,null);
assert.equal(summarize(pending).perKg,null);
assert.equal(summarize(pending).pendingSales,summarize(pending).sales);
const matches=analyze([sale('1',{brand:'',productCode:'B1'}),sale('2',{brand:''}),
  sale('3',{brand:'A',packunit:'2KG'}),sale('4',{brand:'A',lot:'other'}),sale('5',{brand:'A'})],{products:catalog}).rows;
assert.deepEqual(matches.map(r=>r.brand),['B','','A','A','A']);
assert.equal(group(matches,'product').length,4);
console.log('PASS: pending/zero/invalid costs, no backfilling from price lists, exact product identity, ambiguous brand and separate packing');

const pda={_pdaRequestId:'qa',_productionCostStatus:'final',productionCost:5050,stockUnitPrice:5050,weight:.01,amount:87,productionCostAmount:51};
const invoices=analyze([
  sale('a',{...pda,_pdaLabelId:'label-1'}),sale('b',{...pda,_pdaLabelId:'label-2'}),
  sale('summary',{_pdaSummaryRows:[{},{}]}),sale('c',{weight:.01,amount:0,stockUnitPrice:5050}),
  sale('d',{weight:.1,amount:500,stockUnitPrice:null,productionCost:3200}),
  sale('e',{weight:.2,amount:1100,stockUnitPrice:'',sourceStockPrice:'3,500'}),
  sale('f',{weight:1.15,price:6000,stockUnitPrice:null,stockPrice:5010})
]).rows;
assert.deepEqual(invoices.map(r=>r.cost),[51,51,51,320,700,5762]);
assert.equal(summarize(invoices).kg,1.48);
assert.equal(summarize(invoices.slice(0,2)).sales,174);
assert.equal(summarize(invoices.slice(0,2)).cost,102);
assert.equal(summarize(invoices).pendingCount,0);
console.log('PASS: original PDA boxes, per-line rounding, confirmed production amounts and historical shipment cost fields');
