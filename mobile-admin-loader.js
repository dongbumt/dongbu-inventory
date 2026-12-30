(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DBMTMobileAdminLoader = api;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';
  const sections = {
    schedule:['schedule'], transactions:['transactions'], production:['transactions','production'],
    stock:['transactions'], workorders:['transactions'], employees:['employees'],
    'production-plan':[], driver:[], 'welstory-stock':[], 'welstory-dispatch':[]
  };
  const needs = view => [...(sections[view] || [])];
  const expired = error => error?.code === '28000' || error?.code === 'session_expired' ||
    /로그인이 만료되었습니다\./.test(String(error?.message||''));
  const transient = error => error?.code === '57014' || [408,429,500,502,503,504].includes(error?.status) ||
    error?.name === 'TypeError' || /statement timeout|Failed to fetch|network error/i.test(String(error?.message||''));
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function request(rpc, token, section, extra={}, active=()=>true, sleep=wait) {
    for(let attempt=0;attempt<2;attempt++){
      if(!active())throw new Error('조회가 취소되었습니다.');
      try {return await rpc('dbmt_mobile_admin_section',{p_token:token,p_section:section,...extra})}
      catch(error){if(attempt||expired(error)||!transient(error)||!active())throw error;await sleep(350);}
    }
  }
  async function read(rpc, token, section, active=()=>true, sleep=wait) {
    if(!['transactions','production'].includes(section)){
      const response=await request(rpc,token,section,{},active,sleep);
      if(!response||response.section!==section||!Array.isArray(response.data))throw new Error('조회 결과 형식이 올바르지 않습니다.');
      return response.data;
    }
    // Keyset paging and revision checks prevent partial or mixed stock rows.
    for(let attempt=0;attempt<2;attempt++){
      let cursor=null,revision=null,rows=[],ids=new Set(),changed=false;
      for(let page=0;page<1000;page++){
        const extra=cursor?{p_cursor_date:cursor.date,p_cursor_id:cursor.id,p_revision:revision}:{};
        const response=await request(rpc,token,section,extra,active,sleep);
        if(response?.section!==section)throw new Error('조회 결과가 일치하지 않습니다.');
        if(response.changed || (revision!==null&&response.revision!==revision)){changed=true;break;}
        if(typeof response.revision!=='string'||!Array.isArray(response.rows))throw new Error('조회 결과 형식이 올바르지 않습니다.');
        revision=response.revision;
        for(const row of response.rows){
          if(!row||typeof row.id!=='string'||ids.has(row.id))throw new Error('중복 또는 누락된 자료가 있습니다.');
          ids.add(row.id);rows.push(row);
        }
        if(response.next===null)return rows;
        if(!response.next||typeof response.next.date!=='string'||typeof response.next.id!=='string'||
          response.next.id!==response.rows.at(-1)?.id||response.next.id===cursor?.id)throw new Error('조회 위치를 확인하지 못했습니다.');
        cursor=response.next;
      }
      if(!changed)throw new Error('데이터 조회 범위를 초과했습니다.');
    }
    throw new Error('조회 중 자료가 변경되었습니다. 다시 조회해 주세요.');
  }
  return {needs,expired,transient,request,read};
});
