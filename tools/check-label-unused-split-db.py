"""Offline production regroup regression. Requires a disposable ERP QA database.

Start with the ERP schema through welstory_dispatch_baseline or the current
pre-release schema. All migrations, users, production and scans roll back.
"""
import copy
import os
import runpy
import uuid
from decimal import Decimal
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb

TOOLS = Path(__file__).resolve().parent
SQL = TOOLS.parent / 'supabase/migrations'
FACTORY, WAREHOUSE = '가공장', '물류창고'


def check(conn):
    # Reproduce 19 printed labels, two 6 kg shipments and two repacked 20 kg cartons.
    weights = [3] * 10 + [6] * 6 + [2.22, 20, 20]
    shipped, retired = {11, 14}, {17, 18}
    unused = sorted(set(range(19)) - shipped - retired)

    def save_labels(db, pin, order, logs):
        specs = ['제육', '갈비']
        db.execute("update public.app_data set payload=jsonb_set(payload,'{-1,useSpecs}',%s) "
                   "where key='labelProducts' and payload#>>'{-1,id}'=%s", (Jsonb(specs), order['labelProductId']))
        logs[:] = [dict(logs[0], id=f"{order['id']}_L{i:02}", code=f'DB2611101200-QAUN{i:02}',
                        labelWeight=kg, workOrderSnapshot=dict(order, weight=kg), sizeKey='7x10',
                        lot=order['lot'], product=order['product'], printedAt=f'2026-11-10T01:{i // 4:02}:00Z')
                   for i, kg in enumerate(weights)]
        # Keep one legacy label with no field and mix two choices and explicit blanks on the same LOT.
        choices = specs + ['']
        for i, log in enumerate(logs[1:]):
            log['workOrderSnapshot'].update(useSpec=choices[i % len(choices)], useSpecSelectionVersion=1)
        result = db.execute('select public.dbmt_label_print_save_logs(%s,%s,%s)',
                            (pin, Jsonb(logs), order['id'])).fetchone()[0]
        assert result['ok'], result

    fixture = module('check-pda-product-cancellations-db.py')['fixture']
    f = fixture(conn, ship=False, save_label_logs=save_labels)
    rpc, token, logs, lookup = [f[key] for key in ('rpc', 'token', 'logs', 'lookup')]
    conn.execute("insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete) "
                 "values(%s,'label',true,true,true,true)", (f['role'],))
    pid = f['complete']()['productionId']
    source = lookup(0)['stockRowId']
    today = conn.execute("select (now() at time zone 'Asia/Seoul')::date").fetchone()[0]

    def get(row=source):
        return rpc('dbmt_erp_get_label_split', token, pid, row)

    def check_specs(snapshot, indices):
        assert [(r['id'], r['useSpec']) for r in snapshot['labels']] == [
            (logs[i]['id'], logs[i]['workOrderSnapshot'].get('useSpec', '')) for i in sorted(indices)]

    def split(indices, row=source, version=None, request=None):
        return rpc('dbmt_erp_split_label_stock', token, pid, row, [logs[i]['id'] for i in indices],
                   version or get(row)['version'], request or uuid.uuid4())

    def reject(action, message=''):
        try:
            with conn.transaction():
                action()
        except psycopg.Error as exc:
            assert exc.sqlstate in ('P0001', '42501', '28000') and message in exc.diag.message_primary, exc
        else:
            raise AssertionError('Unsafe or stale request accepted')

    def balance(row=source, site=FACTORY):
        result = conn.execute('select pda_private.balance(%s,%s),pda_private.product_transfer_box_balance(%s,%s)',
                              (row, site, row, site)).fetchone()
        assert result == conn.execute("select kg,boxes from pda_private.erp_transfer_arrival_limits(%s,%s,%s,'')",
                                      (row, site, today)).fetchone()
        return result

    def printed(code):
        return conn.execute('select pda_private.print_code(%s)', (code,)).fetchone()[0]

    def scan(code):
        barcode = printed(code)
        item = rpc('dbmt_pda_lookup', token, barcode)['item']
        assert item['code'] == code
        return dict(barcode=barcode, revision=item['revision'])

    def ship(codes):
        return rpc('dbmt_pda_commit', token, uuid.uuid4(), 'outbound', FACTORY,
                   f['partner'], today, [scan(code) for code in codes], 'QA')

    def cut(code, parts):
        return rpc('dbmt_label_weight_split', None, token, uuid.uuid4(),
                   code, scan(code)['revision'], FACTORY, parts)

    def journal():
        return conn.execute('select raw from public.production_entries where id=%s', (pid,)).fetchone()[0]

    def preserved():
        # Exact JSON includes posting IDs, timestamps, prices, revision, root and descendant links.
        tables = ['public.pda_packages', 'public.pda_package_events', 'public.pda_batches',
                  'pda_private.weight_splits', 'pda_private.weight_split_labels',
                  'label_print_private.outer_print_logs', 'public.label_production_completions',
                  "public.transactions where type <> '생산입고'"]
        return [conn.execute(f'select to_jsonb(t) from (select * from {table}) t order by 1').fetchall()
                for table in tables]

    original = journal()
    assert balance() == (Decimal('108.22'), 19)
    ship([logs[i]['code'] for i in sorted(shipped)])
    before_repack = get()
    assert before_repack['canSplit']
    reject(lambda: split([11]))
    children = [label for i, parts in [(17, [10, 10]), (18, [2, 18])]
                for label in cut(logs[i]['code'], parts)['labels']]
    baseline = preserved()
    assert balance() == (Decimal('96.22'), 19) and journal() == original
    # Test copies only. Arbitrary adjustments may not pass as a weight split.
    assert conn.execute("""
        select bool_and(label_stock_private.is_weight_split_posting(t,%s,%s)
          and not label_stock_private.is_weight_split_posting(
            jsonb_populate_record(t, '{"weight":1}'),%s,%s)
          and not label_stock_private.is_weight_split_posting(
            jsonb_populate_record(t,jsonb_build_object('raw',t.raw || '{"boxCount":99}')),%s,%s)
          and not label_stock_private.is_weight_split_posting(
            jsonb_populate_record(t,jsonb_build_object('raw',t.raw || '{"_labelWeightChildIds":["wrong"]}')),%s,%s))
        from public.transactions t where t.raw->>'stockRowId'=%s and t.raw ? '_labelWeightSplitId'
    """, (pid, source) * 4 + (source,)).fetchone()[0]
    snapshot = get()
    assert snapshot['canSplit'], snapshot['reason']
    check_specs(snapshot, range(len(logs)))
    labels = {l['id']: l for l in snapshot['labels']}
    assert len(labels) == 19
    for i, log in enumerate(logs):
        row = labels[log['id']]
        assert row['code'] == log['code'] and row['weight'] == weights[i]
        assert row['selectable'] is (i in unused)
        if i in shipped | retired:
            assert row['pdaState'] == ('shipped' if i in shipped else 'split')
            assert row['lockReason'] == ('출고' if i in shipped else '분할완료')
    reject(lambda: split([0], version=before_repack['version']), '변경')
    for indices in ([11], [18], [0, 14], [0, 17], [0, 0], []):
        reject(lambda: split(indices))
    reject(lambda: rpc('dbmt_erp_split_label_stock', token, pid, source, [children[0]['id']],
                       snapshot['version'], uuid.uuid4()))
    with conn.transaction(force_rollback=True):
        conn.execute("create function label_stock_private.qa_fail_split() returns trigger language plpgsql as $$ "
                     "begin if new.action='라벨 분할' then raise exception 'QA failure';end if;return new;end $$")
        conn.execute('create trigger qa_fail_split before insert on public.change_logs '
                     'for each row execute function label_stock_private.qa_fail_split()')
        reject(lambda: split(unused), 'QA failure')
        assert journal() == original and preserved() == baseline and get() == snapshot
    assert journal() == original and preserved() == baseline and get() == snapshot
    with conn.transaction(force_rollback=True):
        conn.execute("update public.erp_role_permissions set can_view=false where role_id=%s and menu_code='transactions'",
                     (f['role'],))
        assert split([0])['linkedTransactions'] == []
    print('PASS: 15 of 19 selectable, locked/mixed/child/duplicate IDs, stale version and audit rollback')

    def check_outputs(rows):
        current = journal()
        assert dict(current, outputs=original['outputs']) == original
        assert {o['stockRowId']: (o['qty'], o['boxCount']) for o in current['outputs']} == rows
        assert sum(o['amount'] for o in current['outputs']) == original['outputs'][0]['amount']
        receipts = conn.execute("""select raw from public.transactions where prod_id=%s
                                   and type='생산입고' and deleted_at is null""", (pid,)).fetchall()
        assert len(rows) == len(receipts)
        assert {r['stockRowId']: (r['weight'], r['boxCount']) for r, in receipts} == rows
        for r, in receipts:
            assert r['_productionCostSourceId'] == r['stockRowId'] and r['_serverAudit'] == original['_serverAudit']
            assert r['stockUnitPrice'] == r['price'] == original['outputs'][0]['price']
            assert r['productionCostAmount'] == r['amount']
        assert preserved() == baseline

    with conn.transaction(force_rollback=True):
        part = split([0, 1, 2])['splitStockRowId']
        rest = split(unused[3:])['splitStockRowId']
        leaf = split([0], row=part)['splitStockRowId']
        assert balance() == (40, 4) and balance(rest) == (Decimal('47.22'), 12)
        assert balance(part) == (6, 2) and balance(leaf) == (3, 1)
        check_outputs({source: (52, 4), rest: (47.22, 12), part: (6, 2), leaf: (3, 1)})
        assert lookup(0)['stockRowId'] == leaf and lookup(1)['stockRowId'] == part
        assert lookup(3)['stockRowId'] == rest
        reject(lambda: split([0], row=part))
        assert not get()['canSplit']
    with conn.transaction(force_rollback=True):
        # New descendants may have their own movements. Neither the root nor those
        # movements may be reattached to the newly separated output.
        resplit = cut(children[0]['code'], [4, 6])
        assert resplit['rootId'] == logs[17]['id']
        ship([resplit['labels'][0]['code']])
        before = preserved()
        assert balance() == (Decimal('92.22'), 19)
        target = split(unused)['splitStockRowId']
        assert balance() == (36, 4) and balance(target) == (Decimal('56.22'), 15)
        assert preserved() == before
    print('PASS: partial, remaining and repeated regroup, resplit child shipment and original lineage')

    request = uuid.uuid4()
    result = split(unused, version=snapshot['version'], request=request)
    target = result['splitStockRowId']
    assert result['ok'] and result['remainingStockRowId'] == source
    adjustments = [t for t in result['linkedTransactions'] if '_labelWeightSplitId' in t]
    assert len(adjustments) == 2 and len({t['id'] for t in adjustments}) == 2
    assert all(t['weight'] == 0 and t['boxCount'] == 1 and t['stockRowId'] == source for t in adjustments)
    assert split(unused[::-1], version=snapshot['version'], request=request)['alreadySaved']
    reject(lambda: split([0], version=snapshot['version'], request=request))
    reject(lambda: split([1], version=snapshot['version']), '변경')
    remaining, separated = get(), get(target)
    assert not remaining['canSplit'] and separated['canSplit']
    assert {r['id'] for r in remaining['labels']} == {logs[i]['id'] for i in retired | shipped}
    check_specs(remaining, retired | shipped)
    check_specs(separated, unused)
    print('PASS: original outer-label use specs and order including missing, blank, locked and regrouped labels')
    check_outputs({source: (52, 4), target: (56.22, 15)})
    assert balance() == (40, 4) and balance(target) == (Decimal('56.22'), 15)
    for i in shipped:
        assert lookup(i)['state'] == 'shipped' and lookup(i)['stockRowId'] == source
        reject(lambda: ship([logs[i]['code']]), '이미 출고')
    for i in retired:
        reject(lambda: scan(logs[i]['code']), '분할 완료')
    for i in unused:
        assert lookup(i)['stockRowId'] == target and lookup(i)['weight'] == weights[i]
    for child in children:
        item = rpc('dbmt_pda_lookup', token, printed(child['code']))['item']
        assert item['state'] == 'in_stock' and item['stockRowId'] == source
        assert item['weight'] == child['labelWeight']
    print('PASS: 40 kg/4 original and 56.22 kg/15 separated, original timestamps, costs, PDA codes and retries')

    # Verify the actual printed codes through the normal PDA movement APIs.
    ship([logs[0]['code'], children[0]['code']])
    assert balance() == (30, 3) and balance(target) == (Decimal('53.22'), 14)
    rpc('dbmt_pda_transfer', token, uuid.uuid4(), FACTORY, WAREHOUSE, today,
        [scan(logs[1]['code']), scan(children[1]['code'])], 'QA')
    assert balance() == (20, 2) and balance(target) == (Decimal('50.22'), 13)
    assert not next(l for l in get(target)['labels'] if l['id'] == logs[1]['id'])['selectable']
    reject(lambda: split([1], row=target))
    edited = copy.deepcopy(journal())
    for row in edited['outputs']:
        row['price'] = 2000 if row['stockRowId'] == source else 3000
        row['amount'] = int(row['qty'] * row['price'])
    assert rpc('dbmt_erp_save_production', token, edited, [], pid)['ok']
    for stock, cost in [(source, 2000), (target, 3000)]:
        prices = conn.execute("""select distinct stock_unit_price from public.transactions
                                 where deleted_at is null and raw->>'_productionCostSourceId'=%s""", (stock,)).fetchall()
        assert prices == [(cost,)]
    assert not conn.execute('select 1 from label_stock_private.pda_split_context').fetchone()
    conn.execute('set constraints all immediate')
    print('PASS: child and separated barcodes ship and transfer, moved labels locked, independent cost edits')


def migrate(conn, name):
    path, = SQL.glob('*_' + name + '.sql')
    conn.execute(path.read_text(encoding='utf-8-sig'))


if __name__ == '__main__':
    if os.getenv('PGHOST') != '127.0.0.1' or not os.getenv('PGDATABASE', '').lower().endswith(('qa', 'test')):
        raise SystemExit('A local disposable ERP QA database is required.')
    tests = runpy.run_path(str(TOOLS / 'check-label-pda-split-db.py'))
    module = tests['module']  # import fixture definitions only, never their standalone DB connections
    with psycopg.connect(host='127.0.0.1', hostaddr='127.0.0.1', dbname=os.environ['PGDATABASE'],
                         sslmode='disable', connect_timeout=5) as db:
        with db.transaction(force_rollback=True):
            db.execute("set local lock_timeout='4s'")
            db.execute("set local statement_timeout='30s'")
            if not db.execute("select to_regprocedure('public.dbmt_label_weight_merge(text,text,uuid,text,jsonb)')").fetchone()[0]:
                for name in ['label_merge_box_balance', 'label_weight_merge', 'manual_pda_product_outbound',
                             'erp_work_material_boxes', 'label_cancel_without_admin', 'work_order_append_materials',
                             'pda_transfer_note']:
                    migrate(db, name)
            if not db.execute("select to_regprocedure("
                              "'label_stock_private.is_weight_split_posting(public.transactions,text,text)')").fetchone()[0]:
                migrate(db, 'label_unused_split')
            if 'useSpec' not in db.execute("select pg_get_functiondef("
                                           "'label_stock_private.snapshot(text,text)'::regprocedure)").fetchone()[0]:
                migrate(db, 'label_split_use_spec')
            db.execute("insert into public.app_data(key,payload) values('workOrders','[]') on conflict do nothing")
            with db.transaction(force_rollback=True):
                check(db)
            for completed in (False, True):
                with db.transaction(force_rollback=True):
                    tests['check'](db, completed)
            with db.transaction(force_rollback=True):
                result, _ = module('check-label-stock-split-db.py')['fixture_tests'](db, verify_lot_correction=True)
                print('PASS:', result)
            for name in ('check-pda-product-transfer-db.py', 'check-label-weight-merge-db.py'):
                with db.transaction(force_rollback=True):
                    module(name)['check'](db)
    print('ROLLED BACK: local fixtures and migrations')
