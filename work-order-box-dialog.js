(function(global){
  'use strict';
  const cents=value=>Math.round(Number(value)*100);
  const kg=value=>(value/100).toFixed(2)+' kg';
  const kinds=[['regular','일반 PDA 박스'],['split','분할·합친 박스'],['raw','원료육 PDA 박스']];
  function element(tag,className,text){
    const node=document.createElement(tag);
    if(className)node.className=className;
    if(text!=null)node.textContent=text;
    return node;
  }
  function button(className,text,primary=false){
    const node=element('button','btn btn-sm '+(primary?'btn-primary ':'btn-secondary ')+className,text);
    node.type='button';
    return node;
  }
  function renderGroup(list,group){
    const section=element('fieldset','wo-box-group');
    const target=cents(group.weight),free=cents(group.free);
    const count=group.boxCount==null?'박스수 미기록':group.boxCount+'박스';
    const summary=element('strong','wo-box-summary');
    const toggle=button('wo-box-toggle','전체 선택');
    const toolbar=element('div','wo-box-toolbar');
    toolbar.append(summary,toggle);
    section.append(element('legend','',[group.product,group.lot&&'LOT '+group.lot,group.note].filter(Boolean).join(' · ')),
      element('p','wo-box-info',`입력 ${count} · ${kg(target)} / 바코드 미연결 재고 ${kg(Math.max(0,free))}`),toolbar);
    const selected=new Set((group.selected||[]).map(pack=>pack.barcode));
    const full=!selected.size && target>0 && target===cents(group.stock)
      && group.packages.reduce((sum,pack)=>sum+cents(pack.weight),0)===target
      && (group.boxCount==null||Number(group.boxCount)===group.packages.length);
    const boxes=[];
    for(const [kind,title] of kinds){
      const packs=group.packages.filter(pack=>pack.kind===kind);
      if(!packs.length)continue;
      const block=element('div','wo-box-kind');
      block.dataset.kind=kind;
      block.append(element('h4','',`${title} · ${packs.length}박스 · ${kg(packs.reduce((sum,p)=>sum+cents(p.weight),0))}`));
      for(const pack of packs){
        const label=element('label','wo-box-option');
        const input=element('input');
        input.type='checkbox';
        input.checked=full||selected.has(pack.barcode);
        label.append(input,element('span','wo-box-barcode',pack.barcode),element('span','wo-box-weight',kg(cents(pack.weight))));
        block.append(label);
        boxes.push({input,pack});
      }
      section.append(block);
    }
    list.append(section);
    return {group,boxes,toggle,summary,target,free};
  }
  async function choose(groups){
    if(!groups.length)return [];
    const direct=groups.length===1&&groups[0].direct;
    const dialog=element('dialog','edit-modal wo-box-dialog');
    const title=element('h3','','작업지시 투입 박스 선택');
    title.id='wo-box-title';
    dialog.setAttribute('aria-labelledby',title.id);
    const guide=element('p','wo-box-guide',(direct?
      '선택한 박스수와 중량을 원료육 행에 적용합니다. ':
      '입력량과 맞는 박스를 선택하세요. 입력량을 바꾸려면 취소 후 원료육 행에서 박스를 선택하세요. ')+
      '저장하면 박스가 예약됩니다. 이후 투입 내역을 변경하려면 PDA 투입 관리에서 예약을 취소하세요.');
    const list=element('div','wo-box-list');
    const reviews=groups.map(group=>renderGroup(list,group));
    const status=element('p','wo-box-status');
    status.setAttribute('role','status');
    const actions=element('div','em-btns');
    const cancel=button('wo-box-cancel','취소');
    const submit=button('wo-box-submit',direct?'선택 적용':'작업지시 저장',true);
    actions.append(cancel);
    if(direct&&groups[0].selected?.length){
      const clear=button('wo-box-clear','선택 해제');
      clear.onclick=()=>finish([[]]);
      actions.append(clear);
    }
    actions.append(submit);
    dialog.append(title,guide,list,status,actions);
    function check(){
      const used=new Map(),selections=[];
      let issue='',count=0;
      for(const review of reviews){
        const {group,boxes,summary,target,free}=review;
        const chosen=boxes.filter(box=>box.input.checked).map(box=>box.pack);
        const total=chosen.reduce((sum,p)=>sum+cents(p.weight),0);
        const auto=!direct&&!group.requireBoxes&&!chosen.length&&boxes.length>0&&boxes.every(box=>box.pack.kind==='raw');
        summary.textContent=`선택 ${chosen.length}박스 · ${kg(total)}`+(auto?' · 미선택 시 기존 방식으로 자동 배분':'');
        for(const pack of chosen){
          if(used.has(pack.barcode))issue||='같은 바코드를 중복 선택했습니다. 한 번만 선택해주세요.';
          used.set(pack.barcode,review);
        }
        if(!chosen.length){
          if(direct||group.requireBoxes||(!auto&&!(target>0&&free>=target)))issue||=group.product+'의 투입 박스를 선택해주세요.';
        }else if(!direct&&total!==target){
          issue||=`${group.product}의 선택 중량이 입력량보다 ${kg(Math.abs(total-target))} ${total>target?'많습니다.':'부족합니다.'}`;
        }else if(!direct&&group.boxCount!=null&&chosen.length!==Number(group.boxCount)){
          issue||=`${group.product}의 입력 박스수(${group.boxCount}박스)와 선택한 박스수가 다릅니다.`;
        }
        selections.push(chosen);
        count+=chosen.length;
      }
      for(const review of reviews){
        const {boxes,toggle}=review;
        for(const {input,pack} of boxes){
          input.disabled=!input.checked&&used.has(pack.barcode)&&used.get(pack.barcode)!==review;
        }
        toggle.disabled=boxes.every(box=>box.input.disabled);
        toggle.textContent=toggle.disabled||boxes.some(box=>!box.input.disabled&&!box.input.checked)?'전체 선택':'전체 해제';
      }
      if(count>200)issue='작업지시 한 건에 PDA 박스는 최대 200개까지 선택할 수 있습니다.';
      status.textContent=issue;
      submit.disabled=!!issue;
      return issue?null:selections;
    }
    let finish;
    return new Promise((resolve,reject)=>{
      finish=result=>{
        dialog.onclose=null;
        if(dialog.open)dialog.close();
        dialog.remove();
        resolve(result);
      };
      for(const {toggle,boxes} of reviews)toggle.onclick=()=>{
        const select=boxes.some(box=>!box.input.disabled&&!box.input.checked);
        for(const {input} of boxes)if(!input.disabled)input.checked=select;
        check();
      };
      list.onchange=check;
      cancel.onclick=()=>finish(null);
      dialog.oncancel=event=>{event.preventDefault();finish(null);};
      dialog.onclose=()=>finish(null);
      submit.onclick=()=>{
        const result=check();
        if(result)finish(result);
      };
      check();
      document.body.append(dialog);
      try{dialog.showModal();}catch(error){dialog.remove();reject(error);}
    });
  }
  global.DBMTWorkBoxDialog={choose};
})(window);
