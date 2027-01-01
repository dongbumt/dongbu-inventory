// Full ERP with real navigation and permissions, fictional data and no business writes.
// Pass a deployed SHA as argv[2] to exercise only the static files from GitHub Pages.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..'),published=process.argv[2];
const base=new URL(published?'https://dongbumt.github.io/dongbu-inventory/':'https://daily-production.test/');
const required=['management_profit','production','expense_settings'];

async function load(page){
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()!=='GET'||url.origin!==base.origin||!url.pathname.startsWith(base.pathname))return route.abort();
    if(published)return route.continue();
    const file=path.resolve(repo,url.pathname.slice(base.pathname.length)||'index.html');
    return file.startsWith(repo+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()
      ?route.fulfill({path:file}):route.abort();
  });
  await page.addInitScript(needed=>{
    const token='fictional-daily-production-session';
    sessionStorage.setItem('dbmt_erp_user_session_token',token);
    window.qa={menus:['schedule'],requests:[],unexpected:[],mode:'normal'};
    document.addEventListener('DOMContentLoaded',()=>{
      window.sbRpc=async(name,args)=>{
        switch(name){
          case 'dbmt_erp_read_calendar_holidays':return {ok:true,revision:0,overrides:{},publicDays:{},status:'pending',source:'',lastSuccess:null};
          case 'dbmt_erp_session':
            return {ok:true,user:{id:'qa-viewer',displayName:'가상 조회자'},
              permissions:qa.menus.map(menuCode=>({menuCode,canView:true}))};
          case 'dbmt_erp_get_all':
            return {ok:true,transactions:[],prod:[],prices:[],appData:{labelProducts:[],pgbList:[]},inventoryRevision:'1'};
          case 'dbmt_erp_check_inventory_changes':return {ok:true,revision:'1',unchanged:true};
          case 'dbmt_erp_get_label_products':return {ok:true,products:[],revision:'1'};
          case 'dbmt_erp_get_company_master':return {ok:true};
          case 'dbmt_erp_get_submaterial_usages':return [];
          case 'dbmt_erp_daily_production':{
            qa.requests.push(structuredClone(args));
            if(args.p_token!==token||!needed.every(key=>qa.menus.includes(key))){
              qa.unexpected.push('unauthorized '+name);throw Error('권한이 없습니다.');
            }
            if(qa.mode==='revoked')throw Object.assign(Error('권한이 없습니다.'),{code:'42501'});
            const date=args.p_date||'2026-12-18';
            const product='돈등심',labelProductId='p1';
            const output={product,qty:800,price:7000,amount:5600000,stockRowId:'r1',labelProductId};
            if(qa.mode==='missing-cost'){delete output.price;delete output.amount;}
            const result={ok:true,date,loadedAt:new Date().toISOString(),hasPrices:false,prices:[],
              entries:qa.mode==='empty'?[]:[{id:'job1',date,job_type:'생산',inputs:[],outputs:[output]}],
              expenses:[{id:1,name:'인건비',monthlyCost:19800000,active:true},
                {id:2,name:'임대료',monthlyCost:6600000,active:true},
                {id:3,name:'미적용 경비',monthlyCost:22000000,active:false}],
              products:[{id:labelProductId,name:product}],
              transactions:qa.mode==='missing-price'?[]:[
                {id:'s1',type:'출고',product,labelProductId,date:'2026-12-17',weight:10,amount:82500,price:8250}
              ]};
            qa.source=result;qa.original=structuredClone(result);
            if(qa.mode==='pause')await new Promise(resolve=>{qa.release=resolve});
            return result;
          }
          default:qa.unexpected.push(name);throw Error('Unexpected RPC: '+name);
        }
      };
    });
  },required);
  await page.goto(base.href+'?qa='+(published||'local'));
  await page.waitForSelector('body:not(.erp-auth-locked)');
  await page.waitForFunction(()=>window.DBMTAuth?.isPersonal());
}

async function exercise(page){
  const q=s=>page.locator(s),panel=q('#p-daily-production'),result=q('#dp-result');
  const menu=q('#nav-daily-production'),date=q('#dp-date');
  const calls=()=>page.evaluate(()=>qa.requests);
  const permissions=menus=>page.evaluate(async list=>{
    qa.menus=['schedule',...list];await DBMTAuth.initializeSession(true);
  },menus);
  const mode=value=>page.evaluate(m=>qa.mode=m,value);
  const field=key=>q('#dp-body tr input[data-field="'+key+'"]');
  const number=async id=>{
    const text=await q('#dp-'+id).textContent();
    const match=text.replace(/,/g,'').replace(/−/g,'-').match(/-?\d+(?:\.\d+)?/);
    return match?Number(match[0]):null;
  };
  async function metrics(net,floor,goal,budget){
    for(const [id,value] of Object.entries({net,floor,goal,budget})){
      assert.equal(await number(id),value,id+' displayed '+await q('#dp-'+id).textContent());
    }
  }
  async function denied(){
    const count=(await calls()).length;
    assert(await menu.isHidden());
    assert.equal(await page.evaluate(()=>DBMTAuth.canOpenPage('p-daily-production')),false);
    assert.equal(await page.evaluate(()=>showPage('p-daily-production')),false);
    assert(await result.isHidden());
    assert.equal((await calls()).length,count,'Unauthorized navigation must not request daily data');
  }
  async function query(kind='query'){
    const before=(await calls()).length;
    await q('#dp-'+kind).click();
    await page.waitForFunction(n=>qa.requests.length>n,before);
    await q('#dp-query:enabled').waitFor();
    assert.equal((await calls()).length,before+1);
  }
  await denied();
  for(const missing of required){
    await permissions(required.filter(key=>key!==missing));
    await denied();
  }
  await permissions(required);
  assert.deepEqual(await calls(),[],'Daily data is not loaded during login or permission checks');
  if(!await menu.isVisible())await q('.nav-group').filter({has:menu}).locator('.nav-group-title').click();
  await menu.click();
  await q('#p-daily-production.active #dp-result').waitFor();
  await q('#dp-query:enabled').waitFor();
  assert.equal((await calls()).length,1);
  assert.equal((await calls())[0].p_date,null);
  assert.equal(await date.inputValue(),'2026-12-18');
  assert.match(await q('#dp-body').innerText(),/돈등심/);
  assert.equal(Number(await field('kg').inputValue()),800);
  assert.equal(Number(await field('sell').inputValue()),8250);
  assert.match(await panel.textContent(),/임대료/);
  // 800 KG x (8,250 - 7,000) = 1,000,000. Labor 900,000 and rent 300,000
  // are each deducted once. The labor capacity calculation excludes labor.
  await metrics(-200000,8500,960,700000);
  assert.equal(await number('people'),4);
  assert.match(await q('#dp-hours').innerText(),/35\.2/);
  await field('speed').fill('20');
  assert.match(await q('#dp-staff').innerText(),/최소 5명/);
  assert.match(await q('#dp-staff').innerText(),/한도 초과/);
  const original=await page.evaluate(()=>structuredClone({pgbList,userProdEntries,userTransactions}));
  await field('sell').fill('8500');
  await metrics(0,8500,800,900000);
  await field('variable').fill('250');
  await metrics(-200000,8750,960,700000);
  await field('kg').fill('960');
  await metrics(0,8500,960,900000);
  await q('#dp-reset').click();
  await metrics(-200000,8500,960,700000);
  assert.deepEqual(await page.evaluate(()=>({pgbList,userProdEntries,userTransactions})),original);
  const [current,saved]=await page.evaluate(()=>[qa.source,qa.original]);
  assert.deepEqual(current,saved,'The simulation never alters source rows or expense settings');
  assert.equal((await calls()).length,1,'Changing a scenario uses no RPC');
  console.log('PASS: latest daily production, expense settings, labor budget, break-even price and KG, reset, source isolation');

  for(const width of [1280,390]){
    await page.setViewportSize({width,height:900});
    assert(await field('sell').isVisible());
    const layout=await panel.evaluate(el=>({width:el.clientWidth,content:el.scrollWidth}));
    assert(layout.content<=layout.width+2,'Keep horizontal overflow inside table wrappers '+JSON.stringify(layout));
  }
  await page.setViewportSize({width:1366,height:900});
  await date.fill('2026-12-17');
  await query();
  assert.equal((await calls()).at(-1).p_date,'2026-12-17');
  await metrics(-200000,8500,960,700000);
  await mode('empty');
  await date.fill('2026-12-16');
  await query();
  assert(await result.isHidden(),'No production must hide previous estimates');
  assert.match(await q('#dp-status').innerText(),/없|생산|조회/);
  await mode('missing-price');
  await query('latest');
  assert.equal((await calls()).at(-1).p_date,null);
  assert.equal(await date.inputValue(),'2026-12-18');
  assert.equal(await field('sell').inputValue(),'');
  assert.equal(await number('net'),null,'Do not treat an unknown selling price as a free sale');
  assert.match(await q('#dp-labor-title').innerText(),/설정 인건비/);
  assert.match(await q('#dp-warnings').innerText(),/8,500원/);
  await q('#dp-fill').click();
  await metrics(0,8500,800,900000);
  assert.match(await q('#dp-body').innerText(),/단가 가정/);
  await q('#dp-reset').click();
  assert.equal(await field('sell').inputValue(),'');
  await field('sell').fill('8250');
  await metrics(-200000,8500,960,700000);
  await mode('missing-cost');
  await query();
  assert.match(await panel.innerText(),/미확정|원가.*(누락|확인|입력|없)/);
  assert.equal(await number('net'),null,'Do not treat a missing production cost as free material');
  await mode('normal');
  await query();
  await metrics(-200000,8500,960,700000);
  console.log('PASS: dated and latest lookups, empty day, missing costs and prices, narrow layout');

  await mode('revoked');
  await query();
  assert.match(await q('#dp-status').innerText(),/권한/);
  assert(await result.isHidden(),'Server-side permission denial must hide the report');
  await mode('normal');
  await query();
  await result.waitFor();
  await mode('pause');
  await q('#dp-query').click();
  await page.waitForFunction(()=>typeof qa.release==='function');
  await permissions(['management_profit','production']);
  await page.evaluate(async()=>{qa.release();await new Promise(requestAnimationFrame)});
  await denied();
  assert.doesNotMatch(await result.textContent(),/돈등심|5,600,000/,'Late results must not reinsert private data');
  assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
  console.log('PASS: combined permissions, server denial, late response after role revocation, no business writes',published||'local');
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1366,height:900},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);
    await load(page);await exercise(page);assert.deepEqual(errors,[]);
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
