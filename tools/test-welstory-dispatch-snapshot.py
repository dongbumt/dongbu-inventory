"""Run with Python and openpyxl. Uses only a temporary local workbook."""
import datetime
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
    assert [r['itemCodes'] for r in snapshot['summary']] == [['001', '002'], ['3'], []]
    assert snapshot['total'] is None
    print('PASS: dispatch SKU grouping, deduplication, leading zeros, unit separation and missing codes.')
