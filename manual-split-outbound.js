(function(global){
  'use strict';
  const locationOf = value => String(value || '').trim() || '가공장';
  const keyOf = (stockRowId, location) => JSON.stringify([stockRowId, locationOf(location)]);
  const cents = value => Math.round(Number(value) * 100);
  const kg = value => (value / 100).toFixed(2) + 'kg';
  const manualCapacity = source => cents(source.quantity) - cents(source.heldWeight);
  let reviewing = false;

  function renderReview(review){
    const {source,row} = review;
    const section = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = `${row.product} · ${row.lot || '-'} · ${DBMTStockLocations.label(source.location)}`;
    const info = document.createElement('p');
    const requested = row.boxCount == null ? '' : row.boxCount+'박스 · ';
    info.textContent = `${row.trader ? row.trader + ' · ' : ''}출고 ${requested}${kg(cents(row.weight))} · 바코드 미연결 재고 ${kg(Math.max(0,manualCapacity(source)))}`;
    const toolbar = document.createElement('div');
    toolbar.className = 'outbound-box-toolbar';
    const summary = document.createElement('strong');
    summary.dataset.splitOutboundSummary = '';
    summary.setAttribute('aria-live','polite');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'btn btn-secondary btn-sm';
    toggle.dataset.splitOutboundToggle = '';
    toolbar.append(summary,toggle);
    section.append(legend,info,toolbar);
    review.summary = summary;
    review.toggle = toggle;
    review.boxes = [];
    // Older stock responses contain only split boxes and have no kind field.
    for(const [kind,title] of [['regular','일반 PDA 박스'],['split','분할 박스 (중량합치기 포함)']]){
      const packages = source.packages.filter(pack=>(pack.kind || 'split')===kind);
      if(!packages.length) continue;
      const group = document.createElement('div');
      group.dataset.packageKind = kind;
      const heading = document.createElement('h4');
      heading.textContent = `${title} · ${packages.length}개 · ${kg(packages.reduce((sum,p)=>sum+cents(p.weight),0))}`;
      group.append(heading);
      for(const pack of packages){
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        const barcode = document.createElement('span');
        barcode.textContent = pack.barcode;
        const weight = document.createElement('span');
        weight.textContent = kg(cents(pack.weight));
        label.append(input,barcode,weight);
        group.append(label);
        review.boxes.push({input,pack});
      }
      section.append(group);
    }
    return section;
  }

  function makeSelection(dialog, reviews){
    const list = dialog.querySelector('[data-split-outbound-list]');
    const status = dialog.querySelector('[data-split-outbound-status]');
    const submit = dialog.querySelector('[data-split-outbound-submit]');
    list.replaceChildren();
    const selectedBySource = new Map();
    for(const review of reviews){
      if(!selectedBySource.has(review.key)) selectedBySource.set(review.key, []);
      selectedBySource.get(review.key).push(review);
      list.append(renderReview(review));
    }

    // Only preselect a complete stock withdrawal with one unambiguous destination.
    for(const group of selectedBySource.values()){
      if(group.length !== 1) continue;
      const [review] = group;
      const registered = review.boxes.reduce((sum, box) => sum + cents(box.pack.weight), 0);
      const requested = cents(review.row.weight);
      const validCount = review.row.boxCount == null || (registered === requested
        ? Number(review.row.boxCount) === review.boxes.length
        : Number(review.row.boxCount) >= review.boxes.length);
      if(requested === cents(review.source.quantity) && registered === cents(review.source.heldWeight)
        && registered <= requested && validCount){
        for(const box of review.boxes) box.input.checked = true;
      }
    }

    function check(){
      let issue = '';
      let warning = '';
      const selections = [];
      for(const group of selectedBySource.values()){
        const usedBarcodes = new Set();
        let manualWeight = 0, selectedWeight = 0;
        for(const review of group){
          const chosen = review.boxes.filter(box => box.input.checked).map(box => box.pack);
          const selected = chosen.reduce((sum, pack) => sum + cents(pack.weight), 0);
          const rest = cents(review.row.weight) - selected;
          review.summary.textContent = `선택 ${chosen.length}박스 · ${kg(selected)} · ${rest<0?'초과':'미연결 출고'} ${kg(Math.abs(rest))}`;
          if(rest < 0) issue ||= `${review.row.product}의 선택 박스 중량이 출고중량을 넘습니다.`;
          if(review.row.boxCount != null){
            const boxes = Number(review.row.boxCount);
            if(chosen.length > boxes || (chosen.length && rest === 0 && boxes !== chosen.length)){
              issue ||= `${review.row.product}의 입력 박스수와 선택한 박스수를 확인해주세요.`;
            }
          }
          for(const pack of chosen){
            if(usedBarcodes.has(pack.barcode)) issue ||= '같은 바코드는 한 출고 행에서만 선택할 수 있습니다.';
            usedBarcodes.add(pack.barcode);
          }
          manualWeight += rest;
          selectedWeight += selected;
          if(chosen.length) selections.push({row:review.row, labels:chosen.map(({barcode,revision}) => ({barcode,revision}))});
        }
        for(const review of group){
          for(const box of review.boxes) box.input.disabled = !box.input.checked && usedBarcodes.has(box.pack.barcode);
          review.toggle.disabled = review.boxes.every(box=>box.input.disabled);
          review.toggle.textContent = review.toggle.disabled || review.boxes.some(box=>!box.input.disabled && !box.input.checked)
            ? '전체 선택' : '전체 해제';
        }
        const {source,row} = group[0];
        const available = manualCapacity(source);
        if(manualWeight > available){
          const unselected = cents(source.heldWeight) - selectedWeight;
          if(unselected > 0){
            const shortfall = Math.min(manualWeight - available,unselected);
            issue ||= `${row.product}의 바코드 미연결 재고는 ${kg(Math.max(0,available))}입니다. 출고할 박스를 ${kg(shortfall)} 이상 더 선택하세요.`;
          }else{
            warning ||= `${row.product}의 출고 후 재고가 -${kg(manualWeight-available)}이 됩니다. 출고중량을 확인하세요.`;
          }
        }
      }
      status.textContent = issue || warning;
      submit.disabled = Boolean(issue);
      return issue ? null : selections;
    }

    return new Promise((resolve,reject) => {
      const finish = selections => {
        dialog.removeEventListener('cancel', cancel);
        dialog.removeEventListener('close', closed);
        dialog.removeEventListener('click', click);
        list.removeEventListener('change', check);
        if(dialog.open) dialog.close();
        list.replaceChildren();
        resolve(selections);
      };
      const cancel = event => { event.preventDefault(); finish(null); };
      const closed = () => { if(!dialog.open) finish(null); };
      const click = event => {
        const toggle = event.target.closest('[data-split-outbound-toggle]');
        if(toggle){
          const {boxes} = reviews.find(review=>review.toggle===toggle);
          const select = boxes.some(box=>!box.input.disabled && !box.input.checked);
          for(const box of boxes) if(!box.input.disabled) box.input.checked = select;
          check();
          return;
        }
        if(event.target.closest('[data-split-outbound-cancel]')) finish(null);
        if(event.target.closest('[data-split-outbound-submit]')){
          const selections = check();
          if(selections) finish(selections);
        }
      };
      try{ dialog.showModal(); }catch(error){ reject(error); return; }
      dialog.addEventListener('cancel',cancel);
      dialog.addEventListener('close',closed);
      dialog.addEventListener('click',click);
      list.addEventListener('change',check);
      check();
    });
  }

  async function prepare(rows, fetchStock){
    const outbound = rows.filter(row => row.type === '출고' && String(row.stockRowId || '').trim());
    if(!outbound.length) return true;
    if(reviewing) throw new Error('출고할 PDA 박스를 확인 중입니다.');
    const sources = new Map(outbound.map(row => {
      const stockRowId = String(row.stockRowId).trim(), location = locationOf(row.stockLocation);
      return [keyOf(stockRowId,location), {stockRowId,location}];
    }));
    reviewing = true;
    try{
      const stock = await fetchStock([...sources.values()]);
      const bySource = new Map(stock.filter(source => source.packages?.length).map(source => [keyOf(source.stockRowId,source.location),source]));
      const reviews = outbound.flatMap(row => {
        const key = keyOf(String(row.stockRowId).trim(),row.stockLocation);
        const source = bySource.get(key);
        return source ? [{row,key,source}] : [];
      });
      if(!reviews.length) return true;
      const selections = await makeSelection(document.getElementById('manual-split-outbound-dialog'),reviews);
      if(!selections) return false;
      for(const {row,labels} of selections) row._manualSplitLabels = labels;
      return true;
    }finally{ reviewing = false; }
  }

  function applySavedRows(current, shipments, corrections){
    const replacements = new Map(shipments.map(({sourceId,rows}) => [String(sourceId),rows]));
    const componentIds = new Set(shipments.flatMap(({rows}) => rows.map(row => String(row.id))));
    const corrected = new Map(corrections.map(row => [String(row.id),row]));
    const result = current.flatMap(row => {
      const id = String(row.id);
      if(replacements.has(id)){
        const replacement = replacements.get(id);
        replacements.delete(id);
        return replacement;
      }
      return componentIds.has(id) ? [] : [corrected.get(id) || row];
    });
    return result.concat([...replacements.values()].flat());
  }

  global.DBMTManualSplitOutbound = {prepare,applySavedRows};
})(window);
