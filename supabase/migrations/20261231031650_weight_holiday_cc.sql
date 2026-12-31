-- Extra recipients are private ERP configuration, never supplied by the browser.
-- Match by both customer and primary CRM. A change of CRM needs its own rule.
create table welstory_private.weight_holiday_cc (
  site_code text not null check (site_code <> '' and site_code = upper(btrim(site_code))),
  recipient text not null check (recipient <> '' and recipient = lower(btrim(recipient))),
  cc_name text not null check (btrim(cc_name) <> ''),
  cc text not null check (cc <> '' and cc = lower(btrim(cc)) and cc <> recipient),
  primary key (site_code, recipient)
);
alter table welstory_private.weight_holiday_cc enable row level security;
revoke all on table welstory_private.weight_holiday_cc from public, anon, authenticated, service_role;
