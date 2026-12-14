/* Accounting fixtures only; no operational records or external calls. */
const assert=require('node:assert/strict');
require('../stock-locations.js');
require('../stock-ledger.js');
const {calculate,arrivalKey,receiptKey}=globalThis.DBMTStockLedger;
const factory='가공장', warehouse='물류창고';
for(const id of ['QA-123','']){
  const base={product:'QA 목전지',lot:'QA-LOT',origin:'미국산',price:5000,proddate:'2026-11-30',stockRowId:id,stockLocation:factory};
  const receipt={...base,id:'receipt',type:'입고',date:'2026-12-06',weight:500,boxCount:50};
  const move=(date,from,to,weight,boxCount,extra)=>({...base,id:'move-'+date,type:'재고이동',date,fromLocation:from,stockLocation:from,toLocation:to,weight,boxCount,...extra});
  const first=move('2026-12-08',factory,warehouse,200,20);
  const back=move('2026-12-10',warehouse,factory,200,20);
  const transactions=[receipt,first,back];
  const before=structuredClone(transactions);
  const balances=(tx,date='')=>Object.values(calculate(tx,{asOfDate:date})).filter(s=>s.stock || s.stockBoxes).map(s=>[s.stockLocation,s.inboundDate,s.stock,s.stockBoxes]).sort();
  assert.deepEqual(balances(transactions,'2026-12-07'),[[factory,receipt.date,500,50]]);
  assert.deepEqual(balances(transactions,'2026-12-09'),[[factory,receipt.date,300,30],[warehouse,first.date,200,20]].sort());
  assert.deepEqual(balances(transactions),[[factory,receipt.date,300,30],[factory,back.date,200,20]].sort());
  assert.deepEqual(transactions,before,'Ledger replay cannot mutate persisted transactions');
  const originKey=receiptKey(receipt),returnKey=arrivalKey(originKey,back.date);
  const grouped=calculate(transactions);
  assert.equal(grouped[returnKey].originalInboundDate,receipt.date);
  assert.equal(grouped[returnKey].proddate,receipt.proddate);
  assert.equal(grouped[returnKey].stockRowId,id);
  assert.equal(grouped[returnKey].price,5000);
  assert.equal(grouped[originKey].total_in,500);
  const sale={...base,type:'출고',date:'2026-12-11',weight:80,boxCount:8,stockUnitPrice:5000};
  for(const selection of [{stockArrivalDate:back.date},{sourceStockKey:returnKey}]){
    const map=calculate([...transactions,{...sale,...selection}]);
    assert.equal(map[returnKey].stock,120);
    assert.equal(map[returnKey].stockBoxes,12);
    assert.equal(map[originKey].stock,300);
  }
  const historical=calculate([...transactions,{...sale,weight:340,boxCount:34}]);
  assert.deepEqual([historical[originKey].stock,historical[originKey].stockBoxes,historical[returnKey].stock,historical[returnKey].stockBoxes],[0,0,160,16]);
  const byWeight=calculate([...transactions,{...sale,weight:340,boxCount:null}]);
  assert.deepEqual([byWeight[originKey].stock,byWeight[originKey].stockBoxes,byWeight[returnKey].stock,byWeight[returnKey].stockBoxes],[0,30,160,20]);
  if(id){
    const partial=calculate([{...receipt,boxCount:null},{...first,_pdaAction:'transfer'},{...back,_pdaAction:'transfer',stockArrivalDate:first.date},
      {...sale,stockArrivalDate:back.date,boxCount:''}]);
    assert.deepEqual([partial[originKey].stockBoxes,partial[returnKey].stock,partial[returnKey].stockBoxes],[null,120,20]);
  }
  const secondMove=move('2026-12-11',factory,warehouse,80,8,{stockArrivalDate:back.date,transferSourceLedgerKey:returnKey});
  assert.deepEqual(balances([...transactions,secondMove]),[[factory,receipt.date,300,30],[factory,back.date,120,12],[warehouse,secondMove.date,80,8]].sort());
  const baseline={...base,type:'박스기준',date:'2026-12-11',weight:0,boxCountAfter:24,stockArrivalDate:back.date};
  const corrected=calculate([...transactions,baseline,{...base,type:'재고조정',date:'2026-12-12',weight:-20,boxCount:2,stockArrivalDate:back.date}]);
  assert.deepEqual([corrected[originKey].stock,corrected[originKey].stockBoxes,corrected[returnKey].stock,corrected[returnKey].stockBoxes],[300,30,180,22]);
}
console.log('PASS: partial and return transfers, source/date identity, as-of balances, FIFO, selected sales, re-transfers, box baseline, stock correction and original valuation for tracked and historical receipts.');

for(const type of ['입고','생산입고']){
  const receipt={product:'QA',lot:'QA-LOT',stockRowId:'QA-ROW',stockLocation:factory,type,date:'2026-12-07',weight:100,boxCount:10};
  const sale={...receipt,type:'출고',date:'2026-12-11',weight:10,boxCount:1};
  const transfer={...receipt,type:'재고이동',date:'2026-12-16',fromLocation:factory,toLocation:warehouse,weight:10,boxCount:1,transferBatchId:'later'};
  for(const boxCount of [null,undefined,'',' ',0]){
    const tx=[receipt,sale,{...sale,date:'2026-12-12',boxCount},{...sale,date:'2026-12-13'},transfer];
    const before=structuredClone(tx);
    const at=date=>Object.values(calculate(tx,{asOfDate:date})).map(s=>[s.stock,s.stockBoxes]);
    assert.deepEqual(at('2026-12-06'),[]);
    assert.deepEqual(at('2026-12-11'),[[90,9]]);
    assert.deepEqual(at('2026-12-12'),[[80,9]]);
    assert.deepEqual(at('2026-12-13'),[[70,8]]);
    assert.deepEqual(tx,before);
  }
}
console.log('PASS: dated weight-only sales keep the recorded box balance for inbound and produced stock.');

const rawBoxes=[{id:'A',weight:7.8},{id:'B',weight:10.15},{id:'C',weight:13.05}];
const rawReceipt={product:'QA raw',lot:'R',origin:'국내산',price:1000,stockRowId:'raw-source',type:'입고',stockLocation:factory,
  date:'2026-12-06',weight:31,boxCount:3,_pdaRawBoxes:rawBoxes};
const rawMove=(date,from,to,boxes)=>({...rawReceipt,type:'재고이동',date,stockLocation:from,fromLocation:from,
  toLocation:to,weight:boxes.reduce((s,b)=>s+b.weight,0),boxCount:boxes.length,_pdaAction:'transfer',_pdaRawBoxes:boxes});
const rawMoves=[rawReceipt,rawMove('2026-12-08',factory,warehouse,rawBoxes.slice(0,2)),rawMove('2026-12-10',warehouse,factory,[rawBoxes[0]])];
const rawBase=receiptKey(rawReceipt),returned=arrivalKey(rawBase,'2026-12-10');
const sellA={...rawReceipt,type:'출고',date:'2026-12-11',weight:7.8,boxCount:1,_pdaRawBoxes:undefined,_pdaRawPackageId:'A'};
const rounded=n=>Math.round(n*100)/100;
for(const [part,qty,box] of [[rawBase,13.05,1],[returned,0,0]]){
  const stock=calculate([...rawMoves,sellA])[part];
  assert.deepEqual([rounded(stock.stock),stock.stockBoxes],[qty,box],'Scan must debit the specific package, even after returning to the original site');
}
const together=calculate([...rawMoves,rawMove('2026-12-11',factory,warehouse,[rawBoxes[0],rawBoxes[2]])]);
assert.equal(rounded(together[rawBase].stock),0);
assert.equal(rounded(together[returned].stock),0);
const whRows=Object.values(together).filter(s=>s.stockLocation===warehouse);
assert.deepEqual(whRows.map(s=>[s.stockArrivalDate,rounded(s.stock),s.stockBoxes]).sort(),[['2026-12-08',10.15,1],['2026-12-11',20.85,2]]);
assert.equal(Math.round(whRows.reduce((s,r)=>s+r.stock*r.price,0)),31000);
const labelEvents=rawMoves.map((r,i)=>({...r,_pdaRawBoxes:undefined,_pdaLabelId:i?'label-A':undefined,
  weight:i?7.8:31,boxCount:i?1:3}));
const labelBalances=calculate([...labelEvents,{...sellA,_pdaLabelId:'label-A',_pdaRawPackageId:undefined,stockArrivalDate:''}]);
assert.deepEqual([rounded(labelBalances[rawBase].stock),rounded(labelBalances[returned].stock),labelBalances[returned].stockBoxes],[23.2,0,0]);
console.log('PASS: PDA label and raw barcode scans debit their actual arrival, mixed-date grouped box movements reconcile kg, boxes and inventory value.');
