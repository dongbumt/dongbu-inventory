// Offline end-to-end HTTP test. Requires an idle disposable weightqa database
// with the ERP migrations installed. No network access outside localhost.
// deno run --no-lock --allow-env --allow-net=127.0.0.1:55479 tools/check-welstory-weight-endpoint.ts
import assert from "node:assert/strict";
import postgres from "npm:postgres@3.4.7";
import { createHandler } from "../supabase/functions/welstory-weight/handler.ts";

const host = Deno.env.get("PGHOST"), port = Number(Deno.env.get("PGPORT")), database = Deno.env.get("PGDATABASE");
if (host !== "127.0.0.1" || database !== "weightqa" || !Number.isSafeInteger(port) || port < 1024 || port > 65535) {
  throw Error("Use the local weightqa test database.");
}
const options = { host, port, user: Deno.env.get("PGUSER"), password: Deno.env.get("PGPASSWORD"), prepare: false, fetch_types: false };
const admin = postgres({ ...options, database: "postgres", max: 1 });
const qa = "weightendpointqa_" + crypto.randomUUID().replaceAll("-", "");
// Production transactions and SMTP are never used. A fresh database permits
// concurrent requests on separate connections, including committed send locks.
try {
  await admin`create database ${admin(qa)} template weightqa`;
  const db = postgres({ ...options, database: qa, max: 4 });
  try {
    assert.equal((await db`select current_database() as db`)[0].db, qa);
    await test(db);
  } finally {
    await db.end();
    await admin`drop database ${admin(qa)}`;
    console.log("REMOVED: temporary endpoint fixture database");
  }
} finally {
  await admin.end();
}

function random() {
  return (crypto.randomUUID() + crypto.randomUUID()).replaceAll("-", "");
}
type Body = Record<string, unknown>;
async function test(db: postgres.Sql) {
  const auth = random(), mailKey = random();
  const role = crypto.randomUUID(), user = crypto.randomUUID();
  const sender = "qa-sender@example.invalid", recipient = "qa-crm@example.invalid";
  const readAt = "2026-12-26T01:23:45.000Z";
  await db`create schema if not exists vault`;
  await db`create table vault.decrypted_secrets(name text primary key, decrypted_secret text)`;
  await db`insert into vault.decrypted_secrets values ('dbmt_welstory_weight_sender', ${mailKey})`;
  await db`update welstory_private.weight_settings set introduction='QA introduction', accepting=false`;
  await db`insert into public.erp_roles (id, code, name) values (${role}, 'weightqa', 'Weight QA')`;
  await db`insert into public.erp_users (id, login_id, display_name, password_hash, role_id)
    values (${user}, 'weightqa', 'QA', 'unused', ${role})`;
  await db`insert into public.erp_user_sessions (token_hash, user_id, expires_at)
    values (encode(extensions.digest(${auth}, 'sha256'), 'hex'), ${user}, now()+interval '1 hour')`;
  await db`insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete,can_api_send)
    values (${role},'welstory_weight',false,false,false,false,false)`;

  const contacts = {
    recipientName: "기준정보 담당자",
    recipient,
    ccRecipients: [{ name: "참조", address: "qa-cc@example.invalid" }],
  };
  const base = {
    ...contacts,
    itemCode: "QA01",
    itemName: "가상 제품",
    siteCode: "W01",
    siteName: "가상 사업장",
    centerCode: "E100",
  };
  const requests: Body[] = [];
  let failSend = false, failOpens = false;
  const bridge: Parameters<typeof createHandler>[1] = async (key, body) => {
    assert.equal(key, mailKey);
    requests.push(body);
    switch (body.action) {
      case "health":
        return { configured: true, sender };
      case "verify":
        return { configured: true, sender, verified: true };
      case "opens":
        if (failOpens) throw new Error("mock unavailable");
        return { opens: (body.ids as string[]).map((id) => ({ id, trackingEnabled: true, firstOpenAt: readAt })) };
      case "send":
        // Overlap the duplicate request with a slow fake transport.
        await new Promise((resolve) => setTimeout(resolve, 90));
        if (failSend) throw new Error("timeout");
        return { status: "sent", messageId: "qa-sent" };
      case "status":
        return { status: "sent", messageId: "qa-confirmed" };
      default:
        throw new Error("Unexpected bridge request");
    }
  };
  const handler = createHandler(db, bridge);
  const url = "https://qa.example.invalid/functions/v1/welstory-weight";
  const headers = { "Content-Type": "application/json", Origin: "https://dongbumt.github.io" };
  async function post(action: string, payload: Body = {}, p_token = auth) {
    const res = await handler(
      new Request(url, { method: "POST", headers, body: JSON.stringify({ action, p_token, ...payload }) }),
    );
    const text = await res.text();
    assert(!text.includes(auth) && !text.includes(mailKey), "Do not expose server or session credentials");
    return { status: res.status, ok: res.ok, data: JSON.parse(text) };
  }
  async function ok(action: string, payload: Body = {}) {
    const result = await post(action, payload);
    assert(result.ok, `${action} failed (${result.status}): ${result.data.error}`);
    return result.data;
  }
  async function denied(action: string, payload: Body = {}, p_token = auth) {
    const r = await post(action, payload, p_token);
    assert(r.status >= 400 && r.status < 500, `Expected rejection of ${action}, got ${r.status}`);
    assert(!r.data.history && !r.data.masters && !r.data.drafts);
  }
  const sends = () => requests.filter((r) => r.action === "send");
  const ref = (r: { id: string; version: number }) => ({ id: r.id, version: r.version });
  const bad = await handler(new Request(url, { method: "POST", headers, body: "{" }));
  assert.equal(bad.ok, false);
  assert.equal((await handler(new Request(url))).ok, false);
  await denied("list", {}, "");
  await denied("list", {}, random());
  await denied("list");
  await db`update public.erp_role_permissions set can_view=true, can_create=true, can_update=true,can_delete=true,can_api_send=true
    where role_id=${role}`;
  await denied("saveMaster", { input: base });
  assert.equal((await db`select count(*)::int as n from welstory_private.weight_masters`)[0].n, 0);
  await db`update welstory_private.weight_settings set accepting=true`;
  await db`update public.erp_role_permissions set can_create=false,can_update=false,can_delete=false,can_api_send=false where role_id=${role}`;
  const initial = await ok("list");
  assert.deepEqual(initial.masters, []);
  assert.equal(initial.mail.sender, sender);
  assert.equal(initial.mail.introduction, "QA introduction");
  await denied("saveMaster", { input: base });
  await denied("verify");
  assert.equal(requests.some((r) => r.action === "verify"), false);
  await db`update public.erp_role_permissions set can_create=true, can_update=true,can_delete=true,can_api_send=true,can_admin=true
    where role_id=${role}`;
  await denied("unknown");
  await denied("list", { page: -1 });
  await denied("saveMaster", { input: { ...base, recipient: "bad-address" } });
  assert.equal((await ok("verify")).verified, true);
  console.log(
    "PASS: invalid input, inactive cutover, session, role permissions, sender health and mock connection verification",
  );

  const { master } = await ok("saveMaster", { input: base });
  const input = {
    recipient: "arbitrary@example.invalid",
    items: [{
      masterId: master.id,
      masterVersion: master.version,
      date: "2026-12-26",
      centerCode: "E100",
      ordered: 20,
      actual: 19.94,
    }],
  };
  const { document } = await ok("save", { input });
  assert.equal(document.recipient, recipient);
  const forged = { ...ref(document), input: { ...input, recipient: "forged@example.invalid" }, status: "sent" };
  for (const internal of ["begin", "attempt", "finish"]) await denied(internal, forged);
  await denied("send", { ...forged, version: 999 });
  await db`update public.erp_role_permissions set can_api_send=false,can_delete=false where role_id=${role}`;
  await denied("send", forged);
  await denied("delete", ref(document));
  await denied("deleteMaster", ref(master));
  await db`update public.erp_role_permissions set can_api_send=true,can_delete=true where role_id=${role}`;
  assert.equal(sends().length, 0);
  const [a, b] = await Promise.all([post("send", forged), post("send", forged)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(sends().length, 1, "only one delivery for competing requests");
  const sent = a.ok ? a.data : b.data;
  assert.equal(sent.attempt.id, sends()[0].id);
  assert.equal(sent.attempt.status, "sent");
  assert.equal(sent.attempt.first_open_at, readAt);
  assert.equal(sent.document.status, "sent");
  assert.equal((sends()[0].input as Body).recipient, recipient);
  assert.deepEqual((sends()[0].input as Body).ccRecipients, contacts.ccRecipients);
  assert(!JSON.stringify(requests).includes(auth));
  await denied("send", ref(sent.document));
  await denied("delete", ref(sent.document));
  const terminal = await ok("refresh", { id: sent.attempt.id });
  assert.equal(terminal.attempt.message_id, "qa-sent");
  assert.equal(requests.some((r) => r.action === "status"), false);
  console.log("PASS: private actions, permission checks, stale data, concurrent sends, trusted CRM, CC and tracking");

  failSend = true;
  const { document: second } = await ok("save", { input });
  const uncertain = await ok("send", ref(second));
  assert.equal(uncertain.attempt.status, "unknown");
  await denied("send", ref(uncertain.document));
  await denied("save", { ...ref(uncertain.document), input });
  failSend = false;
  const confirmed = await ok("refresh", { id: uncertain.attempt.id });
  assert.equal(confirmed.document.status, "sent");
  assert.equal(confirmed.attempt.message_id, "qa-confirmed");
  assert.equal(requests.filter((r) => r.action === "status").length, 1);
  assert.equal(sends().length, 2, "status check must not send again");
  failOpens = true;
  const offline = await ok("list");
  assert(offline.openError);
  assert.equal(offline.history[0].open_tracking, "unavailable");
  assert.equal(offline.history[0].first_open_at, null);
  failOpens = false;
  const ready = await ok("list");
  assert.equal(ready.history.length, 2);
  assert.equal(ready.history[0].first_open_at, readAt);
  assert.equal(ready.drafts.length, 0);
  const audit = await db`select operation, actor, entity_ids from welstory_private.weight_audit order by id`;
  assert(audit.length && audit.every((e) => e.actor === user));
  assert.equal(audit.filter((e) => e.operation === "send").length, 2);
  assert(audit.some((e) => e.operation === "refresh" && e.entity_ids.includes(confirmed.attempt.id)));
  await db`update public.erp_user_sessions set expires_at=now()-interval '1 minute' where user_id=${user}`;
  await denied("list");
  assert.equal(sends().length, 2);
  console.log("PASS: timeout, explicit result reconciliation, no resend, tracking outage, audit, expired session");
}
