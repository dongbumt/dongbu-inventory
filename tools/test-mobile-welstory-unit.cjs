const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
class Element {
 constructor(tag='div'){this.tagName=tag;this.childNodes=[];this.value='';this.events=new Map();}
 append(...nodes){this.childNodes.push(...nodes);}
 replaceChildren(...nodes){this.childNodes=nodes;this.own='';}
 get textContent(){return (this.own||'')+this.childNodes.map(c=>c.textContent??c).join(' ');}
 set textContent(value){this.own=String(value);this.childNodes=[];}
 addEventListener(event,fn){this.events.set(event,fn);}
 fire(event){return this.events.get(event)?.();}
}
const panels=['stock','dispatch'].map(name=>{
 const fields=Object.fromEntries(['list','message','refresh',...(name==='stock'?['search']:['history','excel','date'])].map(k=>[k,new Element()]));
 return {fields,querySelector:s=>fields[s.split('"')[1]]};
});
const [stock,dispatch]=panels.map(p=>p.fields);
let accountToken='';
const c=vm.createContext({Intl,Date,AbortController,setTimeout,clearTimeout,console,
 document:{createElement:t=>new Element(t),getElementById:id=>panels[id.endsWith('stock')?0:1]}});
for(const f of ['stock-locations.js','stock-ledger.js','ledger-model.js','welstory-model.js','mobile-welstory.js'])
 vm.runInContext(fs.readFileSync(path.join(root,f),'utf8'),c,{filename:f});
const html=fs.readFileSync(path.join(root,'mobile-admin.html'),'utf8');
for(const x of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))if(x[1].trim())new vm.Script(x[1]);
assert.equal((html.match(/data-view="/g)||[]).length,11);
const raw={ok:true,specs:[{id:'s',trader:'샘플거래처',material:'우부채살',cutting_spec:'2.3cm',sales_products:[{id:'p',name:'냉동 우부채살'}]}],
 products:[{id:'p',name:'냉동 우부채살'}],ledger:[{id:'r',type:'입고',date:'2026-12-18',product:'냉동 우부채살',labelProductId:'p',weight:46.94,boxCount:2,lot:'QA-001',stockRowId:'stock-1'}]};
const calls=[];let reply,active=true;
const ui=c.DBMTMobileWelstory.create({getToken:()=>accountToken,active:()=>active,rpc:async(n,p)=>{calls.push({n,p});return reply;}});
(async()=>{
 await ui.show('welstory-stock');assert.match(stock.message.textContent,/모바일 관리자 로그인/);assert.equal(calls.length,0);
 accountToken='mobile-test-token';reply={ok:false,code:'permission_denied'};await ui.show('welstory-stock');
 assert.match(stock.message.textContent,/조회 권한/);assert.equal(stock.list.childNodes.length,0);
 reply=raw;await ui.show('welstory-stock');
 const productCard=stock.list.childNodes[0];
 assert.equal(productCard.childNodes[0].childNodes[1].textContent,'46.94kg');
 assert.equal(productCard.childNodes[2].childNodes[1].childNodes[0].childNodes[1].textContent,'46.94kg · 2박스');
 assert.match(stock.list.textContent,/LOT QA-001/);
 reply={...raw,ledger:[...raw.ledger,
   {...raw.ledger[0],id:'r2',weight:1,boxCount:0,lot:'QA-002',stockRowId:'stock-2'},
   {...raw.ledger[0],id:'r3',weight:33,boxCount:undefined,lot:'QA-003',stockRowId:'stock-3'}]};
 await ui.show('welstory-stock');
 const detailRows=stock.list.childNodes[0].childNodes[2].childNodes.slice(1);
 const amountFor=lot=>detailRows.find(row=>row.textContent.includes(lot)).childNodes[0].childNodes[1].textContent;
 assert.equal(amountFor('QA-001'),'46.94kg · 2박스');
 assert.equal(amountFor('QA-002'),'1kg · 0박스');
 assert.equal(amountFor('QA-003'),'33kg · 박스 수량 미확인');
 stock.search.value='없는 품목';stock.search.fire('input');assert.match(stock.list.textContent,/조건에 맞는 재고가 없습니다/);
 assert.equal(calls.at(-1).p.p_token,'mobile-test-token');
 dispatch.date.value='2026-12-20';
 reply={ok:true,snapshot:{observedAt:'2026-12-19T00:21:00Z',checkedAt:'2026-12-19T00:31:00Z',hasExcel:true,totalKg:4,
   summary:[{name:'가상 <img> 우부채살',allocations:'테스트센터 1',qty:1,unit:'BOX',pack:'4K × 1박스',kg:4}],
   additions:[{name:'가상 우부채살',qty:1,unit:'BOX',center:'테스트센터',store:'테스트점'}]}};
 await ui.show('welstory-dispatch');
 assert.equal(calls.at(-1).p.p_ship_date,'2026-12-20');assert.match(dispatch.message.textContent,/총중량 4kg/);
 assert.match(dispatch.list.textContent,/<img>/);assert.match(dispatch.history.textContent,/추가 1 박스/);
 assert.equal(dispatch.excel.disabled,false);
 const invalid=ui.show('welstory-dispatch');
 ui.reset();accountToken='';active=false;
 await invalid;
 assert.equal(dispatch.list.childNodes.length,0);assert.equal(accountToken,'');
 assert.equal(dispatch.excel.disabled,true);
 assert.ok(calls.every(call=>['dbmt_mobile_admin_welstory_dispatch','dbmt_mobile_admin_welstory_stock'].includes(call.n)));
 console.log('Mobile Welstory unit: menu count, single mobile auth, real stock model, lot detail, search, dispatch, logout PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
