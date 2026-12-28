/* Run the actual Edge handler with synthetic ERP sessions, RPCs and EKAPE XML. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {stripTypeScriptTypes} = require('node:module');

const file = path.join(__dirname, '../supabase/functions/livestock-trace-lookup/index.ts');
const source = stripTypeScriptTypes(fs.readFileSync(file,'utf8').replace(/^import [^\n]+\n/,''));
const pigA = '120000000001', pigB = '120000000002', lot = 'L12612140000001';
const cowA = '002000000001', cowB = '002000000002', cattleLot = 'L02612140000001';
const office = {purpose:'work-order-slaughterhouse',speciesHint:'pig',traceNo:pigA,sessionToken:'fixture-session'};
const manual = {...office,purpose:'manual-label-slaughterhouse'};
const kiosk = {purpose:'label-pork-slaughterhouse',pin:'4321',workOrderId:'fixture-order',traceNo:pigA};
const menu = (menuCode,flags={}) => ({menuCode,canView:true,canCreate:true,...flags});
const read = 'dbmt_label_pork_trace', record = 'dbmt_record_label_pork_trace';
const env = {
  SUPABASE_URL:'https://fixture.invalid',SUPABASE_ANON_KEY:'fixture-anon',
  SUPABASE_SERVICE_ROLE_KEY:'fixture-service',EKAPE_TRACE_SERVICE_KEY:'fixture-trace'
};

function xml(rows){
  const items = rows.map(row=>'<item>'+Object.entries(row).map(([key,val])=>
    '<'+key+'>'+val+'</'+key+'>').join('')+'</item>').join('');
  return new Response('<response><header><resultCode>'+(rows.length?'00':'03')+
    '</resultCode><resultMsg>fixture</resultMsg></header><body><items>'+items+'</items></body></response>');
}

async function invoke(payload,{permissions=[],saved=[],names={},cattle=false,missing='',noProviderKey=false}={}){
  let handle;
  const rpc=[],queries=[],audit=[];
  const sandbox={
    URL,Response,AbortSignal,AbortController,DOMException,setTimeout,clearTimeout,
    Deno:{env:{get:key=>noProviderKey&&key==='EKAPE_TRACE_SERVICE_KEY'?'':env[key]},serve:fn=>{handle=fn;}},
    createClient:(url,key)=>({
      rpc:async(name,args)=>{
        rpc.push({name,args:structuredClone(args),key});
        if(name==='dbmt_erp_session')return {data:{ok:args.p_token===office.sessionToken,permissions}};
        assert.equal(key,env.SUPABASE_SERVICE_ROLE_KEY);
        if(name===read){
          if(args.p_pin!==kiosk.pin||args.p_work_order_id!==kiosk.workOrderId)
            return {error:{message:'라벨전용 PIN 또는 작업지시를 확인해주세요.'}};
          return {data:{ok:true,slaughterHouses:saved}};
        }
        assert.equal(name,record);
        return {data:{ok:true,slaughterHouses:[args.p_slaughterhouse_name]}};
      },
      from:table=>({insert:async row=>{audit.push({table,row});return {error:null};}})
    }),
    fetch:async url=>{
      const no=url.searchParams.get('traceNo'),option=Number(url.searchParams.get('optionNo'));
      queries.push([no,option]);
      if(no===lot&&option===9)return xml([
        {infoType:9,pigNo:pigA},{infoType:9,pigNo:pigB},{infoType:9,pigNo:pigA},
        {infoType:9,pigNo:'120000000003',lotNo:'L12612140000002'}
      ]);
      if(no===cattleLot&&option===9)return xml([
        {infoType:9,cattleNo:'410'+cowA,lotNo:cattleLot},{infoType:9,cattleNo:cowB,lotNo:cattleLot},
        {infoType:9,cattleNo:'002000000003',lotNo:'L02612140000002'}
      ]);
      if(option!==3||![pigA,pigB,cowA,cowB].includes(no)||no===missing)return xml([]);
      const animal=cattle?{traceNoType:'CATTLE/CATTLE_NO',cattleNo:no}:{traceNoType:'PIG/PIG_NO',pigNo:no};
      return xml([{...animal,infoType:3,butcheryPlaceNm:names[no]||'가상 공판장',gradeNm:'1',butcheryYmd:'20261201'}]);
    }
  };
  vm.runInNewContext(source,sandbox,{filename:file});
  const response=await handle(new Request('http://localhost/',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
  }));
  return {status:response.status,body:await response.json(),rpc,queries,audit};
}

function expectNames(result,traceNo,slaughterHouses){
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.deepEqual(result.body,{ok:true,traceNo,slaughterHouses});
}

async function run(){
  for(const [payload,permissions] of [
    [office, [menu('workorders')]],
    [{...office,permissionAction:'update'}, [menu('workorders',{canCreate:false,canUpdate:true})]],
    [manual, [menu('label')]]
  ]){
    const result=await invoke(payload,{permissions});
    expectNames(result,pigA,['가상 공판장']);
    assert(result.queries.some(([no,option])=>no===pigA&&option===3));
    assert.deepEqual(result.rpc.map(call=>call.name),['dbmt_erp_session']);
  }
  for(const [payload,permissions] of [
    [{...office,sessionToken:''},[menu('workorders')]],
    [{...manual,sessionToken:'expired'},[menu('label')]],
    [office,[menu('transactions'),menu('label')]],
    [{...office,permissionAction:'update'},[menu('workorders')]],
    [manual,[menu('workorders')]],
    [{...manual,permissionAction:'update'},[menu('label',{canCreate:false,canUpdate:true})]],
    [{sessionToken:office.sessionToken,traceNo:pigA,speciesHint:'pig'},[menu('label'),menu('workorders')]],
    [{...kiosk,pin:'',sessionToken:office.sessionToken},[menu('workorders')]],
    [{...kiosk,pin:'0000'},[]],
    [{...kiosk,workOrderId:'unrelated-order'},[]],
    [{...kiosk,workOrderId:''},[]]
  ]){
    const result=await invoke(payload,{permissions});
    assert(result.status>=400&&result.status<500,JSON.stringify(result.body));
    assert.deepEqual(result.queries,[]);
    assert(!result.rpc.some(call=>call.name===record));
  }
  const noKey=await invoke(kiosk,{noProviderKey:true});
  assert.equal(noKey.status,503);
  assert.deepEqual(noKey.queries,[]);
  const fromOrder=await invoke(kiosk,{saved:['저장 도축장'],noProviderKey:true});
  expectNames(fromOrder,pigA,['저장 도축장']);
  assert.deepEqual(fromOrder.queries,[]);
  assert.deepEqual(fromOrder.rpc,[{name:read,key:env.SUPABASE_SERVICE_ROLE_KEY,
    args:{p_pin:kiosk.pin,p_work_order_id:kiosk.workOrderId,p_trace_no:pigA}}]);
  const fresh=await invoke(kiosk);
  expectNames(fresh,pigA,['가상 공판장']);
  assert.equal(fresh.audit[0].row.payload.authMode,'label_pin');
  assert(!JSON.stringify(fresh.audit).includes(kiosk.pin));
  assert.deepEqual(fresh.rpc,[...fromOrder.rpc,{name:record,key:env.SUPABASE_SERVICE_ROLE_KEY,
    args:{p_work_order_id:kiosk.workOrderId,p_trace_no:pigA,p_slaughterhouse_name:'가상 공판장'}}]);
  const names={[pigA]:'평택 공판장',[pigB]:'서울 공판장'};
  for(const [payload,code] of [[office,'workorders'],[manual,'label']]){
    const list=await invoke({...payload,traceNo:lot},{names,permissions:[menu(code)]});
    expectNames(list,lot,['평택 공판장','서울 공판장']);
  }
  const mixed=await invoke({...kiosk,traceNo:lot},{names});
  expectNames(mixed,lot,['평택 공판장']);
  assert(mixed.queries.some(([no,option])=>no===lot&&option===9));
  assert.deepEqual(mixed.queries.filter(([,option])=>option===3).map(([no])=>no).sort(),[pigA,pigB]);
  assert.deepEqual(mixed.rpc.map(call=>call.name),[read,record]);
  assert.equal(mixed.rpc[1].args.p_slaughterhouse_name,names[pigA],'Remember the first listed house, not the alphabetically first');
  const same=await invoke({...kiosk,traceNo:lot});
  expectNames(same,lot,['가상 공판장']);
  assert.deepEqual(same.rpc.map(call=>call.name),[read,record]);
  assert.equal(same.rpc[1].args.p_trace_no,lot);
  const partial=await invoke({...kiosk,traceNo:lot},{missing:pigB});
  assert.equal(partial.status,502);
  assert.deepEqual(partial.rpc.map(call=>call.name),[read],'A missing member must not result in a one-house match');
  const joined=await invoke(kiosk,{names:{[pigA]:'도축장 B / 도축장 A'}});
  expectNames(joined,pigA,['도축장 B']);
  assert.deepEqual(joined.rpc.map(call=>call.name),[read,record]);
  assert.equal(joined.rpc[1].args.p_slaughterhouse_name,'도축장 B');
  const wrongSpecies=await invoke(kiosk,{cattle:true});
  assert.equal(wrongSpecies.status,409);
  assert(!wrongSpecies.rpc.some(call=>call.name===record));
  const oldBlend=await invoke({...office,speciesHint:undefined},{permissions:[menu('workorders')],cattle:true});
  expectNames(oldBlend,pigA,['가상 공판장']);
  const cattleKiosk={...kiosk,purpose:'label-cattle-slaughterhouse',speciesHint:'cattle',traceNo:cattleLot};
  const cows={cattle:true,names:{[cowA]:'첫 공판장',[cowB]:'가 공판장'}};
  const beef=await invoke(cattleKiosk,cows);
  expectNames(beef,cattleLot,['첫 공판장']);
  assert.deepEqual(beef.queries,[[cattleLot,9],[cowA,3],[cowB,3]]);
  assert.deepEqual(beef.rpc.map(call=>call.name),[read,record]);
  assert.equal(beef.rpc[1].args.p_trace_no,cattleLot);
  const incomplete=await invoke(cattleKiosk,{...cows,missing:cowB});
  assert.equal(incomplete.status,502);
  assert.deepEqual(incomplete.rpc.map(call=>call.name),[read]);
  assert.equal((await invoke({...cattleKiosk,traceNo:lot},cows)).status,400);
  assert.equal((await invoke({...cattleKiosk,pin:''},cows)).status,401);
  for(const [payload,code] of [[office,'workorders'],[manual,'label']]){
    const options={...cows,permissions:[menu(code)]};
    expectNames(await invoke({...payload,speciesHint:'cattle',traceNo:cattleLot},options),cattleLot,['첫 공판장','가 공판장']);
    expectNames(await invoke({...payload,speciesHint:'cattle',traceNo:cowA},options),cowA,['첫 공판장']);
  }
  console.log('PASS: permissions, receipt reuse, ordered office results, first-house kiosk writes and bundle member identity.');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
