// Run with node tools/test-welstory-catalog-match-model.cjs. No ERP connection.
const assert=require('node:assert/strict');
require('../welstory-catalog-match.js');
const {suggest}=DBMTWelstoryCatalogMatch;
const sku=(id,name,origin='')=>({id,name,origin});
const products=[
  sku('a','목전지(작업)','미국산'),sku('b','목전지(제육)'),sku('c','전지(작업)'),
  sku('d','부채살(작업)','호주산'),sku('e','부채살'),sku('f','후지(작업)'),
  sku('g','미후지(작업)'),sku('h','삼겹양지(작업)'),sku('i','냉장삼겹살'),
  sku('j','돈등심(작업)','국내산'),sku('k','차돌양지'),sku('l','차돌양지(작업)')
];
const spec=(id,skuIds,cutting_spec,presets,extra={})=>{
  const sales_products=skuIds.map(id=>products.find(p=>p.id===id));
  return {id,trader:'예시식당',material:sales_products[0].name,cutting_spec,presets,sales_products,...extra};
};
const item=(name,spec='',extra={})=>({name:'(예시식당)'+name,spec,links:[],unit:'KG',...extra});
const specs=[
  spec('ribs',['a'],'15*30*40mm 갈비',['예시식당(갈비)']),
  spec('roast',['b'],'3*30*60mm 제육',['예시식당(제육)']),
  spec('shoulder',['c'],'3*30*60mm 제육',['제육']),
  spec('slice',['d','e'],'슬라이스 20mm',['얇게','슬라이스'],{outer_packaging_spec:'2KG * 5PAC/BOX'}),
  spec('cube',['d'],'20mm 큐브',['큐브'],{trader:'예시식당(분점)'}),
  spec('rear',['f'],'3*30*60mm 제육',['제육']),
  spec('strips',['f'],'5*5*50mm 잡채',['잡채']),
  spec('skin',['g'],'3*30*60mm 제육',['제육']),
  spec('beef',['h'],'2mm 돌돌말이',['말이']),spec('pork',['i'],'2mm 슬라이스',['대패']),
  spec('loin',['j'],'20*20*60mm 탕수육',['탕수육'],{origin:'국산'}),
  spec('raw',['k'],'원물',[]),spec('cut',['l'],'1.2MM슬라이스',['슬라이스']),
  spec('other',['b'],'3*30*60mm 제육',['다른식당'],{trader:'예시식당별관'})
];
function candidates(contract,list=specs){
  return suggest({products,specs:list,items:[contract]})[0].candidates;
}
function best(contract,id,review=false){
  const [candidate]=candidates(contract);
  assert.equal(candidate?.spec.id,id,contract.name);
  assert.equal(candidate.review,review,contract.name+': '+candidate.reasons.join(', '));
  return candidate;
}
const roast=item('돈목전지(불고기,제육볶음용),미국산','30*60*3/KG');
assert.deepEqual(candidates(roast).map(c=>c.spec.id),['roast','ribs']);
best(roast,'roast');
assert.ok(best(item('돈목전지(갈비용),미국산','40×30×20/KG'),'ribs',true).reasons.some(r=>r.includes('치수')));
const sliced=item('부채살,20MM슬라이스,호주산','2KG*5PAC/BOX');
assert.deepEqual(best(sliced,'slice').links,['d','e'].map(product_id=>({product_id,memos:['얇게','슬라이스']})));
best(item('우부채살,20MM 큐브,호주산'),'cube');
best(item('찹스테이크,부채살,호주산','2cm'),'cube');
assert.ok(best(item('부채살,20mm슬라이스,호주산','2KG*3PK/BOX'),'slice',true).reasons.some(r=>r.includes('포장')));
assert.ok(best(item('부채살,20mm슬라이스,미국산'),'slice',true).reasons.some(r=>r.includes('원산지')));
best(item('돈후지(잡채용)'),'strips');
best(item('돈후지(제육)'),'rear');
assert.deepEqual(candidates(item('돈미후지(제육)')).map(c=>c.spec.id),['skin']);
assert.deepEqual(candidates(item('수입우삼겹슬라이스')).map(c=>c.spec.id),['beef']);
best(item('삼겹살(작업)'),'pork');
best(item('돈등심/탕수육용,국내산','2*2*6CM,3KG/BOX'),'loin');
assert.ok(best(item('우차돌양지,박스원물'),'raw',true).reasons.some(r=>r.includes('전체 재고')));
best(item('차돌양지,슬라이스1.2mm'),'cut');
const tender=best(item('냉장돈등심,연육작업,탕수육용'),'loin',true);
assert.ok(tender.reasons.some(r=>r.includes('연육')));
assert.ok(tender.reasons.some(r=>r.includes('냉장')));
const chunks=item('돈후지,덩어리');
assert.ok(candidates(chunks,[spec('strip',['f'],'0.5*0.3*8mm(채)',['B'])])[0].review);
assert.ok(candidates(chunks,[spec('strip',['f'],'3x5x80mm',['B'])])[0].review);
const shared=suggest({products,items:[{...sliced,code:'001'},item('부채살,큐브','',{code:'002'}),{...roast,code:'003'}],
  specs:[...specs.filter(s=>s.id!=='cube'),spec('cube',['d'],'20mm 큐브',['슬 라 이 스'])]});
assert.deepEqual(shared.map(r=>r.candidates[0].spec.id),['slice','cube','roast']);
assert.deepEqual(shared.map(r=>r.candidates[0].review),[true,true,false]);
assert.ok(shared[0].candidates[0].reasons.some(r=>r.includes('공유')));
const tie=candidates(item('부채살'));
assert.equal(tie.length,2);
assert.ok(tie.every(c=>c.review&&c.reasons.some(r=>r.includes('여러 개'))));
const snapshot={products,specs,items:[
  item('미등록 품목'),{name:'부채살'},{name:'(다른식당)부채살'},
  {...roast,links:[{product_id:'a',memos:[]}]},roast
]};
const before=structuredClone(snapshot);
const result=suggest(snapshot);
assert.deepEqual(result.map(r=>r.candidates.length),[0,0,0,2]);
assert.equal(result[3].item,roast);
assert.deepEqual(snapshot,before);
console.log('PASS: isolated traders and cuts, aliases, purposes, mm/cm dimensions, packaging, origins, ambiguous and unlinked contracts.');
