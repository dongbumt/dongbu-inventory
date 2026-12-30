const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const loader=require('../mobile-admin-loader.js');
const html=fs.readFileSync(path.join(__dirname,'../mobile-admin.html'),'utf8');
const source=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)[1];
const timeout=()=>Object.assign(new Error('canceling statement due to statement timeout'),{code:'57014',status:500});
const expired=()=>Object.assign(new Error('로그인이 만료되었습니다.'),{code:'28000',status:403});
const token='a'.repeat(64), account={account:{id:'test-id',displayName:'test'},serverTime:'2026-12-28T23:00:00Z'};
function fixture(handler){
  const values=new Map(),nodes=new Map(),calls=[],renders=[];
  class Element {
    constructor(id){this.id=id;this.value='';this.innerHTML='';this.textContent='';this.dataset={};this.tags=new Set();this.classList={add:(v)=>this.tags.add(v),remove:(v)=>this.tags.delete(v),contains:(v)=>this.tags.has(v),toggle:(v,b)=>b===undefined?(this.tags.has(v)?this.tags.delete(v):this.tags.add(v)):b?this.tags.add(v):this.tags.delete(v)}; }
  }
  function el(id){if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id)}
  const views=Array.from(html.matchAll(/<button\b[^>]*\bdata-view="([^"]+)"/g),m=>m[1]);
  const doc={getElementById:el,querySelectorAll(sel){if(sel==='.view')return views.map(x=>el('view-'+x));if(sel==='.menu button')return views.map(v=>{let e=el('menu-'+v);e.dataset.view=v;return e});return []}};
  const context=vm.createContext({console,document:doc,window:{addEventListener(){},scrollTo(){}},localStorage:{getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)},DBMTMobileAdminLoader:{...loader,request:(rpc,t,s,x,a)=>loader.request(rpc,t,s,x,a,async()=>{}),read:(rpc,t,s,a)=>loader.read(rpc,t,s,a,async()=>{})},DBMTMobileProduction:{reset(){},show:async name=>renders.push(name)},DBMTMobileWelstory:{create:()=>({reset(){},show:async name=>renders.push(name)})},DBMTStockLocations:{label:x=>x},fetch:async(url,options)=>{const name=url.split('/').at(-1),body=JSON.parse(options.body);calls.push({name,...body});try{let r=await handler(name,body);return {ok:true,status:200,text:async()=>JSON.stringify(r)}}catch(e){return{ok:false,status:e.status||500,text:async()=>JSON.stringify({message:e.message,code:e.code})}}},renders});
  doc.addEventListener=()=>{};
  vm.runInContext(source,context);
  vm.runInContext("renderSchedule=()=>renders.push('schedule');renderTransactions=()=>renders.push('transactions');renderProduction=()=>renders.push('production');renderStock=()=>renders.push('stock');renderDriver=()=>renders.push('driver');buildStockRows=rows=>{renders.push('stock-ledger:'+rows.map(r=>r.id).join(','));return []};",context);
  const renderEmployees=context.renderEmployees;
  context.renderEmployees=()=>{renders.push('employees');renderEmployees()};
  function run(code){return vm.runInContext(code,context)}
  function start(view='schedule'){return run(`adminToken='${token}';localStorage.setItem(TOKEN_KEY,adminToken);currentView='${view}';loadSnapshot()`)}
  return {calls,values,el,run,start,renders};
}
test('normal login fetches only session and selected schedule, no driver or ledger',async()=>{
  const f=fixture(async(name,b)=>name==='dbmt_mobile_admin_login'?{ok:true,token}:b.p_section==='session'?account:{section:b.p_section,data:[]});
  f.el('login-id').value='test';f.el('login-pin').value='1234';
  await f.run('loginAdmin({preventDefault(){}})');
  assert.deepEqual(f.calls.map(x=>x.p_section||x.name),['dbmt_mobile_admin_login','session','schedule']);
  assert.equal(f.el('app-view').classList.contains('hidden'),false);assert.equal(f.values.get('dbmt_mobile_admin_session_token'),token);
  assert.deepEqual(f.renders,['schedule']);
});
test('saved Welstory dispatch or stock view does not load unrelated full snapshot or driver',async()=>{
 for(const view of ['welstory-dispatch','welstory-stock']){const f=fixture(async()=>account);await f.start(view);assert.deepEqual(f.calls.map(x=>x.p_section),['session']);assert.deepEqual(f.renders,[view]);}
});
test('a saved expenses view falls back to schedule without requesting expenses',async()=>{
  assert.equal(/data-view="expenses"|id="view-expenses"|지출관리/.test(html),false);
  assert.deepEqual(loader.needs('expenses'),[]);
  const f=fixture(async(name,b)=>b.p_section==='session'?account:{section:b.p_section,data:[]});
  await f.start('expenses');
  assert.deepEqual(f.calls.map(x=>x.p_section),['session','schedule']);
  assert.deepEqual(f.renders,['schedule']);
  assert.equal(f.values.get('dbmt_mobile_admin_view'),'schedule');
});
test('employees hide pay and keep desktop position and hire order when filtering',async()=>{
  const rows=['대표','실장','본부장','과장','대리','주임','팀장','사원','기사','알바','기타',''].map((position,i)=>({name:'직원'+(12-i),position}));
  rows[7].hireDate='2024-01-01';
  rows.push({name:'직원77',position:'사원',hireDate:'2023-01-01',resignDate:'2025-01-01',settlement:{monthlySalary:9876543}});
  rows.reverse().push({name:'직원99',position:'사원',hireDate:'2022-01-01',monthlySalary:9876543});
  const f=fixture(async(name,b)=>b.p_section==='session'?account:{section:b.p_section,data:rows});
  const list=()=>f.el('employee-list').innerHTML;
  const names=()=>list().match(/직원\d+/g);
  f.el('employee-state').value='active';
  await f.start('employees');
  assert.deepEqual(names(),['직원12','직원11','직원10','직원9','직원8','직원7','직원6','직원99','직원5','직원4','직원3','직원2','직원1']);
  assert.doesNotMatch(list(),/월급|급여|9876543|9,876,543/);
  f.el('employee-state').value='all';f.el('employee-search').value='사원';f.run('renderEmployees()');
  assert.deepEqual(names(),['직원99','직원77','직원5']);
  assert.doesNotMatch(list(),/월급|급여|9876543|9,876,543/);
  f.el('employee-state').value='retired';f.el('employee-search').value='';f.run('renderEmployees()');
  assert.deepEqual(names(),['직원77']);
});
test('menu timeout retains authenticated session and offers retry; another menu is usable',async()=>{
  let fail=true;const f=fixture(async(name,b)=>{if(b.p_section==='session')return account;if(b.p_section==='schedule'&&fail)throw timeout();return {section:b.p_section,data:[]}});
  await f.start();assert.equal(f.values.get('dbmt_mobile_admin_session_token'),token);assert.equal(f.el('app-view').classList.contains('hidden'),false);assert.equal(f.el('retry-mobile-data').classList.contains('hidden'),false);assert.equal(f.el('view-schedule').classList.contains('active'),false);
  await f.run("showView('employees')");assert.deepEqual(f.renders,['employees']);fail=false;await f.run("showView('schedule')");assert.deepEqual(f.renders,['employees','schedule']);
});
test('startup temporary timeout keeps token and retry is available; expiry alone clears it',async()=>{
  let mode='timeout';const f=fixture(async(name,b)=>{if(mode==='timeout')throw timeout();if(mode==='expired')throw expired();return b.p_section==='session'?account:{section:b.p_section,data:[]}});
  await f.start();assert.equal(f.values.get('dbmt_mobile_admin_session_token'),token);assert.equal(f.el('retry-session').classList.contains('hidden'),false);
  mode='ok';await f.run('loadSnapshot()');assert.deepEqual(f.renders,['schedule']);mode='expired';await f.run('refreshAll()');assert.equal(f.values.has('dbmt_mobile_admin_session_token'),false);assert.equal(f.el('app-view').classList.contains('hidden'),true);
});
test('stock ledger receives all historical rows, not a recent-only slice',async()=>{
 const old={id:'old',date:'2025-01-01',lot:'old-lot',qty:46.94},linked={id:'linked',date:'2026-12-20',stockRowId:'old',qty:2};
 const f=fixture(async(name,b)=>b.p_section==='session'?account:b.p_cursor_id?{section:'transactions',revision:'r',rows:[linked],next:null}:{section:'transactions',revision:'r',rows:[old],next:{date:'2025-01-01',id:'old'}});
 await f.start('stock');assert.deepEqual(f.calls.map(x=>x.p_section),['session','transactions','transactions']);
 assert.deepEqual(f.renders,['stock-ledger:old,linked','stock']);
 assert.equal(f.run('snapshot.transactions[0].qty'),46.94);
});
test('revision changes restart paging; partial result is never returned',async()=>{
 let attempt=0;const rpc=async(_,b)=>{if(!b.p_cursor_id){attempt++;return{section:'transactions',revision:'r'+attempt,rows:[{id:'old'}],next:{date:'2025-01-01',id:'old'}}}
 if(attempt===1)return{section:'transactions',changed:true};return{section:'transactions',revision:'r2',rows:[{id:'linked'}],next:null}};
 assert.deepEqual(await loader.read(rpc,token,'transactions',()=>true,async()=>{}),[{id:'old'},{id:'linked'}]);assert.equal(attempt,2);
});
test('menu permission denial without expiry does not clear token',async()=>{
 const f=fixture(async(name,b)=>{if(b.p_section==='session')return account;throw Object.assign(new Error('권한 없음'),{status:403,code:'42501'})});
 await f.start();assert.equal(f.values.get('dbmt_mobile_admin_session_token'),token);assert.equal(f.el('retry-mobile-data').classList.contains('hidden'),false);
});
test('a stored session returns to login when the server deadline passes, including a 90-day delay',async()=>{
 const day=86400000;
 const f=fixture(async(name,b)=>b.p_section==='session'?{...account,expiresAt:new Date(Date.parse(account.serverTime)+90*day).toISOString()}:{section:b.p_section,data:[]});
 f.run('let clock=0,timer; Date.now=()=>clock; globalThis.setTimeout=(fn,ms)=>timer={fn,ms}; globalThis.clearTimeout=()=>timer=null');
 await f.start();
 assert.ok(f.run('timer.ms>0 && timer.ms<=2147483647'));
 f.run('clock=90*86400000-1;timer.fn()');
 assert.equal(f.run('timer.ms'),1);
 assert.equal(f.run('adminToken'),token);
 f.run('clock++;timer.fn()');
 assert.equal(f.run('adminToken'),'');
 assert.equal(f.el('app-view').classList.contains('hidden'),true);
 assert.match(f.el('login-message').textContent,/다시 로그인/);
});
test('resume rechecks a cached menu, keeping it on timeout and clearing it on revocation',async()=>{
 let mode='ok';
 const f=fixture(async(name,b)=>{
  if(mode==='timeout')throw timeout();
  if(mode==='revoked')throw expired();
  return b.p_section==='session'?account:{section:b.p_section,data:[]};
 });
 await f.start('employees');
 mode='timeout';await f.run('resumeSession()');
 assert.equal(f.run('adminToken'),token);
 mode='revoked';await f.run('resumeSession()');
 assert.equal(f.run('snapshot'),null);
 assert.equal(f.values.has('dbmt_mobile_admin_session_token'),false);
 assert.deepEqual(f.calls.map(c=>c.p_section),['session','employees','session','session']);
});
test('expiry during schedule save returns to login without an alert or a second logout',async()=>{
 const f=fixture(async(name,b)=>{
  if(name==='dbmt_mobile_admin_save_schedule')throw Object.assign(new Error('로그인이 만료되었습니다.'),{code:'P0001',status:400});
  return b.p_section==='session'?account:{section:b.p_section,data:[]};
 });
 await f.start();f.el('schedule-edit-text').value='test';f.el('schedule-edit-date').value='2026-12-30';
 await f.run('saveMobileSchedule()');
 assert.equal(f.run('adminToken'),'');
 assert.equal(f.el('schedule-edit-text').value,'');
 assert.equal(f.calls.at(-1).name,'dbmt_mobile_admin_save_schedule');
});
test('late Welstory expiry responses cannot discard a new login here or in another tab',async()=>{
 let finish;
 const f=fixture(async(name,b)=>name==='dbmt_mobile_admin_welstory_dispatch'?new Promise(resolve=>finish=resolve):b.p_section==='session'?account:{section:b.p_section,data:[]});
 await f.start();
 const pending=f.run("rpc('dbmt_mobile_admin_welstory_dispatch',{p_token:adminToken})");
 f.run("adminToken='new';localStorage.setItem(TOKEN_KEY,adminToken)");
 finish({ok:false,code:'session_expired'});
 await assert.rejects(pending,/만료/);
 assert.equal(f.run('adminToken'),'new');
 f.run("localStorage.setItem(TOKEN_KEY,'newer');syncBrowserSession()");
 assert.equal(f.run('adminToken'),'');
 assert.equal(f.values.get('dbmt_mobile_admin_session_token'),'newer');
});
test('logout while a page is loading does not render late response',async()=>{
 let resolve;const f=fixture(async(name,b)=>name==='dbmt_mobile_admin_logout'?{}:b.p_section==='session'?account:new Promise(r=>resolve=r));
 const busy=f.start('stock');while(!resolve)await new Promise(r=>setImmediate(r));
 await f.run('logoutAdmin()');resolve({section:'transactions',revision:'r',rows:[{id:'late'}],next:null});await busy;
 assert.deepEqual(f.renders,[]);assert.equal(f.values.has('dbmt_mobile_admin_session_token'),false);assert.equal(f.el('app-view').classList.contains('hidden'),true);
});
test('workorder view preserves selected date and loads full lineage first',async()=>{
 const f=fixture(async(name,b)=>b.p_section==='session'?account:{section:'transactions',revision:'stable',rows:[{id:'linked'}],next:null});
 await f.start('production-plan');f.el('mw-from').value='2026-12-22';await f.run("showView('workorders')");assert.equal(f.el('mw-from').value,'2026-12-22');assert.equal(f.run('snapshot.transactions[0].id'),'linked');assert.deepEqual(f.renders,['production-plan','workorders']);
});
