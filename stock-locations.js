/* The original warehouse code also identifies historical stock and PDA boxes. */
(function(root){
  'use strict';
  const factory = '가공장';
  const koreaFood = '물류창고';
  const koreaFoodLabel = '물류창고(한국푸드)';
  const dongbu = '물류창고(동부축산)';

  function key(value){
    const name = String(value ?? '').trim();
    return name === koreaFoodLabel ? koreaFood : name;
  }
  function label(value){
    const code = key(value);
    return code === koreaFood ? koreaFoodLabel : code;
  }
  function isWarehouse(value){
    const code = key(value).replace(/\s+/g,'');
    return code === koreaFood || code === koreaFoodLabel || code === dongbu;
  }
  function transactionLabel(row){
    const site = row.stockLocation || row.location || factory;
    if(row.type === '재고이동') return label(row.fromLocation || site) + ' → ' + label(row.toLocation || factory);
    return label(site);
  }
  root.DBMTStockLocations = Object.freeze({all:Object.freeze([factory,koreaFood,dongbu]),key,label,isWarehouse,transactionLabel});
})(globalThis);
