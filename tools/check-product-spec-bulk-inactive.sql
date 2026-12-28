-- Run as the migration owner. The fixture, sessions and audit log roll back together.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
set local plpgsql.check_asserts=on;

do $qa$
declare
  tag text:='qa_spec_'||left(replace(gen_random_uuid()::text,'-',''),12);
  tok text:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  role_ uuid; user_ uuid;
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  other_ uuid:=gen_random_uuid(); off_ uuid:=gen_random_uuid();
  items jsonb:=jsonb_build_array(jsonb_build_object('id',a,'revision',1),jsonb_build_object('id',b,'revision',7));
  original jsonb; links jsonb; bad jsonb; reply jsonb;
begin
  insert into public.erp_roles(code,name) values(tag,tag) returning id into role_;
  insert into public.erp_users(login_id,display_name,password_hash,role_id)
    values(tag,tag,'test',role_) returning id into user_;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(tok,'sha256'),'hex'),user_,now()+interval '1 hour');
  insert into public.erp_role_permissions(role_id,menu_code,can_view,can_update)
    values(role_,'product_specs',true,false);
  insert into public.product_specs(id,trader,distribution,material,cutting_spec,price_kg,note,revision,is_active)
    values(a,tag,'삼성웰스토리','부채살','큐브',21500,'묶음 1',1,true),
          (b,tag,'삼성웰스토리','부채살','슬라이스',21500,'묶음 2',7,true),
          (other_,tag||' 별도','삼성웰스토리','부채살','큐브',25000,'공유 재고',1,true),
          (off_,tag,'삼성웰스토리','후지','세절',5000,'기존 미사용',1,false);
  insert into welstory_private.spec_links(spec_id,product_id,product_name,preset,extra_products)
    select id,tag,'부채살(작업)','큐브',jsonb_build_array(jsonb_build_object('id',tag||'2','name','부채살'))
    from public.product_specs where id in (a,other_);
  select jsonb_object_agg(s.id,to_jsonb(s)) into original from public.product_specs s where s.id in (a,b,other_,off_);
  select jsonb_object_agg(m.spec_id,to_jsonb(m)) into links from welstory_private.spec_links m where m.spec_id in (a,other_);

  set local role anon;
  reply:=public.dbmt_erp_deactivate_product_specs(tok,items);
  assert reply->>'ok'='false','View-only user updated specs';
  reset role;
  update public.erp_role_permissions set can_update=true where role_id=role_ and menu_code='product_specs';
  set local role anon;
  for bad in select v from (values
    ('[]'::jsonb),
    (items||jsonb_build_array(items->0)),
    (jsonb_set(items,'{1,revision}','6')),
    (jsonb_set(items,'{1,id}',to_jsonb(gen_random_uuid()))),
    (jsonb_build_array(items->0,jsonb_build_object('id',off_,'revision',1)))
  ) cases(v) loop
    begin
      perform public.dbmt_erp_deactivate_product_specs(tok,bad);
      assert false,'Accepted empty, duplicate, stale, missing or already inactive selection';
    exception when raise_exception then null;
    end;
  end loop;
  reset role;
  assert (select jsonb_object_agg(s.id,to_jsonb(s))=original from public.product_specs s where s.id in (a,b,other_,off_)),
    'Invalid selection changed a row';

  set local role anon;
  reply:=public.dbmt_erp_deactivate_product_specs(tok,items);
  assert reply->>'ok'='true' and jsonb_array_length(reply->'specs')=2;
  assert reply->'specs' @> jsonb_build_array(jsonb_build_object('id',a,'revision',2,'is_active',false),
                                           jsonb_build_object('id',b,'revision',8,'is_active',false));
  reset role;
  assert (select count(*)=2 from public.product_specs s where s.id in (a,b) and not s.is_active
    and s.revision=(original->(s.id::text)->>'revision')::int+1
    and (to_jsonb(s)-'updated_at'-'revision'-'is_active')=((original->(s.id::text))-'updated_at'-'revision'-'is_active')),
    'Selected specs lost fields';
  assert (select count(*)=2 from public.product_specs s where s.id in (other_,off_) and to_jsonb(s)=original->(s.id::text)),
    'Unselected spec changed';
  assert (select jsonb_object_agg(m.spec_id,to_jsonb(m))=links from welstory_private.spec_links m where m.spec_id in (a,other_)),
    'Welstory links changed';
  assert (select count(*)=2 and count(distinct entity_id)=2 from public.change_logs
    where entity='제품스펙' and entity_id in (a::text,b::text)), 'Expected one audit entry per updated spec';
end;
$qa$;

rollback;
