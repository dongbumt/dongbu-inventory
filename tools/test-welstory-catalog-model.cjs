// Synthetic fixtures. Run with node tools/test-welstory-catalog-model.cjs.
const assert=require('node:assert/strict');
require('../ledger-model.js');
require('../stock-ledger.js');
require('../welstory-model.js');
require('../welstory-catalog-model.js');
const model=DBMTWelstoryCatalogModel;
const products=[
  {id:'a',name:'부채살(작업)',kind:'제품',brand:'A',origin:'호주산'},
  {id:'b',name:'부채살(작업)',kind:'제품',brand:'B',origin:'호주산'},
  {id:'raw',name:'부채살',kind:'원료육',origin:'호주산'},
  {id:'preview',name:'목전지',kind:'원료육',origin:'미국산'}
];
const [a,b,raw,preview]=products;
const link=(product_id,...memos)=>({product_id,memos});
const items=[
  {code:'0001',unit:'BOX',links:[link('a','큐브','공장 A'),link('raw','원물')]},
  {code:'0002',unit:'KG',links:[link('a','큐브'),link('b')]},
  {code:'0003',unit:'PAC',links:[]}
];
const receipt=(sku,id,weight,stockNote,extra={})=>({
  id,type:sku.kind==='제품'?'생산입고':'입고',date:'2026-12-01',product:sku.name,origin:sku.origin,
  labelProductId:sku.id,stockRowId:id,lot:'SAME',stockLocation:'가공장',weight,stockNote,...extra
});
const main=receipt(a,'main',40.12,'공장Ａ / 20mm 큐 브',{welstorySpecId:'old-spec'});
const boxes=receipt(raw,'boxes',9.99,'원물',{_pdaRawBoxes:[{id:'box',weight:9.99}],boxCount:1});
const ledger=[
  main,{...main,id:'sale',type:'출고',date:'2026-12-02',weight:5.05},
  {...main,id:'move',type:'재고이동',date:'2026-12-03',weight:5,fromLocation:'가공장',toLocation:'물류창고',labelProductId:'',stockNote:''},
  receipt(a,'other',1.04,'일반'),receipt(b,'similar',20.2,'큐브'),
  receipt(b,'legacy',1.01,'구형',{labelProductId:'',stockRowId:'',brand:'B'}),
  receipt(a,'ambiguous',95,'큐브',{labelProductId:'',lot:'AMB'}),
  receipt(a,'deleted',100,'큐브',{deleted_at:'2026-12-02'}),receipt(raw,'pending',100,'원물',{_pdaProvisional:true}),
  boxes,boxes,{...boxes,id:'out',type:'출고',date:'2026-12-02',weight:10,_erpRawOutbound:true},
  receipt(raw,'edited',3.32,'입고 정정',{_stockNoteEdited:true,_stockNoteBeforeEdit:'원물'}),
  receipt(raw,'cleared',2,'',{_stockNoteEdited:true,note:'원물'}),
  receipt(preview,'unlinked',8.6,'특수')
];
const snapshot={items,products,ledger};
const data=model.prepare(snapshot);
assert.deepEqual(data.items,items);
assert.deepEqual(data.products,products);
const result=model.match(data,items[0].links);
assert.equal(result.kg,35.06,'35.07 kg after sale plus a negative 0.01 kg box balance');
assert.deepEqual(result.rows.map(row=>row.labelProductId).sort(),['a','a','raw']);
assert.equal(new Set(result.rows.map(row=>row.stockLocation)).size,2);
assert.equal(model.match(data,[...items[0].links,link('a','공장a','큐브')]).kg,35.06);
assert.equal(model.match(data,items[1].links).kg,56.28,'shared memo, distinct SKU policies and unique legacy SKU');
assert.deepEqual(model.match(data,items[2].links),{rows:[],kg:0});
assert.equal(model.match(data,[link('raw','  ')]).kg,5.31,'whole stock includes edited and cleared notes');
assert.equal(model.match(data,[link('raw','정 정')]).kg,3.32);
assert.ok(data.notes.get('a').includes('일반'));
assert.ok(data.notes.get('a').includes('큐브'));
assert.ok(!data.notes.get('b').includes('일반'));
assert.ok(!data.byProduct.has('preview'));
const draft=model.prepare(snapshot,['preview','empty']);
assert.equal(model.match(draft,[link('preview','특수')]).kg,8.6);
assert.deepEqual(draft.notes.get('preview'),['특수']);
assert.deepEqual(draft.byProduct.get('empty'),[]);
assert.deepEqual(draft.notes.get('empty'),[]);
console.log('PASS: catalog IDs, per-SKU notes, legacy/raw stock, transfers, negative balances and previews.');
