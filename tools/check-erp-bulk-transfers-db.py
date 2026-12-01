"""Exercise ERP bulk stock transfers against the linked DB with test data rolled back."""
import os
from pathlib import Path
import sys
import uuid

import psycopg
from psycopg.types.json import Jsonb


def check(conn):
    tag = 'qa_transfer_' + uuid.uuid4().hex[:12]
    token = uuid.uuid4().hex * 2
    role = conn.execute("insert into erp_roles(code,name) values (%s,'Bulk transfer QA') returning id", (tag,)).fetchone()[0]
    conn.execute("insert into erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete) values(%s,'transactions',true,true,true,true)", (role,))
    actor = conn.execute("insert into erp_users(login_id,display_name,password_hash,role_id) values(%s,'Bulk transfer QA','QA',%s) returning id", (tag,role)).fetchone()[0]
    conn.execute("insert into erp_user_sessions(token_hash,user_id,expires_at) values (encode(extensions.digest(%s,'sha256'),'hex'),%s,now()+interval '10 min')", (token,actor))

    def rpc(name, *args):
        with conn.transaction():
            conn.execute('set local role anon')
            payload = [Jsonb(v) if isinstance(v, list) else v for v in args]
            result = conn.execute('select public.' + name + '(' + ','.join(['%s']*len(args)) + ')', payload).fetchone()[0]
            conn.execute('set local role postgres')
            return result

    def save(entries, key=None, revision=None):
        return rpc('dbmt_erp_save_stock_transfer_batch', token, key or uuid.uuid4(), entries, revision)

    def rejects(entries, fragment, *args):
        try:
            save(entries, *args)
        except psycopg.Error as error:
            assert fragment in error.diag.message_primary, error.diag.message_primary
        else:
            raise AssertionError('Unexpected acceptance: ' + fragment)

    def source(suffix, qty, boxes):
        return dict(id=tag+'_in_'+suffix, type='입고', date='2026-11-25', product=tag+suffix,
                    stockRowId=tag+suffix, lot=tag, origin='미국산', stockLocation='가공장',
                    price=5000, weight=qty, amount=qty*5000, boxCount=boxes)

    def transfer(s, qty, boxes, **changes):
        entry = dict(id=tag+'_'+uuid.uuid4().hex, type='재고이동', date='2026-11-26', product=s['product'],
                     stockRowId=s['stockRowId'], origin='미국산', lot=tag, price=5000, stockUnitPrice=5000,
                     weight=qty, amount=qty*5000, boxCount=boxes, sourceStockKey='row|'+s['stockRowId']+'|가공장',
                     stockLocation='가공장', fromLocation='가공장', toLocation='물류창고(동부축산)', _isUser=True)
        return dict(entry, **changes)

    one, two, old = source('A',10,2),source('B',12,None),source('C',8,3)
    two['brand']='현재 브랜드'
    old['stockRowId']=''
    assert rpc('dbmt_erp_save_transactions',token,[one,two,old],[])['ok']
    a,b=transfer(one,5,1),transfer(two,6,None)
    with psycopg.connect(sslmode='require',connect_timeout=20) as writer:
        writer.execute('set local role postgres')
        writer.execute("set local lock_timeout='1s'")
        # The lock held by a concurrent ordinary legacy posting, without
        # writing or committing any business rows on that connection.
        writer.execute('lock table public.transactions in row exclusive mode')
        rejects([a,b], '다른 재고를 저장 중')
    rejects([a,dict(b,weight=13)], '중량이 부족')
    assert not conn.execute('select 1 from transactions where id=%s',(a['id'],)).fetchone()
    rejects([dict(a,boxCount=3)], '박스수')
    baseline=dict(a,id=tag+'_count',type='박스기준',date='2026-11-28',boxCountAfter=20,weight=0)
    conn.execute("""insert into public.transactions(id,date,type,product,lot,weight,stock_location,raw)
                    values(%s,'2026-11-28','박스기준',%s,%s,0,'가공장',%s)""",
                 (baseline['id'],one['product'],tag,Jsonb(baseline)))
    assert conn.execute("select pda_private.product_transfer_box_balance(%s,'가공장')", (one['stockRowId'],)).fetchone()[0]==20
    rejects([dict(a,boxCount=5)], '이동일 이후 재고 박스수')
    rejects([dict(a,date='2026-11-24')], '중량이 부족')
    rejects([a,dict(a,id=tag+'copy')], '중복')
    rejects([dict(a,toLocation='가공장')], '서로 다른')
    rejects([dict(a,_pdaRequestId=str(uuid.uuid4()))], '확인')
    conn.execute("insert into pda_private.raw_packages(id,barcode,parsed,product_id,snapshot,weight,source_id,state,location,work_date) values(%s,%s,'{}',%s,'{}',8,%s,'in_stock','가공장',current_date)", (tag,tag,tag,one['stockRowId']))
    rejects([a], 'PDA')
    conn.execute("delete from pda_private.raw_packages where id=%s",(tag,))

    key=uuid.uuid4()
    b.update(price=1234,stockUnitPrice=1234,amount=7404,brand='이전 브랜드')
    response=save([a,b],key)
    assert response['ok'] and not response['alreadySaved'] and response['transactions']==2
    assert [r['id'] for r in response['rows']]==[a['id'],b['id']]
    assert response['rows'][0]['transferBatchId']==str(key) and '_serverAudit' in response['rows'][0]
    assert response['rows'][1]['price']==5000 and response['rows'][1]['amount']==30000
    assert response['rows'][1]['brand']=='현재 브랜드'
    assert conn.execute("select pda_private.balance(%s,'가공장'),pda_private.balance(%s,'물류창고(동부축산)')", (one['stockRowId'],one['stockRowId'])).fetchone()==(5,5)
    rejects([transfer(one,6,1)], '중량이 부족')
    assert save([a,b],key)['alreadySaved']
    rejects([dict(a,weight=1),b],'요청번호',key)
    assert rpc('dbmt_erp_save_transactions',token,[dict(response['rows'][0],note='수정')],[b['id']])['ok']
    replay=save([a,b],key)
    assert replay['transactions']==2 and replay['alreadySaved'] and len(replay['rows'])==1
    assert replay['rows'][0]['note']=='수정'

    snapshot=rpc('dbmt_erp_get_transfer_legacy_snapshot',token)
    legacy=transfer(old,3,1,transferSourceLedgerKey=old['product']+'||'+tag+'|미국산|5000||가공장')
    assert snapshot['ok'] and any(t['id']==old['id'] for t in snapshot['transactions'])
    rejects([legacy], '원본 재고가 변경')
    legacy_key=uuid.uuid4()
    assert save([legacy],legacy_key,snapshot['legacyRevision'])['ok']
    rejects([dict(legacy,id=tag+'stale')], '원본 재고가 변경',None,snapshot['legacyRevision'])
    assert save([legacy],legacy_key,snapshot['legacyRevision'])['alreadySaved']
    conn.execute("update erp_role_permissions set can_create=false where role_id=%s and menu_code='transactions'", (role,))
    assert not save([a,b],key)['ok']
    assert not rpc('dbmt_erp_save_stock_transfer_batch','bad',key,[a],None)['ok']


if __name__=='__main__':
    if 'hdwjwtmbsxfjrlvicgnn' not in os.environ.get('PGUSER',''):
        raise RuntimeError('Expected the linked ERP database')
    with psycopg.connect(sslmode='require',connect_timeout=20,autocommit=True) as c:
        with c.transaction(force_rollback=True):
            c.execute('set local role postgres')
            if '--deployed' not in sys.argv:
                c.execute((Path(__file__).resolve().parents[1]/'supabase/migrations/20261201074654_erp_bulk_stock_transfers.sql').read_text(encoding='utf-8'))
            check(c)
    print('Bulk transfer DB checks passed. All test data rolled back.')
