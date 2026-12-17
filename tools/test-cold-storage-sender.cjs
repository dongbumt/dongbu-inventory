// node tools/test-cold-storage-sender.cjs [--published]
// Only static assets can leave the harness. Every save and fax call stays in memory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.resolve(__dirname,'..');
const published = process.argv.includes('--published');
const base = published ? 'https://dongbumt.github.io/dongbu-inventory/' : 'https://erp.test/';
const profiles = [
  {id:'dongbumt',legalName:'주식회사 동부엠티',registrationNo:'495-88-01108',sealAssetKey:'assets/company-seal.png',isDefault:true},
  {id:'dongbu_distribution',legalName:'(주)동부축산유통',registrationNo:'137-81-38748',sealAssetKey:'assets/company-seal-trading.png'}
];

async function checkForm(browser,standalone){
  const page=await browser.newPage({serviceWorkers:'block',viewport:{width:1440,height:990}});
  const errors=[];
  let blockDistributionSeal=true;
  page.setDefaultTimeout(5000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const req=route.request(), url=req.url();
    if(url===base+'fixture')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ko"><main></main></html>'});
    const file=url.slice(base.length).split('?')[0];
    const allowed=['company-master.js','cold-storage-request.js','styles/main.css','styles/cold-storage-request.css',...profiles.map(p=>p.sealAssetKey)];
    if(req.method()!=='GET'||!url.startsWith(base)||!allowed.includes(file))return route.abort();
    if(blockDistributionSeal&&file===profiles[1].sealAssetKey)return route.abort();
    return published?route.continue():route.fulfill({path:path.join(root,file)});
  });
  await page.goto(base+'fixture');
  const file=standalone?'cold-storage-request.html':'index.html';
  const html=published?await (await fetch(base+file+'?qa='+Date.now())).text():fs.readFileSync(path.join(root,file),'utf8');
  const scripts=await page.evaluate(({html,profiles,standalone})=>{
    const template=document.createElement('template');template.innerHTML=html;
    const form=template.content.querySelector('#p-cold-storage-request');form.classList.add('active');
    document.querySelector('main').append(form);
    window.DBMT_COLD_STORAGE_STANDALONE=standalone;
    window.DATA_CHANGE_MENU_ORDER=[];
    window.getSupabasePassword=()=>'fixture-only';
    let confirmation='',capability;
    window.confirm=message=>{confirmation=message;return true;};
    window.notices=[];window.toast=message=>notices.push(message);
    window.gsSaveAppDataKeys=window.recordDataChange=()=>{};
    window.safeLocalStorageSet=(key,value)=>localStorage.setItem(key,value);
    window.htmlEscape=value=>String(value).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
    window.jsArg=value=>htmlEscape(JSON.stringify(value));
    // Trace the actual canvas exported as the fax JPEG, independently of preview redraws.
    const ctx=CanvasRenderingContext2D.prototype;
    const {fillText,drawImage}=ctx,exportImage=HTMLCanvasElement.prototype.toDataURL;
    ctx.fillText=function(label,...rest){(this.labels??=[]).push(label);return fillText.call(this,label,...rest);};
    ctx.drawImage=function(image,...rest){this.seal=image.getAttribute('src');return drawImage.call(this,image,...rest);};
    const exports=new Map();
    HTMLCanvasElement.prototype.toDataURL=function(...args){
      const data=exportImage.apply(this,args);exports.set(data,this.getContext('2d'));return data;
    };
    window.faxes=[];
    window.sbFunctionRequest=async(name,payload)=>{
      if(name!=='send-document-request')throw Error('Unexpected endpoint');
      if(payload.action==='cold_storage_public_load')return {requests:[],senderProfiles:profiles};
      if(payload.action==='cold_storage_public_save')return {record:payload.record};
      if(payload.action.endsWith('capabilities')){
        capability={action:payload.action,id:payload.senderProfileId};
        return {fax:true,faxMode:'테스트',senderProfileId:payload.senderProfileId,senderProfiles:profiles};
      }
      if(payload.action.endsWith('_fax_status')){
        window.statusQuery=payload;
        return {sendState:3,status:'전송 완료'};
      }
      if(payload.action.endsWith('_fax')){
        const {imageDataUrl,action,senderProfileId,requesterId}=payload;
        const {labels,seal}=exports.get(imageDataUrl);
        const jpeg=new Image();jpeg.src=imageDataUrl;await jpeg.decode();
        // Verify red seal ink remains in the actual JPEG, not just a draw call.
        const crop=document.createElement('canvas').getContext('2d');
        crop.drawImage(jpeg,980,1468,145,145,0,0,145,145);
        const pixels=crop.getImageData(0,0,145,145).data;
        let ink=0;
        for(let i=0;i<pixels.length;i+=4)if(pixels[i]>pixels[i+1]+35)ink++;
        faxes.push({action,capability,confirmation,senderProfileId,requesterId,labels,seal,ink,
          jpeg:imageDataUrl.startsWith('data:image/jpeg;base64,'),width:jpeg.width,height:jpeg.height});
        return {messageId:'fixture-only',status:'전송 접수'};
      }
      throw Error('Unexpected action '+payload.action);
    };
    return ['company-master.js','cold-storage-request.js'].map(file=>template.content.querySelector('script[src^="'+file+'"]').getAttribute('src'));
  },{html,profiles,standalone});
  for(const file of ['styles/main.css','styles/cold-storage-request.css'])await page.addStyleTag({url:base+file});
  for(const file of scripts)await page.addScriptTag({url:base+file});
  await page.evaluate(()=>initColdStorageRequestPage());
  await page.locator('#csr-warehouse').fill('가상 창고');
  await page.locator('#csr-warehouse').press('Tab');
  await page.locator('#csr-fax').fill('000-0000-0000');
  await page.locator('#csr-item-body [placeholder="출고·이체처"]').fill('가상 거래처');
  await page.locator('#csr-item-body [placeholder="품명"]').fill('가상 품목');
  await page.locator('#csr-item-body .csr-quantity-input').fill('1');
  for(const [i,profile] of profiles.entries()){
    await page.locator('#csr-sender-profile').selectOption(profile.id);
    if(profile.id==='dongbu_distribution'){
      await page.locator('#csr-fax-button').click();
      await page.waitForFunction(()=>notices.some(message=>message.includes('동부축산유통 직인')));
      assert.equal(await page.evaluate(()=>faxes.length),i,'Never submit a fax without the distribution seal');
      blockDistributionSeal=false;
    }
    await page.locator('#csr-fax-button').click();
    await page.waitForFunction(n=>faxes.length===n,i+1);
    const sent=await page.evaluate(()=>faxes.at(-1));
    assert.deepEqual(sent.capability,{action:standalone?'cold_storage_public_capabilities':'cold_storage_capabilities',id:profile.id});
    if(profile.id==='dongbu_distribution'){
      assert.ok(sent.confirmation.includes('요청서 발신 · '+profile.legalName),sent.confirmation);
      assert.ok(sent.confirmation.includes('팩스 전송 계정 · 동부엠티'),sent.confirmation);
    }
    assert.equal(sent.action,standalone?'cold_storage_public_fax':'cold_storage_fax');
    assert.equal(sent.senderProfileId,profile.id);
    assert.equal(sent.requesterId,profile.id);
    assert.ok(sent.jpeg&&sent.width===1240&&sent.height===1754);
    assert.ok(sent.labels.includes(profile.legalName));
    assert.ok(sent.labels.some(s=>s.includes(profile.registrationNo)));
    assert.ok(!sent.labels.some(s=>s.includes(profiles[1-i].registrationNo)));
    assert.equal(sent.seal,profile.sealAssetKey);
    assert.ok(sent.ink>500,'The JPEG must contain visible seal ink');
    await page.locator('#csr-history-body').getByRole('button',{name:'상태확인'}).click();
    assert.equal(await page.evaluate(()=>statusQuery.senderProfileId),profile.id);
  }
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('PASS:',published?'published':'local',file,'both document identities, registrations, seals, missing-seal guard/retry, confirmation, mock JPEG fax and status');
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{await checkForm(browser,false);await checkForm(browser,true);}finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
