(function(root){
  'use strict';

  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[char]);
  const format = new Intl.NumberFormat('ko-KR', {maximumFractionDigits:6});
  const numberWithUnit = (value, unit) => value == null ? '—' : format.format(value) + unit;

  function cell(main, detail='', numeric=false){
    return '<td' + (numeric ? ' class="number"' : '') + '>' + escape(main || '—') +
      (detail ? '<small>' + escape(detail) + '</small>' : '') + '</td>';
  }

  function renderRow({spec, usage, stock, stockRows, wholeItemStock, sharedStock}, productNames){
    const names = spec.sales_products.map(item => productNames.get(item.id) || item.name || '—');
    const prices = [];
    if(spec.price_kg != null) prices.push(numberWithUnit(spec.price_kg, '원/kg'));
    if(spec.price_box != null) prices.push(numberWithUnit(spec.price_box, '원/BOX'));
    const monthly = usage.monthly == null ? '—' : numberWithUnit(usage.monthly / 100, ' kg/월');
    const reserve = stockRows.length || spec.sales_product_id ? numberWithUnit(stock / 100, ' kg') : '—';
    return '<tr>' +
      cell(spec.trader) +
      cell(spec.material, [spec.brand, spec.origin].filter(Boolean).join(' · ')) +
      cell(names.join('\n')) +
      cell(spec.cutting_spec, [spec.inner_packaging_spec, spec.outer_packaging_spec].filter(Boolean).join(' / ')) +
      cell(prices.join('\n'), '', true) +
      cell(numberWithUnit(spec.monthly_usage, ' kg'), '', true) +
      cell(monthly, usage.mode === 'projected' ? '30일 환산' : '', true) +
      cell(reserve, [spec.sales_products?.length>1 ? spec.sales_products.length+'개 품목 합계' : wholeItemStock ? '품목 전체 재고' : '',
        sharedStock ? '공유 재고 포함' : ''].filter(Boolean).join('\n'), true) + '</tr>';
  }

  function printDocument(rows, {asOf, period, products = []}){
    const productNames = new Map(products.map(p => [String(p.id), p.name]));
    const columns = [
      ['거래처',12], ['원재료',13], ['제품명',13], ['세절·포장 스펙',20], ['단가',11],
      ['예상월사용량',10], ['평균 월사용량',11], ['현재 비축재고',10]
    ];
    return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>삼성웰스토리 납품현황 - 동부엠티 ERP</title>
      <style>
        @page{size:A4 landscape;margin:10mm}
        *{box-sizing:border-box}
        body{margin:0;font:9pt/1.45 "Malgun Gothic","맑은 고딕",sans-serif;color:#222;background:white}
        header{margin-bottom:3mm;break-inside:avoid;break-after:avoid}
        h1{margin:0 0 1.5mm;font-size:16pt}
        .company{float:right;margin-top:2mm;font-size:9pt;color:#555}
        p{margin:0}
        table{width:100%;border-collapse:collapse;table-layout:fixed}
        thead{display:table-header-group}
        tr{break-inside:avoid;page-break-inside:avoid}
        th,td{border:0.2mm solid #aaa;padding:1.5mm;text-align:left;vertical-align:top;overflow-wrap:anywhere}
        th{background:#eee}
        td{white-space:pre-line}
        .number,th:nth-child(n+5){text-align:right;font-variant-numeric:tabular-nums}
        small{display:block;color:#444;font-size:8pt}
        @media screen{body{max-width:277mm;margin:10mm auto;padding:0 2mm}}
      </style></head><body>
      <header><span class="company">동부엠티 ERP</span><h1>삼성웰스토리 납품현황</h1>
      <p>${escape([asOf && '기준일 ' + asOf, period, format.format(rows.length) + '개 스펙'].filter(Boolean).join(' · '))}</p></header>
      <table><colgroup>${columns.map(([,width]) => '<col style="width:' + width + '%">').join('')}</colgroup>
      <thead><tr>${columns.map(([label]) => '<th scope="col">' + label + '</th>').join('')}</tr></thead>
      <tbody>${rows.map(row => renderRow(row, productNames)).join('')}</tbody></table></body></html>`;
  }

  async function print(rows, options={}){
    if(!rows.length) throw new Error('인쇄할 납품현황이 없습니다.');
    const html = printDocument(rows, options);
    const popup = root.open('', '_blank');
    if(!popup) throw new Error('인쇄 창을 열 수 없습니다. 브라우저에서 팝업을 허용해주세요.');
    try{
      popup.opener = null;
      const doc = popup.document;
      doc.open();
      doc.write(html);
      doc.close();
      await doc.fonts?.ready;
      if(popup.closed) return false;
      popup.addEventListener('afterprint', () => popup.close(), {once:true});
      doc.documentElement.dataset.printReady = 'true';
      popup.focus();
      popup.print();
      return true;
    }catch(error){
      popup.close();
      throw error;
    }
  }
  root.DBMTWelstoryPrint = Object.freeze({print});
})(window);
