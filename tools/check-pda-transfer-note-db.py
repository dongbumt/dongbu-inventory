"""Run on a local ERP database only. All DDL, PDA scans and transactions roll back."""
import ast
import os
import uuid
from pathlib import Path

import psycopg

ROOT = Path(__file__).resolve().parents[1]
RPC = 'dbmt_erp_update_pda_transfer_note'
FACTORY, WAREHOUSE = '가공장', '물류창고'


def fixture_module(filename):
    # Reuse existing PDA fixtures without running their standalone connections.
    path = ROOT / 'tools' / filename
    tree = ast.parse(path.read_text(encoding='utf-8-sig'))
    tree.body = [n for n in tree.body if isinstance(n, (ast.Import, ast.ImportFrom, ast.FunctionDef, ast.Assign))]
    namespace = {'__file__': str(path)}
    exec(compile(tree, str(path), 'exec'), namespace)
    return namespace


def verify(conn, f, ids, source, raw):
    def state():
        # Include all original SQL columns (including updated_at) and the complete
        # JSON except the two memo slots. Compare package and audit tables too.
        transfers = conn.execute("""
            select to_jsonb(t) - 'note' #- '{raw,note}', t.note, t.raw->>'note'
            from public.transactions t order by id
        """).fetchall()
        tables = [
            'public.pda_packages', 'public.pda_package_events', 'public.pda_batches',
            'pda_private.raw_packages', 'pda_private.raw_events', 'pda_private.raw_batches'
        ]
        scans = [conn.execute(f"select to_jsonb(t) as row from {table} t order by 1").fetchall() for table in tables]
        boxes = 'raw_transfer_box_balance' if raw else 'product_transfer_box_balance'
        balances = conn.execute(f"""
            select pda_private.balance(%s,site),pda_private.{boxes}(%s,site)
            from (values('가공장'),('물류창고')) b(site) order by site
        """, (source, source)).fetchall()
        return transfers, scans, balances

    def save(targets, expected, note, token=f['token'], revision=None):
        if revision is None:
            revision = conn.execute('select pda_private.erp_inventory_revision()').fetchone()[0]
        return f['rpc'](RPC, token, targets, expected, note, revision)

    def history():
        return [row[0] for row in conn.execute("""
            select payload from public.change_logs where entity='거래내역' and action='수정'
            and payload->'transactionIds' ?| %s::text[]
        """, (ids,))]

    def denied(*args, **kwargs):
        previous, logs = state(), history()
        try:
            result = save(*args, **kwargs)
        except psycopg.errors.RaiseException:
            pass
        else:
            assert result['ok'] is False, result
        assert state() == previous and history() == logs, 'Rejected request changed ledger, labels or logs'

    def changed(targets, expected, note):
        before, scans, balances = state()
        logs = history()
        result = save(targets, expected, note)
        assert result['ok'] and result['updatedCount'] == len(targets) and result['note'] == note.strip(), result
        conn.execute('set constraints all immediate')
        conn.execute('set constraints all deferred')
        wanted = [(row, note.strip(), note.strip()) if row['id'] in targets else (row, old, old_raw)
                  for row, old, old_raw in before]
        assert state() == (wanted, scans, balances), 'Only note and raw.note may change'
        recorded = history()
        assert len(recorded) == len(logs) + 1 and any(
            set(log['transactionIds']) == set(targets) and log['userId'] == str(f['user'])
            and log['beforeNote'] == expected and log['note'] == note.strip() for log in recorded)

    assert len(ids) == 2
    bad = conn.execute("select id from public.transactions where type in ('입고','생산입고') limit 1").fetchone()[0]
    denied(ids, 'QA', '권한 없음', token='expired')
    denied(ids, 'QA', '과거 버전', revision='-1')
    denied([ids[0], bad], 'QA', '잘못된 거래')
    denied([ids[0], 'missing'], 'QA', '존재하지 않는 거래')
    denied([ids[0], ids[0]], 'QA', '중복')
    denied([], 'QA', '빈 목록')
    denied([{'id': ids[0], 'weight': 999, 'stockRowId': 'altered'}], 'QA', '허용되지 않은 필드')
    denied(ids, 'QA', '긴' * 501)
    denied(ids, 'QA', '여러\n줄')
    denied(ids, 'QA', None)
    for right in ('can_view', 'can_update'):
        with conn.transaction(force_rollback=True):
            conn.execute(f"update public.erp_role_permissions set {right}=false where role_id=%s and menu_code='transactions'",
                         (f['role'],))
            denied(ids, 'QA', '권한 없음')

    changed(ids, 'QA', '  묶음 이동 확인  ')
    before, logs = state(), history()
    assert save(ids, '묶음 이동 확인', '묶음 이동 확인')['ok']
    assert state() == before and history() == logs
    changed(ids[:1], '묶음 이동 확인', '개별 확인')
    denied(ids[::-1], '묶음 이동 확인', '다른 사용자 수정 덮어쓰기')
    changed(ids[:1], '개별 확인', '')
    changed(ids[1:], '묶음 이동 확인', '정상')
    print('PASS:', 'raw' if raw else 'product',
          'transfer notes, clear, stale state, permissions, atomicity, timestamps, balances, boxes, barcodes and events')


def raw_transfers(conn, f):
    def move(codes, origin, destination):
        return f['rpc']('dbmt_pda_raw_transfer', f['token'], uuid.uuid4(), '2026-11-12',
                        [f['scan'](code) for code in codes], f['pid'], 'QA-RECEIPT', f['source'], 'QA',
                        origin, destination)['transactionId']

    for origin, destination in [(FACTORY, WAREHOUSE), (WAREHOUSE, FACTORY)]:
        ids = [move(codes, origin, destination) for codes in (f['codes'][:2], f['codes'][2:3])]
        verify(conn, f, ids, f['source'], True)
        assert all(f['lookup'](code)['location'] == destination for code in f['codes'][:3])


def product_transfers(conn):
    f = fixture_module('check-pda-product-transfer-db.py')['product_fixture'](conn)
    f['complete']()
    source = f['lookup'](0)['stockRowId']
    for origin, destination in [(FACTORY, WAREHOUSE), (WAREHOUSE, FACTORY)]:
        moved = f['rpc']('dbmt_pda_transfer', f['token'], uuid.uuid4(), origin, destination,
                         '2026-11-12', [f['scan'](i) for i in (0, 1)], 'QA')
        verify(conn, f, [item['transactionId'] for item in moved['items']], source, False)
        assert all(f['lookup'](i)['location'] == destination for i in (0, 1))


if __name__ == '__main__':
    if os.environ.get('PGHOST') != '127.0.0.1' or os.environ.get('PGPORT') != '55479':
        raise SystemExit('Use the local ERP test database on 127.0.0.1:55479.')
    migration = next((ROOT / 'supabase/migrations').glob('*_pda_transfer_note.sql'))
    with psycopg.connect('', sslmode='disable', connect_timeout=5) as conn:
        try:
            conn.execute("set local lock_timeout='3s'")
            conn.execute("set local statement_timeout='30s'")
            conn.execute(migration.read_text(encoding='utf-8-sig'))
            conn.execute("insert into public.app_data(key,payload) values('workOrders','[]') on conflict do nothing")
            with conn.transaction(force_rollback=True):
                fixture_module('check-pda-receipts-db.py')['check'](conn, raw_transfers)
            with conn.transaction(force_rollback=True):
                product_transfers(conn)
        finally:
            conn.rollback()
            print('ROLLED BACK: test-only migration, transactions and PDA data')
