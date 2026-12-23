"""Offline PostgreSQL integration for merging existing ERP/PDA carton labels.

Use a local disposable database with ERP migrations through welstory_dispatch_baseline.
Set PGHOST=127.0.0.1 and PGDATABASE to a dedicated test / qa database.
Both new migrations, session credentials and all fixtures run in one rollback.
"""
import os
import uuid
from datetime import timedelta
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb

SQL = Path(__file__).resolve().parents[1] / 'supabase/migrations'
FACTORY, WAREHOUSE = '가공장', '물류창고'


def check(conn):
    def one(sql, *args):
        return conn.execute(sql, args).fetchone()[0]

    def rpc(name, *args):
        with conn.transaction():
            conn.execute('set local role anon')
            params = [Jsonb(a) if isinstance(a, (dict, list)) else a for a in args]
            value = one('select public.' + name + '(' + ','.join(['%s'] * len(args)) + ')', *params)
            conn.execute('reset role')
            return value

    def reject(action, fragment=''):
        try:
            with conn.transaction():
                result = action()
        except psycopg.Error as exc:
            if exc.sqlstate not in ('P0001', '42501', '28000'):
                raise
            assert fragment in exc.diag.message_primary, exc.diag.message_primary
            return
        assert isinstance(result, dict) and result.get('ok') is False and fragment in result['message'], result

    key = uuid.uuid4().hex[:12]
    token, pin = uuid.uuid4().hex * 2, '5947'
    role, user, partner = [uuid.uuid4() for _ in range(3)]
    today = one("select (now() at time zone 'Asia/Seoul')::date")
    mfg = today - timedelta(days=2)
    conn.execute("update public.app_config set value=extensions.crypt(%s,extensions.gen_salt('bf')) where key='label_print_pin_hash'", (pin,))
    conn.execute("insert into public.erp_roles(id,code,name) values(%s,%s,'Merge QA')", (role, 'qa_merge_'+key))
    conn.execute("insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(%s,%s,'Merge QA','unused',%s)", (user, 'qa_'+key, role))
    for menu in ['pda', 'production', 'transactions', 'stock', 'label']:
        conn.execute("insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete) values(%s,%s,true,true,true,true)", (role, menu))
    conn.execute("insert into public.erp_user_sessions(token_hash,user_id,expires_at) values(encode(extensions.digest(%s,'sha256'),'hex'),%s,now()+interval '1 hour')", (token, user))
    conn.execute("insert into public.business_partners(id,code,name,trade_type) values(%s,%s,%s,'매출')", (partner, 'QM'+key.upper(), 'qa_partner_'+key))
    conn.execute("insert into public.app_data(key,payload) values('workOrders','[]') on conflict do nothing")
    product, product_id = 'QA 후지 '+key, 'qa_product_'+key
    conn.execute("update public.app_data set payload=payload||%s where key='labelProducts'",
                 (Jsonb([dict(id=product_id, name=product, packunit='1KG', taxType='면세')]),))

    def produce(weights, specs=None):
        oid = 'wo_qa_'+uuid.uuid4().hex
        order = dict(id=oid, date=mfg.isoformat(), title='QA 작업지시', product=product, labelProductId=product_id,
                     inputWeight=100, inputBoxCount=5, weight=0, lot='QA-'+key, origin='국내산', packunit='1KG',
                     grade='', mfgdate=mfg.isoformat(), expdate=(mfg+timedelta(days=365)).isoformat(),
                     temptype='냉동', sourceStock=dict(key='qa_'+oid, product='QA 원료', price=1000,
                                                    stock=100, origin='국내산', lot='RAW-'+oid))
        logs = []
        for i, weight in enumerate(weights):
            snap = dict(order, weight=weight, useSpec=specs[i] if specs else '잡채')
            log = dict(id='label_qa_'+uuid.uuid4().hex, code='DB'+mfg.strftime('%y%m%d')+'1200-A'+uuid.uuid4().hex[:5].upper(),
                       workOrderId=oid, labelWeight=weight, product=product, lot=order['lot'], status='active',
                       workOrderSnapshot=snap, sizeKey='7x10', printedAt=order['date']+'T03:00:00Z')
            conn.execute('insert into label_print_private.outer_print_logs(id,work_order_id,code,data) values(%s,%s,%s,%s)',
                         (log['id'], oid, log['code'], Jsonb(log)))
            logs.append(log)
        conn.execute("update public.app_data set payload=payload||%s where key='workOrders'", (Jsonb([order]),))
        pid = rpc('dbmt_label_complete_production_reviewed', pin, oid, [log['id'] for log in logs], None)['productionId']
        return pid, logs

    def lookup(code):
        return rpc('dbmt_pda_lookup', token, code)['item']

    def printed(code):
        return one('select pda_private.print_code(%s)', code)

    def split(code, weights, location=FACTORY):
        return rpc('dbmt_label_weight_split', None, token, uuid.uuid4(), code, lookup(code)['revision'], location, weights)

    def scan(code):
        return dict(barcode=printed(code), revision=lookup(code)['revision'])

    def move(items, origin=FACTORY, destination=WAREHOUSE, date=today):
        return rpc('dbmt_pda_transfer', token, uuid.uuid4(), origin, destination, date, items, 'QA')

    def ship(items, location=FACTORY):
        return rpc('dbmt_pda_commit', token, uuid.uuid4(), 'outbound', location, partner, today, items, 'QA')

    pid, logs = produce([3.25, 6.75, 8, 2])
    a, b, c, d = [log['code'] for log in logs]
    source = lookup(a)['stockRowId']

    def journal():
        return one('select raw from public.production_entries where id=%s', pid)

    def balance(site=FACTORY):
        return conn.execute('select pda_private.balance(%s,%s), pda_private.product_transfer_box_balance(%s,%s)',
                            (source, site, source, site)).fetchone()

    def arrival(site=FACTORY, date=''):
        return conn.execute('select kg,boxes from pda_private.erp_transfer_arrival_limits(%s,%s,%s,%s)',
                            (source, site, today, date)).fetchone()

    def choice(code, site=FACTORY):
        result = rpc('dbmt_label_merge_search', None, token, printed(code), site, '', 0)
        assert result['count'] == 1
        row = result['rows'][0]
        assert row['code'] == code and row['mergeKey']
        return {k: row[k] for k in ('code', 'revision', 'weight', 'mergeKey')}

    def merge(items, request=None, site=FACTORY, session=token):
        return rpc('dbmt_label_weight_merge', pin if session is None else None, session,
                   request or uuid.uuid4(), site, items)

    def history(request=None, kind='merge'):
        return rpc('dbmt_label_'+kind+'_history', None, token, request)['rows']

    original = journal()
    assert balance() == arrival() == (20, 4)
    items = [choice(a), choice(b)]
    assert items[0]['mergeKey'] == items[1]['mergeKey']
    assert rpc('dbmt_label_merge_search', pin, None, printed(a)[-6:], FACTORY, product, 0)['count'] >= 1
    assert not rpc('dbmt_label_merge_search', None, token, printed(a), FACTORY, 'NO MATCH', 0)['rows']
    reject(lambda: merge(items, session='invalid'))
    with conn.transaction(force_rollback=True):
        conn.execute("update erp_role_permissions set can_update=false where role_id=%s and menu_code='label'", (role,))
        reject(lambda: merge(items), '권한')
    for invalid in [[], items[:1], items*26, [items[0], {}], [items[1], dict(items[0], revision=42)],
                    [items[1], dict(items[0], weight=1)],
                    [items[0], dict(items[0], code=printed(a))], [items[1], dict(items[0], mergeKey='x'*32)]]:
        reject(lambda: merge(invalid))
    with conn.transaction(force_rollback=True):
        _, extra = produce([3, 7], specs=['잡채', '제육'])
        other, different = [choice(log['code']) for log in extra]
        reject(lambda: merge([items[0], other]), '생산일보')
        reject(lambda: merge([other, different]), '표시사항')
    with conn.transaction(force_rollback=True):
        prior = scan(a)
        move([prior], date=today-timedelta(days=1))
        reject(lambda: merge(items))
        # Same row and location, but different warehouse arrival days.
        move([scan(b)])
        reject(lambda: merge([choice(a, WAREHOUSE), choice(b, WAREHOUSE)], site=WAREHOUSE), '입고일')
    with conn.transaction(force_rollback=True):
        ship([scan(a)])
        reject(lambda: merge(items))
    assert balance() == (20, 4) and not lookup(a)['registered']
    print('PASS: stored role, count, duplicate, stale, wrong production/spec, site, arrival day and shipped guards')

    # Merge at the destination after transferring fresh boxes, using the label station PIN.
    with conn.transaction(force_rollback=True):
        move([scan(c), scan(d)])
        combined = merge([choice(c, WAREHOUSE), choice(d, WAREHOUSE)], site=WAREHOUSE, session=None)
        assert combined['transaction']['stockArrivalDate'] == today.isoformat()
        assert balance(WAREHOUSE) == arrival(WAREHOUSE, today.isoformat()) == (10, 1)
        move([scan(combined['mergedCode'])], WAREHOUSE, FACTORY)
        assert balance() == (20, 3) and balance(WAREHOUSE) == (0, 0)
    print('PASS: destination merge, warehouse box and arrival check, new barcode reverse transfer')

    with conn.transaction(force_rollback=True):
        old_split = split(c, [2, 6])
        assert balance() == arrival() == (20, 5)
        selected = [choice(log['code']) for log in old_split['labels']] + [choice(d)]
        joined = merge(selected)
        assert joined['transaction']['boxCount'] == -2
        assert balance() == arrival() == (20, 3)
        assert not history(old_split['requestId'], 'weight')[0]['labels']
        again = split(joined['mergedCode'], [2, 8])
        assert not history(joined['requestId'])[0]['labels']
        assert balance() == arrival() == (20, 4)
        assert [lookup(l['code'])['weight'] for l in again['labels']] == [2, 8]
        assert journal() == original
    print('PASS: original split, merge of two split leaves plus ordinary label, resplit and retirement history')

    with conn.transaction(force_rollback=True):
        pair = merge(items)
        second = merge([choice(pair['mergedCode']), choice(c), choice(d)])
        assert second['weight'] == 20 and balance() == arrival() == (20, 1)
        assert not history(pair['requestId'])[0]['labels']
        reject(lambda: lookup(pair['mergedCode']), '중량합치기')
        ship([scan(second['mergedCode'])])
        assert balance() == arrival() == (0, 0) and journal() == original
    with conn.transaction(force_rollback=True):
        _, bulk = produce([1] * 50)
        batch = merge([choice(log['code']) for log in bulk])
        assert batch['weight'] == 50 and batch['transaction']['boxCount'] == -49
        assert lookup(printed(batch['mergedCode']))['weight'] == 50
    print('PASS: remerge, final factory shipment, 50 cartons to one with no KG change')

    request = uuid.uuid4()
    before = [scan(a), scan(b)]
    result = merge(items, request)
    assert result['ok']
    code = result['mergedCode']
    assert code not in [log['code'] for log in logs]
    assert result['weight'] == 10 and result['requestId'] == str(request)
    assert [r['code'] for r in result['inputs']] == [a, b]
    assert result['labels'][0]['mergeParentIds'] == [l['id'] for l in logs[:2]]
    assert result['labels'][0]['workOrderSnapshot'] == dict(logs[0]['workOrderSnapshot'], weight=10)
    assert lookup(printed(code))['stockRowId'] == source and lookup(code)['weight'] == 10
    assert history(request)[0]['labels'] == result['labels']
    assert not history(request, 'weight')
    assert balance() == arrival() == (20, 3)
    assert journal() == original
    assert merge(items, request)['alreadySaved']
    reject(lambda: merge(items, request, session=None))
    reject(lambda: merge(items[::-1], request))
    reject(lambda: merge(items))
    for raw, stale in zip([a, b], before):
        reject(lambda: lookup(raw), '중량합치기')
        reject(lambda: lookup(printed(raw)), '중량합치기')
        reject(lambda: move([stale]))
        reject(lambda: ship([stale]))
        assert not rpc('dbmt_label_weight_search', None, token, printed(raw), FACTORY, '', 0)['rows']
    reject(lambda: conn.execute("update label_print_private.outer_print_logs set data=data||'{\"reprintCount\":1}' where code=%s", (a,)), '중량합치기')
    assert [one('select data from label_print_private.outer_print_logs where id=%s', l['id']) for l in logs] == logs
    tx = result['transaction']
    assert tx['stockRowId'] == source and tx['_labelWeightMergeId'] == tx['_labelWeightSplitId'] == str(request)
    assert conn.execute("select weight,amount,(raw->>'boxCount')::int from transactions where raw->>'_labelWeightMergeId'=%s",
                        (str(request),)).fetchall() == [(0, 0, -1)]
    reject(lambda: rpc('dbmt_erp_save_transactions', token, [], [tx['id']]))
    assert one("select count(*) from change_logs where payload->>'requestId'=%s and entity='라벨 중량합치기'", str(request)) == 1
    print('PASS: exact replay, original code retirement, immutable outer logs, single zero-KG adjustment, history and audit')

    move([scan(code)])
    assert balance() == (10, 2) and balance(WAREHOUSE) == (10, 1)
    assert lookup(code)['location'] == WAREHOUSE
    ship([scan(code)], WAREHOUSE)
    assert lookup(code)['state'] == 'shipped' and balance(WAREHOUSE) == (0, 0)
    assert not history(request)[0]['labels']
    assert not rpc('dbmt_label_weight_search', None, token, printed(code), WAREHOUSE, '', 0)['rows']
    reject(lambda: ship([scan(code)], WAREHOUSE))
    assert balance() == (10, 2) and journal() == original
    conn.execute('set constraints all immediate')
    print('PASS: PDA outbound and transfer from new printed code, no duplicate shipment or production change')


if __name__ == '__main__':
    if os.getenv('PGHOST') != '127.0.0.1' or not os.getenv('PGDATABASE', '').lower().endswith(('qa', 'test')):
        raise SystemExit('Local QA database required.')
    with psycopg.connect(host='127.0.0.1', hostaddr='127.0.0.1', dbname=os.environ['PGDATABASE']) as db:
        with db.transaction(force_rollback=True):
            if not db.execute("select to_regprocedure('public.dbmt_label_weight_merge(text,text,uuid,text,jsonb)')").fetchone()[0]:
                for suffix in ('label_merge_box_balance', 'label_weight_merge'):
                    path, = SQL.glob('*_'+suffix+'.sql')
                    db.execute(path.read_text('utf-8-sig'))
            check(db)
    print('ROLLED BACK: local fixtures and migrations')
