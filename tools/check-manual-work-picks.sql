-- Isolated ERP save, PDA reservation and reviewed label completion.
-- The successful path rolls back its subtransaction even when run without BEGIN.
do $fixture$
declare
  actor uuid:=gen_random_uuid(); qa_role uuid:=gen_random_uuid(); partner uuid:=gen_random_uuid();
  k text:='qa_'||left(replace(actor::text,'-',''),12); tok text:=gen_random_uuid()::text;
  pin text:=lpad(floor(random()*10000)::int::text,4,'0');
  today date:=(now() at time zone 'Asia/Seoul')::date;
  lot_no text:='QA123456789012'; source_id text:='stock_'||k; prod text:='prod_'||k;
  prefix text:='DB'||to_char(today-1,'YYMMDD')||'1200-A'||upper(substr(k,4,4));
  raw_code text:='0102000000000008310200200011260729219900000011';
  req uuid:=gen_random_uuid(); raw_id text; version_before text; journal_id text;
  snap jsonb; output jsonb; entry jsonb; raw_stock jsonb; product_stock jsonb; manual jsonb;
  wo jsonb; printed jsonb; reviewed jsonb; res jsonb; sources jsonb; selected jsonb; ordinary jsonb; bad jsonb;
begin
  perform set_config('plpgsql.check_asserts','on',true);
  perform set_config('lock_timeout','3s',true);
  perform pg_advisory_xact_lock(36100910);
  insert into public.erp_roles(id,code,name) values(qa_role,k,k);
  insert into public.erp_users(id,login_id,display_name,password_hash,role_id) values(actor,k,k,'unused',qa_role);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete)
    select qa_role,m,true,true,true,true from unnest(array['pda','workorders','production','transactions','stock','label']) m;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(tok,'sha256'),'hex'),actor,now()+interval '5 minutes');
  insert into public.business_partners(id,code,name,trade_type) values(partner,upper(k),k,'매입');
  update public.app_config set value=extensions.crypt(pin,extensions.gen_salt('bf')) where key='label_print_pin_hash';
  update public.app_data set payload=payload||jsonb_build_array(
    jsonb_build_object('id',k,'name',k,'kind','원료육','origin','미국산','storage','냉동','packunit',''),
    jsonb_build_object('id',k||'f','name',k||'F','kind','제품','origin','미국산','packunit','','taxType','면세'))
    where key='labelProducts';

  -- One scanned raw carton, a 3 kg registered product and a 10.88 kg product split in two.
  res:=public.dbmt_pda_raw_commit(tok,gen_random_uuid(),'inbound','가공장',partner,today,
    jsonb_build_array(jsonb_build_object('barcode',raw_code,'revision',0,'labelWeight',20,'rule','gs1','checked',true)),
    k,lot_no,null,5300,'');
  select raw->>'stockRowId' into strict raw_id from public.transactions where id=res#>>'{items,0,transactionId}';
  assert pda_private.balance(raw_id,'가공장')=20;
  snap:=jsonb_build_object('product',k||'F','labelProductId',k||'f','lot',lot_no,'origin','미국산','packunit','',
    'grade','','mfgdate',today-1,'temptype','냉동');
  output:=snap||jsonb_build_object('proddate',today-1,'qty',13.88,'boxCount',2,'price',6000,'amount',83280,'stockRowId',source_id);
  entry:=jsonb_build_object('id',prod,'date',today-1,'inputs','[]'::jsonb,'outputs',jsonb_build_array(output));
  insert into public.production_entries(id,work_date,raw) values(prod,today-1,entry);
  insert into public.transactions(id,date,type,product,lot,origin,packunit,proddate,weight,price,amount,stock_location,stock_unit_price,prod_id,is_prod_out,raw)
    values(k,today-1,'생산입고',k||'F',lot_no,'미국산','',today-1,13.88,6000,83280,'가공장',6000,prod,true,
      output||jsonb_build_object('id',k,'date',today-1,'type','생산입고','stockLocation','가공장',
        'weight',13.88,'stockUnitPrice',6000,'_prodId',prod,'_isProdOut',true));
  for i in 1..2 loop
    insert into label_print_private.outer_print_logs(id,work_order_id,code,data)
      values(k||i,k||'prior',prefix||i,jsonb_build_object('id',k||i,'code',prefix||i,'workOrderId',k||'prior',
        'labelWeight',case when i=1 then 3 else 10.88 end,'status','active','workOrderSnapshot',snap,'sizeKey','7x10'));
  end loop;
  insert into public.label_production_completions(work_order_id,production_id,baseline,log_ids)
    values(k||'prior',prod,entry,jsonb_build_array(k||'1',k||'2'));
  res:=public.dbmt_pda_commit(tok,gen_random_uuid(),'inbound','가공장',null,today,
    jsonb_build_array(jsonb_build_object('barcode',prefix||'1','revision',0)),'QA');
  assert res->>'received'='1',res->>'message';
  res:=public.dbmt_label_weight_split(null,tok,gen_random_uuid(),prefix||'2',0,'가공장','[10,0.88]');
  assert res->>'ok'='true';

  raw_stock:=work_pick_private.source_info(raw_id)||'{"stockArrivalDate":"","stock":20,"stockBoxes":1}'::jsonb;
  product_stock:=work_pick_private.source_info(source_id)||'{"stockArrivalDate":"","stock":13.88,"stockBoxes":3}'::jsonb;
  manual:=jsonb_build_array(
    jsonb_build_object('sourceStockKey',raw_stock->>'key','sourceStock',raw_stock,'inputWeight',20,'boxCount',1),
    jsonb_build_object('sourceStockKey',product_stock->>'key','sourceStock',product_stock,'inputWeight',10.88,'boxCount',2));
  wo:=snap||jsonb_build_object('id',k,'date',today,'mfgdate',today,'expdate',today+365,'weight',30,
    'sourceStockKey',raw_stock->>'key','sourceStock',raw_stock,'sourceInputs',manual,'inputWeight',30.88,'inputBoxCount',3);
  res:=public.dbmt_erp_write_work_order(tok,wo);
  version_before:=res->'versions'->>k;
  assert version_before is not null;
  select x into strict wo from jsonb_array_elements(res->'rows') x where x->>'id'=k;
  printed:=jsonb_build_object('id',k||'print','code',prefix||'3','workOrderId',k,'product',wo->>'product',
    'labelWeight',30,'status','active','workOrderSnapshot',wo);
  assert public.dbmt_label_print_save_logs(pin,jsonb_build_array(printed))->>'ok'='true';
  sources:=jsonb_build_array(jsonb_build_object('stockRowId',raw_id,'stockArrivalDate',''),
    jsonb_build_object('stockRowId',source_id,'stockArrivalDate',''));
  res:=public.dbmt_erp_work_material_boxes(tok,sources);
  select jsonb_agg(choice order by category,choice->>'barcode') filter(where category in ('raw','split')),
    jsonb_agg(choice) filter(where category='regular') into selected,ordinary
  from (select p->>'kind' category,jsonb_build_object('stockRowId',s->>'stockRowId','stockArrivalDate','',
      'barcode',p->>'barcode','revision',p->'revision') choice
    from jsonb_array_elements(res->'rows') s cross join lateral jsonb_array_elements(s->'packages') p) z;
  assert jsonb_array_length(selected)=3 and jsonb_array_length(ordinary)=1,'Expected raw, regular and split packages';

  -- A barcode plus create access cannot authorize editing an existing order.
  update public.erp_role_permissions set can_update=false where role_id=qa_role and menu_code='workorders';
  begin
    res:=public.dbmt_erp_write_work_order_boxes(tok,wo,version_before,gen_random_uuid(),selected);
    assert res->>'ok'='false','Missing update permission';
  exception when raise_exception or insufficient_privilege then null;end;
  update public.erp_role_permissions set can_update=true where role_id=qa_role and menu_code='workorders';

  -- The submitted order is unchanged, so even an exact row retry must check its version.
  for bad in select v from (values
    (selected||jsonb_build_array(selected->0)),
    (jsonb_set(selected,'{2,revision}','987654')),
    (jsonb_set(selected,'{2,stockArrivalDate}',to_jsonb(today::text))),
    (jsonb_set(selected,'{2,stockRowId}',to_jsonb(raw_id))),
    (selected-2)
  ) z(v) loop
    begin
      res:=public.dbmt_erp_write_work_order_boxes(tok,wo,version_before,gen_random_uuid(),bad);
      assert res->>'ok'='false','Invalid package list accepted';
    exception when raise_exception then null;end;
  end loop;
  begin
    res:=public.dbmt_erp_write_work_order_boxes(tok,wo,'stale',gen_random_uuid(),selected);
    assert res->>'ok'='false','Stale order accepted';
  exception when raise_exception then null;end;
  begin
    res:=public.dbmt_erp_write_work_order_boxes(tok,jsonb_set(jsonb_set(wo,'{sourceInputs,1,inputWeight}','10.87'),
      '{inputWeight}','30.87'),version_before,gen_random_uuid(),selected);
    assert res->>'ok'='false','Wrong weight accepted';
  exception when raise_exception then null;end;
  assert not exists(select from work_pick_private.picks where order_id=k);
  assert (select count(*)=3 from public.pda_packages where source_stock_row_id=source_id and state='in_stock');
  assert public.dbmt_erp_get_work_orders(tok)->'versions'->>k=version_before;

  res:=public.dbmt_erp_write_work_order_boxes(tok,wo,version_before,req,selected);
  assert res->>'ok'='true',res->>'message';
  select x into strict reviewed from jsonb_array_elements(res->'rows') x where x->>'id'=k;
  assert (select count(*)=2 from jsonb_array_elements(reviewed->'sourceInputs') x where x->>'_pdaPick'='true');
  assert (reviewed->>'inputWeight')::numeric=30.88 and (reviewed->>'inputBoxCount')::int=3;
  assert public.dbmt_erp_write_work_order_boxes(tok,wo,version_before,req,selected)->>'ok'='true';
  assert (select count(*)=3 and sum(kg)=30.88 from work_pick_private.picks where order_id=k and journal is null);
  assert pda_private.balance(source_id,'가공장')=13.88 and pda_private.balance(raw_id,'가공장')=20;
  assert (select count(*)=2 from public.pda_packages where source_stock_row_id=source_id and state='work_input');
  assert (select count(*)=1 from pda_private.raw_packages r where r.source_id=raw_id and state='work_input');
  res:=public.dbmt_erp_work_material_boxes(tok,sources);
  assert (select count(*)=1 from jsonb_array_elements(res->'rows') s
    where s->>'stockRowId'=source_id and (s->>'reserved')::numeric=10.88 and jsonb_array_length(s->'packages')=1);
  assert (select count(*)=1 from jsonb_array_elements(res->'rows') s
    where s->>'stockRowId'=raw_id and (s->>'reserved')::numeric=20 and jsonb_array_length(s->'packages')=0);
  assert (select data->'workOrderSnapshot'=wo from label_print_private.outer_print_logs where id=printed->>'id');
  -- Exercise the append path in a subtransaction. The tests below still
  -- complete the original order independently after this scenario rolls back.
  declare
    extra_id text:='stock_extra_'||k; extra jsonb; appended jsonb; combined jsonb;
    locked jsonb:=reviewed->'sourceInputs'; next_req uuid:=gen_random_uuid(); ver text:=md5(reviewed::text);
  begin
    insert into public.transactions(id,date,type,product,lot,origin,packunit,weight,price,amount,stock_location,stock_unit_price,raw)
      values(extra_id,today,'입고',k,lot_no,'미국산','',5,5300,26500,'가공장',5300,
        jsonb_build_object('id',extra_id,'date',today,'type','입고','stockLocation','가공장','product',k,
          'lot',lot_no,'origin','미국산','weight',5,'boxCount',1,'price',5300,'stockUnitPrice',5300,'stockRowId',extra_id));
    extra:=work_pick_private.source_info(extra_id)||'{"stockArrivalDate":"","stock":5,"stockBoxes":1}'::jsonb;
    appended:=reviewed||jsonb_build_object('inputWeight',35.88,'inputBoxCount',4,'sourceInputs',
      locked||jsonb_build_array(jsonb_build_object('sourceStock',extra,'sourceStockKey',extra->>'key','inputWeight',5,'boxCount',1)));
    for bad in select v from (values
      (jsonb_set(appended,'{sourceInputs,0,inputWeight}','19')),
      (jsonb_set(appended,'{sourceInputs,0,boxCount}','0')),
      (jsonb_set(appended,'{sourceInputs,2,_pdaPick}','true')),
      (jsonb_set(appended,'{sourceInputs}',(appended->'sourceInputs')-0)),
      (jsonb_set(appended,'{date}',to_jsonb(today+1))),
      (jsonb_set(appended,'{inputWeight}','36')),
      (jsonb_set(appended,'{inputBoxCount}','5'))
    ) z(v) loop
      begin
        res:=public.dbmt_erp_write_work_order(tok,bad,ver);
        assert res->>'ok'='false','Modified PDA input or invalid totals accepted';
      exception when raise_exception then null;end;
    end loop;
    res:=public.dbmt_erp_write_work_order(tok,appended,ver);
    assert res->>'ok'='true',res->>'message';
    select x into strict appended from jsonb_array_elements(res->'rows') x where x->>'id'=k;
    assert (appended->'sourceInputs')-2=locked;
    assert (select count(*)=3 and sum(kg)=30.88 from work_pick_private.picks where order_id=k and batch=req);
    ver:=res->'versions'->>k;
    combined:=appended||jsonb_build_object('inputWeight',38.88,'inputBoxCount',5,'sourceInputs',
      (appended->'sourceInputs')||jsonb_build_array((manual->1)||'{"inputWeight":3,"boxCount":1}'::jsonb));
    begin
      res:=public.dbmt_erp_write_work_order(tok,combined,ver);
      assert res->>'ok'='false','Unverified manual addition to an existing PDA source';
    exception when raise_exception then null;end;
    begin
      res:=public.dbmt_erp_write_work_order_boxes(tok,combined,ver,gen_random_uuid(),selected);
      assert res->>'ok'='false','Already reserved cartons accepted';
    exception when raise_exception then null;end;
    res:=public.dbmt_erp_write_work_order_boxes(tok,combined,ver,next_req,ordinary);
    assert res->>'ok'='true',res->>'message';
    assert public.dbmt_erp_write_work_order_boxes(tok,combined,ver,next_req,ordinary)->>'alreadySaved'='true';
    select x into strict combined from jsonb_array_elements(res->'rows') x where x->>'id'=k;
    assert jsonb_array_length(combined->'sourceInputs')=3;
    assert combined#>'{sourceInputs,0}'=locked->0 and combined#>'{sourceInputs,2}'=appended#>'{sourceInputs,2}';
    assert combined#>'{sourceInputs,1}'=(locked->1)||'{"inputWeight":13.88,"boxCount":3}'::jsonb;
    assert (select count(*)=4 and sum(kg)=33.88 and count(distinct batch)=2 from work_pick_private.picks where order_id=k);
    assert pda_private.balance(source_id,'가공장')=13.88 and pda_private.balance(extra_id,'가공장')=5;
    begin
      perform work_pick_private.change_batch('release',jsonb_build_object('batch',next_req,'orderId',k,'version',md5(combined::text)));
      assert (select count(*)=3 and sum(kg)=30.88 from work_pick_private.picks where order_id=k and batch=req);
      assert (select (o->>'inputWeight')::numeric=35.88 from public.app_data a cross join lateral jsonb_array_elements(a.payload) o
        where a.key='workOrders' and o->>'id'=k);
      raise sqlstate 'Z0197' using message='undo release';
    exception when sqlstate 'Z0197' then null;end;
    res:=public.dbmt_label_complete_production_reviewed(pin,k,jsonb_build_array(printed->>'id'),combined);
    assert res->>'productionId' is not null;
    assert (select count(*)=3 and sum(weight)=38.88 from public.transactions
      where prod_id=res->>'productionId' and type='사용' and deleted_at is null);
    assert pda_private.balance(extra_id,'가공장')=0 and pda_private.balance(source_id,'가공장')=0;
    assert (select count(*)=4 from work_pick_private.picks where order_id=k and journal=res->>'productionId');
    raise sqlstate 'Z0198' using message='undo append';
  exception when sqlstate 'Z0198' then null;end;
  res:=public.dbmt_label_complete_production_reviewed(pin,k,jsonb_build_array(printed->>'id'),reviewed);
  journal_id:=res->>'productionId';
  assert journal_id is not null and pda_private.balance(source_id,'가공장')=3 and pda_private.balance(raw_id,'가공장')=0;
  assert (select count(*)=3 from work_pick_private.picks where order_id=k and journal=journal_id);
  assert (select count(*)=2 and sum(weight)=30.88 from public.transactions where prod_id=journal_id and type='사용' and deleted_at is null);
  assert not exists(select from public.transactions where raw->>'stockRowId' in (source_id,raw_id) and type='출고');

  -- A separate new order reserves the remaining ordinary product carton.
  wo:=wo||jsonb_build_object('id',k||'new','sourceStockKey',product_stock->>'key','sourceStock',product_stock,
    'sourceInputs',jsonb_build_array((manual->1)||'{"inputWeight":3,"boxCount":1}'::jsonb),'inputWeight',3,'inputBoxCount',1);
  res:=public.dbmt_erp_write_work_order_boxes(tok,wo,null,gen_random_uuid(),ordinary);
  assert res->>'ok'='true',res->>'message';
  assert (select count(*)=1 and sum(kg)=3 from work_pick_private.picks where order_id=k||'new');
  set constraints all immediate;
  raise sqlstate 'Z0199' using message='QA rollback';
exception when sqlstate 'Z0199' then
  if exists(select from public.transactions where id=k) then raise exception 'Fixture rollback failed';end if;
end;
$fixture$;
