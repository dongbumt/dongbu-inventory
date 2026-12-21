// Exercise the optional keyboard layer without an ERP session, clipboard access or network.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const repo=path.resolve(__dirname,'..');
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  try{
    const page=await browser.newPage();
    page.setDefaultTimeout(3500);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',r=>r.abort());
    await page.setContent('<!doctype html><main id="test"><table><tbody></tbody></table><button id="save">저장</button></main>');
    await page.addStyleTag({path:path.join(repo,'styles/sheet-entry.css')});
    await page.addScriptTag({path:path.join(repo,'sheet-entry.js')});
    await page.evaluate(()=>{
      window.addRow=()=>{
        const r=document.querySelector('tbody').insertRow();
        r.dataset.stock='sku-'+r.rowIndex;
        r.innerHTML='<td><input aria-label="박스" type="number" step="1"></td><td><input aria-label="중량" type="number" step="0.01"></td>'+
          '<td><input aria-label="메모"></td><td><input value="원본" readonly></td><td><input type="hidden" value="key"></td>';
      };
      addRow();addRow();
      window.saves=0;
      document.getElementById('save').onclick=()=>{window.saves++};
      DBMTSheet.register({panel:'#test',grids:p=>[{
        save:p.querySelector('#save'),canFill:()=>true,identity:el=>el.closest('tr').dataset.stock,
        rows:Array.from(p.querySelectorAll('tr'),tr=>Array.from(tr.cells,td=>td.querySelector('input:not([type=hidden])')))
      }]});
    });
    const q=s=>page.locator(s),cell=(i,j)=>q('tbody tr').nth(i).locator('input').nth(j);
    const paste=(el,tsv)=>el.evaluate((el,tsv)=>{
      el.focus();
      const d=new DataTransfer();d.setData('text/plain',tsv);
      return !el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:d}));
    },tsv);
    const focus=el=>el.evaluate(e=>e===document.activeElement);
    const toggle=mode=>q('[data-sheet-mode="'+mode+'"]').click();
    const v=()=>page.evaluate(()=>Array.from(document.querySelectorAll('tbody input'),e=>e.value));
    const first=cell(0,0);
    assert.equal(await paste(first,'1\t2\n3\t4'),false,'initial mode leaves native paste alone');
    await first.fill('6');
    await toggle('excel');
    assert.equal(await first.inputValue(),'6');
    await page.evaluate(()=>addRow());
    await q('tr:last-child .dbmt-sheet-cell').first().waitFor();
    const old=await v();
    for(const text of ['1\t1.23\n1.2\t4','1\t3\n2\t0.0001','1\t2\n1','1\t2\t3\t4','1\n2\n3\n4','1,2\t3']){
      assert(await paste(first,text));assert.deepEqual(await v(),old,'invalid rectangle must not partly apply');
    }
    await paste(first,'1\t1,200.25\t"첫 ""메모"""\r\n0\t2\t두번째\r\n');
    assert.equal(await cell(0,2).inputValue(),'첫 "메모"');
    assert.equal(await cell(1,0).inputValue(),'0');
    await first.press('Shift+ArrowRight');await first.press('Shift+ArrowDown');
    assert.equal(await q('.dbmt-sheet-selected').count(),4);
    const copied=await first.evaluate(el=>{
      const d=new DataTransfer();
      el.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:d}));
      return d.getData('text/plain');
    });
    assert.equal(copied,'1\t1200.25\n0\t2');
    await first.press('Control+d');
    assert.equal(await cell(1,1).inputValue(),'1200.25');
    await first.press('Control+z');
    assert.equal(await cell(1,1).inputValue(),'2');
    await first.hover();
    await page.mouse.down();
    await cell(1,1).hover();
    await page.mouse.up();
    assert.equal(await q('.dbmt-sheet-selected').count(),4);
    const drawn=await v();
    await paste(first,'9\t8\t7');
    assert.deepEqual(await v(),drawn,'range paste must not spill outside a selected rectangle');
    await first.press('Escape');
    await first.press('Shift+ArrowDown');await first.press('Delete');
    assert.equal(await cell(1,0).inputValue(),'');
    await first.press('Control+z');
    await q('[data-sheet-review]').click();
    assert.match(await q('.dbmt-sheet-diffs').innerText(),/6 → 1/);
    await q('[data-sheet-undo]').click();
    assert.deepEqual(await v(),old);
    await first.press('ArrowRight');assert(await focus(cell(0,1)));
    await cell(0,1).press('Enter');assert(await focus(cell(1,1)));
    await cell(1,1).press('Shift+Enter');assert(await focus(cell(0,1)));
    await cell(0,1).press('Tab');assert(await focus(cell(0,2)));
    await page.keyboard.press('F2');await page.keyboard.type('draft');
    await page.keyboard.press('ArrowLeft');assert(await focus(cell(0,2)));
    await page.keyboard.press('Escape');await page.keyboard.press('Control+z');
    assert.equal(await cell(0,2).inputValue(),'');
    await paste(first,'2\t9.10');
    await q('#save').evaluate(el=>el.disabled=true);
    await first.press('Control+s');assert.equal(await page.evaluate(()=>saves),0);
    await q('#save').evaluate(el=>el.disabled=false);
    await first.press('Control+s');assert.equal(await page.evaluate(()=>saves),1);
    await first.evaluate(el=>el.closest('tr').dataset.stock='other');
    await first.press('Control+z');
    assert.equal(await first.inputValue(),'2','do not undo against another stock ID');
    await toggle('legacy');
    assert.equal(await q('.dbmt-sheet-cell,.dbmt-sheet-changed').count(),0);
    assert.equal(await first.inputValue(),'2');
    await toggle('excel');
    await paste(first,'8\t2');
    await page.evaluate(()=>document.body.classList.add('erp-auth-locked'));
    assert.equal(await q('[data-sheet-mode="legacy"]').getAttribute('aria-pressed'),'true');
    assert.equal(await q('.dbmt-sheet-diffs').innerText(),'');
    assert.deepEqual(errors,[]);
    console.log('PASS: opt-in, TSV ranges, numeric and protected cells, dynamic rows, changes, keyboard, guarded save/undo, login lock');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
