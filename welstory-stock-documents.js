(function(root){
  'use strict';
  const cache = new Map();
  const pending = new Map();
  const queue = [];
  let session = '', active = 0;
  const sources = {
    stock: {purpose:'inventory-stock-documents', label:'재고현황'},
    transactions: {purpose:'transaction-stock-documents', label:'거래내역'},
    welstory_management: {purpose:'welstory-stock-documents', label:'삼성 비축재고'}
  };

  function canRead(token, menu){
    const auth = root.DBMTAuth;
    return Boolean(token && auth?.getSessionToken() === token && auth.isPersonal() &&
      auth.can(menu,'view'));
  }

  function drain(){
    while(active < 3 && queue.length){
      const run = queue.shift();
      active++;
      run().finally(()=>{ active--; drain(); });
    }
  }

  async function lookup(menu, row, token, isCurrent = ()=>true){
    const {purpose,label} = sources[menu];
    if(!canRead(token,menu)) return {status:'unavailable',records:[],message:label+' 조회 권한을 확인해주세요.'};
    if(session !== token){
      session = token;
      cache.clear();
      pending.clear();
    }
    const origin = root.normalizeOriginName(row.origin);
    // A grouped transaction may list more than one origin. Never send a mixed domestic LOT to Meatwatch.
    if(menu === 'transactions' && origin.includes('/') && origin.split('/').some(part=>root.normalizeOriginName(part)==='국내산')){
      return {status:'unsupported',records:[]};
    }
    const traceNo = String(row.lot || '').trim().replace(/[\s-]+/g,'').toUpperCase();
    const domestic = origin === '국내산';
    if(!origin || /^(?:[-—]|미상|미입력|미지정|불명|미확인)$/.test(origin) ||
      !(domestic ? /^[A-Z0-9]{12,30}$/ : /^[A-Z0-9]{10,30}$/).test(traceNo)){
      return {status:'unsupported',records:[]};
    }
    const endpoint = domestic ? 'livestock-trace-lookup' : 'meatwatch-lookup';
    const key = menu+'/'+endpoint+'/'+traceNo;
    const cached = cache.get(key);
    if(cached && cached.expires > Date.now()) return cached.result;
    const existing = pending.get(key);
    if(existing){
      existing.views.push(isCurrent);
      return existing.promise;
    }

    let resolve;
    const job = {views:[isCurrent],promise:new Promise(done=>{resolve=done;})};
    pending.set(key,job);
    queue.push(async ()=>{
      let result = {status:'unavailable',records:[]};
      try{
        if(canRead(token,menu) && job.views.some(view=>view())){
          const data = await root.sbFunctionRequest(endpoint,{sessionToken:token,traceNo,purpose});
          if(data?.ok !== true || !Array.isArray(data.documents)) throw new Error('이력조회 응답을 확인해주세요.');
          if(canRead(token,menu) && session === token){
            const records = data.documents.filter(record=>record && (record.number || record.date));
            result = {status:records.length ? 'found' : 'empty',records:menu !== 'welstory_management' && domestic ? records.slice(0,1) : records};
            if(cache.size >= 300) cache.delete(cache.keys().next().value);
            cache.set(key,{result,expires:Date.now()+(records.length ? 15 : 1)*60000});
          }
        }
      }catch(error){
        result.message = error.message || '이력조회 기관과 연결하지 못했습니다.';
      }finally{
        if(pending.get(key) === job) pending.delete(key);
        resolve(result);
      }
    });
    drain();
    return job.promise;
  }
  root.DBMTWelstoryStockDocuments = Object.freeze({lookup:lookup.bind(null,'welstory_management')});
  root.DBMTStockDocuments = Object.freeze({lookup:lookup.bind(null,'stock')});
  root.DBMTTransactionDocuments = Object.freeze({lookup:lookup.bind(null,'transactions')});
})(globalThis);
