// One live ERP panel per menu. Keep the panels and their form state in the current document.
(function(global){
  'use strict';
  const byId=id=>document.getElementById(id);
  const bar=byId('workspace-tabs');
  const list=byId('workspace-tab-list');
  const menu=byId('workspace-tabs-menu');
  const toggle=byId('workspace-tabs-toggle');
  if(!bar || !list || !menu || !toggle)return;

  const tabs=new Map();
  const navigation=id=>byId('nav-'+id.slice(2));
  const allowed=id=>byId(id)?.classList.contains('tab-panel') &&
    navigation(id)?.classList.contains('nav-tab') && global.DBMTAuth?.canOpenPage(id);
  const current=()=>document.querySelector('.tab-panel.active')?.id;
  function dropdown(open){
    menu.hidden=!open;
    toggle.setAttribute('aria-expanded',String(open));
    if(open)menu.querySelector('[aria-current]')?.focus({preventScroll:false});
  }
  function reveal(){
    const selected=list.querySelector('.is-current');
    if(!selected)return;
    const bounds=list.getBoundingClientRect(), tab=selected.getBoundingClientRect();
    if(tab.left<bounds.left)list.scrollLeft+=tab.left-bounds.left;
    else if(tab.right>bounds.right)list.scrollLeft+=tab.right-bounds.right;
  }
  function pageButton(id,name,number){
    const button=document.createElement('button');
    button.type='button';
    const key=document.createElement('span');
    key.className='workspace-key';
    key.textContent=number<=9?'Alt+'+number:String(number);
    if(number<=9)button.setAttribute('aria-keyshortcuts','Alt+'+number);
    button.append(key,name);
    return button;
  }
  function draw(){
    dropdown(false);
    const active=current();
    const offset=list.scrollLeft;
    list.replaceChildren();
    menu.replaceChildren();
    bar.hidden=!tabs.size;
    byId('workspace-tabs-count').textContent=tabs.size;
    document.querySelectorAll('.nav-tab').forEach(el=>{
      el.classList.toggle('workspace-open',tabs.has('p-'+el.id.slice(4)));
    });
    let number=0;
    for(const id of tabs.keys()){
      const name=navigation(id).textContent.trim().replace(/^[^가-힣A-Za-z0-9]+/u,'');
      const tab=document.createElement('div');
      tab.className='workspace-tab';
      tab.classList.toggle('is-current',active===id);
      const button=pageButton(id,name,++number);
      button.dataset.workspacePage=id;
      button.setAttribute('aria-pressed',String(active===id));
      button.setAttribute('aria-controls',id);
      tab.append(button);
      if(tabs.size>1){
        const close=document.createElement('button');
        close.type='button';
        close.dataset.workspaceClose=id;
        close.setAttribute('aria-label',name+' 탭 닫기');
        close.textContent='×';
        tab.append(close);
      }
      list.append(tab);
      const jump=pageButton(id,name,number);
      jump.dataset.workspaceJump=id;
      if(active===id)jump.setAttribute('aria-current','page');
      menu.append(jump);
    }
    list.scrollLeft=offset;
    reveal();
  }

  function syncPermissions(){
    if(!global.DBMTAuth?.isPersonal()){
      tabs.clear();
    }else{
      for(const id of tabs.keys())if(!allowed(id))tabs.delete(id);
      const id=current();
      if(id && allowed(id) && !tabs.has(id))tabs.set(id,0);
    }
    draw();
  }

  // Called by showPage after authorization, on both sidebar clicks and internal links.
  function enter(id){
    const previous=current();
    if(tabs.has(previous))tabs.set(previous,global.scrollY);
    const resume=tabs.has(id);
    if(!resume && allowed(id))tabs.set(id,0);
    return resume;
  }
  function displayed(id){
    draw();
    if(tabs.has(id))global.scrollTo({top:tabs.get(id),behavior:'instant'});
  }
  function select(id){
    if(!tabs.has(id))return;
    if(!allowed(id)){syncPermissions();return;}
    dropdown(false);
    if(current()!==id)global.showPage(id,navigation(id));
    list.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
  }
  function close(id){
    if(!tabs.has(id) || tabs.size===1)return;
    const order=[...tabs.keys()],index=order.indexOf(id);
    tabs.delete(id);
    if(current()===id)select(order[index+1] || order[index-1]);
    else{
      draw();
      list.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    }
  }

  bar.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button)return;
    const {workspacePage,workspaceJump,workspaceClose}=button.dataset;
    if(button===toggle)dropdown(menu.hidden);
    else if(workspaceClose)close(workspaceClose);
    else select(workspacePage || workspaceJump);
  });
  list.addEventListener('wheel',event=>{
    if(event.ctrlKey || event.shiftKey || event.deltaX || list.scrollWidth<=list.clientWidth)return;
    const before=list.scrollLeft;
    list.scrollLeft+=event.deltaY;
    if(before!==list.scrollLeft)event.preventDefault();
  },{passive:false});
  global.addEventListener('resize',reveal);
  function dismiss(event){
    if(!menu.hidden && !bar.contains(event.target))dropdown(false);
  }
  document.addEventListener('pointerdown',dismiss);
  document.addEventListener('focusin',dismiss);
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented || event.isComposing)return;
    if(event.key==='Escape' && !menu.hidden){
      dropdown(false);
      toggle.focus({preventScroll:true});
      return;
    }
    if(!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
       !/^Digit[1-9]$/.test(event.code) || document.body.classList.contains('erp-auth-locked'))return;
    const id=[...tabs.keys()][Number(event.code.slice(-1))-1];
    if(!id || !global.DBMTAuth?.isPersonal())return;
    const blockers='dialog[open],.edit-modal-bg:not(.hidden),[aria-modal="true"],#gs-overlay,#gs-setup';
    if([...document.querySelectorAll(blockers)].some(el=>el.getClientRects().length))return;
    event.preventDefault();
    if(!event.repeat)select(id);
  });
  global.DBMTWorkspaceTabs={enter,displayed,syncPermissions,isOpen:id=>tabs.has(id)};
})(window);
