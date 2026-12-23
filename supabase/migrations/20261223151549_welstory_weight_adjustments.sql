-- Preserve the original Sites record IDs, revision counters and snapshots.
-- These domain records do not post inventory, sales or settlement changes.
create table welstory_private.weight_masters (
  id text primary key,
  center_code text not null, site_code text not null, site_name text not null,
  item_code text not null, item_name text not null,
  recipient_name text not null, recipient text not null,
  cc_name text not null default '', cc text not null default '', cc_recipients text,
  active integer not null default 1 check (active in (0,1)),
  version integer not null default 1 check (version>0),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (cc_recipients is null or jsonb_typeof(cc_recipients::jsonb)='array')
);
create unique index weight_active_item on welstory_private.weight_masters(center_code,site_code,item_code) where active=1;

create table welstory_private.weight_adjustments (
  id text primary key, recipient_name text not null, recipient text not null,
  cc_name text not null default '', cc text not null default '', cc_recipients text,
  subject text not null, items text not null check (jsonb_typeof(items::jsonb)='array'),
  status text not null default 'draft' check (status in ('draft','sending','sent','failed','unknown')),
  version integer not null default 1 check (version>0), last_attempt_id text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (cc_recipients is null or jsonb_typeof(cc_recipients::jsonb)='array')
);
create index weight_pending on welstory_private.weight_adjustments(updated_at desc,id desc) where status in ('draft','failed');

create table welstory_private.weight_mail_attempts (
  id text primary key, adjustment_id text not null references welstory_private.weight_adjustments(id),
  recipient_name text not null, recipient text not null,
  cc_name text not null default '', cc text not null default '', cc_recipients text,
  subject text not null, items text not null check (jsonb_typeof(items::jsonb)='array'),
  status text not null default 'sending' check (status in ('sending','sent','failed','unknown')),
  message_id text, error_message text not null default '',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (cc_recipients is null or jsonb_typeof(cc_recipients::jsonb)='array')
);
create index weight_mail_history on welstory_private.weight_mail_attempts(created_at desc,id desc);
create index weight_mail_document on welstory_private.weight_mail_attempts(adjustment_id);
create table welstory_private.weight_settings (
  singleton boolean primary key default true check (singleton),
  introduction text not null default '', accepting boolean not null default false
);
insert into welstory_private.weight_settings default values;
create table welstory_private.weight_audit (
  id bigint generated always as identity primary key,
  actor uuid not null, operation text not null, entity_ids text[] not null,
  created_at timestamptz not null default now()
);
alter table welstory_private.weight_settings enable row level security;
alter table welstory_private.weight_masters enable row level security;
alter table welstory_private.weight_adjustments enable row level security;
alter table welstory_private.weight_mail_attempts enable row level security;
alter table welstory_private.weight_audit enable row level security;
revoke all on welstory_private.weight_settings,welstory_private.weight_masters,
  welstory_private.weight_adjustments,welstory_private.weight_mail_attempts,welstory_private.weight_audit
  from public,anon,authenticated,service_role;

-- The existing sender is managed separately from this repository. Keep the
-- site's key valid and provision an independent server-only ERP credential.
do $setup$
declare bridge text;
begin
  if to_regclass('public.wellstory_mail_bridge_keys') is not null
     and to_regclass('vault.decrypted_secrets') is not null then
    select decrypted_secret into bridge from vault.decrypted_secrets where name='dbmt_welstory_weight_sender';
    if bridge is null then
      bridge:=encode(extensions.gen_random_bytes(32),'hex');
      perform vault.create_secret(bridge,'dbmt_welstory_weight_sender','ERP weight adjustment mail bridge');
    end if;
    insert into public.wellstory_mail_bridge_keys(token_hash)
      values(encode(extensions.digest(bridge,'sha256'),'hex')) on conflict do nothing;
  end if;
end;
$setup$;

-- A new menu must not inherit send or contact access from inventory viewers.
insert into public.erp_permission_catalog(menu_code,menu_name,sort_order)
  values('welstory_weight','삼성웰스토리 실중량조정',202);
insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete,can_api_send)
  select id,'welstory_weight',true,true,true,true,true from public.erp_roles where code='system_admin';
