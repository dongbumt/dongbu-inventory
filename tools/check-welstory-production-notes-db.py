"""Save and clear a selected delivery spec on a real rollback-only PDA product."""
import ast
import copy
import os
import uuid
from pathlib import Path

import psycopg

ROOT = Path(__file__).resolve().parents[1]


def check(conn):
    path = ROOT / 'tools/check-pda-product-transfer-db.py'
    tree = ast.parse(path.read_text(encoding='utf-8'))
    definitions = [node for node in tree.body if isinstance(node, (ast.Import, ast.ImportFrom, ast.Assign, ast.FunctionDef))]
    env = {'__file__': str(path)}
    exec(compile(ast.Module(body=definitions, type_ignores=[]), str(path), 'exec'), env)
    f = env['product_fixture'](conn)
    production = f['complete']()['productionId']
    f['commit']('outbound', [0])
    rpc, token = f['rpc'], f['token']
    spec = str(uuid.uuid4())

    def read_entry():
        return conn.execute('select raw from public.production_entries where id=%s', (production,)).fetchone()[0]

    def save(entry):
        return rpc('dbmt_erp_save_production', token, entry, [], production)

    def check_rows(expected):
        rows = conn.execute("select raw from public.transactions where prod_id=%s and type='생산입고' and deleted_at is null",
                            (production,)).fetchall()
        assert {r[0]['stockRowId']: (r[0].get('welstorySpecId'), r[0]['stockNote']) for r in rows} == expected, rows

    entry = read_entry()
    out = entry['outputs'][0]
    origin = out['stockRowId']
    out.update(welstorySpecId=spec, note='푸드박스(제육)')
    assert save(entry)['ok']
    assert read_entry()['outputs'][0]['welstorySpecId'] == spec
    check_rows({origin: (spec, '푸드박스(제육)')})
    before = rpc('dbmt_erp_get_label_split', token, production, origin)
    split = rpc('dbmt_erp_split_label_stock', token, production, origin, [f['logs'][1]['id']], before['version'], uuid.uuid4())
    assert split['ok']
    target = split['splitStockRowId']
    check_rows({origin: (spec, '푸드박스(제육)'), target: (spec, '푸드박스(제육)')})
    entry = read_entry()
    changed = next(o for o in entry['outputs'] if o['stockRowId'] == target)
    del changed['welstorySpecId']
    changed['note'] = '직접 입력'
    assert save(entry)['ok']
    check_rows({origin: (spec, '푸드박스(제육)'), target: (None, '직접 입력')})
    invalid = copy.deepcopy(read_entry())
    invalid['outputs'][0]['qty'] += 1
    f['reject'](lambda: save(invalid))
    assert f['lookup'](0)['state'] == 'shipped'
    assert f['lookup'](1)['stockRowId'] == target
    print('PASS: production completion, PDA shipment, selected delivery note, split inheritance, free-text edit and carton identity')


if __name__ == '__main__':
    with psycopg.connect('', sslmode='require', connect_timeout=20, application_name='dbmt_welstory_note_qa') as conn:
        try:
            conn.execute('set local role postgres')
            conn.execute("set local lock_timeout='5s'")
            conn.execute("set local statement_timeout='60s'")
            if os.environ.get('DBMT_WELSTORY_NOTES_DEPLOYED') != '1':
                sql = next((ROOT / 'supabase/migrations').glob('*_welstory_production_note_links.sql'))
                conn.execute(sql.read_text(encoding='utf-8'))
            check(conn)
        finally:
            conn.rollback()
            print('All QA data and DDL rolled back.')
