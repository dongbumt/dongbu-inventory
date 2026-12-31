"""Run with python tools/check-legacy-shipment-costs.py --bindir <postgres-bin>.
Uses the existing disposable PostgreSQL runner, including real ERP triggers and RPCs.
"""
from pathlib import Path
import runpy
import tempfile

TOOLS = Path(__file__).resolve().parent
PLAN = (TOOLS / 'legacy-shipment-cost-plan.sql').read_text('utf-8-sig').strip().rstrip(';')

CHECK = """
do $qa$
declare
  rid uuid:=gen_random_uuid(); uid uuid:=gen_random_uuid(); tok text:=gen_random_uuid()::text;
  rec record; snapshot jsonb; journal jsonb; result jsonb; sale jsonb; items jsonb; rev bigint;
begin
  assert inet_server_addr()='127.0.0.1'::inet and current_database()='receiptqa';
  insert into public.erp_roles(id,code,name) values(rid,'costqa','QA');
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(uid,'costqa','QA','unused',rid);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    select rid,k,true,true,true from unnest(array['management_profit','transactions']) k;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(tok,'sha256'),'hex'),uid,now()+interval '10 minutes');

  -- Reuse before production, same-day shipment, already priced sale, depleted pool and exceptions.
  for rec in select * from (values
      ('a',1,'A',10,6000,0,0),('b',3,'A',6,9000,0,0),
      ('c',1,'B',12,3100,0,0),('d',3,'B',20,8900,0,0),
      ('e',1,'C',10,5000,0,0),('f',3,'C',11,6000,10,5000),
      ('g',1,'D',10,5000,0,0),('h',3,'D',11,6000,10,5050),
      ('i',1,'E',10,5000,0,0),('j',3,'E',11,6000,12,5000)
    ) r(pid,day_no,lot,kg,price,used,unit)
  loop
    insert into public.production_entries(id,work_date,raw)
      values(rec.pid,date '2026-02-01'+rec.day_no,jsonb_build_object(
        'outputs',jsonb_build_array(jsonb_build_object('product','QA','lot',rec.lot,'origin','국내산','qty',rec.kg,'price',rec.price)),
        'inputs',jsonb_build_array(jsonb_build_object('product',case when rec.used>0 then 'QA' else '원료' end,
          'lot',rec.lot,'qty',rec.used,'price',rec.unit))));
    insert into public.transactions(id,date,product,lot,origin,type,weight,price,raw)
      select rec.pid||k,date '2026-02-01'+rec.day_no,'QA',rec.lot,'국내산',k,kg,price,jsonb_build_object('_prodId',rec.pid)
      from (values ('생산입고',rec.kg,rec.price),('사용',rec.used,rec.unit)) v(k,kg,price) where kg>0;
  end loop;
  insert into public.transactions(id,date,type,product,lot,origin,trader,weight,price,amount,stock_unit_price,raw)
    select id,date '2026-02-01'+d,'출고','QA',lot,'국내산','QA식품',kg,12000,12000*kg,nullif(cost,0),
      jsonb_build_object('id',id,'date',date '2026-02-01'+d,'type','출고','product','QA','lot',lot,'origin','국내산',
        'trader','QA식품','weight',kg,'price',12000,'amount',12000*kg,'stockUnitPrice',cost,'_isUser',true,
        'packunit','','sourceStockKey','','stockLocation','')
    from (values ('s1',2,'A',4,0),('s2',3,'A',5,0),('s3',4,'A',4,6200),('s4',2,'B',12,0),
      ('s5',3,'B',18,0),('s6',4,'C',10,0),('s7',4,'D',9,0),('s8',4,'E',7,0)) x(id,d,lot,kg,cost);
  select jsonb_agg(to_jsonb(t) order by t.id) into snapshot from public.transactions t;
  select jsonb_agg(to_jsonb(p) order by p.id) into journal from public.production_entries p;
  select revision into rev from pda_private.inventory_revision where singleton;
  create temp table qa_costs on commit drop as
""" + PLAN + """;
  assert (select count(*)=7 and count(*) filter(where method='hold')=2 from qa_costs);
  assert (select array_agg(transaction_id order by transaction_id)=array['s7','s8'] from qa_costs where method='hold');
  assert (select method='weighted' and available_kg=12 and unit_cost=7500 and cost_amount=37500 from qa_costs where transaction_id='s2');
  insert into erp_ledger_private.legacy_shipment_costs(transaction_id,basis,method,unit_cost,cost_amount,available_kg)
    select q.transaction_id,erp_ledger_private.legacy_shipment_basis(t),method,unit_cost,cost_amount,available_kg
    from qa_costs q join public.transactions t on t.id=q.transaction_id where method in ('journal','weighted');
  set local role anon;
  result:=public.dbmt_erp_management_profit(tok,'2026-02-01','2026-02-28');
  reset role;
  select jsonb_object_agg(j->>'id',j) into items from jsonb_array_elements(result->'transactions') j;
  assert items#>>'{s1,productionCostAmount}'='24000' and items#>>'{s2,productionCostAmount}'='37500';
  assert items#>>'{s3,stockUnitPrice}'='6200' and (items#>>'{s5,stockUnitPrice}')::numeric=8900;
  assert (items#>>'{s6,stockUnitPrice}')::numeric=6000 and items#>>'{s7,stockUnitPrice}'='0';
  assert (select snapshot=jsonb_agg(to_jsonb(t) order by t.id) from public.transactions t);
  assert (select journal=jsonb_agg(to_jsonb(p) order by p.id) from public.production_entries p);
  assert rev=(select revision from pda_private.inventory_revision where singleton);
  assert not has_table_privilege('anon','erp_ledger_private.legacy_shipment_costs','SELECT');
  assert not has_table_privilege('authenticated','erp_ledger_private.legacy_shipment_costs','INSERT');
  select raw||'{"price":14000,"amount":56000}'::jsonb into sale from public.transactions where id='s1';
  set local role anon;
  result:=public.dbmt_erp_save_transactions(tok,jsonb_build_array(sale),'[]');
  assert result->>'ok'='true',result::text;
  result:=public.dbmt_erp_management_profit(tok,'2026-02-01','2026-02-28');
  reset role;
  select j into sale from jsonb_array_elements(result->'transactions') j where j->>'id'='s1';
  assert sale->>'amount'='56000' and sale->>'productionCostAmount'='24000',sale::text;
  update public.transactions set weight=2 where id='s1';
  update public.transactions set stock_unit_price=3000,raw=raw||'{"stockUnitPrice":3000}'::jsonb where id='s2';
  result:=public.dbmt_erp_management_profit(tok,'2026-02-01','2026-02-28');
  select jsonb_object_agg(j->>'id',j) into items from jsonb_array_elements(result->'transactions') j;
  assert not ((items->'s1')?'productionCostAmount') and items#>>'{s2,stockUnitPrice}'='3000';
  update public.erp_role_permissions set can_view=false where role_id=rid and menu_code='management_profit';
  begin
    perform public.dbmt_erp_management_profit(tok,'2026-02-01','2026-02-28');
    assert false,'Unauthorized access';
  exception when insufficient_privilege then null;
  end;
end;
$qa$;
"""

if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bindir', required=True)
    args = parser.parse_args()
    run = runpy.run_path(str(TOOLS / 'check-receipt-repricing.py'))['run']
    with tempfile.TemporaryDirectory() as tmp:
        suite = Path(tmp) / 'legacy.sql'
        suite.write_text(CHECK, encoding='utf8')
        run.__globals__['SUITE'] = suite
        run(args.bindir)
    print('PASS: historical profit, pricing, reuse, withheld rows, stock, edits and permissions')
