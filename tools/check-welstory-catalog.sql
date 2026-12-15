-- Run as the migration owner. The synthetic session, stock and catalog item all roll back.
begin;
set local lock_timeout='3s';
set local statement_timeout='45s';
set local plpgsql.check_asserts=on;

do $qa$
declare
  tag text := 'qa_wc_'||left(replace(gen_random_uuid()::text,'-',''),14);
  token_ text := replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  role_ uuid;
  user_ uuid;
  code_ text := '0'||left(md5(tag),14);
  product_ text := tag||'-A';
  material_ text := tag||'-B';
  inactive_ text := tag||'-C';
  private_ text := tag||'-private';
  name_a text := tag||' 제품';
  name_b text := tag||' 원료육';
  memos_ jsonb := '["큐브","깍둑"]';
  a jsonb := jsonb_build_object('product_id',product_,'memos',memos_);
  b jsonb := jsonb_build_object('product_id',material_,'memos','[]'::jsonb);
  links_ jsonb := jsonb_build_array(a,b);
  expected jsonb := jsonb_build_array(a||jsonb_build_object('product_name',name_a),
                                    b||jsonb_build_object('product_name',name_b));
  reply jsonb;
  saved jsonb;
  bad jsonb;
begin
  assert not has_table_privilege('anon','welstory_private.catalog_items','SELECT,INSERT,UPDATE,DELETE')
    and not has_table_privilege('authenticated','welstory_private.catalog_items','SELECT,INSERT,UPDATE,DELETE'),
    'Direct access to contract items';
  insert into public.erp_roles(code,name) values(tag,'Welstory catalog QA') returning id into role_;
  insert into public.erp_users(login_id,display_name,password_hash,role_id)
    values(tag,'Welstory catalog QA','test',role_) returning id into user_;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token_,'sha256'),'hex'),user_,now()+interval '1 hour');

  set local role anon;
  reply := public.dbmt_erp_get_welstory_catalog('invalid-'||token_);
  assert reply->>'code'='session_expired', 'Read without a valid session';
  reply := public.dbmt_erp_save_welstory_catalog_item('invalid-'||token_,code_,'품목','규격','KG','[]',0);
  assert reply->>'code'='session_expired', 'Write without a valid session';
  reply := public.dbmt_erp_get_welstory_catalog(token_);
  assert reply->>'code'='permission_denied', 'Catalog read bypassed the menu permission';
  reset role;
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_update)
    values(role_,'welstory_management',true,false);

  -- The ERP items have no links in the customer/spec menu.
  update public.app_data set payload=payload||jsonb_build_array(
    jsonb_build_object('id',product_,'name',name_a,'kind','제품','privateField',private_),
    jsonb_build_object('id',material_,'name',name_b,'kind','원료육'),
    jsonb_build_object('id',inactive_,'name',tag,'kind','제품','isActive',false))
    where key='labelProducts';
  assert found, 'Missing ERP product catalog';
  insert into public.transactions(id,date,type,product,trader,weight,amount,raw,deleted_at) values
    (tag||'-in',date '2026-12-01','입고',name_a,private_,20,12345,
      jsonb_build_object('labelProductId',product_,'stockRowId',tag,'stockNote','큐브','privateField',private_),null),
    (tag||'-out',date '2026-12-02','출고',tag||'-old',private_,4,4321,jsonb_build_object('stockRowId',tag),null),
    (tag||'-id',date '2026-12-01','입고',tag||'-previous','',30,0,jsonb_build_object('productId',material_),null),
    (tag||'-name',date '2026-12-01','입고',name_b,'',7,0,'{}',null),
    (tag||'-deleted',date '2026-12-01','입고',name_b,'',99,0,'{}',now()),
    (tag||'-other',date '2026-12-01','입고',tag||'-other','',99,0,'{}',null);
  set local role anon;
  reply := public.dbmt_erp_get_welstory_catalog(token_);
  assert reply @> '{"ok":true,"items":[],"ledger":[]}' and reply->'products' @> jsonb_build_array(
    jsonb_build_object('id',product_,'kind','제품'),jsonb_build_object('id',material_,'kind','원료육')),
    'Viewer cannot search ERP products and raw materials';
  assert not exists(select 1 from jsonb_array_elements(reply->'ledger') r where left(r->>'id',length(tag))=tag),
    'Unlinked inventory leaked into the initial snapshot';
  reply := public.dbmt_erp_get_welstory_catalog(token_,jsonb_build_array(product_));
  assert reply->>'code'='permission_denied', 'Viewer previewed an unlinked SKU';
  reply := public.dbmt_erp_save_welstory_catalog_item(token_,code_,'품목','규격','KG',links_,0);
  assert reply->>'code'='permission_denied', 'Viewer created an item';
  reset role;
  update public.erp_role_permissions set can_update=true where role_id=role_ and menu_code='welstory_management';
  set local role anon;

  begin
    perform public.dbmt_erp_save_welstory_catalog_item(token_,code_,'품목','규격',' ','[]',0);
    assert false, 'Empty contract unit accepted';
  exception when raise_exception then null;
  end;
  reply := public.dbmt_erp_save_welstory_catalog_item(token_,code_,'품목','규격','KG','[]',0);
  assert reply @> '{"ok":true,"item":{"revision":1}}' and reply#>>'{item,code}'=code_
    and reply#>'{item,links}'='[]'::jsonb,
    'Create lost the original code or revision';
  reply := public.dbmt_erp_get_welstory_catalog(token_,jsonb_build_array(product_));
  select i into strict saved from jsonb_array_elements(reply->'items') i where i->>'code'=code_;
  assert saved->'links'='[]'::jsonb and saved->>'revision'='1', 'Preview changed a mapping';
  assert (select count(*)=2 and count(distinct r->>'id')=2 and bool_and(r->>'id' in (tag||'-in',tag||'-out'))
    from jsonb_array_elements(reply->'ledger') r where left(r->>'id',length(tag))=tag),
    'Preview lost stock-row movements or returned unrelated SKUs';
  assert reply->'ledger' @> jsonb_build_array(jsonb_build_object('id',tag||'-in','stockNote','큐브'))
    and strpos(reply::text,private_)=0, 'Missing memo or exposed private fields';

  for bad in select value from jsonb_array_elements(jsonb_build_array(
    jsonb_build_array(a,a),jsonb_build_array(a||'{"product_id":""}'::jsonb),
    jsonb_build_array(a||jsonb_build_object('product_id',inactive_)),
    jsonb_build_array(a||jsonb_build_object('product_id',tag||'-unknown')),
    jsonb_build_array(a||'{"memos":["큐브","큐 브"]}'::jsonb),
    jsonb_build_array(a||'{"memos":[42]}'::jsonb),'{}'::jsonb))
  loop
    begin
      perform public.dbmt_erp_save_welstory_catalog_item(token_,code_,'품목','규격','KG',bad,1);
      assert false, 'Invalid link or memo accepted';
    exception when raise_exception then null;
    end;
  end loop;
  reply := public.dbmt_erp_save_welstory_catalog_item(token_,code_,'납품품','5KG','BOX',links_,1);
  assert reply @> '{"ok":true,"item":{"revision":2}}', 'Failed to link ERP products';
  for stale in 0..1 loop
    begin
      perform public.dbmt_erp_save_welstory_catalog_item(token_,code_,'이전','규격','KG','[]',stale);
      assert false, 'Duplicate create or stale update replaced an item';
    exception when raise_exception then null;
    end;
  end loop;
  reply := public.dbmt_erp_get_welstory_catalog(token_);
  select i into strict saved from jsonb_array_elements(reply->'items') i where i->>'code'=code_;
  assert saved @> '{"name":"납품품","spec":"5KG","unit":"BOX","revision":2}' and saved->'links'=expected,
    'Catalog fields or per-SKU memo rules lost after reload';
  assert (select count(*)=4 and count(distinct r->>'id')=4 and sum((r->>'weight')::numeric)=61
      and bool_and(not (r ?| array['amount','raw','privateField','trader']))
    from jsonb_array_elements(reply->'ledger') r where left(r->>'id',length(tag))=tag)
    and strpos(reply::text,private_)=0, 'Wrong ID/name/stock-row ledger scope or private data included';
  reply := public.dbmt_erp_save_welstory_catalog_item(token_,code_,'납품품','5KG','BOX','[]',2);
  assert reply @> '{"ok":true,"item":{"revision":3}}', 'Unlink failed';
  reply := public.dbmt_erp_get_welstory_catalog(token_);
  select i into strict saved from jsonb_array_elements(reply->'items') i where i->>'code'=code_;
  assert saved->'links'='[]'::jsonb and not exists(
    select 1 from jsonb_array_elements(reply->'ledger') r where left(r->>'id',length(tag))=tag),
    'Removing links left residual inventory or removed the master item';
  reset role;
end;
$qa$;

rollback;
