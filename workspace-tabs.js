// One live ERP panel per menu. Keep the panels and their form state in the current document.
(function(global){
  'use strict';
  const byId=id=>document.getElementById(id);
  const bar=byId('workspace-tabs');
  const list=byId('workspace-tab-list');
  const menu=byId('workspace-tabs-menu');
  const toggle=byId('workspace-tabs-toggle');
  if(!bar || !list || !menu || !toggle)return;

  let tabs=new Map();
  let dragFrom=-1;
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
    dragFrom=-1;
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
      if(tabs.size>1){
        button.draggable=true;
        button.title='드래그하여 탭 순서 변경';
      }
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

  // Count the tabs to the left of the drop, excluding the one being moved.
  // Moving over a tab's center takes its position in either direction.
  function dropIndex(x){
    let index=0;
    for(let i=0;i<list.children.length;i++){
      if(i===dragFrom)continue;
      const rect=list.children[i].getBoundingClientRect();
      if(x<rect.left+rect.width*(i<dragFrom?0.75:0.25))break;
      index++;
    }
    return index;
  }
  function clearMarker(){
    list.querySelector('[data-drop-side]')?.removeAttribute('data-drop-side');
  }
  function endDrag(){
    clearMarker();
    list.children[dragFrom]?.classList.remove('is-dragging');
    dragFrom=-1;
  }
  list.addEventListener('dragstart',event=>{
    const button=event.target.closest('[data-workspace-page]');
    if(!button?.draggable || !event.dataTransfer)return;
    dragFrom=[...tabs.keys()].indexOf(button.dataset.workspacePage);
    event.dataTransfer.effectAllowed='move';
    event.dataTransfer.setData('application/x-dbmt-tab',button.dataset.workspacePage);
    button.parentElement.classList.add('is-dragging');
  });
  list.addEventListener('dragover',event=>{
    if(dragFrom<0)return;
    event.preventDefault();
    event.dataTransfer.dropEffect='move';
    const to=dropIndex(event.clientX);
    clearMarker();
    if(to!==dragFrom)list.children[to].dataset.dropSide=to<dragFrom?'left':'right';
  });
  list.addEventListener('dragleave',event=>{
    if(!list.contains(event.relatedTarget))clearMarker();
  });
  list.addEventListener('dragend',endDrag);
  list.addEventListener('drop',event=>{
    if(dragFrom<0)return;
    event.preventDefault();
    const from=dragFrom,to=dropIndex(event.clientX);
    endDrag();
    if(from===to)return;
    // Keep each page's scroll offset and leave its panel and draft untouched.
    const entries=[...tabs];
    const [moved]=entries.splice(from,1);
    entries.splice(to,0,moved);
    tabs=new Map(entries);
    draw();
  });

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
