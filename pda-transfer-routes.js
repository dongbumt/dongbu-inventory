(function(){
  'use strict';
  const {all, key, label} = DBMTStockLocations;
  const format = (from, to) => `${label(from)} → ${label(to)}`;

  function createPicker(select){
    for(const from of all){
      for(const to of all){
        if(from === to) continue;
        const option = new Option(format(from, to), from + '|' + to);
        option.dataset.from = from;
        option.dataset.to = to;
        select.add(option);
      }
    }
    return {
      get from(){ return select.selectedOptions[0].dataset.from; },
      get to(){ return select.selectedOptions[0].dataset.to; },
      get label(){ return select.selectedOptions[0].text; },
      select(from, to){
        select.value = from + '|' + to;
        if(select.selectedIndex < 0){
          select.selectedIndex = 0;
          throw Error('이동 방향을 확인해주세요.');
        }
      }
    };
  }

  function showLocations(select, names){
    const locations = [...new Set(names.map(key).filter(Boolean))];
    select.replaceChildren(...locations.map(name => new Option(label(name), name)));
  }

  window.DBMTPdaTransferRoutes = {createPicker, format, showLocations};
})();
