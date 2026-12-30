// Optional keyboard layer over the ERP's own controls. No separate form data or save API.
(function(root){
  'use strict';
  const mounted=new Set();
  const visible=el=>el?.isConnected && !el.matches(':disabled,[aria-disabled=true]') && !el.closest('[inert],[hidden]') &&
    el.getClientRects().length>0 && getComputedStyle(el).visibility==='visible';
  const editable=el=>visible(el)&&!el.readOnly;
  const navigable=(grid,el)=>visible(el)&&(!el.readOnly||grid.nativeKeys?.(el));
  const writable=(grid,el)=>editable(el)&&el.matches('input[type=number],input[type=text],input:not([type]),textarea')&&grid.canFill?.(el);
  const emit=(el,type)=>el.dispatchEvent(new Event(type,{bubbles:true}));
  const read=el=>({value:el.value,manual:el.dataset.manual,autofilled:el.dataset.autofilled,
    autoTitle:el.dataset.autofilled==='1'?el.title:undefined});
  const same=(a,b)=>a.value===b.value&&a.manual===b.manual&&a.autofilled===b.autofilled;
  const key=(grid,el)=>grid.identity?.(el)??'';
  const coords=(grid,el)=>{
    if(!el)return;
    for(let r=0;r<grid.rows.length;r++){
      const c=grid.rows[r].indexOf(el);
      if(c>=0)return {grid,r,c,el};
    }
  };
  function fieldName(el){
    const cell=el.closest('td');
    const heading=cell?.closest('table')?.tHead?.rows[0]?.cells[cell.cellIndex];
    return (el.getAttribute('aria-label')||el.closest('.form-group')?.querySelector('label')?.textContent||
      heading?.textContent||el.labels?.[0]?.textContent||el.placeholder||'입력값').trim();
  }

  // Excel TSV quotes a cell containing a line break or a double quote.
  function parse(text){
    if(text.length>200000)throw Error('한 번에 붙여넣을 수 있는 양을 초과했습니다.');
    if(!/[\t\r\n]/.test(text))return [[text]];
    const rows=[[]];let value='',quoted=false;
    text=text.replace(/\r\n?/g,'\n').replace(/\n$/,'');
    for(let i=0;i<text.length;i++){
      const ch=text[i];
      if(ch==='"'&&quoted&&text[i+1]==='"'){value+='"';i++;}
      else if(ch==='"'&&(quoted||(!value&&text.indexOf('"',i+1)>i)))quoted=!quoted;
      else if(!quoted&&(ch==='\n'||ch==='\t')){
        rows.at(-1).push(value);value='';
        if(ch==='\n')rows.push([]);
      }else value+=ch;
    }
    rows.at(-1).push(value);
    if(quoted||rows.some(row=>row.length!==rows[0].length))throw Error('행마다 열 수가 같은 표를 붙여넣어 주세요.');
    return rows;
  }
  function normalize(grid,el,raw){
    let v=raw;
    if(el.type==='number'){
      v=v.trim();
      if(v){
        if(!/^-?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?|\.\d+)$/.test(v))throw Error('숫자 형식을 확인해 주세요.');
        v=v.replaceAll(',','');
        const n=Number(v);
        if(!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER)throw Error('입력 가능한 숫자 범위를 벗어났습니다.');
        if((n<0&&!grid.allowNegative?.(el))||(el.min!==''&&n<Number(el.min))||(el.max!==''&&n>Number(el.max)))
          throw Error('허용 범위를 벗어난 값입니다.');
        // Prices can have larger arrow-key increments, but are recorded to the won.
        if(el.step&&el.step!=='any'){
          const step=Math.min(Number(el.step),1);
          if(step>0&&Math.abs(n/step-Math.round(n/step))>1e-7)
            throw Error(step===1?'정수만 입력할 수 있습니다.':step+' 단위로 입력해 주세요.');
        }
      }
    }else{
      if(el.tagName!=='TEXTAREA'&&/[\r\n]/.test(v))throw Error('줄바꿈이 포함되어 있습니다.');
      if(el.maxLength>=0&&v.length>el.maxLength)throw Error(el.maxLength+'자까지 입력할 수 있습니다.');
    }
    const error=grid.validate?.(el,v);
    if(error)throw Error(error);
    return v;
  }

  function register(config){
    const panel=document.querySelector(config.panel);
    if(!panel||mounted.has(panel))return;
    mounted.add(panel);
    const bar=document.createElement('div');
    bar.className='dbmt-sheet-toolbar';
    bar.innerHTML='<div class="dbmt-sheet-switch" role="group" aria-label="입력 방식">'+
      '<button type="button" data-sheet-mode="legacy" aria-pressed="true">기존 입력</button>'+
      '<button type="button" data-sheet-mode="excel" aria-pressed="false">엑셀식 입력</button></div>'+
      '<div class="dbmt-sheet-tools" hidden><span class="dbmt-sheet-guide">Enter 이동 · Tab 다음 칸 · Ctrl+V 붙여넣기</span>'+
      '<button type="button" data-sheet-undo disabled>실행 취소</button>'+
      '<button type="button" data-sheet-review aria-expanded="false" disabled>변경 확인</button>'+
      '<button type="button" data-sheet-help aria-expanded="false">단축키</button></div>'+
      '<span class="dbmt-sheet-message" role="status" hidden></span>'+
      '<div class="dbmt-sheet-keys" hidden>Enter 아래로 (한 행은 오른쪽) · Tab 다음 칸 · Shift 반대 방향 · 방향키 이동 · F2 셀 편집 · 드래그 또는 Shift+방향키 범위 선택 · Ctrl+C/V 복사·붙여넣기 · Ctrl+D 윗칸 복사 · Delete 비우기 · Ctrl+Z 실행 취소 · Ctrl+S 현재 입력 저장<br>표의 빈 행은 먼저 추가해 주세요. 재고 선택 칸과 계산값은 범위 입력에서 제외됩니다. 저장은 기존 버튼과 같은 단위로 처리됩니다.</div>'+
      '<div class="dbmt-sheet-diffs" hidden></div>';
    const q=selector=>bar.querySelector(selector);
    const tools=q('.dbmt-sheet-tools'),status=q('.dbmt-sheet-message'),diffs=q('.dbmt-sheet-diffs');
    const undoBtn=q('[data-sheet-undo]'),reviewBtn=q('[data-sheet-review]'),helpBtn=q('[data-sheet-help]');
    let enabled=false,scheduled=false,editing=null,anchor=null,end=null,pending=null,applying=false;
    let history=[],edits=new Map(),marked=new Set();
    const grids=()=>config.grids(panel);
    function find(el,list=grids()){
      if(!el||!panel.contains(el))return;
      for(const grid of list){
        const pos=coords(grid,el);
        if(pos)return pos;
      }
    }
    function mount(){
      if(panel.contains(bar))return;
      const before=config.before?.(panel);
      if(before&&panel.contains(before))before.before(bar);
      else panel.prepend(bar);
    }
    function say(text='',error=false){
      status.hidden=!text;
      status.textContent=text;
      status.classList.toggle('is-error',error);
    }
    function clearRange(){
      anchor=end=null;
      panel.querySelectorAll('.dbmt-sheet-selected').forEach(el=>el.classList.remove('dbmt-sheet-selected'));
    }
    function review(){
      undoBtn.disabled=!history.length;
      reviewBtn.disabled=!edits.size;
      const label='변경 확인'+(edits.size?' ('+edits.size+')':'');
      if(reviewBtn.textContent!==label)reviewBtn.textContent=label;
      if(!edits.size)diffs.hidden=true;
      reviewBtn.setAttribute('aria-expanded',String(!diffs.hidden));
      diffs.replaceChildren();
      if(!diffs.hidden){
        for(const [el,entry] of edits){
          const line=document.createElement('div');
          line.textContent=(entry.row+1)+'행 · '+fieldName(el)+'　'+(entry.before.value||'공란')+' → '+(entry.after.value||'공란');
          diffs.append(line);
        }
      }
    }
    function reset(){
      editing=pending=null;history=[];clearRange();say();
      for(const el of edits.keys())el.classList.remove('dbmt-sheet-changed');
      edits.clear();review();
    }
    function refresh(){
      scheduled=false;
      if(!enabled)return;
      const list=grids();
      const next=new Set(list.flatMap(grid=>grid.rows.flat().filter(Boolean)));
      for(const el of marked)if(!next.has(el))el.classList.remove('dbmt-sheet-cell');
      for(const el of next)if(!marked.has(el))el.classList.add('dbmt-sheet-cell');
      marked=next;
      // A saved/replaced form or a new stock selection must not inherit another record's undo.
      for(const [el,entry] of edits){
        const pos=find(el,list);
        if(!pos||key(pos.grid,el)!==entry.id||(!pending?.before&&!same(read(el),entry.after))){reset();break;}
      }
      if(end&&!next.has(end))clearRange();
    }
    function schedule(){
      if(!scheduled){scheduled=true;requestAnimationFrame(refresh);}
    }
    function toggle(value){
      if(enabled===value)return;
      enabled=value;reset();
      observer.disconnect();
      observer.observe(panel,enabled?{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','aria-pressed']}:{childList:true});
      tools.hidden=true;q('.dbmt-sheet-keys').hidden=true;helpBtn.setAttribute('aria-expanded','false');
      panel.classList.toggle('dbmt-sheet-mode',enabled);
      for(const btn of bar.querySelectorAll('[data-sheet-mode]'))btn.setAttribute('aria-pressed',String((btn.dataset.sheetMode==='excel')===enabled));
      if(!enabled){
        for(const el of marked)el.classList.remove('dbmt-sheet-cell');
        marked.clear();
      }
      try{
        config.onToggle?.(panel,enabled);
        tools.hidden=!enabled;
        if(enabled)refresh();
      }catch(error){
        console.error('엑셀식 입력 전환 실패',error);
        if(enabled)toggle(false);
        say('엑셀식 입력을 열 수 없습니다. 기존 입력을 이용해 주세요.',true);
      }
    }
    function capture(grid,rows){
      const before=[];
      for(const r of rows)for(const el of grid.rows[r]){
        if(writable(grid,el))before.push({el,row:r,before:read(el),id:key(grid,el)});
      }
      return before;
    }
    function updateMark(change){
      const {el}=change,first=edits.get(el)?.before||change.before;
      if(same(first,change.after))edits.delete(el);
      else edits.set(el,{...change,before:first});
      el.classList.toggle('dbmt-sheet-changed',edits.has(el));
    }
    function record(before,merge){
      const changes=before.map(x=>({...x,after:read(x.el)})).filter(x=>!same(x.before,x.after));
      if(!changes.length)return;
      const last=history.at(-1);
      if(merge&&last?.merge===merge){
        for(const x of changes){
          const old=last.changes.find(y=>y.el===x.el);
          if(old)old.after=x.after;else last.changes.push(x);
        }
        last.changes=last.changes.filter(x=>!same(x.before,x.after));
        if(!last.changes.length)history.pop();
      }else{
        history.push({changes,merge});
        if(history.length>50)history.shift();
      }
      changes.forEach(updateMark);
      review();
    }
    function write(el,v,restore){
      el.value=v;emit(el,'input');emit(el,'change');
      if(restore)for(const attr of ['manual','autofilled']){
        if(restore[attr]===undefined)delete el.dataset[attr];else el.dataset[attr]=restore[attr];
      }
      if(restore?.autoTitle!==undefined)el.title=restore.autoTitle;
    }
    function undo(){
      const last=history.at(-1);
      if(!last)return;
      const list=grids();
      for(const {el,id,after} of last.changes){
        const pos=find(el,list);
        if(!pos||!writable(pos.grid,el)||key(pos.grid,el)!==id||!same(read(el),after)){
          reset();say('입력 대상이 바뀌어 이전 값을 복원하지 않았습니다.',true);return;
        }
      }
      applying=true;pending=null;
      try{
        for(const x of last.changes)write(x.el,x.before.value,x.before);
        history.pop();
        last.changes.forEach(x=>updateMark({...x,before:x.after,after:read(x.el)}));
        clearRange();review();say('마지막 입력을 취소했습니다.');
      }finally{applying=false;}
    }
    function fill(pos,matrix){
      const {grid,r,c}=pos,plan=[];
      // Validate the complete rectangle before forwarding any original ERP event.
      for(let i=0;i<matrix.length;i++)for(let j=0;j<matrix[i].length;j++){
        const el=grid.rows[r+i]?.[c+j];
        if(!el)throw Error('표의 입력 범위를 벗어납니다. 행 수와 열 순서를 확인해 주세요.');
        if(!writable(grid,el))throw Error((r+i+1)+'행 '+fieldName(el)+' 칸은 범위 입력할 수 없습니다.');
        try{plan.push({el,v:normalize(grid,el,matrix[i][j])});}
        catch(error){throw Error((r+i+1)+'행 '+fieldName(el)+' · '+error.message);}
      }
      const before=capture(grid,matrix.map((_,i)=>r+i));
      pending=null;applying=true;
      try{
        for(const {el,v} of plan)if(el.value!==v)write(el,v);
      }finally{applying=false;}
      record(before);clearRange();
      say(plan.length+'칸 입력 · 저장 전');
    }
    function range(pos){
      const a=coords(pos.grid,anchor),b=coords(pos.grid,end);
      if(!a||!b)return {...pos,cells:[[pos.el]]};
      const r=Math.min(a.r,b.r),c=Math.min(a.c,b.c);
      const cells=pos.grid.rows.slice(r,Math.max(a.r,b.r)+1).map(row=>row.slice(c,Math.max(a.c,b.c)+1));
      return {...pos,r,c,cells};
    }
    function extend(pos,to){
      const start=anchor||pos.el;
      clearRange();anchor=start;end=to;
      const {cells}=range(pos);
      const flat=cells.flat(),width=cells[0].length;
      if(cells.some(row=>row.length!==width)||flat.some(el=>!writable(pos.grid,el))){
        clearRange();say('직접 입력할 수 있는 연속된 칸만 선택해 주세요.',true);return;
      }
      for(const el of flat)el.classList.add('dbmt-sheet-selected');
      const total=flat.reduce((sum,el)=>sum+Number(el.value),0);
      say(flat.length+'칸 선택'+(width===1&&flat.every(el=>el.type==='number')?' · 합계 '+total.toLocaleString('ko-KR',{maximumFractionDigits:6}):''));
      end.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    function move(pos,code,shift){
      const selecting=shift&&code.startsWith('Arrow');
      const {grid,r,c}=selecting&&end?coords(pos.grid,end)||pos:pos;
      const across=code==='Tab'||(code==='Enter'&&grid.rows.length===1);
      const dir=across||code==='Enter'?(shift?-1:1):['ArrowUp','ArrowLeft'].includes(code)?-1:1;
      const line=across?grid.rows.flat():['ArrowLeft','ArrowRight'].includes(code)?grid.rows[r]:grid.rows.map(row=>row[c]);
      const start=line.indexOf(grid.rows[r][c]);
      for(let i=start+dir;i>=0&&i<line.length;i+=dir){
        const el=line[i];
        if(!navigable(grid,el))continue;
        if(selecting)extend(pos,el);
        else{clearRange();el.focus();if(writable(grid,el))el.select();}
        return true;
      }
      return code!=='Tab';
    }

    function active(e){
      if(!enabled||applying||bar.contains(e.target)||document.body.classList.contains('erp-auth-locked')||
        !e.target.matches('input,select,textarea'))return;
      const pos=find(e.target);
      return pos&&navigable(pos.grid,pos.el)&&pos;
    }
    function guarded(fn){
      try{fn();}catch(error){say(error.message,true);}
    }
    function consume(e){
      e.preventDefault();e.stopPropagation();
    }
    panel.addEventListener('keydown',e=>{
      if(e.defaultPrevented||e.isComposing||e.keyCode===229||e.altKey)return;
      const pos=active(e);if(!pos)return;
      const {grid,el}=pos,cmd=e.ctrlKey||e.metaKey,k=e.key;
      if(cmd){
        if(e.shiftKey)return;
        if(k.toLowerCase()==='s'){
          consume(e);
          if(e.repeat)return;
          if(!visible(grid.save)||!panel.contains(grid.save)){say('기존 저장 버튼을 확인해 주세요.',true);return;}
          el.blur();if(visible(grid.save))grid.save.click();
        }else if(k.toLowerCase()==='z'&&history.length&&writable(grid,el)){
          consume(e);undo();
        }else if(k.toLowerCase()==='d'&&writable(grid,el)){
          consume(e);
          guarded(()=>{
            const block=range(pos),multi=block.cells.length>1;
            const src=grid.rows[block.r-(multi?0:1)]?.slice(block.c,block.c+block.cells[0].length);
            if(!src||src.length!==block.cells[0].length||src.some(x=>!writable(grid,x)))throw Error('복사할 윗칸을 확인해 주세요.');
            fill({...block,r:block.r+(multi?1:0)},Array(multi?block.cells.length-1:1).fill(src.map(x=>x.value)));
          });
        }
        return;
      }
      if(k==='Escape'&&(anchor||editing)){consume(e);clearRange();editing=null;say();return;}
      if(k==='F2'&&writable(grid,el)){
        consume(e);editing=el;clearRange();say('셀 편집 중 · Esc 이동 모드');
        if(el.type==='text'||el.tagName==='TEXTAREA')el.setSelectionRange(el.value.length,el.value.length);
        return;
      }
      if(k==='Delete'&&editing!==el&&writable(grid,el)){
        consume(e);const block=range(pos);
        guarded(()=>fill(block,block.cells.map(row=>row.map(()=>''))));return;
      }
      if(!['Tab','Enter','ArrowRight','ArrowLeft','ArrowUp','ArrowDown'].includes(k))return;
      if(k!=='Tab'&&(grid.nativeKeys?.(el)||el.tagName==='SELECT'||el.type==='date'||el.tagName==='TEXTAREA'&&k==='Enter'))return;
      if(editing===el&&k.startsWith('Arrow'))return;
      if(move(pos,k,e.shiftKey))consume(e);
    },true);
    panel.addEventListener('paste',e=>{
      if(!e.clipboardData||e.defaultPrevented)return;
      const pos=active(e);if(!pos)return;
      const text=e.clipboardData.getData('text/plain');
      if(!text)return;
      if(!/[\t\r\n]/.test(text)&&(!writable(pos.grid,pos.el)||editing===pos.el))return;
      consume(e);
      guarded(()=>{
        const m=parse(text),block=range(pos);
        if(end&&m.length===1&&m[0].length===1)fill(block,block.cells.map(row=>row.map(()=>m[0][0])));
        else if(end&&(m.length!==block.cells.length||m[0].length!==block.cells[0].length))
          say('선택 범위와 복사한 표 크기가 다릅니다. 시작 칸만 누르고 붙여넣어 주세요.',true);
        else fill(block,m);
      });
    },true);
    panel.addEventListener('copy',e=>{
      if(!end||!e.clipboardData)return;
      const pos=active(e);if(!pos)return;
      const {cells}=range(pos);
      if(cells.flat().some(el=>!writable(pos.grid,el)))return;
      consume(e);
      const quote=v=>/["\t\r\n]/.test(v)?'"'+v.replaceAll('"','""')+'"':v;
      e.clipboardData.setData('text/plain',cells.map(row=>row.map(el=>quote(el.value)).join('\t')).join('\n'));
    },true);
    panel.addEventListener('mousedown',e=>{
      if(!enabled||bar.contains(e.target))return;
      const pos=e.shiftKey&&find(document.activeElement);
      if(pos&&coords(pos.grid,e.target)){e.preventDefault();extend(pos,e.target);}
      else{clearRange();editing=null;say();}
    });
    panel.addEventListener('mouseover',e=>{
      if(!enabled||e.buttons!==1||!e.target.matches('input.dbmt-sheet-cell')||end===e.target)return;
      const pos=find(document.activeElement);
      if(pos&&coords(pos.grid,e.target)&&writable(pos.grid,pos.el)&&writable(pos.grid,e.target))extend(pos,e.target);
    });
    panel.addEventListener('dblclick',e=>{
      const pos=active(e);
      if(pos&&writable(pos.grid,pos.el))editing=pos.el;
    });
    panel.addEventListener('focusin',e=>{
      if(!enabled||bar.contains(e.target))return;
      pending=editing=null;clearRange();say();
    });
    panel.addEventListener('beforeinput',e=>{
      const pos=active(e);
      if(!pos||!writable(pos.grid,pos.el))return;
      if(!pending||pending.el!==pos.el)pending={el:pos.el};
      pending.before=capture(pos.grid,[pos.r]);
      if(end)clearRange();
      say();
    },true);
    panel.addEventListener('input',e=>{
      if(applying||!enabled||!pending?.before||pending.el!==e.target)return;
      record(pending.before,pending);pending.before=null;
    });
    panel.addEventListener('focusout',e=>{
      if(pending?.el===e.target)pending=null;
      if(editing===e.target)editing=null;
    });
    panel.addEventListener('click',e=>{
      if(!enabled||bar.contains(e.target))return;
      const button=e.target.closest('button');
      // Validation can reject a save. Keep undo until the actual fields are replaced or reset.
      if(button&&grids().some(g=>g.save===button))schedule();
    },true);
    panel.addEventListener('reset',()=>{if(enabled)reset();});
    bar.addEventListener('click',e=>{
      const btn=e.target.closest('button');if(!btn)return;
      if(btn.dataset.sheetMode)toggle(btn.dataset.sheetMode==='excel');
      else if(btn===undoBtn)undo();
      else if(btn===reviewBtn){diffs.hidden=!diffs.hidden;review();}
      else if(btn===helpBtn){
        const help=q('.dbmt-sheet-keys');help.hidden=!help.hidden;
        helpBtn.setAttribute('aria-expanded',String(!help.hidden));
      }
    });
    mount();
    const observer=new MutationObserver(events=>{
      if(!panel.contains(bar))mount();
      if(enabled&&events.some(item=>!bar.contains(item.target)))schedule();
    });
    observer.observe(panel,{childList:true});
    new MutationObserver(()=>{
      if(enabled&&document.body.classList.contains('erp-auth-locked'))toggle(false);
    }).observe(document.body,{attributes:true,attributeFilter:['class']});
  }
  root.DBMTSheet=Object.freeze({register});
})(window);
