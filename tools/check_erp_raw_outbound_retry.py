"""Exercise ERP sale retries inside the caller's rollback-only PDA fixture."""
import uuid

import psycopg
from psycopg.types.json import Jsonb


def check(conn, token, row):
    request_id = uuid.uuid4()
    sale_id = f'tx_rawout_{request_id}_1'
    line = {key: row[key] for key in (
        'date', 'stockRowId', 'product', 'lot', 'stockLocation', 'stockUnitPrice',
        'origin', 'packunit', 'trader', 'price') if key in row}
    line.update(id=sale_id, type='출고', weight=1.01, boxCount=1,
                price=100, amount=101, _isUser=True)

    def submit(lines, key=request_id):
        return conn.execute('select public.dbmt_erp_create_outbound_batch(%s,%s,%s)',
                            (token, key, Jsonb(lines))).fetchone()[0]

    def save(rows, deletes):
        return conn.execute('select public.dbmt_erp_save_transactions(%s,%s,%s)',
                            (token, Jsonb(rows), Jsonb(deletes))).fetchone()[0]

    def reject(call, expected):
        try:
            with conn.transaction():
                call()
        except psycopg.Error as exc:
            assert expected in exc.diag.message_primary, exc.diag.message_primary
        else:
            raise AssertionError(expected)

    with conn.transaction(force_rollback=True):
        conn.execute('set local role anon')
        original = submit([line])
        assert original['ok'] and not original['alreadySaved']
        assert original['transactionIds'] == [sale_id] and len(original['rows']) == 1
        first = original['rows'][0]
        assert first['_erpRawOutbound'] and first['weight'] == 1.01
        retry = submit([line])
        assert retry == dict(original, alreadySaved=True)
        reject(lambda: submit([dict(line, amount=102)]), '같은 요청번호')
        second = save([dict(first, weight=1.11, amount=111)], [])['updatedErpRawShipments'][0]
        assert second['_erpRawOutboundRevision'] > first['_erpRawOutboundRevision']
        assert submit([line])['rows'] == [second]
        assert save([], [sale_id])['ok']
        cancelled = submit([line])
        assert cancelled['alreadySaved'] and cancelled['rows'] == [] and cancelled['transactionIds'] == [sale_id]
        another_id = uuid.uuid4()
        another = dict(line, id=f'tx_rawout_{another_id}_1')
        reject(lambda: submit([dict(another, weight=0, amount=0)], another_id), '합계 중량')
        reject(lambda: submit([dict(another, price=-1)], another_id), '단가')
        # The valid request can still use the same key after a rejected attempt.
        assert submit([another], another_id)['ok']
    print('PASS: anonymous RPC sale retry, payload collision, edit and deletion replay, validation recovery')
