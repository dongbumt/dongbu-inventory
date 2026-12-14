const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
for(const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);
const source = name => {
  const match = html.match(new RegExp(`function ${name}\\([^]*?\\n\\}`));
  assert(match, `Missing ${name}`);
  return match[0];
};
const elements = new Map();
const field = (id, value = '') => {
  const element = {value, style: {}, title: '', textContent: '', innerHTML: ''};
  elements.set(id, element);
  return element;
};
for(const id of [
  'tsp-result-body','tsp-result-count','tsp-selected-summary','tsp-confirm',
  'tsp-search-all','tsp-search-name','tsp-search-lot','tsp-search-origin','tsp-search-location',
  't-stock-search','t-product-input','t-packunit','t-origin-display','t-origin-input',
  't-lot','t-proddate','t-stock-key','t-stock-price','t-stock-location','t-weight',
  't-box-count','t-note','lot-match-area'
]) field(id);
field('t-type', '출고');
field('bulk-out-date', '2026-12-14');
const modal = field('txn-stock-picker-modal');
modal.classList = {contains: () => false};
const table = {classList: {toggle: () => {}}};
field('tsp-result-head').closest = () => table;

const stockA = {key:'A',product:'돈등심',lot:'LOT-A',origin:'국내산',packunit:'5KG',
  proddate:'2026-10-08',price:1000,stockLocation:'가공장',stock:100,stockBoxes:12};
const stockB = {...stockA,key:'B',lot:'LOT-B',stock:45,stockBoxes:null,stockArrivalDate:'2026-12-08'};
const context = {
  document:{getElementById:id=>elements.get(id)||null,querySelectorAll:()=>[],querySelector:()=>null},
  stocks:[stockA,stockB],editTxn:null,txnStockPickerRows:[],txnStockPickerIndex:-1,
  txnStockPickerTargetInput:null,labelProducts:[],
  getEditingTransaction:()=>context.editTxn,
  outboundStockOptionsForEdit:()=>context.stocks,
  bulkOutboundStockOptions:()=>context.stocks,
  bulkOutboundShipmentStockOptions:()=>context.stocks,
  stockOptionFromTransaction:t=>t?{key:t.stockKey}:null,
  sameBulkOutboundStockOption:(a,b)=>a.key===b.key,
  parseAppNumber:value=>Number(value)||0,
  normalizeOriginName:value=>value||'',normalizeStockLocation:value=>value||'가공장',
  stockLocationKey:value=>value||'',sameOriginText:(a,b)=>a===b,
  bulkOutboundSearchKey:value=>String(value||'').toLowerCase(),
  bulkOutboundSearchText:s=>s.product+' '+s.lot,
  txnStockPickerProductMeta:()=>({brand:'',grade:'',factoryNo:''}),
  htmlEscape:value=>String(value),
  isProductionInputStockPicker:()=>context.txnStockPickerTargetInput?.dataset?.pickerContext==='production-input',
  getTxnStockPickerOptions:()=>context.txnStockPickerTargetInput ? context.stocks : context.getTxnStockSearchOptions(),
  ensureOutProductOption:()=>{},bulkOutboundStockLabel:s=>s.product+' / '+s.lot,
  autoFillTxnPrice:()=>{},toast:()=>{},refreshBulkOutboundPrice:()=>{},updateBulkOutboundAmount:()=>{}
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname,'..','stock-locations.js'),'utf8'),context);
for(const name of [
  'parseOptionalBoxCount','boxCountDisplay','availableStockForEdit','availableBoxesForEdit',
  'getTxnStockSearchOptions','stockPickerDisplayDate','stockPickerBoxLabel','refreshTxnStockPickerColumns',
  'revealTxnPickerRow','renderTxnStockPicker','syncTxnStockPickerSelection','selectTxnStock','selectBulkOutboundStock',
  'selectProdInputStock','confirmTxnStockPicker','renderProdInputStockSuggestions'
]) vm.runInContext(source(name),context);

context.refreshTxnStockPickerColumns(true);
assert.match(elements.get('tsp-result-head').innerHTML, /<th>출고일 재고<\/th><th>박스수<\/th>/);
context.renderTxnStockPicker();
assert.match(elements.get('tsp-result-body').innerHTML, /12 박스/);
assert.match(elements.get('tsp-result-body').innerHTML, /미기록/);
assert.match(elements.get('tsp-selected-summary').textContent, /100\.00 KG · 12 박스/);

context.selectTxnStock('A');
assert.equal(elements.get('t-weight').value, '100.00');
assert.equal(elements.get('t-box-count').value, '12');
elements.get('t-box-count').value = '5';
context.selectTxnStock('A');
assert.equal(elements.get('t-box-count').value, '5', 'Keep a manually changed box count');
context.selectTxnStock('B');
assert.equal(elements.get('t-box-count').value, '', 'Unknown box stock stays unrecorded');
const stockC = {...stockA,key:'C',lot:'LOT-C',stock:8,stockBoxes:0};
context.stocks.push(stockC);
context.selectTxnStock('C');
assert.equal(elements.get('t-box-count').value, '0', 'Recorded zero must not become blank');
context.editTxn = {stockKey:'A',weight:10,boxCount:2};
const editable = context.getTxnStockSearchOptions().find(s=>s.key==='A');
assert.equal(editable.stock, 110);
assert.equal(editable.stockBoxes, 14);
context.renderTxnStockPicker(true);
assert.match(elements.get('tsp-result-body').innerHTML, /14 박스/);

const rowFields = new Map();
for(const cls of ['.bulk-out-key','.bulk-out-box-count','.bulk-out-weight','.bulk-out-product',
  '.bulk-out-origin','.bulk-out-lot','.bulk-out-packunit','.bulk-out-proddate',
  '.bulk-out-stock','.bulk-out-stock-price','.bulk-out-location',
  '.bulk-out-origin-cell','.bulk-out-lot-cell','.bulk-out-stock-cell']) rowFields.set(cls,{value:'',textContent:'',title:''});
const row = {querySelector:cls=>rowFields.get(cls)||null};
const input = {value:'',closest:()=>row};
context.selectBulkOutboundStock(input,'A');
assert.equal(rowFields.get('.bulk-out-weight').value,'100.00');
assert.equal(rowFields.get('.bulk-out-box-count').value,'12');
context.selectBulkOutboundStock(input,'B');
assert.equal(rowFields.get('.bulk-out-box-count').value,'');

const newer = {...stockA,key:'newer',lot:'LOT-A',source:'입고',inboundDate:'2026-12-03',proddate:'2026-11-01'};
const older = {...stockA,key:'older',lot:'LOT-Z',source:'생산입고',inboundDate:'2026-12-04',proddate:'2026-11-24'};
const sameDate = {...newer,key:'same-date',lot:'LOT-0',price:900};
const undated = {...stockA,key:'undated',lot:'LOT-00',proddate:''};
const firstProduct = {...newer,key:'first-product',product:'갈비살',inboundDate:'2026-12-10'};
const existingStocks = context.stocks;
context.stocks = [newer,sameDate,undated,older,firstProduct];
context.txnStockPickerTargetInput = {closest:selector=>selector==='#bulk-outbound-tbody > tr' ? row : null};
context.renderTxnStockPicker(true);
assert.deepEqual(Array.from(context.txnStockPickerRows, stock=>stock.key),
  ['first-product','older','newer','same-date','undated'],
  'Bulk outbound sorts by product then the displayed date, with equal dates stable and undated rows last');
context.txnStockPickerTargetInput = null;
context.renderTxnStockPicker(true);
const singleOrder = Array.from(context.txnStockPickerRows, stock=>stock.key);
assert(singleOrder.indexOf('newer') < singleOrder.indexOf('older'), 'Single outbound retains its existing lot priority');
context.stocks = existingStocks;

context.txnStockPickerTargetInput = {dataset:{pickerContext:'production-input'}};
context.refreshTxnStockPickerColumns();
assert.match(elements.get('tsp-result-head').innerHTML, /<th>현재고<\/th><th>박스수<\/th>/);
context.renderTxnStockPicker(true);
assert.match(elements.get('tsp-result-body').innerHTML, /12 박스/);

for(const id of [
  'prod-in-results-1','prod-in-product-1','prod-in-lot-1','prod-in-origin-1',
  'prod-in-packunit-1','prod-in-proddate-1','prod-in-stock-price-1',
  'prod-in-location-1','prod-in-stock-row-id-1','prod-in-stock-note-1',
  'prod-in-qty-1','prod-in-box-count-1','prod-in-price-1'
]) field(id);
field('prod-in-1').dataset = {};
const productionPicker = field('prod-in-sel-1');
productionPicker.dataset = {pickerContext:'production-input',productionRowId:'1',stockKey:''};
elements.get('prod-in-qty-1').focus = () => {};
Object.assign(context,{
  STOCK_LOCATION_DEFAULT:'가공장',
  isStockProductSelectable:()=>true,
  getPriceFromLot:(_product,_lot,_origin,_source,price)=>price,
  getFilteredProdInputStockOptions:()=>[stockA,stockB],
  jsArg:value=>JSON.stringify(value),
  getProdInputStockLabel:s=>s.product+' / '+s.lot,
  setProdInputStockIdentityReadOnly:()=>{},
  updateProdOutputOriginsFromInputs:()=>{},
  closeTxnStockPicker:()=>{},
  requestAnimationFrame:callback=>callback()
});
const confirmProductionStock = stock => {
  context.txnStockPickerTargetInput = productionPicker;
  context.txnStockPickerRows = [stock];
  context.txnStockPickerIndex = 0;
  context.confirmTxnStockPicker();
};
confirmProductionStock(stockA);
assert.equal(elements.get('prod-in-qty-1').value,'100.00');
assert.equal(elements.get('prod-in-box-count-1').value,'12');
elements.get('prod-in-box-count-1').value = '5';
confirmProductionStock(stockA);
assert.equal(elements.get('prod-in-box-count-1').value,'5','Reselecting the same stock preserves a manual count');
confirmProductionStock(stockB);
assert.equal(elements.get('prod-in-box-count-1').value,'','Unknown box stock stays unrecorded');
confirmProductionStock(stockC);
assert.equal(elements.get('prod-in-box-count-1').value,'0','Recorded zero is filled');
context.renderProdInputStockSuggestions(1);
assert.match(elements.get('prod-in-results-1').innerHTML, /"A","","",12,""\)/);
assert.match(elements.get('prod-in-results-1').innerHTML, /"B","","",null,"2026-12-08"\)/);

console.log('PASS: bulk outbound stock order, stock picker box display and autofill');
