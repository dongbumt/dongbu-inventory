// A real ERP shell with synthetic sales, monthly expenses and sessions. Supply
// the deployed SHA as argv[2] for a static-assets-only GitHub Pages smoke test.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const repo=path.resolve(__dirname,'..'),published=process.argv[2];
const base=new URL(published?'https://dongbumt.github.io/dongbu-inventory/':'https://allocation.test/');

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
    const token='fictional-allocation-session';
    sessionStorage.setItem('dbmt_erp_user_session_token',token);
    const qa=window.qa={view:false,update:false,expenses:false,editable:true,reads:[],writes:[],unexpected:[]};
    document.addEventListener('DOMContentLoaded',()=>{
      const months=new Map();
      function snapshot(month){
        const {revision='v1',saved,ruleChanges={}}=months.get(month)||{};
        const categoryRules={};
        for(const date of [...months.keys()].sort()){
          if(date>=month)break;
          for(const [name,rule] of Object.entries(months.get(date).ruleChanges)){
            if(rule===null)delete categoryRules[name];else categoryRules[name]=rule;
          }
        }
        const sale=(id,trader,businessPartnerId,product,labelProductId,weight,price,stockUnitPrice,processed)=>({
          id,type:'출고',date:month,trader,businessPartnerId,product,labelProductId,weight,price,
          stockUnitPrice,amount:price*weight,processed,lot:'LOT-'+id
        });
        const cost=(id,item,amount,kind,basis,traderKey='')=>({
          id,source:'expense',date:month,category:'차량유지비',store:'가상 구매처',item,
          amount,kind,basis,traderKey,productKey:'',note:''
        });
        const canEdit=qa.update&&qa.expenses&&qa.editable;
        const expenses=saved||[
          {...cost('1','묶음 지정 배송료',3000,'delivery','kg','id:a'),note:'전용 배송'},
          cost('2','관리비',4000,'admin','sales'),
          {...cost('3','가공 인건비',3000,'processing','processedKg'),store:'가상 공장'},
          {...cost('4','이미 매출원가에 반영',5000,'exclude','sales'),category:'원부자재'},
          {...cost('5','묶음 검토용 지출',6000,'review','sales'),category:''},
          cost('6','카드 사용 취소',-750,'review','sales')
        ].map(row=>categoryRules[row.category]?{...row,...categoryRules[row.category],autoApplied:true}:row);
        return structuredClone({ok:true,loadedAt:new Date().toISOString(),revision,canEdit,
          ...(canEdit?{categoryRules,ruleChanges}:{}),
          transactions:[
            sale('A1','가상유통','a','돈등심','x',10,10000,6000,true),
            sale('A2','가상유통','a','삼겹살','y',5,20000,16000,false),
            sale('B1','수정급식','b','돈등심','x',10,10000,9000,false),
            {...sale('C1','미확정점','c','목살','z',5,20000,9000,true),_productionCostStatus:'pending'}
          ],products:[],expenses:canEdit?expenses:expenses.map((r,i)=>({
            id:'line:'+(i+1),source:'expense',kind:r.kind,basis:r.basis,amount:r.amount,
            traderKey:r.traderKey,productKey:r.productKey,stale:false
          }))});
      }
      window.sbRpc=async(name,args)=>{
        switch(name){
          case 'dbmt_erp_read_calendar_holidays':return {ok:true,revision:0,overrides:{},publicDays:{},status:'pending',source:'',lastSuccess:null};
          case 'dbmt_erp_session':return {ok:true,user:{id:'qa-user',displayName:'테스트 담당자'},permissions:[
            {menuCode:'schedule',canView:true},{menuCode:'management_profit',canView:qa.view,canUpdate:qa.update},
            {menuCode:'expenses',canView:qa.expenses}
          ]};
          case 'dbmt_erp_get_all':
            return {ok:true,transactions:[],prod:[],prices:[],appData:{labelProducts:[]},inventoryRevision:'1'};
          case 'dbmt_erp_get_label_products':return {ok:true,products:[],revision:'1'};
          case 'dbmt_erp_get_company_master':return {ok:true};
          case 'dbmt_erp_get_submaterial_usages':return [];
          case 'dbmt_erp_management_allocation':
          case 'dbmt_erp_save_management_allocation':{
            const save=name.includes('_save_');
            if(args.p_token!==token||!qa.view||(save&&!(qa.update&&qa.expenses&&qa.editable))){
              qa.unexpected.push('unauthorized '+name);throw Error('권한이 없습니다.');
            }
            if(save){
              qa.writes.push(structuredClone(args));
              const before=snapshot(args.p_month);
              if(qa.conflict||args.p_revision!==before.revision)throw Object.assign(Error('변경 충돌 · 다시 조회해주세요.'),{code:'40001'});
              const originals=before.expenses.filter(r=>r.source==='expense');
              const {items,ruleChanges}=Array.isArray(args.p_items)
                ?{items:args.p_items,ruleChanges:before.ruleChanges}:args.p_items;
              const saved=items.map(r=>r.source==='manual'?{...r,date:args.p_month}
                :{...originals.find(cost=>cost.id===r.id),...r});
              months.set(args.p_month,structuredClone({saved,ruleChanges,revision:'v'+(Number(before.revision.slice(1))+1)}));
            }else{
              qa.reads.push(structuredClone(args));
              if(qa.failRead)throw Error('일시적인 월 조회 오류');
            }
            const result=snapshot(args.p_month);
            if(qa.pause)await new Promise(resolve=>{qa.release=resolve});
            return result;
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
  const q=s=>page.locator(s),stats='operating-profit',costs='cost-allocation';
  const access=(view,update=false,expenses=false)=>page.evaluate(async values=>{
    Object.assign(qa,values);await DBMTAuth.initializeSession(true);
  },{view,update,expenses});
  async function open(mode){
    const menu=q('#nav-'+mode);
    if(!await menu.isVisible())await q('.nav-group').filter({has:menu}).locator('.nav-group-title').click();
    await menu.click();
    await q('#p-'+mode+'.active #management-allocation').waitFor();
    assert.equal(await q('#management-allocation').count(),1);
  }
  const group=name=>q('#ma-body tr').filter({has:q('td:first-child button').filter({hasText:name})});
  async function check(name,values){
    const row=group(name);
    await row.waitFor();
    const cells=await row.locator('td').allInnerTexts();
    for(const [i,value] of Object.entries(values)){
      const n=cells[i]?.replace(/,/g,'').match(/-?\d+(?:\.\d+)?/);
      assert(n&&Number(n[0])===value,name+' column '+i+' expected '+value+': '+cells.join(' / '));
    }
  }
  async function denied(){
    for(const mode of [stats,costs]){
      assert(await q('#nav-'+mode).isHidden());
      assert.equal(await page.evaluate(id=>showPage(id),'p-'+mode),false);
    }
  }
  await denied();
  assert.equal(await page.evaluate(()=>qa.reads.length),0);
  await access(true);
  await open(stats);
  // Sales 400,000. The pending 100,000 sale retains 1,000 admin + 1,000
  // processing expense. These 2,000 must not be shifted to other customers.
  await check('가상유통',{1:15,2:200000,3:200000,4:140000,5:60000,6:3000,7:4000,8:53000,9:26.5,10:3533});
  await check('수정급식',{8:9000,9:9,10:900});
  assert.match(await group('미확정점').locator('td').nth(8).innerText(),/^[—-]$/);
  assert.match(await q('#ma-warnings').innerText(),/미확정.*2,000원.*보류/);
  const sort=q('[data-ma-sort="operating"]');
  await sort.click();
  assert.match(await q('#ma-body tr').first().innerText(),/가상유통/);
  await sort.click();
  assert.match(await q('#ma-body tr').first().innerText(),/수정급식/);
  assert.match(await q('#ma-body tr').last().innerText(),/미확정점/);
  const month=(await page.evaluate(()=>qa.reads[0])).p_month;
  assert.equal(month,(await q('#ma-month').inputValue())+'-01');
  const prev=new Date(month);
  prev.setUTCMonth(prev.getUTCMonth()-1);
  const previous=prev.toISOString().slice(0,10);
  await page.evaluate(()=>qa.failRead=true);
  await q('[data-ma-step="-1"]').click();
  await q('#ma-refresh:enabled').waitFor();
  assert.equal(await page.evaluate(()=>qa.reads.at(-1).p_month),previous);
  assert.match(await q('#ma-notice').innerText(),/조회 실패/);
  assert.equal((await q('#ma-month').inputValue())+'-01',month);
  await check('가상유통',{8:53000});
  await page.evaluate(()=>qa.failRead=false);
  await q('[data-ma-step="-1"]').click();
  assert.equal((await q('#ma-month').inputValue())+'-01',previous);
  await q('[data-ma-step="1"]').click();
  assert.equal(await page.evaluate(()=>qa.reads.at(-1).p_month),month);
  const toggle=group('가상유통').locator('td:first-child button');
  await toggle.click();await q('#ma-detail').waitFor();
  const details=await q('#ma-detail').innerText();
  for(const product of ['돈등심','삼겹살'])assert(details.includes(product),details);
  await q('#ma-trader').fill('가상');
  await q('#ma-product').fill('등심');
  await check('가상유통',{6:2000,7:3000,8:35000,9:35,10:3500});
  await q('#ma-trader').fill('');await q('#ma-product').fill('');
  await q('[data-ma-mode="product"]').click();
  await check('돈등심',{2:200000,5:50000,6:2000,7:4000,8:44000,9:22,10:2200});
  await q('[data-ma-mode="trader"]').click();
  await open(costs);
  await q('#ma-refresh:enabled').waitFor();
  assert(await q('#ma-add').isHidden()||await q('#ma-add').isDisabled());
  assert.equal(await q('#ma-cost-body [data-ma-edit]:visible:enabled').count(),0);
  assert.equal(await q('#ma-categories [data-ma-category]').count(),0);
  assert.equal(await page.evaluate(()=>qa.writes.length),0);
  console.log('PASS: permission guards, sales and KG allocation, held amounts, filtering after allocation, both dimensions and drill-down');

  await page.evaluate(()=>qa.editable=false);
  await access(true,true,true);
  await q('#ma-refresh').click();
  await q('#ma-refresh:enabled').waitFor();
  assert(await q('#ma-add').isHidden()||await q('#ma-add').isDisabled(),'The server may deny an otherwise permitted editor');
  await page.evaluate(()=>qa.editable=true);
  await q('#ma-refresh').click();
  const costRow=name=>q('#ma-cost-body tr').filter({hasText:name});
  const category=name=>q('#ma-categories [data-ma-category="'+name+'"]');
  const categoryText=async name=>(await category(name).innerText()).replace(/\s/g,'');
  await costRow('검토용 지출').waitFor();
  assert.match(await categoryText('차량유지비'),/4건/);
  assert.match(await categoryText('차량유지비'),/9,250원/,'Refund reduces the category total');
  await category('차량유지비').click();
  assert.equal(await q('[data-ma-check]').count(),4);
  await q('#ma-all').check();
  await category('미분류').click();
  assert.equal(await q('[data-ma-check]').count(),1);
  assert.match(await q('#ma-cost-body').innerText(),/검토용 지출/);
  assert(await q('#ma-batch').isDisabled(),'Changing category clears hidden selections');
  assert(!(await q('#ma-all').isChecked()));
  await costRow('검토용 지출').locator('[data-ma-classify]').click();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'ma-edit-category');
  await q('#ma-edit-category').selectOption('소모품');
  await q('#ma-apply').click();
  await category('소모품').click();
  assert.equal(await q('[data-ma-check]').count(),1);
  assert.match(await q('#ma-cost-body').innerText(),/검토 필요/);
  await q('#ma-revert').click();
  await category('차량유지비').click();
  await q('#ma-category-edit').click();
  await q('#ma-kind').selectOption('delivery');
  await q('#ma-apply').click();
  assert.equal(await q('#ma-cost-body tr').filter({hasText:'출고중량 비율'}).count(),4);
  await q('#ma-revert').click();
  await category('').click();
  // Bulk changes apply only to the selected expenses, never the entire month.
  await q('#ma-search').fill('묶음');
  await q('#ma-all').check();
  await q('#ma-batch').click();
  await q('#ma-kind').selectOption('exclude');
  await q('#ma-apply').click();
  await q('#ma-editor').waitFor({state:'hidden'});
  await q('#ma-search').fill('');
  await q('#ma-filter').selectOption('exclude');
  assert.equal(await q('#ma-cost-body tr').count(),3);
  assert.doesNotMatch(await q('#ma-cost-body').innerText(),/가공 인건비|관리비/);
  await q('#ma-revert').click();
  await q('#ma-filter').selectOption('review');
  assert.match(await q('#ma-cost-body').innerText(),/검토용 지출/);
  await q('#ma-filter').selectOption('');

  // Apply a category only to visible expenses, preserving distinct allocation rules.
  await category('차량유지비').click();
  await q('#ma-filter').selectOption('assigned');
  await q('#ma-search').fill('가상 구매처');
  assert.equal(await q('[data-ma-check]').count(),2);
  await q('#ma-category-edit').click();
  assert.equal(await q('#ma-kind').inputValue(),'keep');
  assert.equal(await q('#ma-edit-category').inputValue(),'__keep');
  await q('#ma-edit-category').selectOption('__new');
  await q('#ma-new-category').fill('본점 운영비');
  await q('#ma-apply').click();
  await q('#ma-editor').waitFor({state:'hidden'});
  await q('#ma-search').fill('');
  await q('#ma-filter').selectOption('');
  await category('본점 운영비').click();
  assert.equal(await q('[data-ma-check]').count(),2);
  assert.match(await categoryText('본점 운영비'),/7,000원/);
  assert.doesNotMatch(await q('#ma-cost-body').innerText(),/가공 인건비|카드 사용 취소/);
  await category('').click();
  await costRow('검토용 지출').locator('[data-ma-edit]').click();
  await q('#ma-kind').selectOption('delivery');
  assert.equal(await q('#ma-basis').inputValue(),'kg');
  const split=await q('#ma-preview').innerText();
  assert.match(split,/가상유통 · 3,000원/);
  assert.match(split,/수정급식 · 2,000원/);
  assert.match(split,/미확정점 · 1,000원.*보류/);
  await q('#ma-kind').selectOption('commission');
  assert.equal(await q('#ma-basis').inputValue(),'sales');
  await q('#ma-edit-trader').selectOption('id:b');
  assert.match(await q('#ma-preview').innerText(),/수정급식 · 6,000원/);
  assert.doesNotMatch(await q('#ma-preview').innerText(),/가상유통|미확정점/);
  await q('#ma-note').fill('가상 수수료');
  await q('#ma-apply').click();
  await q('#ma-editor').waitFor({state:'hidden'});
  await q('#ma-add').click();
  await q('#ma-item').fill('수기 가공비');
  await q('#ma-amount').fill('3000');
  await q('#ma-edit-category').selectOption('원부자재');
  await q('#ma-kind').selectOption('processing');
  assert.equal(await q('#ma-basis').inputValue(),'processedKg');
  await q('#ma-edit-trader').selectOption('id:a');
  await q('#ma-edit-product').selectOption('id:x');
  await q('#ma-amount').fill('3100');
  assert.match(await q('#ma-preview').innerText(),/가상유통 · 3,100원/);
  await q('#ma-amount').fill('3000');
  await q('#ma-apply').click();
  await q('#ma-editor').waitFor({state:'hidden'});
  await open(stats);
  await check('가상유통',{6:6000,7:4000,8:50000});
  await check('수정급식',{6:6000,7:1000,8:3000});
  await open(costs);
  await costRow('수기 가공비').waitFor();
  assert.equal(await page.evaluate(()=>qa.writes.length),0,'Draft preview may not write');
  await q('#ma-save').click();
  await page.waitForFunction(()=>qa.writes.length===1);
  await costRow('수기 가공비').waitFor();
  const request=await page.evaluate(()=>qa.writes[0]);
  assert.equal(request.p_month,month);assert.equal(request.p_revision,'v1');
  assert.equal(request.p_items.length,7);
  const expenses=request.p_items.filter(r=>r.source==='expense');
  assert.deepEqual(expenses.filter(r=>r.allocationCategory==='본점 운영비').map(r=>r.id).sort(),['1','2']);
  for(const id of ['1','2']){
    const r=expenses.find(e=>e.id===id);
    assert.deepEqual([r.kind,r.basis,r.traderKey,r.productKey,r.note],
      id==='1'?['delivery','kg','id:a','','전용 배송']:['admin','sales','','','']);
  }
  for(const r of expenses.filter(e=>!['1','2'].includes(e.id)))assert.equal(r.allocationCategory,'');
  const original=request.p_items.find(r=>r.source==='expense'&&r.id==='5');
  assert.equal(original.traderKey,'id:b');assert.equal(original.kind,'commission');
  assert.equal(original.note,'가상 수수료');
  for(const item of expenses){
    assert(!('amount' in item||'item' in item||'store' in item||'category' in item),'Never overwrite original expense fields');
  }
  const manual=request.p_items.find(r=>r.source==='manual');
  assert.equal(manual.allocationCategory,'원부자재');
  assert.equal(manual.amount,3000);assert.equal(manual.item,'수기 가공비');assert.equal(manual.basis,'processedKg');
  assert.equal(manual.traderKey,'id:a');assert.equal(manual.productKey,'id:x');
  assert.match(manual.id,/^[0-9a-f-]{36}$/i);
  const reads=await page.evaluate(()=>qa.reads.length);
  await q('#ma-refresh').click();
  await page.waitForFunction(before=>qa.reads.length>before,reads);
  await q('#ma-refresh:enabled').waitFor();
  await category('원부자재').click();
  assert.match(await q('#ma-cost-body').innerText(),/수기 가공비/);
  await category('본점 운영비').click();
  await costRow('관리비').locator('[data-ma-edit]').click();
  assert.equal(await q('#ma-edit-category').inputValue(),'본점 운영비');
  await q('#ma-edit-category').selectOption('');
  await q('#ma-apply').click();
  await q('#ma-editor').waitFor({state:'hidden'});
  await category('차량유지비').click();
  assert.match(await q('#ma-cost-body').innerText(),/관리비/,'Clearing the override restores the source category');
  await category('').click();
  console.log('PASS: category totals, filtered bulk classification, unchanged allocation rules, manual category, reload and reset');
  await costRow('수기 가공비').locator('[data-ma-edit]').click();
  await q('#ma-item').fill('수기 가공비 변경안');
  await q('#ma-apply').click();
  await q('#ma-editor').waitFor({state:'hidden'});
  await page.evaluate(()=>qa.conflict=true);
  await q('#ma-save').click();
  await page.waitForFunction(()=>qa.writes.length===2);
  assert.equal(await page.evaluate(()=>qa.writes[1].p_revision),'v2');
  assert.equal(await page.evaluate(()=>qa.writes[1].p_items.find(r=>r.id==='2').allocationCategory),'');
  await costRow('수기 가공비 변경안').waitFor();
  assert.match(await q('#ma-notice').innerText(),/충돌|변경|다시 조회|저장 실패/);
  assert(await q('#ma-save').isDisabled(),'No blind retries after a conflicting update');
  console.log('PASS: direct targets, monthly draft preview, manual cost and conflict protection');
  await access(false);await denied();
  assert.doesNotMatch(await q('#management-allocation').textContent(),/가상유통|수기 가공비|검토용 지출|본점 운영비/);

  // Run on a fresh month. The server returns defaults only for new, unsaved rows.
  await page.evaluate(()=>qa.conflict=false);
  await access(true,true,true);
  await open(costs);
  async function step(n){
    const before=await q('#ma-month').inputValue();
    await q('[data-ma-step="'+n+'"]').click();
    await q('#ma-refresh:enabled').waitFor();
    assert.notEqual(await q('#ma-month').inputValue(),before);
  }
  await step(1);
  const startingMonth=await q('#ma-month').inputValue();
  const writeCount=()=>page.evaluate(()=>qa.writes.length);
  const beforeRule=await writeCount();
  const recur=q('#ma-recur');
  const noRecurrence=async()=>assert(!await recur.isVisible()||await recur.isDisabled());
  await category('미분류').click();
  await q('#ma-category-edit').click();
  await q('#ma-kind').selectOption('delivery');
  await noRecurrence();
  await q('#ma-cancel').click();
  await category('원부자재').click();
  await q('#ma-category-edit').click();
  assert(await recur.isChecked(),'A category can contain a single expense, including an excluded purchase');
  await q('#ma-cancel').click();
  const rules=q('#ma-rules');
  await rules.locator('summary').click();
  await q('#ma-add-rule').click();
  await q('#ma-edit-category').selectOption('사무용품');
  await q('#ma-kind').selectOption('admin');
  await q('#ma-apply').click();
  await rules.locator('[data-ma-rule="사무용품"]').click();
  assert.equal(await q('#ma-kind').inputValue(),'admin');
  await q('#ma-kind').selectOption('exclude');
  await q('#ma-apply').click();
  assert.match(await rules.innerText(),/계산 제외/);
  await q('#ma-revert').click();
  assert.doesNotMatch(await rules.innerText(),/사무용품/);
  assert.equal(await writeCount(),beforeRule);
  await category('차량유지비').click();
  await q('#ma-search').fill('가상 구매처');
  await q('#ma-category-edit').click();
  await q('#ma-kind').selectOption('delivery');
  assert(!(await recur.isChecked()),'Filtered subset does not change future defaults by default');
  await q('#ma-cancel').click();
  await q('#ma-search').fill('');
  await q('#ma-category-edit').click();
  await noRecurrence(); // keep existing settings
  await q('#ma-kind').selectOption('review');
  await noRecurrence();
  await q('#ma-kind').selectOption('delivery');
  assert(await recur.isVisible()&&await recur.isChecked(),'Whole category defaults to repeating');
  await q('#ma-edit-trader').selectOption('id:a');
  await q('#ma-edit-product').selectOption('id:x');
  await q('#ma-apply').click();
  assert.equal(await writeCount(),beforeRule,'Recurring rules use the same unsaved draft as allocations');
  await q('#ma-save').click();
  await q('#ma-refresh:enabled').waitFor();
  const ruleRequest=await page.evaluate(()=>qa.writes.at(-1));
  assert.equal(ruleRequest.p_month,startingMonth+'-01');
  assert.deepEqual(ruleRequest.p_items.ruleChanges,{'차량유지비':{
    kind:'delivery',basis:'kg',traderKey:'id:a',productKey:'id:x'
  }},'Future defaults must not contain the amount, payee, or memo');
  assert.equal(ruleRequest.p_items.items.length,6);
  await step(1);
  await category('차량유지비').click();
  const autoRows=q('#ma-cost-body tr').filter({hasText:'자동 적용'});
  assert.equal(await autoRows.count(),4);
  assert.equal(await autoRows.filter({hasText:'출고중량 비율'}).count(),4);
  await q('#ma-add').click();
  await q('#ma-edit-category').selectOption('차량유지비');
  assert.equal(await q('#ma-kind').inputValue(),'delivery');
  assert.equal(await q('#ma-basis').inputValue(),'kg');
  assert.equal(await q('#ma-edit-product').inputValue(),'id:x');
  await q('#ma-cancel').click();
  await costRow('관리비').locator('[data-ma-edit]').click();
  assert.equal(await q('#ma-edit-trader').inputValue(),'id:a');
  assert.equal(await q('#ma-edit-product').inputValue(),'id:x');
  await q('#ma-kind').selectOption('admin');
  assert(!(await recur.isChecked()),'One expense can override a rule for this month');
  await q('#ma-apply').click();
  assert.match(await costRow('관리비').innerText(),/매출액 비율/);
  await q('#ma-filter').selectOption('auto');
  assert.equal(await q('#ma-cost-body tr').count(),3);
  await q('#ma-filter').selectOption('');
  await q('#ma-save').click();
  await q('#ma-refresh:enabled').waitFor();
  assert(await page.evaluate(()=>Array.isArray(qa.writes.at(-1).p_items)));
  await step(1);
  assert.equal(await autoRows.count(),4);
  assert.match(await costRow('관리비').innerText(),/출고중량 비율/);
  if(!await rules.evaluate(el=>el.open))await rules.locator('summary').click();
  const stop=rules.locator('[data-ma-stop="차량유지비"]');
  await stop.click();
  await rules.locator('[data-ma-undo="차량유지비"]').click();
  await stop.click();
  assert.equal(await autoRows.count(),4,'Stopping from next month preserves this month');
  await q('#ma-save').click();
  await q('#ma-refresh:enabled').waitFor();
  assert.deepEqual(await page.evaluate(()=>qa.writes.at(-1).p_items.ruleChanges),{'차량유지비':null});
  await step(1);
  assert.equal(await autoRows.count(),0);
  assert.match(await costRow('카드 사용 취소').innerText(),/검토 필요/);
  await step(-1);
  await step(-1);
  assert.match(await costRow('관리비').innerText(),/매출액 비율/,'Saved monthly exception remains intact');
  await access(false);await denied();
  assert.doesNotMatch(await rules.textContent(),/차량유지비/);
  console.log('PASS: recurring category defaults, individual exception, stop and undo, month isolation and logout');

  // Refresh in flight during logout. Late responses must not reveal or restore the drafts.
  await page.evaluate(()=>{qa.pause=true;qa.conflict=false;});
  await access(true,true,true);
  if(!await q('#nav-operating-profit').isVisible()){
    await q('.nav-group').filter({has:q('#nav-operating-profit')}).locator('.nav-group-title').click();
  }
  await q('#nav-operating-profit').click();
  await page.waitForFunction(()=>typeof qa.release==='function');
  await access(false);
  await page.evaluate(async()=>{qa.release();await new Promise(requestAnimationFrame);});
  await denied();
  assert.doesNotMatch(await q('#management-allocation').textContent(),/가상유통|수기 가공비|검토용 지출|본점 운영비/);
  assert.deepEqual(await page.evaluate(()=>qa.unexpected),[]);
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage({viewport:{width:1366,height:900},timezoneId:'Asia/Seoul',serviceWorkers:'block'});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',dialog=>dialog.accept());
    page.setDefaultTimeout(12000);
    await load(page);await exercise(page);assert.deepEqual(errors,[]);
  }finally{await browser.close()}
  console.log('PASS: allocation report permissions and revocation',published||'local');
})().catch(error=>{console.error(error);process.exitCode=1});
