// Render the actual print iframe with fictional orders. No ERP session or data needed.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
const {PDFDocument}=require('pdf-lib');

(async()=>{
  const {getDocument}=await import(pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href);
  const out=fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-print-'));
  console.log(out);
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage();
    const print=await browser.newPage();
    await page.setContent('<!doctype html><main id="p-welstory-dispatch" class="active"></main>');
    await page.addStyleTag({path:path.resolve(__dirname,'../styles/welstory-dispatch.css')});
    for(const name of ['ledger-model','stock-ledger','welstory-model','welstory-catalog-model','welstory-dispatch-stock','welstory-dispatch']){
      await page.addScriptTag({path:path.resolve(__dirname,'..',name+'.js')});
    }
    await page.evaluate(()=>{
      window.DBMTAuth={getSessionToken:()=>'mock',isPersonal:()=>true,can:()=>true};
      window.sbRpc=async name=>name==='dbmt_erp_get_welstory_catalog'
        ?{ok:true,products:[{id:'a',name:'테스트품목'}],items:[{code:'01',links:[{product_id:'a'}]}],ledger:[]}
        :{ok:true,snapshot:{summary:window.orders,checkedAt:Date.now(),totalKg:10*window.orders.length}};
      const append=document.body.append.bind(document.body);
      document.body.append=frame=>{
        append(frame);
        const win=frame.contentWindow;
        win.print=()=>{
          win.dispatchEvent(new win.Event('beforeprint'));
          window.preview='<!doctype html>'+win.document.documentElement.outerHTML;
          win.dispatchEvent(new win.Event('afterprint'));
        };
      };
    });
    const fonts={},padding={};
    for(const [count,long] of [[1],[15],[30],[30,true],[60],[100]]){
      const label=count+(long?'-long':'');
      const rows=Array.from({length:count},(_,i)=>({
        name:'SKU'+String(i+1).padStart(4,'0')+' 국내산 냉장 우살치살 포션'+(long?' 가공품 120g 소포장 진공포장 슬라이스 납품용'.repeat(2):''),
        allocations:long?'용인 1 4 KG / 평택 4 3 KG / 광주 3 KG':'용인 1 4 KG / 평택 4 6 KG',
        pack:'4K × 1 + 6K × 1',unit:'KG',qty:10,kg:10,itemCodes:['01']
      }));
      await page.evaluate(async rows=>{
        window.orders=rows;
        window.preview=null;
        await DBMTWelstoryDispatch.open('menu');
      },rows);
      await page.locator('[data-wsr=print]').click();
      await page.waitForFunction(()=>window.preview);
      await print.setContent(await page.evaluate(()=>window.preview));
      assert.equal(await print.locator('th:last-child').innerText(),'현재고');
      assert.equal(await print.locator('td.wsr-short').count(),count);
      assert.equal(await print.locator('td.wsr-short').first().innerText(),'0 kg');
      const layout=await print.evaluate(()=>{
        const table=document.querySelector('table'),sheet=document.body.getBoundingClientRect();
        const cell=getComputedStyle(table.querySelector('td'));
        return {font:parseFloat(cell.fontSize),gap:parseFloat(cell.paddingTop),
          remaining:sheet.bottom-table.getBoundingClientRect().bottom,overflow:table.scrollWidth-sheet.width};
      });
      console.log(label,layout);
      fonts[label]=layout.font;
      padding[label]=layout.gap;
      assert.ok(layout.remaining>=0 && layout.overflow<1,label+' exceeds printable area');
      const pdf=await print.pdf({path:path.join(out,label+'.pdf'),preferCSSPageSize:true,printBackground:true});
      const doc=await PDFDocument.load(pdf);
      assert.equal(doc.getPageCount(),1,label+' page count');
      const {width,height}=doc.getPage(0).getSize();
      assert.ok(Math.abs(width-842)<2 && Math.abs(height-595)<2,'A4 landscape');
      const reader=await getDocument({data:new Uint8Array(pdf),useSystemFonts:true}).promise;
      const content=await (await reader.getPage(1)).getTextContent();
      const text=content.items.map(t=>t.str).join('').replace(/\s/g,'');
      assert.ok(text.includes('삼성웰스토리출고요청서') && text.includes('총중량'));
      assert.ok(text.includes('용인1번(4KG)') && text.includes('(4K×1)+(6K×1)'));
      for(const row of rows)assert.ok(text.includes(row.name.split(' ')[0]),'Missing '+row.name);
      await reader.destroy();
    }
    assert.ok(fonts[15]>fonts[30] && fonts[30]>fonts[60] && fonts[30]>fonts['30-long']);
    assert.ok(padding[15]>padding[30] && padding[30]>padding[60]);
    console.log('PASS: scaled A4 landscape sheets, all rows and combined packs retained');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
