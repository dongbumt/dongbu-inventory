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
    const kgOnly={...base,type:'재고조정',date:'2026-12-12',weight:-5,stockArrivalDate:back.date};
    const adjusted=calculate([{...receipt,boxCount:null},{...first,_pdaAction:'transfer'},
      {...back,_pdaAction:'transfer',stockArrivalDate:first.date},kgOnly]);
    assert.deepEqual([adjusted[originKey].stockBoxes,adjusted[returnKey].stock,adjusted[returnKey].stockBoxes],[null,195,20]);
  }
  const secondMove=move('2026-12-11',factory,warehouse,80,8,{stockArrivalDate:back.date,transferSourceLedgerKey:returnKey});
  assert.deepEqual(balances([...transactions,secondMove]),[[factory,receipt.date,300,30],[factory,back.date,120,12],[warehouse,secondMove.date,80,8]].sort());
  // A selected receipt may go below zero. Even a 0.01 kg shortage belongs to
  // that receipt, not to another source with the same product and LOT.
  const other={...receipt,id:'other',stockRowId:id?'QA-other':'',price:6200,weight:80,boxCount:8};
  for(const weight of [500.01,525]){
    const shortage=Math.round((500-weight)*100);
    const postings=[receipt,other,{...sale,price:9000,weight,stockArrivalDate:''}];
    const sold=calculate(postings);
    assert.equal(Math.round(sold[originKey].stock*100),shortage);
    assert.equal(sold[originKey].total_out,weight);
    assert.equal(sold[originKey].stockBoxes,42);
    assert.equal(sold[receiptKey(other)].stock,80);
    assert.equal(calculate(postings,{asOfDate:back.date})[originKey].stock,500);
    assert(globalThis.DBMTStockLedger.filterRows(Object.values(sold)).includes(sold[originKey]));
    for(const extra of [{},{transferSourceLedgerKey:originKey,transferBatchId:'test'}]){
      const transfer={...first,weight,stockArrivalDate:'',...extra};
      const moved=calculate([receipt,other,transfer]);
      const target=moved[arrivalKey(receiptKey({...receipt,stockLocation:warehouse}),first.date)];
      assert.equal(Math.round(moved[originKey].stock*100),shortage);
      assert.equal(moved[originKey].total_adjust,-weight);
      assert.equal(moved[originKey].stockBoxes,30);
      assert.equal(moved[receiptKey(other)].stock,80);
      assert.deepEqual([target.stock,target.stockBoxes],[weight,20]);
    }
  }
  const overReturn=calculate([...transactions,{...sale,stockArrivalDate:back.date,weight:501}]);
  assert.deepEqual([overReturn[originKey].stock,overReturn[returnKey].stock,overReturn[returnKey].stockBoxes],[300,-301,12]);
  const overMove=calculate([...transactions,{...secondMove,weight:501}]);
  assert.deepEqual([overMove[originKey].stock,overMove[returnKey].stock,overMove[returnKey].stockBoxes],[300,-301,12]);
  const baseline={...base,type:'박스기준',date:'2026-12-11',weight:0,boxCountAfter:24,stockArrivalDate:back.date};
  const corrected=calculate([...transactions,baseline,{...base,type:'재고조정',date:'2026-12-12',weight:-20,boxCount:2,stockArrivalDate:back.date}]);
  assert.deepEqual([corrected[originKey].stock,corrected[originKey].stockBoxes,corrected[returnKey].stock,corrected[returnKey].stockBoxes],[300,30,180,22]);
}
console.log('PASS: partial and return transfers, source/date identity, as-of balances, FIFO, selected sales, re-transfers, box baseline, stock correction and original valuation for tracked and historical receipts.');

// A returned production lot has a separate balance for its arrival date.
// The server may return boxbase_* before the earlier stock_adjust_* on reload.
{
  const base={product:'QA 제품',stockRowId:'qa-count',stockLocation:factory,lot:'QA',price:4500,proddate:'2026-11-29'};
  const receipt={...base,type:'생산입고',date:'2026-11-29',weight:350,boxCount:35};
  const move=(date,from,to,weight,boxCount,stockArrivalDate)=>({...base,type:'재고이동',date,stockLocation:from,
    fromLocation:from,toLocation:to,weight,boxCount,stockArrivalDate});
  const arrival='2026-12-11';
  const sale={...base,type:'출고',date:arrival,stockArrivalDate:arrival,weight:40,boxCount:4};
  const prior=[receipt,move('2026-11-30',factory,warehouse,350,35,''),move(arrival,warehouse,factory,350,35,'2026-11-30'),
    sale,move('2026-12-16',factory,warehouse,210,21,arrival)];
  const at={...base,date:'2026-12-18',stockArrivalDate:arrival};
  const adjust={...at,type:'재고조정',id:'stock_adjust_1',weight:-20,audit:{savedAt:'2026-12-18T09:25:40Z'}};
  const count={...at,type:'박스기준',id:'boxbase_1',weight:0,boxCountAfter:8,recordedAt:'2026-12-18T09:25:49Z'};
  const again={...count,id:'boxbase_2',recordedAt:'2026-12-18T09:26:08Z'};
  const result=(rows,asOfDate='')=>{
    const map=calculate(prior.concat(rows),{asOfDate});
    const item=map[arrivalKey(receiptKey(receipt),arrival)];
    return [item.stock,item.stockBoxes,map[receiptKey(receipt)].stockBoxes];
  };
  assert.deepEqual(result([count,again,adjust],'2026-12-17'),[100,10,0]);
  assert.deepEqual(result([adjust]),[80,10,0],'A kg-only correction does not change the recorded boxes');
  assert.deepEqual(result([adjust,count,again]),[80,8,0]);
  assert.deepEqual(result([count,again,adjust]),[80,8,0],'Reloading in ID order keeps the count on the correct arrival');
  const later={...sale,date:at.date,weight:10,boxCount:1,_serverAudit:{savedAt:'2026-12-18T09:27:00Z'}};
  assert.deepEqual(result([later,count,again,adjust]),[70,7,0],'A subsequent shipment is deducted from the count');
  assert.deepEqual(result([{...again,boxCountAfter:0},count,adjust]),[80,0,0],'A later explicit count of zero wins');
  assert.deepEqual(result([adjust,{...count,boxCountAfter:0},{...again,date:'2026-12-19'}]),[80,8,0]);
  for(const boxCount of [null,0,undefined,'']){
    const correction={...adjust,stockArrivalDate:'',boxCount};
    for(const original of [null,0,10]){
      const map=calculate([{...receipt,boxCount:original},correction]);
      assert.equal(map[receiptKey(receipt)].stockBoxes,original,'Preserve unknown, zero and known counts independently');
    }
  }
  assert.equal(calculate([{...adjust,weight:80,stockArrivalDate:''}])[receiptKey(receipt)].stockBoxes,null,
    'Do not infer zero boxes from an adjustment with no receipt');
  const legacy={...receipt,stockRowId:'',date:at.date,boxCount:0};
  const legacyCount={...count,stockRowId:'',stockArrivalDate:''};
  assert.equal(calculate([legacyCount,legacy])[receiptKey(legacy)].stockBoxes,8,
    'Even a same-day receipt without a row ID must precede its box count');
}
console.log('PASS: production return, weight adjustment, box baseline and later shipments retain the counted boxes on reload.');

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
