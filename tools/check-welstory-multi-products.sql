-- Run as the migration owner. All fixture records and catalog additions roll back.
begin;
set local lock_timeout='3s';
set local statement_timeout='45s';
set local plpgsql.check_asserts=on;

do $qa$
declare
  tag text := 'qa_ws_' || left(replace(gen_random_uuid()::text,'-',''),14);
  token_ text := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
  role_ uuid;
  user_ uuid;
  spec_ uuid;
  other_ uuid;
  first_ text := tag || '-A';
  second_ text := tag || '-B';
  inactive_ text := tag || '-off';
  name_a text := tag || ' 제품';
  name_b text := tag || ' 원료육';
  ids jsonb := jsonb_build_array(first_,second_);
  products jsonb := jsonb_build_array(jsonb_build_object('id',first_,'name',name_a),
                                     jsonb_build_object('id',second_,'name',name_b));
  presets_ jsonb := '["큐브","사각"]';
  aliases_ jsonb := '["옛비고"]';
  bad jsonb;
  reply jsonb;
  saved jsonb;
  choices jsonb;
begin
  insert into public.erp_roles(code,name) values(tag,'Welstory SKU QA') returning id into role_;
  insert into public.erp_users(login_id,display_name,password_hash,role_id)
    values(tag,'Welstory SKU QA','test',role_) returning id into user_;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token_,'sha256'),'hex'),user_,now()+interval '1 hour');
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_update)
    values(role_,'welstory_management',true,false);
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update)
    values(role_,'product_specs',true,true,true);
  insert into public.product_specs(trader,material,distribution)
    values(tag,'연결','삼성웰스토리') returning id into spec_;
  insert into public.product_specs(trader,material,distribution)
    values(tag,'별도 규격','삼성웰스토리') returning id into other_;
  update public.app_data set payload=payload||jsonb_build_array(
    jsonb_build_object('id',first_,'name',name_a,'kind','제품'),
    jsonb_build_object('id',second_,'name',name_b,'kind','원료육'),
    jsonb_build_object('id',inactive_,'name',tag,'kind','제품','isActive',false))
    where key='labelProducts';
  assert found, 'Missing item catalog';

  -- The secondary SKU must be selected both by ID after a rename and by
  -- name for an old receipt. Neither has a spec tag or center shipment.
  insert into public.transactions(id,date,type,product,weight,raw) values
    (tag||'-first',date '2026-12-01','입고',name_a,100,jsonb_build_object('labelProductId',first_)),
    (tag||'-id',date '2026-12-01','입고',tag||'-old',50,jsonb_build_object('productId',second_)),
    (tag||'-name',date '2026-12-01','입고',name_b,10,'{}'),
    (tag||'-unrelated',date '2026-12-01','입고',tag||'-unrelated',99,'{}');

  set local role anon;
  reply := public.dbmt_erp_save_welstory_mapping_v3('invalid-'||token_,spec_,ids,presets_,aliases_,0);
  assert reply->>'code'='session_expired', 'Invalid token accepted';
  reply := public.dbmt_erp_save_welstory_mapping_v3(token_,spec_,ids,presets_,aliases_,0);
  assert reply->>'code'='permission_denied', 'Viewer saved a mapping';
  reset role;
  update public.erp_role_permissions set can_update=true where role_id=role_ and menu_code='welstory_management';
  set local role anon;

  -- A record written by the single-product client must upgrade in place.
  reply := public.dbmt_erp_save_welstory_mapping_v2(token_,spec_,first_,presets_,aliases_,0);
  assert reply @> '{"ok":true,"mapping_revision":1}', 'Single-product create failed';
  reply := public.dbmt_erp_get_welstory_management(token_);
  select s into strict saved from jsonb_array_elements(reply->'specs') s where s->>'id'=spec_::text;
  assert saved->'sales_products'=jsonb_build_array(products->0), 'Legacy item missing from SKU list';

  for bad in select value from jsonb_array_elements(jsonb_build_array(
      jsonb_build_array(first_,' '||first_||' '),jsonb_build_array(first_,inactive_),
      jsonb_build_array(first_,tag||'-unknown'),jsonb_build_array(first_,42),'[]'::jsonb))
  loop
    begin
      perform public.dbmt_erp_save_welstory_mapping_v3(token_,spec_,bad,presets_,aliases_,1);
      assert false, 'Accepted duplicate, inactive, unknown, malformed or missing SKU';
    exception when raise_exception then null;
    end;
  end loop;
  reply := public.dbmt_erp_save_welstory_mapping_v3(token_,spec_,ids,presets_,aliases_,1);
  assert reply @> '{"ok":true,"mapping_revision":2}', 'Multi-product save failed';
  begin
    perform public.dbmt_erp_save_welstory_mapping_v3(token_,spec_,ids,presets_,aliases_,1);
    assert false, 'Accepted stale revision';
  exception when raise_exception then null;
  end;
  begin
    perform public.dbmt_erp_save_welstory_mapping_v2(token_,spec_,first_,presets_,aliases_,2);
    assert false, 'Older client silently dropped the second SKU';
  exception when raise_exception then null;
  end;
  begin
    perform public.dbmt_erp_save_welstory_mapping_v2(token_,other_,second_,'["옛 비고"]','[]',0);
    assert false, 'Allowed conflicting alias on a secondary SKU through old client';
  exception when raise_exception then null;
  end;
  begin
    perform public.dbmt_erp_save_welstory_mapping_v3(token_,other_,jsonb_build_array(second_),'["사 각"]','[]',0);
    assert false, 'Allowed conflicting preset on a secondary SKU';
  exception when raise_exception then null;
  end;

  reply := public.dbmt_erp_get_welstory_management(token_);
  select s into strict saved from jsonb_array_elements(reply->'specs') s where s->>'id'=spec_::text;
  assert saved->'sales_products'=products and saved->>'sales_product_id'=first_ and saved->>'sales_product_name'=name_a
    and saved->'presets'=presets_ and saved->'aliases'=aliases_ and saved->>'mapping_revision'='2',
    'Lost SKU order, primary fields, notes or revision';
  assert (select count(*)=3 and count(distinct r->>'id')=3 and sum((r->>'weight')::numeric)=160
          from jsonb_array_elements(reply->'ledger') r where left(r->>'id',length(tag))=tag),
    'Missing secondary ledger entries, duplicate postings or unrelated items';
  reply := public.dbmt_erp_get_welstory_presets(token_);
  select jsonb_agg(p) into choices from jsonb_array_elements(reply->'presets') p where p->>'spec_id'=spec_::text;
  assert jsonb_array_length(choices)=4 and not exists(
    select 1 from jsonb_array_elements(products) item cross join jsonb_array_elements_text(presets_) memo
    where not exists(select 1 from jsonb_array_elements(choices) opt
      where opt->>'sales_product_id'=item->>'id' and opt->>'sales_product_name'=item->>'name'
        and opt->>'preset'=memo and opt->'aliases'=aliases_)), 'Missing per-product production notes';

  -- Retire only one customer specification. Keep the allocation rules for
  -- historical shipments and restore the exact original links on reactivation.
  declare
    item jsonb;
    draft jsonb:=jsonb_build_object('trader',tag,'material',name_a,'material_product_id',first_,
      'distribution','삼성웰스토리','stock_qty',12.5,'monthly_usage',500);
    rev integer;
  begin
    reply:=public.dbmt_erp_save_product_spec(token_,null,draft);
    assert reply#>'{spec,is_active}'='true'::jsonb;
    reply:=public.dbmt_erp_save_product_spec(token_,null,draft||'{"is_active":false}');
    assert reply#>'{spec,is_active}'='false'::jsonb;
    reply:=public.dbmt_erp_get_product_specs(token_);
    select s into strict item from jsonb_array_elements(reply->'specs') s where s->>'id'=spec_::text;
    assert item->'is_active'='true'::jsonb;
    rev:=(item->>'revision')::integer;
    begin
      perform public.dbmt_erp_save_product_spec(token_,spec_,item||'{"is_active":"false"}',rev);
      assert false,'Invalid status type accepted';
    exception when raise_exception then null;
    end;
    reply:=public.dbmt_erp_save_product_spec(token_,spec_,item||'{"is_active":false}',rev);
    assert reply#>'{spec,is_active}'='false'::jsonb and (reply#>>'{spec,revision}')::int=rev+1;
    begin
      perform public.dbmt_erp_save_product_spec(token_,spec_,item,rev);
      assert false,'Stale form reactivated a retired spec';
    exception when raise_exception then null;
    end;
    reply:=public.dbmt_erp_save_product_spec(token_,spec_,item-'is_active',rev+1);
    assert reply#>'{spec,is_active}'='false'::jsonb,'Older editor reset status';
    reply:=public.dbmt_erp_get_welstory_management(token_);
    select s into strict saved from jsonb_array_elements(reply->'specs') s where s->>'id'=spec_::text;
    assert saved->'is_active'='false'::jsonb and saved->'sales_products'=products and saved->'presets'=presets_;
    assert exists(select 1 from jsonb_array_elements(reply->'specs') s where s->>'id'=other_::text and s->'is_active'='true'::jsonb);
    reply:=public.dbmt_erp_get_welstory_presets(token_);
    assert not exists(select 1 from jsonb_array_elements(reply->'presets') s where s->>'spec_id'=spec_::text);
    reply:=public.dbmt_erp_get_welstory_catalog_candidates(token_);
    assert reply->>'ok'='true' and not exists(select 1 from jsonb_array_elements(reply->'specs') s where s->>'id'=spec_::text);
    reply:=public.dbmt_erp_get_product_specs(token_);
    select s into strict item from jsonb_array_elements(reply->'specs') s where s->>'id'=spec_::text;
    assert item->'is_active'='false'::jsonb;
    reply:=public.dbmt_erp_save_product_spec(token_,spec_,item||'{"is_active":true}',rev+2);
    assert reply#>'{spec,is_active}'='true'::jsonb;
    reply:=public.dbmt_erp_get_welstory_management(token_);
    select s into strict saved from jsonb_array_elements(reply->'specs') s where s->>'id'=spec_::text;
    assert saved->'is_active'='true'::jsonb and saved->'sales_products'=products and saved->'aliases'=aliases_
      and saved->'presets'=presets_ and saved->>'mapping_revision'='2';
    reply:=public.dbmt_erp_get_welstory_presets(token_);
    assert (select count(*)=4 from jsonb_array_elements(reply->'presets') s where s->>'spec_id'=spec_::text);
    reply:=public.dbmt_erp_get_welstory_catalog_candidates(token_);
    assert exists(select 1 from jsonb_array_elements(reply->'specs') s where s->>'id'=spec_::text);
  end;

  reply := public.dbmt_erp_save_welstory_mapping_v3(token_,spec_,jsonb_build_array(second_,first_),'[]','[]',2);
  assert reply @> '{"ok":true,"mapping_revision":3}', 'Whole-item mapping rejected';
  reply := public.dbmt_erp_get_welstory_management(token_);
  select s into strict saved from jsonb_array_elements(reply->'specs') s where s->>'id'=spec_::text;
  assert saved->'sales_products'=jsonb_build_array(products->1,products->0)
    and saved->>'sales_product_id'=second_ and saved->'presets'='[]'::jsonb, 'Reordered whole-item mapping changed';
  reply := public.dbmt_erp_get_welstory_presets(token_);
  assert not exists(select 1 from jsonb_array_elements(reply->'presets') p where p->>'spec_id'=spec_::text),
    'Blank stock memo became a production option';
  reply := public.dbmt_erp_save_welstory_mapping_v3(token_,spec_,'[]','[]','[]',3);
  assert reply @> '{"ok":true,"mapping_revision":4}', 'Removal failed';
  reply := public.dbmt_erp_get_welstory_management(token_);
  select s into strict saved from jsonb_array_elements(reply->'specs') s where s->>'id'=spec_::text;
  assert saved->'sales_products'='[]'::jsonb and saved->>'sales_product_id'='', 'Residual product link';
  assert not exists(select 1 from jsonb_array_elements(reply->'ledger') r where left(r->>'id',length(tag))=tag),
    'Ledger still includes unlinked items';
  reset role;
end;
$qa$;

rollback;
