// Run the Edge handler in isolation. Both FTP and SOAP are memory-only fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {stripTypeScriptTypes} = require('node:module');
const {Readable} = require('node:stream');
const source = fs.readFileSync(path.join(__dirname,'../supabase/functions/send-document-request/index.ts'),'utf8')
  .replace(/^import .*;\r?\n/gm,'');
const dist = 'dongbu_distribution';
const primary = {code:'dongbumt',label:'동부엠티',secret_alias:'dongbumt',business_site_id:'office',
  active:true,is_default:false,seal_asset_key:'assets/company-seal.png'};
const requester = {...primary,code:dist,label:'동부축산유통',secret_alias:dist,is_default:true,
  document_name:'(주)동부축산유통',document_registration_no:'2222222222',seal_asset_key:'assets/company-seal-trading.png'};
const tables = {
  companies:[{id:'company',legal_name:'동부엠티',is_primary:true,active:true}],
  business_sites:[{id:'office',company_id:'company',business_registration_no:'1111111111',is_head_office:true,active:true}],
  document_sender_profiles:[requester,primary]
};
const settings = {
  SUPABASE_URL:'https://fixture.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture',
  BAROBILL_ENV:'production',BAROBILL_CERT_KEY:'common-cert',BAROBILL_CORP_NUM:'1111111111',
  BAROBILL_SENDER_ID:'common',BAROBILL_MEMBER_PASSWORD:'common-pass',BAROBILL_FROM_NUMBER:'0200000001',
  BAROBILL_PROFILE_DONGBU_DISTRIBUTION_CORP_NUM:'2222222222',BAROBILL_PROFILE_DONGBU_DISTRIBUTION_SENDER_ID:'separate',
  BAROBILL_PROFILE_DONGBU_DISTRIBUTION_FROM_NUMBER:'0200000002',BAROBILL_PROFILE_DONGBU_DISTRIBUTION_ENV:'test'
};
const sql = {
  from(table){
    assert.ok(tables[table],table);
    return {select(){return this},eq(){return this},order(){return this},in(){return this},
      then(resolve){resolve({data:tables[table],error:null})}};
  },
  async rpc(name,params){
    assert.equal(name,'dbmt_erp_edge_authorized');
    return {data:params.p_token==='qa'&&params.p_menu_code==='cold_storage_request'&&
      (params.p_action==='view'||(canSend&&params.p_action==='api_send'))};
  }
};
let handler,canSend=true;
const uploads=[],calls=[];
class FtpClient {
  ftp={};
  async access(options){this.options=options}
  async uploadFrom(stream,file){
    const chunks=[];for await(const chunk of stream)chunks.push(chunk);
    uploads.push({file,options:this.options,bytes:Buffer.concat(chunks)});
  }
  close(){}
}
const context=vm.createContext({
  Deno:{env:{get:key=>settings[key]},serve:fn=>handler=fn},createClient:()=>sql,
  Request,Response,crypto:global.crypto,TextEncoder,atob,Readable,FtpClient,Uint8Array,console:{info(){},warn(){},error(){}},
  async fetch(url,options){
    const action=options.headers.SOAPAction.split('/').pop().replaceAll('"','');
    calls.push({url,action,xml:options.body});
    const value=action==='GetFaxMessageEx2'?'<SendState>3</SendState>':'test-receipt';
    return new Response('<'+action+'Result>'+value+'</'+action+'Result>');
  }
});
vm.runInContext(stripTypeScriptTypes(source),context);
const jpeg=Buffer.from([255,216,255,224,0,255,217]);
async function call(action,extra={}){
  const response=await handler(new Request('https://fixture.invalid/',{method:'POST',headers:{Origin:'https://dongbumt.github.io'},
    body:JSON.stringify({action:'cold_storage_'+action,erpSessionToken:'qa',senderProfileId:dist,
      warehouse:'QA',requestType:'출고',itemCount:1,recipient:'0200000003',imageDataUrl:'data:image/jpeg;base64,'+jpeg.toString('base64'),
      messageId:'test-receipt',...extra})}));
  return {status:response.status,body:await response.json()};
}
(async()=>{
  const snapshot=await vm.runInContext('getRequesterSnapshot(createClient(), "dongbu_distribution")',context);
  assert.equal(snapshot.name,requester.document_name);
  assert.equal(snapshot.registrationNo,'222-22-22222');
  assert.equal(snapshot.seal,requester.seal_asset_key);
  for(const mode of ['','public_']){
    const info=(await call(mode+'capabilities')).body;
    assert.equal(info.senderProfileId,dist);assert.equal(info.fax,true);assert.equal(info.faxMode,'운영');
    assert.equal(info.senderProfiles.find(p=>p.id===dist).registrationNo,snapshot.registrationNo);
    assert.doesNotMatch(JSON.stringify(info),/common-cert|common-pass/);
    const sent=await call(mode+'fax',{secretAlias:'separate',companyCode:'untrusted'});
    assert.equal(sent.status,200,JSON.stringify(sent.body));
    assert.equal(sent.body.messageId,'test-receipt');
    const upload=uploads.at(-1);
    assert.equal(upload.options.user,'common');assert.equal(upload.options.password,'common-pass');
    assert.deepEqual(upload.bytes,jpeg);
    assert.equal(calls.at(-1).action,'SendFaxFromFTP');
    assert.match(calls.at(-1).xml,/<CorpNum>1111111111<\/CorpNum><SenderID>common<\/SenderID>/);
    assert.match(calls.at(-1).xml,/<FromNumber>0200000001<\/FromNumber><ToNumber>0200000003<\/ToNumber>/);
    assert.equal((await call(mode+'fax_status')).body.success,true);
    assert.equal(calls.at(-1).action,'GetFaxMessageEx2');
    assert.match(calls.at(-1).xml,/<CERTKEY>common-cert<\/CERTKEY><CorpNum>1111111111<\/CorpNum>/);
  }
  assert.equal((await call('fax',{senderProfileId:'dongbumt'})).status,200);
  assert.equal(uploads.at(-1).options.user,'common');
  settings.BAROBILL_PROFILE_DONGBUMT_SENDER_ID='primary';
  assert.equal((await call('fax')).status,200);assert.equal(uploads.at(-1).options.user,'primary');
  const before=[uploads.length,calls.length];
  canSend=false;assert.equal((await call('fax')).status,401);canSend=true;
  settings.BAROBILL_CORP_NUM='2222222222';
  assert.equal((await call('capabilities')).body.fax,false);
  assert.match((await call('fax')).body.error,/사업자번호/);
  assert.equal((await call('fax_status')).status,400);
  settings.BAROBILL_CORP_NUM='1111111111';
  primary.active=false;
  assert.equal((await call('public_capabilities')).body.fax,false);
  assert.equal((await call('public_fax')).status,400);
  assert.deepEqual([uploads.length,calls.length],before,'Invalid accounts and denied sends must stop before FTP or SOAP');
  assert.equal((await call('fax_status')).body.success,true,'Allow historical status lookup');
  console.log('PASS: original requester and seal, ERP/public shared fax credentials, JPEG, sender number, receipt lookup and validation');
})().catch(error=>{console.error(error);process.exitCode=1});
