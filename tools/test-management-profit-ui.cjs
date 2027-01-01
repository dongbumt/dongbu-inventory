// Exercise the full ERP and real m02-auth. The optional Pages smoke test can
// download static assets only. All sessions and ledger reads are fictional.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..'),published=process.argv[2];
const base=new URL(published?'https://dongbumt.github.io/dongbu-inventory/':'https://profit.test/');
const modes=['trader','product','pending'];

async function load(page){
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()!=='GET'||url.origin!==base.origin||!url.pathname.startsWith(base.pathname))return route.abort();
    if(published)return route.continue();
    const file=path.resolve(repo,url.pathname.slice(base.pathname.length)||'index.html');
    return file.startsWith(repo+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()
      ?route.fulfill({path:file}):route.abort();
  });
  await page.addInitScript(()=>{
    sessionStorage.setItem('dbmt_erp_user_session_token','fictional-profit-session');
    window.qa={menus:['schedule'],requests:[],unexpected:[],fail:false};
    document.addEventListener('DOMContentLoaded',()=>{
      window.sbRpc=async(name,args)=>{
        switch(name){
          case 'dbmt_erp_read_calendar_holidays':return {ok:true,revision:0,overrides:{},publicDays:{},status:'pending',source:'',lastSuccess:null};
          case 'dbmt_erp_session':
            return {ok:true,user:{id:'qa-user',displayName:'테스트 조회자'},
              permissions:qa.menus.map(menuCode=>({menuCode,canView:true}))};
          case 'dbmt_erp_get_all':
            return {ok:true,transactions:[],prod:[],prices:[],appData:{labelProducts:[]},inventoryRevision:'1'};
          case 'dbmt_erp_get_label_products':return {ok:true,products:[],revision:'1'};
          case 'dbmt_erp_get_company_master':return {ok:true};
          case 'dbmt_erp_get_submaterial_usages':return [];
          case 'dbmt_erp_management_profit':{
            qa.requests.push(structuredClone(args));
            if(!qa.menus.includes('management_profit')||args.p_token!=='fictional-profit-session'){
              qa.unexpected.push('unauthorized '+name);throw Error('권한이 없습니다.');
            }
            if(qa.fail)throw Error('오프라인 테스트');
            if(qa.rejected)throw Object.assign(new Error('권한이 없습니다.'),{code:'42501'});
            if(qa.pause)await new Promise(resolve=>{qa.release=resolve});
            const row=(id,trader,product,weight,price,stockUnitPrice)=>({
              id,type:'출고',date:args.p_from,trader,product,lot:'LOT-'+id,
              weight,price,amount:weight*price,stockUnitPrice,stockLocation:'가공장'
            });
            return {ok:true,loadedAt:new Date().toISOString(),products:[],transactions:[
              row('A1','수정유통','돈등심',10,10000,6000),
              row('A2','수정유통','한우 국거리',5,10000,6000),
              {...row('A3','수정유통','한우 국거리',5,10000,6000),_productionCostStatus:'pending'},
              row('B1','가상급식','돈등심',10,8000,9000),
              row('C1','원가대기점','목살',2,12000,null)
            ]};
          }
          default:qa.unexpected.push(name);throw Error('Unexpected RPC: '+name);
        }
      };
    });
  });
  await page.goto(base.href+'?qa='+(published||'local'));
  await page.waitForSelector('body:not(.erp-auth-locked)');
  await page.waitForFunction(()=>window.DBMTAuth?.isPersonal());
}

async function exercise(page){
  const q=selector=>page.locator(selector);
  const calls=()=>page.evaluate(()=>qa.requests);
  const permissions=menus=>page.evaluate(async m=>{qa.menus=m;await DBMTAuth.initializeSession(true);},menus);
  async function denied(){
    const before=(await calls()).length;
    for(const mode of modes){
      assert(await q('#nav-profit-'+mode).isHidden());
      assert.equal(await page.evaluate(m=>showPage('p-profit-'+m),mode),false);
      assert.equal(await page.evaluate(m=>DBMTAuth.canOpenPage('p-profit-'+m),mode),false);
    }
    assert.equal((await calls()).length,before);
    assert.equal(await q('#management-profit:visible').count(),0);
  }
  async function open(mode){
    const menu=q('#nav-profit-'+mode);
    if(!await menu.isVisible())await q('.nav-group').filter({has:menu}).locator('.nav-group-title').click();
    await menu.click();
    await q('#p-profit-'+mode+'.active #management-profit').waitFor();
    await q('#mp-query:enabled').waitFor();
    assert.equal(await q('#management-profit').count(),1);
  }
  async function query(){
    const before=(await calls()).length;
    await q('#mp-query').click();
    await page.waitForFunction(n=>qa.requests.length>n,before);
    await q('#mp-query:enabled').waitFor();
  }
  const group=name=>q('#mp-body tr').filter({has:q('td:first-child button').filter({hasText:name})});
  async function check(name,values){
    const row=group(name);
    await row.waitFor();
    const cells=await row.locator('td').allInnerTexts();
    assert.equal(cells.length,9,cells.join(' / '));
    for(const [index,expected] of Object.entries(values)){
      const n=cells[index].replace(/,/g,'').match(/-?\d+(?:\.\d+)?/);
      assert(n&&Number(n[0])===expected,name+' column '+index+': '+cells[index]);
    }
  }
  async function details(name,parts){
    const button=group(name).locator('td:first-child button');
    await button.click();
    await q('#mp-detail').waitFor();
    const text=await q('#mp-detail').innerText();
    for(const label of parts)assert(text.includes(label),text);
    await button.click();
    assert(await q('#mp-detail').isHidden()||!(await q('#mp-detail').innerText()).includes(parts[0]));
  }
  await denied();
  assert.equal((await calls()).length,0,'No profit queries on login');
  await permissions(['schedule','management_profit']);
  await open('trader');
  // A pending 5 KG sale is included in total sales but excluded from both margins.
  await check('수정유통',{1:20,2:200000,4:150000,5:90000,6:60000,7:40,8:4000});
  const first=(await calls())[0];
  assert.equal(first.p_from,await q('#mp-from').inputValue());
  assert.equal(first.p_to,await q('#mp-to').inputValue());
  assert.match(first.p_from,/^\d{4}-\d{2}-01$/);
  await check('가상급식',{2:80000,5:90000,6:-10000,8:-1000});
  assert.deepEqual((await group('원가대기점').locator('td').allInnerTexts()).slice(5),['—','—','—','—']);
  const profitSort=q('#mp-head [data-mp-sort="profit"]');
  await profitSort.click();await profitSort.click();
  assert.match(await q('#mp-body tr:first-child td:first-child').innerText(),/가상급식/);
  assert.match(await q('#mp-body tr:last-child td:first-child').innerText(),/원가대기점/);
  await details('수정유통',['돈등심','한우 국거리']);
  await open('product');
  await check('돈등심',{1:20,2:180000,4:180000,5:150000,6:30000,8:1500});
  await details('돈등심',['수정유통','가상급식']);
  await q('#mp-summary [data-mp-pending]').click();
  await q('#p-profit-pending.active #mp-query:enabled').waitFor();
  const pending=await q('#mp-body').innerText();
  for(const name of ['수정유통','한우 국거리','원가대기점','목살'])assert(pending.includes(name),pending);
  assert.doesNotMatch(pending,/가상급식|돈등심/);
  assert.match(pending,/생산원가 미확정/);
  assert.match(pending,/원가 미기록/);
  console.log('PASS: independent menu permissions, confirmed profit, losses, customer/product details and separate pending shipments');

  await open('trader');
  const before=(await calls()).length;
  await q('#mp-from').fill('2026-02-01');
  await q('#mp-to').fill('2026-01-31');
  await q('#mp-query').click();
  assert.equal((await calls()).length,before,'Inverted range never reaches the server');
  assert.match(await q('#mp-notice').innerText(),/시작일/);
  await q('#mp-from').fill('2026-01-01');
  await q('#mp-to').fill('2026-01-31');
  await q('#mp-trader').fill('수정');
  await q('#mp-product').fill('국거리');
  await query();
  const last=(await calls()).at(-1);
  assert.equal(last.p_from,'2026-01-01');assert.equal(last.p_to,'2026-01-31');
  await check('수정유통',{1:10,2:100000,4:50000,5:30000,6:20000,7:40,8:4000});
  assert.doesNotMatch(await q('#mp-body').innerText(),/가상급식|원가대기점/);
  await open('product');
  for(const [key,value] of Object.entries({from:'2026-01-01',to:'2026-01-31',trader:'수정',product:'국거리'})){
    assert.equal(await q('#mp-'+key).inputValue(),value);
  }
  await check('한우 국거리',{1:10,2:100000,5:30000,6:20000});
  await open('pending');
  assert.match(await q('#mp-body').innerText(),/한우 국거리/);
  assert.doesNotMatch(await q('#mp-body').innerText(),/목살/);
  await page.evaluate(()=>qa.fail=true);
  await query();
  assert.match(await q('#mp-notice').innerText(),/오프라인|실패|불러오지|확인하지|오류|다시 조회/);
  assert.match(await q('#mp-body').innerText(),/한우 국거리/,'Keep the previous results after a connection error');
  await page.evaluate(()=>qa.fail=false);
  await query();
  assert.doesNotMatch(await q('#mp-notice').innerText(),/오프라인|실패/);
  assert.match(await q('#mp-body').innerText(),/한우 국거리/);
  // A late response from a previously authorized session must not reinsert margins.
  await page.evaluate(()=>qa.pause=true);
  await q('#mp-query').click();
  await page.waitForFunction(()=>typeof qa.release==='function');
  await permissions(['schedule']);
  await page.evaluate(async()=>{qa.release();await new Promise(requestAnimationFrame)});
  await denied();
  assert.doesNotMatch((await q('#management-profit').allTextContents()).join(''),/수정유통|한우 국거리/);
  // A read-only statistics role has no stock, transaction or schedule permissions.
  await page.evaluate(()=>qa.pause=false);
  await permissions(['management_profit']);
  await q('#p-profit-trader.active #mp-query:enabled').waitFor();
  await check('수정유통',{2:200000,6:60000});
  await page.evaluate(()=>qa.rejected=true);
  await query();
  assert.match(await q('#mp-notice').innerText(),/권한/);
  assert.doesNotMatch(await q('#management-profit').textContent(),/수정유통|한우 국거리/);
  assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
  console.log('PASS: shared filters, failed lookup and retry, permission revocation',published||'local');
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1366,height:900},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);
    await load(page);await exercise(page);assert.deepEqual(errors,[]);
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
