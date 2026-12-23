"""Run with Python and openpyxl. Uses only a temporary local workbook."""
import datetime
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import openpyxl


with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    source, report, result = (folder / f for f in ('orders.xlsx', 'report.json', 'snapshot.json'))
    wb = openpyxl.Workbook()
    sheet = wb.active
    sheet.append(['header'])
    sheet.append(['header'])
    raw = []
    for i, (sku, unit) in enumerate([('002', 'BOX'), ('001 ', 'BOX'), ('002', 'BOX'), (3, 'KG'), (None, 'PAC')]):
        row = [None] * 33
        row[3], row[4], row[7], row[8] = 'E100', '용인물류센터', sku, '가상 품목'
        row[10], row[14], row[15], row[16] = datetime.date(2026, 12, 23), '1차주문', 'S1', '지점'
        row[20], row[21], row[24], row[27], row[31], row[32] = '1', '센터', 1, unit, 'order', i + 1
        sheet.append(row)
        raw.append(['용인 1', '지점', '품목', 1, unit, 5 if unit == 'BOX' else None, '2026-12-23'])
    wb.save(source)
    out = [['품목', '', '', 3, 'BOX', 5, 15], ['품목', '', '', 1, 'KG', None, 1],
           ['품목', '', '', 1, 'PAC', None, None]]
    report.write_text(json.dumps(dict(raw=raw, out=out)), encoding='utf8')
    subprocess.run([sys.executable, Path(__file__).with_name('build-welstory-dispatch-snapshot.py'),
                    '--ship', '2026-12-22', '--observed', '2026-12-21T20:00:00+09:00',
                    '--report', report, '--output', result, '--source', f'2026-12-23,1,5,{source}',
                    '--source', '2026-12-23,2,0,', '--source', '2026-12-24,1,0,',
                    '--source', '2026-12-24,2,0,'], check=True)
    snapshot = json.loads(result.read_text(encoding='utf8'))
    assert [(r['itemCode'], r['qty']) for r in snapshot['rows']] == [('002', 2), ('001', 1), ('3', 1), ('', 1)]
    assert all((r['centerCode'], r['siteCode'], r['due']) == ('E100', 'S1', '2026-12-23') for r in snapshot['rows'])
    old_key = hashlib.sha256('["E100","1","S1","002","가상 품목","BOX"]'.encode()).hexdigest()
    assert snapshot['rows'][0]['key'] == old_key
    assert [r['itemCodes'] for r in snapshot['summary']] == [['001', '002'], ['3'], []]
    assert all(not ({'centerCode', 'siteCode', 'due'} & r.keys()) for r in snapshot['summary'])
    assert snapshot['total'] is None
    print('PASS: dispatch SKU grouping, deduplication, leading zeros, unit separation and missing codes.')

    # Friday shipments arrive Saturday at ordinary centers and Monday at Gimhae.
    # Verify that two order rounds combine without collapsing same-name outlets.
    raw = []
    args = []
    for date, round_no, rows in [
        ('2026-12-26', 1, [('E100', '용인', '0007', 2, '센터'), ('E100', '용인', '0008', 1, '센터'),
                           ('E300', '김해', '0007', 11, '센터'), ('E100', '용인', '0007', 12, '직송')]),
        ('2026-12-26', 2, [('E100', '용인', '0007', 3, '센터')]),
        ('2026-12-28', 1, [('E300', '김해', '0007', 4, '센터'), ('E100', '용인', '0007', 13, '센터')]),
        ('2026-12-28', 2, [])]:
        path = folder / f'{date}-{round_no}.xlsx'
        if rows:
            wb = openpyxl.Workbook()
            sheet = wb.active
            sheet.append(['header'])
            sheet.append(['header'])
            for number, (code, center, site, qty, delivery) in enumerate(rows, 1):
                row = [None] * 33
                row[3], row[4], row[7], row[8] = code, center + '물류센터', '00031', '품목'
                row[10], row[14], row[15], row[16] = datetime.date.fromisoformat(date), f'{round_no}차주문', site, '동명지점'
                row[20], row[21], row[24], row[27] = '2', delivery, qty, 'BOX'
                row[31], row[32] = f'private-order-{date}-{round_no}', number
                sheet.append(row)
                if qty < 10:
                    raw.append([center + ' 2', '동명지점', '품목', '00031', qty, 'BOX', 5, date, '', ''])
            wb.save(path)
        args.extend(['--source', f'{date},{round_no},{len(rows)},{path if rows else ""}'])
    out = [['품목', '', '5K', 10, 'BOX', 5, 50]]
    report.write_text(json.dumps(dict(raw=raw, out=out)), encoding='utf8')
    subprocess.run([sys.executable, Path(__file__).with_name('build-welstory-dispatch-snapshot.py'),
                    '--ship', '2026-12-25', '--observed', '2026-12-24T20:00:00+09:00',
                    '--report', report, '--output', result, *args], check=True)
    snapshot = json.loads(result.read_text(encoding='utf8'))
    assert [(r['centerCode'], r['siteCode'], r['due'], r['qty']) for r in snapshot['rows']] == [
        ('E100', '0007', '2026-12-26', 5), ('E100', '0008', '2026-12-26', 1), ('E300', '0007', '2026-12-28', 4)]
    assert all((r['store'], r['itemCode'], r['unit'], r['boxKg']) == ('동명지점', '00031', 'BOX', 5)
               for r in snapshot['rows'])
    assert snapshot['total'] == 50 and snapshot['summary'][0]['qty'] == 10
    assert 'private-order-' not in result.read_text(encoding='utf8')
    print('PASS: private center/site/date, duplicate outlet names, Friday arrival, both rounds and direct exclusion.')
