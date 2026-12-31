const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
class E {
 constructor(tag='div'){this.tag=tag;this.children=[];this.style={};this.hidden=false;this.disabled=false;this.classList={toggle(){}};this.ownerDocument=document;this._text='';this.rows=[];}
 append(...children){this.children.push(...children);}
 replaceChildren(...children){this._text='';this.children=children;this.rows=[];}
 get textContent(){return this._text+this.children.map(x=>typeof x==='string'?x:x.textContent).join('');}
 set textContent(x){this._text=String(x??'');this.children=[];}
 hasChildNodes(){return this.children.length>0||this._text.length>0;}
 insertRow(){const tr=new E('tr');tr.cells=[];tr.insertCell=()=>{const c=new E('td');tr.cells.push(c);tr.append(c);return c};this.rows.push(tr);this.append(tr);return tr;}
}
const fields=new Map();let host={querySelector(s){const k=s.match(/"([^"]+)"/)[1];if(!fields.has(k))fields.set(k,new E());return fields.get(k);}};
const document={getElementById(){return host;},createElement(t){return new E(t);},createDocumentFragment(){return new E('fragment');}};
const window={};let source=fs.readFileSync(process.argv[2]||require('node:path').join(__dirname,'..','welstory-dispatch.js'),'utf8').replace('root.DBMTWelstoryDispatch=Object.freeze({open,applyPermissions});','root.DBMTWelstoryDispatch=Object.freeze({open,applyPermissions,render,clearView});');
vm.runInNewContext(source,{window,document,Intl,Date,Map,Set,Math,console});
const render=window.DBMTWelstoryDispatch.render,get=k=>fields.get(k),row={name:'TEST-A',unit:'KG',qty:130,kg:130,allocations:'TEST 130KG',pack:'130K * 1',boxKg:null};
const t1='2026-12-31T03:00:00Z',t2='2026-12-31T04:31:00Z',t3='2026-12-31T05:11:00Z';
const event=(name,kind,before,after)=>({name,kind,before,after,center:'TEST',store:'TEST',unit:'KG',beforeBoxKg:null,afterBoxKg:null});
const morning={rounds:[{slot:10,checkedAt:t1}],events:[{...event('OLDER','added',null,10),slot:10,checkedAt:t1,previousSlot:9}]};
let snap={checkedAt:t3,observedAt:t2,totalKg:130,summary:[row],additions:[{...row,center:'TEST',store:'TEST'}],morning,changeHistory:[{checkedAt:t2,events:[event('TEST-A','added',null,130)]},{checkedAt:t3,events:[event('TEST-B','removed',5,null)]}]};
render(snap);
assert.equal(get('history').hidden,false);assert.equal(get('morning').hidden,false);assert.equal(get('delta').hidden,true);
assert.match(get('history-events').textContent,/13:31.*TEST-A \+130 kg/);assert.match(get('history-events').textContent,/14:11.*TEST-B 5 kg → 0/);assert.match(get('body').textContent,/13:31 추가/);
let groups=get('history-events').children[0].children;assert.notEqual(groups[0].children[0].children[0].style.backgroundColor,groups[1].children[0].children[0].style.backgroundColor);
render({...snap,changeHistory:[],morning});assert.equal(get('history').hidden,true);assert.equal(get('delta').hidden,false);assert.match(get('added').textContent,/13:31 추가/);
render({...snap,changeHistory:[{checkedAt:t1,events:[event('TEST-A','added',null,130)]}],morning});assert.equal(get('morning').hidden,true);assert.equal(get('history').hidden,false);
window.DBMTWelstoryDispatch.clearView();assert.equal(get('history').hidden,true);assert.equal(get('history-events').textContent,'');
console.log('PASS: accumulated rounds, removals, row badges, distinct time colors, legacy fallback, duplicate legacy filtering, clearing view');
