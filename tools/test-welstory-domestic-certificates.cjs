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

function stockLookup(provider){
  let handle;
  const sandbox = {
    URL, Response, AbortSignal, AbortController, DOMException,
    Deno: {env:{get:()=>'fixture'}, serve:fn=>{handle=fn;}},
    createClient:()=>({rpc:async()=>({data:{ok:true,permissions:[{menuCode:'welstory_management',canView:true}]}})}),
    fetch:provider
  };
  vm.runInNewContext(stripTypeScriptTypes(source), sandbox);
  return async traceNo => {
    const response = await handle(new Request('http://localhost/', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({purpose:'welstory-stock-documents', sessionToken:'fixture', traceNo})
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
  console.log('PASS: five cattle certificates across two dates, company lookup, member identity, permission errors and no data.');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
