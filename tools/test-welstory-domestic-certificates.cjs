/* Synthetic EKAPE XML for a five-animal lot. No credentials or ERP records. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {stripTypeScriptTypes} = require('node:module');

const functionFile = path.join(__dirname, '../supabase/functions/livestock-trace-lookup/index.ts');
const source = fs.readFileSync(functionFile, 'utf8').replace(/^import [^\n]+\n/, '');
const lot = 'L02610011234001';
const animals = Array.from({length:5}, (_, i) => '00200000000' + (i + 1));
const certificates = animals.map((_, i) => ({
  number: '0001-00000' + (i + 1),
  date: i < 3 ? '2026-09-10' : '2026-10-27'
}));

function xml(rows, code='00', message='OK'){
  const items = rows.map(row => '<item>' + Object.entries(row)
    .map(([field, value]) => '<'+ field +'>'+ value +'</'+ field +'>').join('') + '</item>').join('');
  return new Response('<response><header><resultCode>' +code+ '</resultCode><resultMsg>' +message+
    '</resultMsg></header><body><items>' +items+ '</items></body></response>');
}

function stockLookup(provider, inventory=false){
  let handle;
  const sandbox = {
    URL, Response, AbortSignal, AbortController, DOMException,
    Deno: {env:{get:()=>'fixture'}, serve:fn=>{handle=fn;}},
    createClient:()=>({rpc:async()=>({data:{ok:true,permissions:[{menuCode:inventory?'stock':'welstory_management',canView:true}]}})}),
    fetch:provider
  };
  vm.runInNewContext(stripTypeScriptTypes(source), sandbox);
  return async traceNo => {
    const response = await handle(new Request('http://localhost/', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({purpose:inventory?'inventory-stock-documents':'welstory-stock-documents', sessionToken:'fixture', traceNo})
    }));
    return {status:response.status, body:await response.json()};
  };
}

async function run(){
  let memberMode = 'company', directMode = 'denied';
  const queriedAnimals = [];
  const lookup = stockLookup(async url => {
    const op = url.pathname.split('/').pop();
    if(op === 'cattleLotIssueNo'){
      return directMode === 'denied' ? xml([], '99', '서비스키 사용 권한 없음') :
        xml([{lotNo:lot, issueNo:'0001-DIRECT', issueDate:'2026-10-27'}]);
    }
    if(op === 'traceNoSearch'){
      const option = url.searchParams.get('optionNo');
      if(memberMode === 'denied') return xml([], '20', '서비스 접근 거부');
      if(memberMode === 'none') return xml([], '03', 'NODATA_ERROR');
      if(option === '8') return xml([{lotNo:lot, infoType:'8', corpNo:'1111100000'}]);
      assert.equal(option, '9');
      if(!url.searchParams.has('corpNo')) return xml([], '10', '사업자번호 선택');
      assert.equal(url.searchParams.get('corpNo'), '1111100000');
      const member = no=>({lotNo:lot, infoType:'9', cattleNo:'410'+no});
      return xml([...animals.map(member), member(animals[0]), {...member('002000000009'), lotNo:'L02610011234002'}]);
    }
    assert.equal(op, 'issueNo');
    const no = url.searchParams.get('animalNo');
    queriedAnimals.push(no);
    const doc = certificates[animals.indexOf(no)];
    return xml([{animalNo:no, issueNo:doc.number, issueDate:doc.date, judgeDate:'2026-01-01'}]);
  });
  const success = await lookup(lot);
  assert.equal(success.status, 200);
  assert.deepEqual(success.body.documents, certificates);
  assert.deepEqual(queriedAnimals, animals);
  memberMode = 'denied';
  const unavailable = await lookup(lot);
  assert.equal(unavailable.status, 502);
  assert.match(unavailable.body.error, /활용 승인/);
  memberMode = 'none';
  assert.deepEqual((await lookup(lot)).body.documents, []);
  directMode = 'available';
  assert.deepEqual((await lookup(lot)).body.documents, [{number:'0001-DIRECT', date:'2026-10-27'}]);
  const pigLot='L12610011234001';
  const inventory=stockLookup(async url=>{
    const op=url.pathname.split('/').pop();
    if(op==='cattleLotIssueNo'){
      const certificate={lotNo:lot,issueNo:'A',issueDate:'2026-12-02'};
      return xml([{...certificate,lotNo:pigLot,abattNm:'다른 묶음'},
        {...certificate,abattNm:'첫 공판장'}, {...certificate,abattNm:'중복 행'},
        {...certificate,issueNo:'B',abattNm:'다음 공판장'}]);
    }
    if(op==='traceNoSearch') return xml(['120000000001','120000000002','120000000003'].map(pigNo=>({lotNo:pigLot,pigNo})));
    assert.equal(op,'issueNo');
    const animalNo=url.searchParams.get('animalNo');
    if(animalNo==='120000000001')return xml([], '03');
    return xml([{animalNo,issueNo:'C'+animalNo.slice(-1),issueDate:'2026-12-03',
      abattNm:animalNo==='120000000002'?'돼지 공판장':'',abattCode:'1234'}]);
  },true);
  assert.deepEqual((await inventory(lot)).body.documents,[
    {number:'A',date:'2026-12-02',slaughterHouse:'첫 공판장'},
    {number:'B',date:'2026-12-02',slaughterHouse:'다음 공판장'}
  ]);
  assert.deepEqual((await inventory(pigLot)).body.documents,[
    {number:'C2',date:'2026-12-03',slaughterHouse:'돼지 공판장'},
    {number:'C3',date:'2026-12-03'}
  ]);
  console.log('PASS: stock certificate slaughterhouse pairing, duplicate handling and missing names for cattle and pig lots.');
  console.log('PASS: five cattle certificates across two dates, company lookup, member identity, permission errors and no data.');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
