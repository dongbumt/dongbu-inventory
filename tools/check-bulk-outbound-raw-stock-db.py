"""Check ERP raw KG/box posting with real barcode flows in a rolled-back transaction."""
import ast
import os
import uuid
from pathlib import Path

import psycopg
from check_erp_raw_outbound_retry import check as check_retry

ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / 'supabase/migrations/20261202083042_erp_raw_manual_outbound.sql'


def receipt_fixture():
    path = ROOT / 'tools/check-pda-receipts-db.py'
    tree = ast.parse(path.read_text(encoding='utf-8'))
    names = {'check', 'ROOT', 'MIGRATION'}
    body = [node for node in tree.body if isinstance(node, (ast.Import, ast.ImportFrom))
            or isinstance(node, ast.FunctionDef) and node.name in names
            or isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in names for t in node.targets)]
    scope = {'__file__': str(path)}
    exec(compile(ast.Module(body=body, type_ignores=[]), path, 'exec'), scope)
    return scope['check']


def check_availability(conn, fixture):
    rpc, reject, commit = (fixture[key] for key in ('rpc', 'reject', 'commit'))
    codes, token, role, receipt = (fixture[key] for key in ('codes', 'token', 'role', 'row'))

    def adjust_weight(row, weight):
        return rpc('dbmt_erp_save_transactions', token, [dict(row, weight=weight)], [])['updatedRawReceipts'][0]

    def receive(codes):
        saved = commit('inbound', codes)
        transaction_id = saved['items'][0]['transactionId']
        return conn.execute('select raw from public.transactions where id=%s', (transaction_id,)).fetchone()[0]

    def read(sources, session=token):
        return rpc('dbmt_erp_get_bulk_outbound_raw_stock', session, sources)

    def movement(source, weight, transaction_type='출고'):
        return {key: source[key] for key in ('product', 'lot', 'origin', 'packunit', 'stockRowId', 'stockLocation') if key in source} | {
            'id': 'qa_bulk_' + uuid.uuid4().hex, 'date': '2026-11-10', 'type': transaction_type,
            'weight': weight, 'boxCount': 0, 'price': 4400, 'amount': round(weight * 4400),
            'stockUnitPrice': 4400, '_isUser': True,
        }

    short = adjust_weight(receipt, 333.4)  # 341.40 KG still reserved in 20 scans.
    extra = adjust_weight(receive(codes[20:22]), 55.56)  # 34.14 KG reserved in two scans.
    split = adjust_weight(receive(codes[22:23]), 23.07)  # 17.07 KG reserved in one scan.
    move = dict(movement(split, 2, '재고이동'), fromLocation='가공장', toLocation='물류창고')
    assert rpc('dbmt_erp_save_transactions', token, [move], [])['ok']

    ordinary = movement(split, 4, '입고')
    ordinary['stockRowId'] = 'stock_qa_ordinary_' + uuid.uuid4().hex
    assert rpc('dbmt_erp_save_transactions', token, [ordinary], [])['ok']
    cancelled = receive(codes[23:24])
    assert rpc('dbmt_erp_save_transactions', token, [], [cancelled['id']])['ok']

    request = [{'stockRowId': row['stockRowId']} for row in (short, extra, split, ordinary, cancelled)]
    request += [
        {'stockRowId': split['stockRowId'], 'stockLocation': ' 물류창고 '},
        {'stockRowId': split['stockRowId'], 'stockLocation': '가공장'},
        {'stockRowId': short['stockRowId'], 'stockLocation': '물류창고'},
        {'stockRowId': short['stockRowId'], 'stockLocation': '미등록 창고'},
        {'stockRowId': 'unregistered-' + uuid.uuid4().hex},
    ]

    readback = read(request)
    assert readback['ok'] and all(row['isPdaRaw'] and row['reservedBoxes']==0 and row['availableWeight']==row['bookWeight'] for row in readback['rows'])
    rows = {(row['stockRowId'], row['stockLocation']): (row['bookWeight'], row['linkedBoxes']) for row in readback['rows']}
    assert len(readback['rows']) == len(rows) == 4
    assert rows == {
        (short['stockRowId'], '가공장'): (333.4, 20),
        (extra['stockRowId'], '가공장'): (55.56, 2),
        (split['stockRowId'], '가공장'): (21.07, 1),
        (split['stockRowId'], '물류창고'): (2, 0),
    }, rows
    assert read([]) == {'ok': True, 'rows': []}
    assert read(request, 'invalid-session')['code'] == 'session_expired'
    check_retry(conn, token, short)
    with conn.transaction(force_rollback=True):
        conn.execute("update public.erp_role_permissions set can_view=false,can_create=false where role_id=%s and menu_code='pda'", (role,))
        assert read(request) == readback
    for permission in ('can_view', 'can_create'):
        with conn.transaction(force_rollback=True):
            conn.execute(f"update public.erp_role_permissions set {permission}=false,can_update=false where role_id=%s and menu_code='transactions'", (role,))
            denied = read(request)
            assert denied['code'] == 'permission_denied' and 'rows' not in denied
    reject(lambda: read({}), '올바른 목록')
    reject(lambda: read([{'stockRowId': 1}]), '올바른 목록')
    reject(lambda: read([request[0]] * 501), '500건')

    def write(rows, deletes=None):
        return rpc('dbmt_erp_save_transactions',token,rows,deletes or [])

    def state(source):
        value=read([{'stockRowId':source['stockRowId']}])['rows'][0]
        return value['bookWeight'],value['bookBoxes'],value['linkedBoxes']

    def linked(sale):
        return conn.execute("select p.barcode from pda_private.erp_raw_outbound_packages a join pda_private.raw_packages p on p.id=a.package_id where sale_id=%s order by p.id",(sale['id'],)).fetchall()

    with conn.transaction(force_rollback=True):
        # Negative KG is independent from three unscanned/unknown/explicit
        # count cases. Later real PDA shipments still use their exact barcode.
        sale=dict(movement(short,360),boxCount=21)
        invalid=dict(movement(extra,3),lot='wrong')
        reject(lambda:write([sale,invalid]),'이력번호')
        assert state(short)==(333.4,20,20)
        with conn.transaction(force_rollback=True):
            conn.execute("update public.erp_role_permissions set can_create=false where role_id=%s and menu_code='transactions'",(role,))
            assert write([sale])['ok'] is False
        saved=write([sale])['updatedErpRawShipments'][0]
        assert saved['_erpRawOutbound'] and saved['_erpRawOutboundRevision']==1
        assert state(short)==(-26.6,-1,0) and len(linked(saved))==20
        with conn.transaction(force_rollback=True):
            conn.execute("insert into erp_role_permissions(role_id,menu_code,can_view,can_update) values(%s,'stock',true,true) on conflict(role_id,menu_code) do update set can_update=true",(role,))
            correction=dict(movement(short,0),id='qa_adjust_'+uuid.uuid4().hex,stockBefore=-26.6,stockActual=0)
            assert rpc('dbmt_erp_save_stock_adjust',token,correction)['ok'] and state(short)==(0,-1,0)
            baseline=dict(movement(short,0,'박스기준'),_isBoxBaseline=True,boxCountAfter=4)
            assert write([baseline])['ok'] and state(short)==(0,4,0)
            note_edit=write([dict(saved,note='실사 후 메모 수정')])['updatedErpRawShipments'][0]
            assert note_edit['_erpRawOutboundPostedAt']==saved['_erpRawOutboundPostedAt'] and state(short)==(0,4,0)
        assert write([sale])['updatedErpRawShipments'][0]['_erpRawOutboundRevision']==1
        reject(lambda:commit('outbound',codes[:1]),'이미 출고')
        edited=write([dict(saved,weight=300,amount=1320000,boxCount=18)])['updatedErpRawShipments'][0]
        assert edited['_erpRawOutboundRevision']==2 and state(short)==(33.4,2,2)
        reject(lambda:write([dict(saved,note='stale')]),'다른 사용자가')
        available_code=conn.execute("select barcode from pda_private.raw_packages where source_id=%s and state='in_stock' order by id limit 1",(short['stockRowId'],)).fetchone()[0]
        assert commit('outbound',[available_code])['ok']
        assert write([],[saved['id']])['ok'] and state(short)==(316.33,19,19)
        assert not linked(saved)
        reject(lambda:write([sale]),'이미 삭제')

    with conn.transaction(force_rollback=True):
        zero=dict(movement(short,337.4),boxCount=0)
        unknown=dict(movement(extra,2),boxCount=None)
        assert len(write([zero,unknown])['updatedErpRawShipments'])==2
        assert state(short)==(-4,20,20) and state(extra)==(53.56,None,2)
        assert not linked(zero) and not linked(unknown)
        assert commit('outbound',[codes[0]])['ok']
        assert state(short)==(-21.07,19,19)
        conn.execute("insert into erp_role_permissions(role_id,menu_code,can_view,can_update) values(%s,'stock',true,true) on conflict(role_id,menu_code) do update set can_update=true",(role,))
        correction=dict(movement(short,0),id='qa_adjust_'+uuid.uuid4().hex,stockBefore=-21.07,stockActual=0)
        assert rpc('dbmt_erp_save_stock_adjust',token,correction)['ok']
        baseline=dict(movement(short,0,'박스기준'),_isBoxBaseline=True,boxCountAfter=19)
        assert write([baseline])['ok'] and state(short)==(0,19,19)

    # Reproduce 75.70 kg / 3 cartons, with 72.57 kg in three physical
    # barcodes, including a 43.25 kg / zero-box residual source.
    prefix='0760760022400460'
    serial=uuid.uuid4().int%900000
    make_code=lambda kg,offset: prefix+str(kg).zfill(4)+str(serial+offset).zfill(6)
    ca,cb,cc,cd=[make_code(kg,i) for i,kg in enumerate([1707,2204,2499,2554])]
    with conn.transaction(force_rollback=True):
        # A non-PDA ERP original can acquire a barcode later. A memo edit of
        # an older, already-posted sale must not claim a newly bound carton.
        bound=dict(movement(extra,90,'입고'),stockRowId='qa_bound_'+uuid.uuid4().hex,
                   labelProductId=fixture['pid'],boxCount=4,price=4400,amount=396000)
        assert write([bound])['ok']
        legacy=dict(movement(bound,10),boxCount=1)
        assert write([legacy])['ok'] and not read([{'stockRowId':bound['stockRowId']}])['rows']
        assert commit('inbound',[ca],source=bound['stockRowId'])['ok']
        assert state(bound)==(80,3,1)
        old=conn.execute('select raw from public.transactions where id=%s',(legacy['id'],)).fetchone()[0]
        adopted=write([dict(old,note='확인')])['updatedErpRawShipments'][0]
        assert state(bound)==(80,3,1) and not linked(adopted)
        updated=write([dict(adopted,boxCount=2)])['updatedErpRawShipments'][0]
        assert state(bound)==(80,2,0) and len(linked(updated))==1
        assert write([],[updated['id']])['ok'] and state(bound)==(90,4,1)
        reject(lambda:write([dict(movement(ordinary,30),erpRawOutbound=True)]),'입고원본')
        reject(lambda:write([dict(movement(extra,100,'재고이동'),fromLocation='가공장',toLocation='물류창고')]),'PDA 원료육 박스')
        print('PASS: ordinary receipt with later bound barcode, historical note-only and box corrections, ordinary/PDA-transfer guard isolation')
    loose=adjust_weight(receive([ca]),60.32)
    assert commit('outbound',[ca])['ok']
    a=adjust_weight(receive([cb,cc]),6.91)
    b=receive([cd])
    assert [state(x) for x in [loose,a,b]]==[(43.25,0,0),(6.91,2,2),(25.54,1,1)]
    sales=[dict(movement(x,kg),boxCount=boxes) for x,kg,boxes in [(loose,43.25,0),(a,6.91,2),(b,25.54,1)]]
    assert len(write(sales)['updatedErpRawShipments'])==3
    assert [state(x) for x in [loose,a,b]]==[(0,0,0)]*3
    assert [len(linked(x)) for x in sales]==[0,2,1]
    reject(lambda:commit('outbound',[cb]),'이미 출고')
    assert write([],[s['id'] for s in sales])['ok']
    carton_only=dict(movement(a,0),boxCount=2)
    assert write([carton_only,movement(loose,1)])['ok'] and state(a)==(6.91,0,0)
    print('PASS: 75.70KG/3-box group against 72.57KG scans, zero-box remainder, carton-only component, negative books, revisions, barcode reuse prevention, restore/delete, later PDA shipment and stocktaking')


with psycopg.connect('', sslmode='require', connect_timeout=20, application_name='dbmt_bulk_outbound_qa') as conn:
    try:
        conn.execute('set local role postgres')
        conn.execute("set local lock_timeout='5s'")
        conn.execute("set local statement_timeout='60s'")
        if os.environ.get('DBMT_BULK_OUTBOUND_RAW_STOCK_DEPLOYED') != '1':
            conn.execute((ROOT/'supabase/migrations/20261202083016_erp_idempotent_raw_outbound_batches.sql').read_text(encoding='utf-8'))
            conn.execute(MIGRATION.read_text(encoding='utf-8'))
        receipt_fixture()(conn, check_availability)
    finally:
        conn.rollback()
        print('All DDL and fixtures rolled back.')
