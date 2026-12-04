-- Run against the deployed read RPC. All users, grants and postings below roll back.
begin;
set local lock_timeout = '5s';

do $qa$
declare
  tag text := 'qa_wsd_' || left(replace(gen_random_uuid()::text,'-',''),12);
  token text := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
  role_id_ uuid;
  user_id_ uuid;
  day_ date := date '2099-01-31';
  reply jsonb;
  rows_ jsonb;
  entry jsonb;
  finance_menu text;
begin
  insert into public.erp_roles(code,name) values(tag,'Welstory delivery QA') returning id into role_id_;
  insert into public.erp_users(login_id,display_name,password_hash,role_id)
    values(tag,'Welstory delivery QA','test',role_id_) returning id into user_id_;
  insert into public.erp_user_sessions(token_hash,user_id,expires_at)
    values(encode(extensions.digest(token,'sha256'),'hex'),user_id_,now()+interval '1 hour');

  insert into public.transactions(id,date,type,product,trader,lot,weight,amount,raw,deleted_at,is_prod_out)
    select tag || suffix,day_ + day_offset,kind,tag,client,tag,12.25,98765,
           '{"boxCount":3,"_serverAudit":{"test":true}}'::jsonb || extra,
           case when deleted then now() end,production
    from (values
      ('-ok',          0,'출고','삼성(김해센터)',     '{}'::jsonb,false,false),
      ('-other',       0,'출고','일반 거래처',         '{}',false,false),
      ('-no-center',   0,'출고','삼성웰스토리',        '{}',false,false),
      ('-partial',     0,'출고','납품삼성(김해센터)',  '{}',false,false),
      ('-in',          0,'입고','삼성(김해센터)',      '{}',false,false),
      ('-deleted',     0,'출고','삼성(김해센터)',      '{}',true,false),
      ('-pending',     0,'출고','삼성(김해센터)',      '{"_pdaProvisional":true}',false,false),
      ('-production',  0,'출고','삼성(김해센터)',      '{}',false,true),
      ('-before',     -1,'출고','삼성(김해센터)',      '{}',false,false),
      ('-after',       1,'출고','삼성(김해센터)',      '{}',false,false)
    ) as f(suffix,day_offset,kind,client,extra,deleted,production);

  set local role anon;
  reply := public.dbmt_erp_get_welstory_deliveries('bad-' || token,day_,day_);
  if reply->>'ok' is distinct from 'false' or reply ? 'transactions' then
    raise exception 'Unknown session must be rejected';
  end if;
  reset role;

  insert into public.erp_role_permissions(role_id,menu_code,can_view)
    values(role_id_,'transactions',true),(role_id_,'customer_ledger',false),(role_id_,'welstory_management',false);
  set local role anon;
  reply := public.dbmt_erp_get_welstory_deliveries(token,day_,day_);
  if reply->>'ok' is distinct from 'false' or reply ? 'transactions' then
    raise exception 'A transaction grant alone must not grant Welstory access';
  end if;
  reset role;

  update public.erp_role_permissions set can_view=(menu_code='welstory_management') where role_id=role_id_;
  set local role anon;
  reply := public.dbmt_erp_get_welstory_deliveries(token,day_,day_);
  if reply->>'ok' is distinct from 'true' then raise exception 'Welstory viewer cannot read deliveries'; end if;
  select jsonb_agg(r) into rows_ from jsonb_array_elements(reply->'transactions') as r
    where left(r->>'id',length(tag))=tag;
  if jsonb_array_length(rows_) is distinct from 1 then raise exception 'Unexpected center/date/type scope'; end if;
  entry := rows_->0;
  if not (entry @> jsonb_build_object('id',tag || '-ok','date',day_,'type','출고','product',tag,
                                      'trader','삼성(김해센터)','lot',tag,'weight',12.25,'boxCount',3))
     or entry->>'amount' is not null or entry ?| array['raw','price','_serverAudit'] then
    raise exception 'Incorrect delivery details or unauthorized financial fields';
  end if;
  reset role;

  foreach finance_menu in array array['transactions','customer_ledger'] loop
    update public.erp_role_permissions set can_view = (menu_code=finance_menu)
      where role_id=role_id_ and menu_code in ('transactions','customer_ledger');
    set local role anon;
    reply := public.dbmt_erp_get_welstory_deliveries(token,day_,day_);
    select r into entry from jsonb_array_elements(reply->'transactions') as r where r->>'id'=tag || '-ok';
    if reply->>'ok' is distinct from 'true' or (entry->>'amount')::numeric is distinct from 98765 then
      raise exception 'Missing booked amount for % viewer', finance_menu;
    end if;
    reset role;
  end loop;
end;
$qa$;

rollback;
