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
const window={};let source=fs.readFileSync(process.argv[2]||require('node:path').join(__dirname,'..','welstory-dispatch.js'),'utf8').replace('root.DBMTWelstoryDispatch=Object.freeze({open,applyPermissions});','root.DBMTWelstoryDispatch=Object.freeze({open,applyPermissions,render,clearView,renderAllocations});');
vm.runInNewContext(source,{window,document,Intl,Date,Map,Set,Math,console});
const render=window.DBMTWelstoryDispatch.render,get=k=>fields.get(k),row={name:'TEST-A',unit:'KG',qty:130,kg:130,allocations:'TEST 130KG',pack:'130K * 1',boxKg:null};

const renderAllocations=window.DBMTWelstoryDispatch.renderAllocations;
const c=new E('td');renderAllocations(c,'용인 1 하우스플랜(김포) 5KG, 용인 1 하우스플랜(의정부) 4KG, 평택 4 멜라(영등포) 3KG');
const red=c.children.filter(x=>typeof x!=='string'&&x.style.color==='#c62828');
assert.equal(red.length,1);assert.equal(red[0].textContent,'하우스플랜(의정부) 4KG [멜라스펙]');assert.equal(red[0].style.printColorAdjust,'exact');
assert.match(c.textContent,/하우스플랜\(김포\) 5KG/);assert.match(c.textContent,/멜라\(영등포\).*3 KG/);
const single=new E('td');renderAllocations(single,'용인 1 하우스플랜(의정부)점 4KG');
assert.equal(single.children.filter(x=>typeof x!=='string'&&x.style.color==='#c62828').length,2);
assert.match(single.textContent,/멜라스펙.*4 KG/);
const no=new E('td');renderAllocations(no,'용인 1 하우스플랜(김포) 5KG');assert.doesNotMatch(no.textContent,/멜라스펙/);
const near=new E('td');renderAllocations(near,'용인 1 하우스플랜(의정부)별관 5KG');assert.doesNotMatch(near.textContent,/멜라스펙/);
console.log('PASS mixed orders, exact outlet, quantity color, print-color and label');

