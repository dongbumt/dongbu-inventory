"""Exercise ERP SKU and LOT changes, reprints and PDA in a disposable local database only.

Run after the ERP migrations through label_product_restored_shipments, or on the earlier
QA fixture through welstory_dispatch_baseline. All changes are rolled back.
"""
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
# Import fixture definitions only. Never run another script's DB connection code.
pda_tests = runpy.run_path(str(TOOLS / 'check-label-pda-split-db.py'))
module = pda_tests['module']
previous = module('check-label-unused-split-db.py')
previous['module'] = module


def check(db):
    # The second output was split from the same production line: two 1 kg labels.
    weights = (5, 5, 5, 5, 0.44, 1, 1)

    def save_labels(conn, pin, order, logs):
        logs[:] = [dict(logs[0], id=f"{order['id']}_L{i}", code=f'DB2611101200-QAPR{i:02}',
                        labelWeight=kg, workOrderSnapshot=dict(order, weight=kg, itemno='QA-ORIGINAL'), sizeKey='7x10',
                        lot=order['lot'], product=order['product'], reprintCount=0, printedAt='2026-11-10T01:00:00Z')
                   for i, kg in enumerate(weights)]
        assert conn.execute('select public.dbmt_label_print_save_logs(%s,%s,%s)',
                            (pin, Jsonb(logs), order['id'])).fetchone()[0]['ok']

    f = module('check-pda-product-cancellations-db.py')['fixture'](db, ship=False, save_label_logs=save_labels)
    rpc, token, logs, partner = (f[k] for k in ('rpc', 'token', 'logs', 'partner'))
    db.execute("insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete) "
               "values(%s,'label',true,true,true,true)", (f['role'],))
    product = dict(id=f['uid']('replacement'), name='QA 돈전지(작업)', productCode='200045',
                   taxType='면세', packunit='5KG', kind='제품', isActive=True,
                   itemno='QA-NEW-REPORT', meattype='돼지고기', ingredientDetails='QA 세부 정보')
    db.execute("update public.app_data set payload=payload||%s where key='labelProducts'", (Jsonb([product]),))
    pid = f['complete']()['productionId']

    def one(sql, *params):
        return db.execute(sql, params).fetchone()[0]

    def journal():
        return one('select raw from public.production_entries where id=%s', pid)

    def data(sql, *params):
        return db.execute('select to_jsonb(t) from (' + sql + ') t order by 1', params).fetchall()

    def preserved():
        return (data("select * from label_print_private.outer_print_logs where work_order_id=%s", f['order']['id']),
                data("select label_id,weight,label_snapshot from public.label_stock_assignments where production_id=%s", pid),
                data("select * from public.label_production_completions where production_id=%s", pid))

    def balance(row, site=FACTORY):
        return db.execute('select pda_private.balance(%s,%s),pda_private.product_transfer_box_balance(%s,%s)',
                          (row, site, row, site)).fetchone()

    def get(row):
        return rpc('dbmt_erp_get_label_split', token, pid, row)

    def regroup(row, *indices):
        result = rpc('dbmt_erp_split_label_stock', token, pid, row, [logs[i]['id'] for i in indices],
                     get(row)['version'], uuid.uuid4())
        return result['splitStockRowId']

    def revision():
        return str(one('select pda_private.erp_inventory_revision()'))

    def save(value, session=token, version=None):
        return rpc('dbmt_erp_save_production_checked', session, value, [], pid, version or revision())

    def reject(fn):
        try:
            with db.transaction():
                result = fn()
        except psycopg.Error as error:
            if error.sqlstate not in ('P0001', '42501', '28000'):
                raise
            return
        assert isinstance(result, dict) and result.get('ok') is False, 'Unsafe request was accepted'

    today = one("select (now() at time zone 'Asia/Seoul')::date")
    codes = [one('select pda_private.print_code(%s)', l['code']) for l in logs]

    def lookup(i):
        item = rpc('dbmt_pda_lookup', token, codes[i])['item']
        assert item['code'] == logs[i]['code'] and item['labelId'] == logs[i]['id'] and item['weight'] == weights[i]
        return item

    def scan(i):
        return dict(barcode=codes[i], revision=lookup(i)['revision'])

    def ship(items):
        return rpc('dbmt_pda_commit', token, uuid.uuid4(), 'outbound', FACTORY, partner, today, items, 'QA')

    def transfer(items, origin=FACTORY, destination=WAREHOUSE):
        return rpc('dbmt_pda_transfer', token, uuid.uuid4(), origin, destination, today, items, 'QA')

    def cut(i):
        return rpc('dbmt_label_weight_split', None, token, uuid.uuid4(), codes[i],
                   lookup(i)['revision'], FACTORY, [0.25, 0.75] if weights[i] == 1 else [2, 3])

    def merge():
        selected = []
        for i in (5, 6):
            row = rpc('dbmt_label_merge_search', None, token, codes[i], FACTORY, '', 0)['rows'][0]
            selected.append({k: row[k] for k in ('code', 'revision', 'weight', 'mergeKey')})
        return rpc('dbmt_label_weight_merge', None, token, uuid.uuid4(), FACTORY, selected)

    def change(index=1, selected=product):
        value = journal()
        row = value['outputs'][index]
        value['_labelProductChanges'] = [dict(stockRowId=row['stockRowId'], fromProductId=row['productId'],
                                               fromProduct=row['product'], toProductId=selected['id'],
                                               toProduct=selected['name'], version=get(row['stockRowId'])['version'])]
        row.update(product=selected['name'], productId=selected['id'], labelProductId=selected['id'],
                   productCode=selected['productCode'], note='QA 샘플')
        return value

    def correct_lots(*changes):
        value = journal()
        value['_labelLotCorrections'] = []
        for index, lot in changes:
            row = value['outputs'][index]
            value['_labelLotCorrections'].append(dict(stockRowId=row['stockRowId'], fromLot=row['lot'], toLot=lot))
            row['lot'] = lot
        assert save(value)['ok']

    pin, order_id = f['pin'], f['order']['id']

    def history():
        return rpc('dbmt_label_print_get_data', pin, order_id)

    def verify_reprints(response, indices=(5, 6), selected=product, *, lots=None):
        # The print overlay is separate from immutable originals and is scoped to
        # this order. A delta may contain unrelated changes or no corrected IDs.
        expected = [dict(id=logs[i]['id'], code=logs[i]['code'], product=selected['name'],
                         itemno=selected.get('itemno') or '') for i in indices]
        assert sorted(response['reprintProducts'], key=lambda item: item['id']) == expected
        expected_lots = [dict(id=logs[i]['id'], code=logs[i]['code'], lot=lot)
                         for i, lot in sorted((lots or {}).items())]
        assert sorted(response['reprintLots'], key=lambda item: item['id']) == expected_lots
        returned = (response['appData']['labelPrintLogs'] if 'appData' in response
                    else response.get('changedLogs', response.get('logs')))
        originals = {log['id']: log for log in logs}
        for row in returned:
            immutable = {**row, 'reprintCount': 0}
            immutable.pop('lastReprintedAt', None)
            assert immutable == originals[row['id']]

    def reprint(index, count=1):
        return dict(logs[index], reprintCount=count, lastReprintedAt=f'2026-11-10T05:00:{count:02}Z')

    def business_rows():
        return (journal(), data('select * from public.transactions where prod_id=%s', pid),
                data('select * from public.label_stock_assignments where production_id=%s', pid),
                data('select * from public.pda_packages where production_id=%s', pid),
                data('select * from public.label_production_completions where production_id=%s', pid),
                [lookup(i) for i in range(len(logs))], balance(source), balance(target))

    source = lookup(0)['stockRowId']
    verify_reprints(history(), ())
    assert get(source)['isAssigned'] is False
    with db.transaction(force_rollback=True):
        # The first LOT correction can create bindings even without a prior regroup.
        correct_lots((0, '001234567890'))
        verify_reprints(history(), (), lots=dict.fromkeys(range(len(logs)), '001234567890'))
        assert all(lookup(i)['lot'] == '001234567890' for i in range(len(logs)))
    target = regroup(source, 5, 6)
    assert get(source)['isAssigned'] and get(target)['isAssigned']
    original = journal()
    old_name = original['outputs'][0]['product']
    assert balance(source) == (Decimal('20.44'), 5) and balance(target) == (2, 2)
    before = preserved()
    cached = history()
    verify_reprints(cached, ())

    with db.transaction(force_rollback=True):
        issued_lot = logs[5]['workOrderSnapshot']['lot']
        lot = '009988776655'
        corrected = {5: lot, 6: lot}
        correct_lots((1, lot))
        verify_reprints(history(), (), lots=corrected)
        assert not rpc('dbmt_label_print_get_data', pin, None).get('reprintLots')
        assert preserved() == before
        for i in range(len(logs)):
            item = lookup(i)
            assert item['lot'] == corrected.get(i, issued_lot)
            assert item['stockRowId'] == (target if i in corrected else source)
        assert balance(source) == (Decimal('20.44'), 5) and balance(target) == (2, 2)
        initial = business_rows()
        rev = int(cached['logScope']['revision'])
        with db.transaction(force_rollback=True):
            # A conflicting binding must block the print, including its counter.
            db.execute("update public.label_stock_assignments set row_identity=row_identity||%s "
                       "where production_id=%s and label_id=%s", (Jsonb({'lot': 'QA-CONFLICT'}), pid, logs[5]['id']))
            reject(history)
            reject(lambda: rpc('dbmt_label_print_save_logs_delta', pin, [reprint(5)], order_id, rev))
            assert preserved() == before
        # Neither the log nor its nested print snapshot may store the LOT overlay.
        for patch in (dict(lot=lot), dict(workOrderSnapshot=dict(logs[5]['workOrderSnapshot'], lot=lot))):
            tampered = dict(reprint(5), **patch)
            reject(lambda: rpc('dbmt_label_print_save_logs_delta', pin, [reprint(0), tampered], order_id, rev))
        assert preserved() == before
        for _ in range(2):
            result = rpc('dbmt_label_print_save_logs_delta', pin, [reprint(5)], order_id, rev)
            verify_reprints(result, (), lots=corrected)
        verify_reprints(rpc('dbmt_label_print_save_logs', pin, [reprint(5, 2)], order_id), (), lots=corrected)
        assert business_rows() == initial
        # A second correction does not advance the print revision. Even a delta
        # containing only another row must return the latest LOTs for this order.
        rev = int(history()['logScope']['revision'])
        correct_lots((0, 'QA-FIRST'), (1, 'QA-SECOND'))
        result = rpc('dbmt_label_print_save_logs_delta', pin, [reprint(0)], order_id, rev)
        assert [row['id'] for row in result['changedLogs']] == [logs[0]['id']]
        verify_reprints(result, (), lots={i: 'QA-FIRST' if i < 5 else 'QA-SECOND' for i in range(len(logs))})
        correct_lots((0, issued_lot))
        verify_reprints(history(), (), lots={5: 'QA-SECOND', 6: 'QA-SECOND'})
        correct_lots((1, issued_lot))
        verify_reprints(history(), ())
        assert all(lookup(i)['lot'] == issued_lot for i in range(len(logs)))
    print('PASS: LOT-only reprints, leading zeros, independent groups, immutable originals, retry and reversal')

    candidate = change()
    # A direct edit, stale revision, stale confirmation or an unrelated change cannot move the labels.
    reject(lambda: save(candidate, session='expired'))
    reject(lambda: save(candidate, version='stale'))
    with db.transaction(force_rollback=True):
        db.execute("update public.erp_role_permissions set can_update=false where role_id=%s and menu_code='production'",
                   (f['role'],))
        reject(lambda: save(change()))
    reject(lambda: db.execute('update public.production_entries set raw=%s where id=%s', (Jsonb(candidate), pid)))
    unconfirmed = change()
    del unconfirmed['_labelProductChanges']
    reject(lambda: rpc('dbmt_erp_save_production', token, unconfirmed, [], pid))
    invalid = change()
    invalid['_labelProductChanges'] *= 2
    reject(lambda: save(invalid))
    for key in ('fromProduct', 'fromProductId', 'stockRowId', 'toProductId', 'toProduct', 'version'):
        invalid = change()
        invalid['_labelProductChanges'][0][key] = 'QA-stale'
        reject(lambda: save(invalid))
    for field, value in [('qty', 3), ('boxCount', 1), ('origin', 'QA'), ('lot', 'QA'),
                         ('stockLocation', WAREHOUSE), ('proddate', '2026-11-01'), ('stockRowId', 'QA')]:
        invalid = change()
        invalid['outputs'][1][field] = value
        reject(lambda: save(invalid))
    assert journal() == original and preserved() == before

    def audits():
        return one("select count(*) from public.change_logs where entity_id=%s and action='라벨 품목 변경'", pid)

    with db.transaction(force_rollback=True):
        db.execute("""create function label_stock_private.qa_product_audit() returns trigger language plpgsql as $$
                      begin if new.action='라벨 품목 변경' then raise exception 'QA audit failure'; end if;return new;end $$""")
        db.execute("create trigger qa_product_audit before insert on public.change_logs "
                   "for each row execute function label_stock_private.qa_product_audit()")
        f['reject'](lambda: save(candidate), 'QA audit failure')
        assert journal() == original and preserved() == before and audits() == 0
        assert lookup(5)['product'] == old_name and balance(target) == (2, 2)
    print('PASS: 20.44 kg/5 + 2 kg/2; missing permissions, confirmation, stale state and tamper guards')

    for kind in ('출고', '사용', '재고이동', '재고조정'):
        with db.transaction(force_rollback=True):
            tx = dict(id=f['uid']('downstream'), stockRowId=target, product=old_name, weight=1)
            db.execute('insert into public.transactions(id,date,type,product,weight,raw) values(%s,%s,%s,%s,1,%s)',
                       (tx['id'], today, kind, old_name, Jsonb(tx)))
            reject(lambda: save(change()))
    with db.transaction(force_rollback=True):
        order = dict(id=f['uid']('reserved'), sourceInputs=[dict(sourceStock=dict(stockRowId=target), inputWeight=1)])
        db.execute("update public.app_data set payload=payload||%s where key='workOrders'", (Jsonb([order]),))
        reject(lambda: save(change()))
    with db.transaction(force_rollback=True):
        db.execute("""insert into work_pick_private.picks(batch,actor,name,unit,code,alias,source,snapshot,original,kg,boxes)
                      values(%s,%s,'QA',%s,%s,%s,%s,'{}',1,1,1)""",
                   (uuid.uuid4(), f['user'], 'p:' + logs[5]['id'], logs[5]['code'], codes[5], target))
        reject(lambda: save(change()))
    for action in (lambda: ship([scan(5)]), lambda: transfer([scan(5)]), lambda: cut(5), merge):
        with db.transaction(force_rollback=True):
            action()
            reject(lambda: save(change()))
            assert journal() == original and preserved() == before
    print('PASS: linked transactions, work orders, pending picks, mixed shipped/moved/split/merged labels blocked')

    with db.transaction(force_rollback=True):
        # One original label can be corrected even though it cannot be split further.
        leaf = regroup(target, 6)
        assert not get(leaf)['canSplit'] and get(leaf)['productChangeReason'] == ''
        assert save(change(index=2))['ok']
        assert lookup(6)['product'] == product['name'] and lookup(5)['product'] == old_name
    with db.transaction(force_rollback=True):
        multi = change()
        first = change(index=0)
        multi['outputs'][0] = first['outputs'][0]
        multi['_labelProductChanges'].extend(first['_labelProductChanges'])
        assert save(multi)['ok']
        assert all(lookup(i)['product'] == product['name'] for i in range(7))
        assert audits() == 1
        assert balance(source) == (Decimal('20.44'), 5) and balance(target) == (2, 2)
        assert preserved() == before

    def verify_change(*, can_split=True):
        value = change()
        result = save(value)
        assert result['ok'], result
        current = journal()
        assert audits() == 1
        assert '_labelProductChanges' not in current
        assert current['inputs'] == original['inputs'] and current['outputs'][0] == original['outputs'][0]
        updated = current['outputs'][1]
        for field in ('product', 'productId', 'labelProductId', 'productCode', 'note', 'stockRowId',
                      'qty', 'boxCount', 'price', 'amount', 'proddate', 'lot', 'origin', 'packunit'):
            assert updated[field] == value['outputs'][1][field], (field, updated[field])
        receipt, = db.execute("""select product,raw,weight,amount from public.transactions
                                 where type='생산입고' and deleted_at is null and raw->>'stockRowId'=%s""",
                              (target,)).fetchall()
        assert receipt[0] == receipt[1]['product'] == product['name']
        assert receipt[2:] == (2, updated['amount']) and receipt[1]['boxCount'] == 2
        assert all(receipt[1][k] == updated[k] for k in ('productId', 'labelProductId', 'productCode'))
        assert balance(target) == (2, 2) and preserved() == before
        for i in (5, 6):
            item = lookup(i)
            assert item['stockRowId'] == target and item['product'] == product['name']
        assert lookup(2)['stockRowId'] == source and lookup(2)['product'] == old_name
        status = get(target)
        assert status['canSplit'] is can_split and status['isAssigned'] and status['product'] == product['name']
        picks = one('select work_pick_private.search_boxes(%s)', product['name'])
        assert sorted(row['code'] for row in picks) == [logs[5]['code'], logs[6]['code']]
        assert all(row['product'] == product['name'] for row in picks)
        prior = one('select work_pick_private.search_boxes(%s)', old_name)
        assert all(row['code'] not in (logs[5]['code'], logs[6]['code']) for row in prior)

    with db.transaction(force_rollback=True):
        rpc('dbmt_pda_commit', token, uuid.uuid4(), 'inbound', FACTORY, None, today, [scan(5)], 'QA')
        prior = scan(5)
        verify_change()
        assert scan(5)['revision'] == prior['revision'] + 1
        reject(lambda: ship([prior]))
        ship([scan(5)])
        assert lookup(5)['state'] == 'shipped' and balance(target) == (1, 1)
    with db.transaction(force_rollback=True):
        ship([scan(0)])
        cut(1)
        movements = data("select * from public.transactions where type<>'생산입고'")
        verify_change()
        assert balance(source) == (Decimal('15.44'), 5)
        assert movements == data("select * from public.transactions where type<>'생산입고'")
    print('PASS: receive-only package remains scannable; shipments and splits in other groups remain untouched')

    with db.transaction(force_rollback=True):
        # A never-shipped label and one with multiple verified cancellations can share a row.
        for _ in range(2):
            shipped = ship([scan(5)])['items'][0]
            assert f['cancel']([shipped['transactionId']])['ok']
        mixed = get(target)
        assert all(l['productChangeAllowed'] for l in mixed['labels'])
        assert sum(l['selectable'] for l in mixed['labels']) == 1
        verify_change()

    with db.transaction(force_rollback=True):
        # Both 1 kg boxes were shipped. Cancelling only one must not unlock the output.
        ids = [item['transactionId'] for item in ship([scan(5), scan(6)])['items']]
        assert f['cancel'](ids[:1])['ok']
        partial = get(target)
        assert partial['productChangeReason'] and balance(target) == (1, 1)
        assert sum(label['productChangeAllowed'] for label in partial['labels']) == 1
        reject(lambda: save(change()))
        assert f['cancel'](ids[1:])['ok']
        restored = get(target)
        assert restored['productChangeReason'] == '' and not restored['canSplit']
        assert all(label['productChangeAllowed'] and not label['selectable'] for label in restored['labels'])
        assert balance(target) == (2, 2)
        assert one("""select count(*) from public.pda_packages where production_id=%s and original_stock_row_id=%s
                      and source_stock_row_id=%s and state='in_stock' and location=%s""",
                   pid, target, target, FACTORY) == 2
        reject(lambda: regroup(target, 5))
        reject(lambda: save(candidate))  # confirmation predates shipment and cancellation
        with db.transaction(force_rollback=True):
            order = dict(id=f['uid']('reserved'), sourceInputs=[dict(sourceStock=dict(stockRowId=target), inputWeight=1)])
            db.execute("update public.app_data set payload=payload||%s where key='workOrders'", (Jsonb([order]),))
            assert get(target)['productChangeReason']
            reject(lambda: save(change()))
        with db.transaction(force_rollback=True):
            ship([scan(5)])
            rpc('dbmt_pda_commit', token, uuid.uuid4(), 'inbound', FACTORY, None, today, [scan(5)], 'QA')
            assert get(target)['productChangeReason']
            reject(lambda: save(change()))
        with db.transaction(force_rollback=True):
            # A round trip leaves the same quantity at the factory but is still a transfer.
            transfer([scan(5)])
            transfer([scan(5)], WAREHOUSE, FACTORY)
            assert balance(target) == (2, 2) and get(target)['productChangeReason']
            reject(lambda: save(change()))
        with db.transaction(force_rollback=True):
            # Missing proof of cancellation must fail closed, even if the box is back in stock.
            db.execute("delete from pda_private.product_shipment_cancellations where transaction_id=%s", (ids[0],))
            assert get(target)['productChangeReason']
            reject(lambda: save(change()))
        prior = scan(5)
        cancelled = data("select * from public.transactions where id=any(%s) and deleted_at is not null", ids)
        assert len(cancelled) == 2
        verify_change(can_split=False)
        verify_reprints(history())
        reject(lambda: ship([prior]))
        reship = ship([scan(5), scan(6)])
        new_ids = [item['transactionId'] for item in reship['items']]
        assert balance(target) == (0, 0)
        assert one("""select count(*) from public.transactions where id=any(%s) and deleted_at is null
                      and product=%s and raw->>'stockRowId'=%s""", new_ids, product['name'], target) == 2
        assert data("select * from public.transactions where id=any(%s)", ids) == cancelled
        locked = get(target)
        assert locked['productChangeReason'] and not any(label['productChangeAllowed'] for label in locked['labels'])
        replacement = dict(product, id=f['uid']('other'), name='QA 다른 제품', productCode='QA-OTHER')
        db.execute("update public.app_data set payload=payload||%s where key='labelProducts'", (Jsonb([replacement]),))
        reject(lambda: save(change(selected=replacement)))
        assert audits() == 1 and preserved() == before
    print('PASS: fully cancelled shipments unlock only SKU correction; original codes reship under new SKU and lock again')

    prior = scan(5)
    verify_change()
    verify_reprints(history())
    for role in ('anon', 'authenticated'):
        assert not one("select has_function_privilege(%s,'label_print_private.reprint_products(text)','execute')", role)
        assert not one("select has_function_privilege(%s,'label_print_private.reprint_lots(text)','execute')", role)
    with db.transaction(force_rollback=True):
        # A damaged binding cannot fall back silently to the original SKU or
        # consume a reprint counter. Test only on the disposable QA database.
        db.execute("update public.label_stock_assignments set product_meta=null "
                   "where production_id=%s and label_id=%s", (pid, logs[5]['id']))
        reject(history)
        reject(lambda: rpc('dbmt_label_print_save_logs', pin, [reprint(5)], order_id))
        assert preserved() == before
    with db.transaction(force_rollback=True):
        reject(lambda: rpc('dbmt_label_print_get_data', 'wrong-pin', order_id))
        reject(lambda: rpc('dbmt_label_print_save_logs', 'wrong-pin', [reprint(5)], order_id))
        reject(lambda: rpc('dbmt_label_print_save_logs_delta', 'wrong-pin', [reprint(5)], order_id, 0))
        reject(lambda: rpc('dbmt_label_print_save_logs', pin, [reprint(5)], order_id + '-wrong'))
        # A projected name/report number is for paper only and cannot overwrite an archive.
        tampered = dict(reprint(5), product=product['name'],
                        workOrderSnapshot=dict(logs[5]['workOrderSnapshot'], itemno=product['itemno']))
        reject(lambda: rpc('dbmt_label_print_save_logs_delta', pin, [reprint(0), tampered], order_id, 0))
        assert preserved() == before

        initial = business_rows()
        batch = [reprint(5), reprint(0)]
        rev = int(cached['logScope']['revision'])
        delta = rpc('dbmt_label_print_save_logs_delta', pin, batch, order_id, rev)
        verify_reprints(delta)
        assert {row['id'] for row in delta['changedLogs']} == {row['id'] for row in batch}
        # Stale retry, same revision; only the reprint counters may change.
        verify_reprints(rpc('dbmt_label_print_save_logs_delta', pin, batch, order_id, rev))
        verify_reprints(rpc('dbmt_label_print_save_logs', pin, [reprint(5, 2)], order_id))
        revision_before = int(history()['logScope']['revision'])
        unrelated = rpc('dbmt_label_print_save_logs_delta', pin, [reprint(0, 2)], order_id, revision_before)
        assert [r['id'] for r in unrelated['changedLogs']] == [logs[0]['id']]
        verify_reprints(unrelated)
        actual = history()
        verify_reprints(actual)
        stored = one("select jsonb_agg(data order by seq) from label_print_private.outer_print_logs "
                     "where work_order_id=%s", order_id)
        assert stored == actual['appData']['labelPrintLogs']
        assert all(row.get('lastReprintedAt') == '2026-11-10T05:00:02Z' for row in stored if row['reprintCount'])
        counts = {r['id']: r.get('reprintCount', 0) for r in actual['appData']['labelPrintLogs']}
        assert counts == {l['id']: (2 if i in (0, 5) else 0) for i, l in enumerate(logs)}
        assert business_rows() == initial
        assert rpc('dbmt_label_print_get_data', pin, None).get('reprintProducts', []) == []
        cut(5)
        verify_reprints(history(), (6,))
        reject(lambda: rpc('dbmt_label_print_save_logs_delta', pin, [reprint(5, 3)], order_id, rev))
        reject(lambda: rpc('dbmt_label_print_save_logs', pin, [reprint(5, 2)], order_id))
    with db.transaction(force_rollback=True):
        for number, itemno in enumerate(['QA-SECOND', '']):
            replacement = dict(product, id=f['uid']('variant' + str(number)),
                               productCode='QA-' + str(number), itemno=itemno)
            db.execute("update public.app_data set payload=payload||%s where key='labelProducts'", (Jsonb([replacement]),))
            assert save(change(selected=replacement))['ok']
            verify_reprints(history(), selected=replacement)
        assert preserved() == before
    with db.transaction(force_rollback=True):
        correct_lots((1, 'QA-CANCELLED'))
        verify_reprints(history(), lots={5: 'QA-CANCELLED', 6: 'QA-CANCELLED'})
        reviewed = rpc('dbmt_label_cancel_preview', pin, order_id, pid)
        assert rpc('dbmt_label_cancel_production_confirmed', pin, order_id, pid, reviewed['version'])['ok']
        verify_reprints(history(), ())
        successor = rpc('dbmt_label_resubmit_production', pin, order_id, [l['id'] for l in logs], pid)
        assert successor['productionId'] != pid
        verify_reprints(history(), ())
    print('PASS: scoped reprints, immutable logs/PDA/stock, retry, PIN, tamper, retirement, SKU revisions and cancellation')
    assert balance(source) == (Decimal('20.44'), 5)
    assert lookup(5)['revision'] != prior['revision']
    reject(lambda: ship([prior]))
    reject(lambda: transfer([prior]))
    with db.transaction(force_rollback=True):
        correct_lots((1, 'QA-REGROUP'))
        leaf = regroup(target, 6)
        verify_reprints(history(), lots={5: 'QA-REGROUP', 6: 'QA-REGROUP'})
        correct_lots((2, 'QA-LEAF'))
        verify_reprints(history(), lots={5: 'QA-REGROUP', 6: 'QA-LEAF'})
        assert lookup(5)['lot'] == 'QA-REGROUP' and lookup(6)['lot'] == 'QA-LEAF'
        assert balance(target) == balance(leaf) == (1, 1)
        assert lookup(5)['stockRowId'] == target and lookup(6)['stockRowId'] == leaf
        assert lookup(5)['product'] == lookup(6)['product'] == product['name']
        assert preserved() == before
    with db.transaction(force_rollback=True):
        result = cut(5)
        assert result['transaction']['product'] == product['name']
        assert balance(target) == (2, 3)
        for child in result['labels']:
            assert child['product'] == child['workOrderSnapshot']['product'] == product['name']
            assert child['workOrderSnapshot']['itemno'] == product['itemno']
            assert child['workOrderSnapshot']['ingredients'] == '돼지고기 100% (QA 세부 정보)'
            assert rpc('dbmt_pda_lookup', token, child['code'])['item']['product'] == product['name']
        assert get(target)['canSplit']
        leaf = regroup(target, 6)
        assert lookup(6)['stockRowId'] == leaf
        assert balance(leaf) == (1, 1) and balance(target) == (1, 2)
    with db.transaction(force_rollback=True):
        correct_lots((1, 'QA-MERGE'))
        verify_reprints(history(), lots={5: 'QA-MERGE', 6: 'QA-MERGE'})
        result = merge()
        assert balance(target) == (2, 1)
        verify_reprints(history(), ())
        assert result['transaction']['lot'] == 'QA-MERGE'
        assert result['transaction']['product'] == product['name']
        merged = rpc('dbmt_pda_lookup', token, result['mergedCode'])['item']
        assert merged['product'] == product['name'] and merged['lot'] == 'QA-MERGE'
    print('PASS: original print logs, codes and stock retained; stale scans rejected; repeat split and repacking')

    with db.transaction(force_rollback=True):
        result = ship([scan(5)])
        f['cancel']([result['items'][0]['transactionId']])
        assert lookup(5)['product'] == product['name'] and balance(target) == (2, 2)
        ship([scan(5)])
        rpc('dbmt_pda_commit', token, uuid.uuid4(), 'inbound', WAREHOUSE, None, today, [scan(5)], 'QA')
        returned = lookup(5)
        assert returned['stockRowId'] != target and returned['product'] == product['name']
        assert balance(returned['stockRowId'], WAREHOUSE) == (1, 1)
        transfer([scan(5)], WAREHOUSE, FACTORY)
        assert lookup(5)['product'] == product['name'] and balance(returned['stockRowId']) == (1, 1)
    with db.transaction(force_rollback=True):
        correct_lots((1, 'QA-NEW'))
        assert lookup(5)['product'] == product['name'] and lookup(5)['lot'] == 'QA-NEW'
        verify_reprints(history(), lots={5: 'QA-NEW', 6: 'QA-NEW'})
        with db.transaction(force_rollback=True):
            initial = business_rows()
            saved = rpc('dbmt_label_print_save_logs', pin, [reprint(5)], order_id)
            verify_reprints(saved, lots={5: 'QA-NEW', 6: 'QA-NEW'})
            assert business_rows() == initial
        after_cut = cut(5)
        verify_reprints(history(), (6,), lots={6: 'QA-NEW'})
        reject(lambda: rpc('dbmt_label_print_save_logs', pin, [reprint(5)], order_id))
        assert all(child['lot'] == child['workOrderSnapshot']['lot'] == 'QA-NEW' for child in after_cut['labels'])
        assert preserved() == before
    print('PASS: single and multiple output corrections, work-order search, cancellation, return and LOT correction')

    transfer([scan(6)])
    assert balance(target) == balance(target, WAREHOUSE) == (1, 1)
    transfer([scan(6)], WAREHOUSE, FACTORY)
    assert balance(target) == (2, 2) and balance(target, WAREHOUSE) == (0, 0)
    ship([scan(5)])
    verify_reprints(history())
    assert balance(target) == (1, 1) and balance(source) == (Decimal('20.44'), 5)
    assert lookup(5)['state'] == 'shipped'
    reject(lambda: ship([scan(5)]))
    linked = db.execute("""select product,raw from public.transactions where raw->>'stockRowId'=%s
                            and type in ('출고','재고이동') and deleted_at is null""", (target,)).fetchall()
    assert len(linked) == 3
    for name, raw in linked:
        assert name == raw['product'] == product['name']
        assert raw['productId'] == raw['labelProductId'] == product['id']
        assert raw['productCode'] == product['productCode']
        assert raw['weight'] == raw['boxCount'] == 1
    assert preserved() == before
    db.execute('set constraints all immediate')
    print('PASS: unchanged printed barcodes support both transfer directions and shipment under new product')


def main():
    if os.getenv('PGHOST') != '127.0.0.1' or not os.getenv('PGDATABASE', '').lower().endswith(('qa', 'test')):
        raise SystemExit('A local disposable ERP QA database is required.')
    with psycopg.connect(host='127.0.0.1', hostaddr='127.0.0.1', dbname=os.environ['PGDATABASE'],
                         sslmode='disable', connect_timeout=5) as db:
        with db.transaction(force_rollback=True):
            db.execute("set local lock_timeout='4s'")
            db.execute("set local statement_timeout='30s'")
            migrate = previous['migrate']
            if not db.execute("select to_regprocedure('public.dbmt_label_weight_merge(text,text,uuid,text,jsonb)')").fetchone()[0]:
                for name in ['label_merge_box_balance', 'label_weight_merge', 'manual_pda_product_outbound',
                             'erp_work_material_boxes', 'label_cancel_without_admin', 'work_order_append_materials',
                             'pda_transfer_note']:
                    migrate(db, name)
            if not db.execute("select to_regprocedure('label_stock_private.is_weight_split_posting(public.transactions,text,text)')").fetchone()[0]:
                migrate(db, 'label_unused_split')
            if not db.execute("select to_regprocedure('label_stock_private.change_products(text,jsonb,text)')").fetchone()[0]:
                migrate(db, 'label_product_change')
            if not db.execute("select to_regprocedure('label_print_private.reprint_products(text)')").fetchone()[0]:
                migrate(db, 'label_product_reprint')
            if not db.execute("select to_regprocedure('label_print_private.reprint_lots(text)')").fetchone()[0]:
                migrate(db, 'label_lot_reprint')
            if not db.execute("""select strpos(pg_get_functiondef('label_stock_private.snapshot(text,text)'::regprocedure),
                                           'productChangeAllowed') > 0""").fetchone()[0]:
                migrate(db, 'label_product_restored_shipments')
            db.execute("insert into public.app_data(key,payload) values('workOrders','[]') on conflict do nothing")
            with db.transaction(force_rollback=True):
                check(db)
            with db.transaction(force_rollback=True):
                previous['check'](db)
            with db.transaction(force_rollback=True):
                result, _ = module('check-label-stock-split-db.py')['fixture_tests'](db, verify_lot_correction=True)
                print('PASS:', result)
            for name in ('check-pda-product-transfer-db.py', 'check-label-weight-merge-db.py'):
                with db.transaction(force_rollback=True):
                    module(name)['check'](db)
    print('ROLLED BACK: local fixtures and migrations')


if __name__ == '__main__':
    main()
