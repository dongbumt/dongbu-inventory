/* Samsung's customer delivery date is a reporting date on the original shipment. */
(function(root){
  'use strict';
  const centerNames = Object.freeze(['광주센터','김해센터','오산센터','왜관센터','용인센터','평택센터']);
  const gimhaeFridayLeadDays = 3;
  const collator = new Intl.Collator('ko', {numeric:true});

  function centerName(trader){
    const name = String(trader || '').normalize('NFKC').replace(/\s+/gu,'');
    const named = /^(?:삼성웰스토리|삼성)\(([^()]+센터)\)$/u.exec(name);
    if(named) return named[1];
    return centerNames.find(center => name === '삼성'+center || name === '삼성웰스토리'+center) || '';
  }

  function addDays(day, count){
    const date = new Date(day+'T00:00:00Z');
    date.setUTCDate(date.getUTCDate()+count);
    return date.toISOString().slice(0,10);
  }

  function customerDeliveryDate(shipDate, center){
    const weekday = new Date(shipDate+'T00:00:00Z').getUTCDay();
    if(weekday === 6) return ''; // A Saturday shipment has no scheduled center intake.
    if(center === '김해센터') return addDays(shipDate, weekday === 5 ? gimhaeFridayLeadDays : 2);
    return addDays(shipDate,1);
  }

  function prepare(transactions){
    const rows = [];
    for(const t of transactions){
      if(!t || t.type !== '출고' || t.deleted_at || t.deletedAt || t._deletedAt ||
         t._isProdUse || t._isProdOut || t._prodId || t._pdaProvisional) continue;
      const center = centerName(t.trader);
      const shipDate = root.DBMTLedgerModel.date(t.date);
      if(!center || !shipDate) continue;
      rows.push({
        id:t.id, shipDate, deliveryDate:customerDeliveryDate(shipDate,center), center,
        product:t.product || '', lot:t.lot || '', boxCount:root.DBMTLedgerModel.boxes(t.boxCount),
        weight:Number(t.weight) || 0, amount:t.amount == null || t.amount === '' ? null : Number(t.amount)
      });
    }
    return rows;
  }

  async function load({token,from,to,basis}){
    if(!from || !to || root.DBMTLedgerModel.date(from) !== from || root.DBMTLedgerModel.date(to) !== to || from > to){
      throw new Error('조회 기간을 확인해주세요.');
    }
    // A Monday delivery can come from the preceding Friday, even across a month boundary.
    const earliest = basis === 'delivery' ? addDays(from,-gimhaeFridayLeadDays) : from;
    const result = await root.sbRpc('dbmt_erp_get_welstory_deliveries',{p_token:token,p_from:earliest,p_to:to});
    if(result?.ok !== true || !Array.isArray(result.transactions)){
      throw new Error(result?.message || '삼성 납품내역을 불러오지 못했습니다.');
    }
    return prepare(result.transactions);
  }

  function report(prepared,{from,to,basis,center}){
    const dateField = basis === 'ship' ? 'shipDate' : 'deliveryDate';
    const rows = prepared.filter(row => row[dateField] >= from && row[dateField] <= to && (!center || row.center === center));
    rows.sort((a,b) => b[dateField].localeCompare(a[dateField]) || collator.compare(a.center,b.center) ||
      collator.compare(a.product,b.product) || collator.compare(a.id,b.id));
    let hundredths = 0, boxes = 0, unknownBoxes = 0, amount = 0;
    for(const row of rows){
      hundredths += Math.round(row.weight*100);
      if(row.boxCount == null) unknownBoxes++;
      else boxes += row.boxCount;
      if(row.amount == null) amount = null;
      else if(amount != null) amount += row.amount;
    }
    return {rows,weight:hundredths/100,boxes,unknownBoxes,amount};
  }

  root.DBMTWelstoryDeliveryModel = Object.freeze({centerNames,prepare,load,report});
})(globalThis);
