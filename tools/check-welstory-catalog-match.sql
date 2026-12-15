-- Run as the migration owner. All users, test items, links and audit records roll back.
begin;
set local lock_timeout='3s';
set local statement_timeout='45s';
set local plpgsql.check_asserts=on;

do $qa$
declare
  tag text := 'qa_wm_'||left(replace(gen_random_uuid()::text,'-',''),14);
  prefix_ text := '0'||left(md5(tag),12);
  token_ text := encode(extensions.gen_random_bytes(32),'hex');
  peer_ text := encode(extensions.gen_random_bytes(32),'hex');
  role_ uuid;
  user_ uuid;
  peer_id uuid;
  spec_ uuid;
  off_spec uuid;
  other_spec uuid;
  sku text := tag||'-sku';
  raw_id text := tag||'-raw';
  inactive text := tag||'-off';
  private_ text := tag||'-private';
  product_ jsonb := jsonb_build_object('id',sku,'name',tag||' 제품');
  material_ jsonb := jsonb_build_object('id',raw_id,'name',tag||' 원료육');
  first_link jsonb := jsonb_build_object('product_id',sku,'memos','["제육","갈비"]'::jsonb);
  second_link jsonb := jsonb_build_object('product_id',raw_id,'memos','[]'::jsonb);
  row_a jsonb := jsonb_build_object('code',prefix_||'A','revision',1,'links',jsonb_build_array(first_link,second_link));
  row_b jsonb := jsonb_build_object('code',prefix_||'B','revision',1,'links',jsonb_build_array(second_link));
  batch jsonb;
  bad jsonb;
  reply jsonb;
  candidate jsonb;
begin
  insert into public.erp_roles(code,name) values(tag,'Catalog match QA') returning id into role_;
  insert into public.erp_users(login_id,display_name,password_hash,role_id)
    values(tag,'Catalog match QA','test',role_) returning id into user_;
  insert into public.erp_users(login_id,display_name,password_hash,role_id)
    values(tag||'b','Catalog match peer','test',role_) returning id into peer_id;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at) values
    (encode(extensions.digest(token_,'sha256'),'hex'),user_,now()+interval '1 hour'),
    (encode(extensions.digest(peer_,'sha256'),'hex'),peer_id,now()+interval '1 hour');
  set local role anon;
  reply := public.dbmt_erp_get_welstory_catalog_candidates('invalid-'||token_);
  assert reply->>'code'='session_expired', 'Unauthenticated candidate lookup';
  reply := public.dbmt_erp_save_welstory_catalog_links('invalid-'||token_,jsonb_build_array(row_a));
  assert reply->>'code'='session_expired', 'Unauthenticated batch save';
  reply := public.dbmt_erp_get_welstory_catalog_candidates(token_);
  assert reply->>'code'='permission_denied', 'Lookup without menu permissions';
  reset role;
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_update)
    values(role_,'welstory_management',true,false);
  set local role anon;
  reply := public.dbmt_erp_get_welstory_catalog_candidates(token_);
  assert reply->>'code'='permission_denied', 'Viewer retrieved candidate data';
  reply := public.dbmt_erp_save_welstory_catalog_links(token_,jsonb_build_array(row_a));
  assert reply->>'code'='permission_denied', 'Viewer saved a batch';
  reset role;
  update public.erp_role_permissions set can_update=true where role_id=role_ and menu_code='welstory_management';

  update public.app_data set payload=payload||jsonb_build_array(
    product_||jsonb_build_object('kind','제품','privateField',private_),
    material_||'{"kind":"원료육"}'::jsonb,
    jsonb_build_object('id',inactive,'name',tag,'kind','제품','isActive',false))
    where key='labelProducts';
  assert found, 'Missing ERP product catalog';
  insert into public.product_specs(trader,distribution,material,origin,cutting_spec,
    inner_packaging_spec,outer_packaging_spec,price_kg,note)
    values(tag,'삼성웰스토리','목전지','미국산','슬라이스','1KG','5KG',12345,private_) returning id into spec_;
  insert into public.product_specs(trader,distribution,material)
    values(tag,'삼성웰스토리','중지품목') returning id into off_spec;
  insert into public.product_specs(trader,distribution,material)
    values(tag,'직납','기타유통') returning id into other_spec;
  insert into public.product_specs(trader,distribution,material) values(tag,'삼성웰스토리','미연결');
  insert into welstory_private.spec_links(spec_id,product_id,product_name,preset,aliases,extra_presets,extra_products)
    values(spec_,sku,'변경 전','제육',jsonb_build_array(private_),'["갈비"]',
      jsonb_build_array(jsonb_build_object('id',inactive,'name',tag),material_)),
    (off_spec,inactive,tag,'중지','[]','[]','[]'),
    (other_spec,sku,tag,'기타','[]','[]','[]');
  insert into welstory_private.catalog_items(code,name,spec,unit)
    select prefix_||suffix,'납품품목 '||suffix,'1KG*5','BOX' from unnest(array['A','B','C','D','E']) suffix;
  set local role anon;
  reply := public.dbmt_erp_get_welstory_catalog_candidates(token_);
  assert reply @> '{"ok":true}' and not (reply ? 'ledger') and strpos(reply::text,private_)=0,
    'Exposed private fields, aliases or ledger';
  assert reply->'products' @> jsonb_build_array(product_,material_), 'Missing ERP products or raw materials';
  select s into strict candidate from jsonb_array_elements(reply->'specs') s where s->>'trader'=tag;
  assert candidate->>'id'=spec_::text and candidate->'sales_products'=jsonb_build_array(product_,material_)
    and candidate @> '{"material":"목전지","origin":"미국산","cutting_spec":"슬라이스",
      "inner_packaging_spec":"1KG","outer_packaging_spec":"5KG"}'
    and candidate->'presets'='["제육","갈비"]'::jsonb and not (candidate ?| array['price_kg','note','aliases']),
    'Invalid spec scope, stale ERP names, inactive products, missing presets or private spec data';
  assert (select count(*)=5 and bool_and(i->'links'='[]'::jsonb and i->>'revision'='1')
    from jsonb_array_elements(reply->'items') i where left(i->>'code',length(prefix_))=prefix_),
    'Missing unlinked contract items';

  -- Fail a later row after a valid selection. The entire call must roll back.
  select jsonb_agg(row_a||jsonb_build_object('code',prefix_||n)) into batch from generate_series(1,201) n;
  for bad in select value from jsonb_array_elements(jsonb_build_array(
    '[]'::jsonb,'{}'::jsonb,batch,jsonb_build_array(row_a,row_a),jsonb_build_array(row_a-'revision'),
    jsonb_build_array(row_a||'{"links":[]}'::jsonb),
    jsonb_build_array(row_a,row_b||jsonb_build_object('links',jsonb_build_array(first_link,first_link))),
    jsonb_build_array(row_a,row_b||jsonb_build_object('links',jsonb_build_array(first_link||'{"memos":["제육","제 육"]}'::jsonb))),
    jsonb_build_array(row_a,row_b||jsonb_build_object('links',jsonb_build_array(second_link||jsonb_build_object('product_id',inactive))))))
  loop
    begin
      perform public.dbmt_erp_save_welstory_catalog_links(token_,bad);
      assert false, 'Invalid batch accepted';
    exception when raise_exception then null;
    end;
  end loop;
  reset role;
  assert (select count(*)=5 and bool_and(revision=1 and links='[]'::jsonb) from welstory_private.catalog_items
    where left(code,length(prefix_))=prefix_), 'A failed batch changed a contract item';
  set local role anon;

  -- A second user edits C without linking it and links D. Protect D even with its current revision.
  reply := public.dbmt_erp_save_welstory_catalog_item(peer_,prefix_||'C','다른 사용자','2KG','PAC','[]',1);
  assert reply @> '{"ok":true,"item":{"revision":2}}', 'Peer metadata update failed';
  reply := public.dbmt_erp_save_welstory_catalog_item(peer_,prefix_||'D','연결완료','1KG','KG',row_b->'links',1);
  assert reply @> '{"ok":true,"item":{"revision":2}}', 'Peer link failed';
  batch := jsonb_build_array(row_b||jsonb_build_object('code',prefix_||'E'),
    row_a||jsonb_build_object('code',prefix_||'C'),row_a||jsonb_build_object('code',prefix_||'D','revision',2),
    row_a||'{"name":"ignored","spec":"ignored","unit":"ignored"}'::jsonb,
    row_b||jsonb_build_object('code',prefix_||'missing'));
  reply := public.dbmt_erp_save_welstory_catalog_links(token_,batch);
  assert reply @> '{"ok":true}' and reply->'saved'=jsonb_build_array(prefix_||'E',prefix_||'A')
    and reply->'skipped'=jsonb_build_array(prefix_||'C',prefix_||'D',prefix_||'missing'),
    'Incorrect selected, stale, previously linked or missing item treatment';
  reply := public.dbmt_erp_save_welstory_catalog_links(peer_,batch);
  assert reply->'saved'='[]'::jsonb and jsonb_array_length(reply->'skipped')=5,
    'Retry saved an item twice';
  reply := public.dbmt_erp_get_welstory_catalog_candidates(peer_);
  assert (select array_agg(i->>'code' order by i->>'code')=array[prefix_||'B',prefix_||'C']
    from jsonb_array_elements(reply->'items') i where left(i->>'code',length(prefix_))=prefix_),
    'Already linked items still offered, or unchecked items lost';
  reset role;
  assert (select revision=2 and name='납품품목 A' and spec='1KG*5' and unit='BOX' and links=jsonb_build_array(
    first_link||jsonb_build_object('product_name',product_->>'name'),second_link||jsonb_build_object('product_name',material_->>'name'))
    from welstory_private.catalog_items where code=prefix_||'A'), 'Metadata or per-product memo rules changed';
  assert (select revision=1 and links='[]'::jsonb from welstory_private.catalog_items where code=prefix_||'B'),
    'Unchecked item modified';
  assert (select revision=2 and name='다른 사용자' and links='[]'::jsonb from welstory_private.catalog_items where code=prefix_||'C'),
    'Stale item modified';
  assert (select count(*)=2 and bool_and(revision=2 and jsonb_array_length(links)=1 and links @> (row_b->'links'))
    from welstory_private.catalog_items where code in (prefix_||'D',prefix_||'E')), 'Existing link lost or new link missing';
end;
$qa$;

rollback;
