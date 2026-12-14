"""Verify the management RPCs with a temporary user and fixtures. Everything rolls back."""
import argparse
import time
import uuid
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb


def check(conn):
    uid = uuid.uuid4().hex[:12]
    role = conn.execute("insert into public.erp_roles(code,name) values(%s,'Welstory QA') returning id", ('qa_ws_'+uid,)).fetchone()[0]
    actor = conn.execute("insert into public.erp_users(login_id,display_name,password_hash,role_id) values(%s,'Welstory QA','test',%s) returning id",
                         ('qa_ws_'+uid, role)).fetchone()[0]
    token = uuid.uuid4().hex + uuid.uuid4().hex
    conn.execute("insert into public.erp_user_sessions(token_hash,user_id,expires_at) values(encode(extensions.digest(%s,'sha256'),'hex'),%s,now()+interval '1 hour')", (token, actor))

    def rpc(name, *args):
        with conn.transaction():
            conn.execute('set local role anon')
            value = conn.execute('select public.dbmt_erp_'+name+'('+','.join(['%s']*len(args))+')',
                                 tuple(Jsonb(v) if isinstance(v, (list,dict)) else v for v in args)).fetchone()[0]
            conn.execute('set local role postgres')
            return value

    def reject(fn, reason):
        try:
            fn()
        except psycopg.Error as exc:
            assert reason in exc.diag.message_primary, exc.diag.message_primary
        else:
            raise AssertionError('Expected rejection: '+reason)

    assert rpc('get_welstory_management', 'bad')['code']=='session_expired'
    assert rpc('get_welstory_management', None)['code']=='session_expired'
    assert rpc('get_welstory_presets', token)['code']=='permission_denied'
    assert rpc('get_welstory_management', token)['code']=='permission_denied'
    conn.execute("insert into public.erp_role_permissions(role_id,menu_code,can_view) values(%s,'production',true)", (role,))
    assert rpc('get_welstory_presets', token)['ok']
    assert rpc('get_welstory_management', token)['code']=='permission_denied'
    with conn.transaction():
        conn.execute('set local role anon')
        assert conn.execute('select welstory_private.snapshot(%s,null)',(token,)).fetchone()[0] is None
        conn.execute('set local role postgres')
    conn.execute("insert into public.erp_role_permissions(role_id,menu_code,can_view) values(%s,'welstory_management',true)", (role,))
    customer = 'QA거래처'+uid
    def spec(trader, material, distribution):
        return conn.execute("insert into public.product_specs(trader,material,distribution,stock_qty,price_kg) values(%s,%s,%s,567,777) returning id",
                            (trader,material,distribution)).fetchone()[0]
    first = spec(customer,'목전지(갈비)','삼성웰스토리')
    second = spec('QA 거 래 처'+uid,'목전지(제육)','삼성 웰스토리')
    third = spec(customer,'기타','직납')
    raw_spec = spec(customer,'목전지 원물','삼성웰스토리')
    sku = 'wsm-product-'+uid
    product_name = 'QA 목전지 '+uid
    conn.execute("update public.app_data set payload=payload||%s where key='labelProducts'",
                 (Jsonb([dict(id=sku,name=product_name,kind='제품',brand='QA',secretCost=1234),
                        dict(id=sku+'raw',name=product_name,kind='원료육',brand='원물브랜드'),
                        dict(id=sku+'legacy',name=product_name),
                        dict(id=sku+'blank',name=product_name,kind=' '),
                        dict(id=sku+'inactive',name=product_name,kind='원료육',isActive=False),
                        dict(id=sku+'other',name=product_name,kind='부자재')]),))
    def write(item, preset, aliases, revision=0, product=sku):
        return rpc('save_welstory_mapping',token,item,product,preset,aliases,revision)
    def write_many(item, presets, aliases, revision=0, product=sku):
        return rpc('save_welstory_mapping_v2',token,item,product,presets,aliases,revision)
    rep = lambda item,name,rev: rpc('save_welstory_rep',token,item,name,rev)
    assert write(first,'푸드박스(갈비)',[])['code']=='permission_denied'
    assert write_many(first,['푸드박스(갈비)'],[])['code']=='permission_denied'
    conn.execute("update public.erp_role_permissions set can_view=false where menu_code='production' and role_id=%s", (role,))
    conn.execute("update public.erp_role_permissions set can_update=true where menu_code='welstory_management' and role_id=%s", (role,))
    reject(lambda:write(third,'푸드박스',[]),'삼성웰스토리 제품스펙')
    for suffix in ['inactive','other','unknown']:
        reject(lambda:write(raw_spec,'푸드박스',[],product=sku+suffix),'납품 품목')
    for rev,suffix in enumerate(['legacy','blank','raw']):
        assert write(raw_spec,'푸드박스(갈비)',[],rev,product=sku+suffix)['mapping_revision']==rev+1
    assert write(first,'푸드박스(갈비)',['푸드박스갈비'])['mapping_revision']==1
    reject(lambda:write(first,'푸드박스(갈비)',[]),'다른 사용자')
    reject(lambda:write(second,'푸드박스（갈비）',[]),'이미 사용')
    reject(lambda:write(second,'푸드박스(제육)',['푸드 박스갈비']),'이미 사용')
    reject(lambda:write(second,'푸드박스(제육)',['푸드 박스（제육）']),'중복')
    assert write(second,'푸드박스(제육)',['푸드박스제육'])['ok']
    assert rep(first,'담당 QA',0)['rep_revision']==1
    reject(lambda:rep(second,'이전 화면',0),'다른 사용자')
    assert rep(second,'담당 QA2',1)['ok']
    presets=rpc('get_welstory_presets',token)['presets']
    wanted=[p for p in presets if p['spec_id'] in (str(first),str(second))]
    assert len(wanted)==2 and all(set(p)=={'spec_id','trader','sales_product_id','sales_product_name','preset','aliases'} for p in wanted)

    source='qa_ws_source_'+uid
    production='qa_ws_prod_'+uid
    conn.execute("insert into public.production_entries(id,work_date,raw) values(%s,'2026-12-01',%s)",
                 (production,Jsonb(dict(id=production,outputs=[dict(product=product_name,stockRowId=source,qty=100)],inputs=[]))))
    def movement(suffix,kind,weight,product,client,**extras):
        record=dict(id='qa_ws_'+uid+suffix,date='2026-12-01',type=kind,product=product,trader=client,weight=weight)
        record.update(extras)
        conn.execute("insert into public.transactions(id,date,type,product,trader,weight,price,amount,raw) values(%s,%s,%s,%s,%s,%s,1234,9876,%s)",
                     (record['id'],record['date'],kind,product,client,weight,Jsonb(record)))
        return record['id']
    collect = [
        movement('_prod','생산입고',100,product_name,'개별 담당',labelProductId=sku,stockRowId=source,stockNote='푸드박스(갈비)',welstorySpecId=str(first),_prodId=production),
        movement('_ship','출고',70,product_name,'삼성(평택센터)',labelProductId=sku,stockRowId=source,stockNote='푸드박스(갈비)'),
        movement('_changed','출고',10,'원본과 다른 옛 이름','테스트 비공개 납품처',stockRowId=source),
        movement('_unassigned','출고',2,'다른 상품','삼성(광주센터)'),
        movement('_raw_in','입고',30,product_name,'원물 매입처',productId=sku+'raw',stockRowId=source+'raw',stockNote='푸드박스(갈비) 입고'),
        movement('_raw_out','출고',12,product_name,'삼성(평택센터)',productId=sku+'raw',stockRowId=source+'raw')]
    hidden=movement('_secret','출고',7,'비공개 제품','다른 거래처')
    edited=movement('_edited','입고',8,product_name,'원물 매입처',productId=sku,stockRowId=source+'edited',
                    stockNote='새 비고',_stockNoteEdited=True,_stockNoteBeforeEdit='',_welstorySpecIdBeforeEdit=str(first))
    conn.execute("update public.transactions set note='기존 입고 비고' where id=%s",(edited,))
    start=time.monotonic()
    snapshot=rpc('get_welstory_management',token)
    elapsed=time.monotonic()-start
    assert snapshot['ok']
    spec_map={s['id']:s for s in snapshot['specs']}
    assert str(third) not in spec_map
    assert all(spec_map[str(k)]['sales_rep']=='담당 QA2' and 'stock_qty' not in spec_map[str(k)] for k in [first,second])
    assert spec_map[str(first)]['price_kg']==777 and spec_map[str(first)]['aliases']==['푸드박스갈비']
    records={r['id']:r for r in snapshot['ledger']}
    assert all(i in records for i in collect) and hidden not in records
    assert records[collect[0]]['welstorySpecId']==str(first) and records[collect[0]]['stockNote']=='푸드박스(갈비)'
    assert records[edited]['_stockNoteEdited'] is True and records[edited]['_stockNoteBeforeEdit']==''
    assert records[edited]['stockNote']=='새 비고' and records[edited]['note']=='기존 입고 비고'
    assert records[edited]['_welstorySpecIdBeforeEdit']==str(first)
    assert records[collect[1]]['trader']=='삼성(평택센터)' and 'trader' not in records[collect[2]]
    assert spec_map[str(raw_spec)]['sales_product_id']==sku+'raw'
    assert records[collect[4]]['stockNote']=='푸드박스(갈비) 입고'
    assert all(records[i]['labelProductId']==sku+'raw' and records[i]['stockRowId']==source+'raw' for i in collect[4:])
    assert all('amount' not in records[i] and 'price' not in records[i] and '_serverAudit' not in records[i] for i in collect)
    catalog={p['id']:p for p in snapshot['products']}
    assert all(p['kind'] in ('제품','원료육') and 'secretCost' not in p for p in catalog.values())
    assert catalog[sku]['kind']=='제품' and catalog[sku+'raw']['brand']=='원물브랜드'
    assert all(catalog[sku+s]['kind']=='원료육' for s in ('raw','legacy','blank','inactive'))
    assert catalog[sku+'inactive']['isActive'] is False and sku+'other' not in catalog
    assert spec_map[str(first)]['presets']==['푸드박스(갈비)']
    with conn.transaction(force_rollback=True):
        other = spec(customer+'B','목전지(갈비)','삼성웰스토리')
        duplicate = spec(customer+' B','목전지(갈비) 2','삼성웰스토리')
        memos = ['푸드박스(갈비)','제육 큐브','세절, 5kg']
        assert write_many(other,memos,['푸드박스갈비'])['mapping_revision']==1
        reject(lambda:write_many(other,['제육','제 육'],[],1),'중복')
        reject(lambda:write_many(other,memos,['세절,5kg'],1),'중복')
        reject(lambda:write_many(other,[' '],[],1),'160자')
        reject(lambda:write_many(other,['x'*161],[],1),'160자')
        reject(lambda:write_many(other,[str(i) for i in range(41)],[],1),'40개')
        reject(lambda:write_many(other,[],[],0),'다른 사용자')
        reject(lambda:write_many(duplicate,['제육큐브'],[]),'이미 사용')
        reject(lambda:write(duplicate,'세절,5kg',[]),'이미 사용')
        reject(lambda:write(other,'단일 비고',[],1),'새로고침')
        saved = next(s for s in rpc('get_welstory_management',token)['specs'] if s['id']==str(other))
        assert saved['presets']==memos and saved['preset']==memos[0] and saved['aliases']==['푸드박스갈비']
        choices = [s for s in rpc('get_welstory_presets',token)['presets'] if s['spec_id']==str(other)]
        assert [s['preset'] for s in choices]==memos
        assert write_many(other,memos[1:],[],1)['mapping_revision']==2
        assert write_many(other,[],[],2,product='')['mapping_revision']==3
        assert not any(p['spec_id']==str(other) for p in rpc('get_welstory_presets',token)['presets'])
        assert write_many(other,memos,[],3)['mapping_revision']==4
        conn.execute("update public.product_specs set distribution='직납' where id=%s",(other,))
        conn.execute("update public.product_specs set distribution='삼성웰스토리' where id=%s",(other,))
        reset=next(s for s in rpc('get_welstory_management',token)['specs'] if s['id']==str(other))
        assert reset['presets']==[] and reset['sales_product_id']==''
    with conn.transaction(force_rollback=True):
        shared = spec(customer,'재고 전체 조회','삼성웰스토리')
        reject(lambda:write(shared,'',[],product=sku+'unknown'),'납품 품목')
        assert write(first,' \t\u3000',['푸드박스갈비'],1)['mapping_revision']==2
        assert write(shared,None,[])['mapping_revision']==1
        reject(lambda:write(shared,'',[],0),'다른 사용자')
        reject(lambda:write(shared,'',['푸드박스 갈비'],1),'이미 사용')
        reject(lambda:write(shared,'',['푸드 박스（제육）'],1),'이미 사용')
        reject(lambda:write(shared,'',['추가','추 가'],1),'중복')
        assert write(shared,'',['추가'],1)['mapping_revision']==2

        all_stocks=rpc('get_welstory_management',token)
        all_specs={s['id']:s for s in all_stocks['specs']}
        for item in [first,shared]:
            assert all_specs[str(item)]['sales_product_id']==sku and all_specs[str(item)]['preset']==''
        assert all_specs[str(first)]['aliases']==['푸드박스갈비']
        assert any(r['id']==collect[0] and r['welstorySpecId']==str(first) for r in all_stocks['ledger'])
        note_choices={p['spec_id'] for p in rpc('get_welstory_presets',token)['presets']}
        assert str(second) in note_choices and {str(first),str(shared)}.isdisjoint(note_choices)
        assert write(shared,'',[],2,product='')['mapping_revision']==3
        unlinked=next(s for s in rpc('get_welstory_management',token)['specs'] if s['id']==str(shared))
        assert unlinked['sales_product_id']=='' and unlinked['preset']==''

    assert write(first,'',[],1,product='')['mapping_revision']==2
    assert conn.execute('select stock_qty from public.product_specs where id=%s',(first,)).fetchone()[0]==567
    assert write(second,'푸드박스(갈비)',[],1)['ok']
    conn.execute("update public.product_specs set distribution='직납' where id=%s",(second,))
    assert not any(p['spec_id']==str(second) for p in rpc('get_welstory_presets',token)['presets'])
    conn.execute("update public.product_specs set distribution='삼성웰스토리' where id=%s",(second,))
    assert not any(p['spec_id']==str(second) for p in rpc('get_welstory_presets',token)['presets'])
    for name in ['welstory_private.spec_links','welstory_private.account_reps']:
        assert conn.execute("select has_table_privilege('anon',%s,'select') or has_table_privilege('authenticated',%s,'update')",(name,name)).fetchone()[0] is False
    print(f'PASS: shared cross-customer presets, multiple notes, whole-item stock, production choices, aliases, unlink, historical IDs, raw/finished items, permissions and revisions. {len(snapshot["ledger"])} ledger rows, {elapsed:.2f}s.')


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--deployed',action='store_true')
    args=parser.parse_args()
    migrations=Path(__file__).resolve().parents[1]/'supabase/migrations'
    with psycopg.connect('',sslmode='require',application_name='welstory_rollback_qa') as conn:
        try:
            conn.execute('set local role postgres')
            conn.execute("set local lock_timeout='5s'")
            if not args.deployed:
                if not conn.execute("select to_regprocedure('welstory_private.snapshot(text,boolean)')").fetchone()[0]:
                    for name in ['*_welstory_spec_management.sql','*_welstory_snapshot_mode_validation.sql','*_welstory_whole_item_stock.sql']:
                        conn.execute(next(migrations.glob(name)).read_text(encoding='utf-8'))
                if not conn.execute("select to_regprocedure('public.dbmt_erp_save_welstory_mapping_v2(text,uuid,text,jsonb,jsonb,integer)')").fetchone()[0]:
                    conn.execute(next(migrations.glob('*_welstory_shared_stock_presets.sql')).read_text(encoding='utf-8'))
            check(conn)
        finally:
            conn.rollback()
            print('All test data rolled back.')
