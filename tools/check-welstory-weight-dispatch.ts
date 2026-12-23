// Offline end-to-end HTTP test. Requires an idle disposable weightqa database
// with the ERP migrations installed. No network access outside localhost.
// deno run --no-lock --allow-env --allow-net=127.0.0.1:55479 tools/check-welstory-weight-dispatch.ts
import assert from "node:assert/strict";
import postgres from "npm:postgres@3.4.7";
import { createHandler } from "../supabase/functions/welstory-weight/handler.ts";
import type { WeightMaster } from "../supabase/functions/welstory-weight/weight-master.ts";

const host = Deno.env.get("PGHOST"), port = Number(Deno.env.get("PGPORT")), database = Deno.env.get("PGDATABASE");
if (host !== "127.0.0.1" || database !== "weightqa" || !Number.isSafeInteger(port) || port < 1024 || port > 65535) {
  throw Error("Use the local weightqa test database.");
}
const options = {
  host,
  port,
  user: Deno.env.get("PGUSER"),
  password: Deno.env.get("PGPASSWORD"),
  prepare: false,
  fetch_types: false,
};
const admin = postgres({ ...options, database: "postgres", max: 1 });
const qa = "weightdispatchqa_" + crypto.randomUUID().replaceAll("-", "");
try {
  await admin`create database ${admin(qa)} template weightqa`;
  const db = postgres({ ...options, database: qa, max: 4 });
  try {
    assert.equal((await db`select current_database() as db`)[0].db, qa);
    await test(db);
  } finally {
    await db.end();
    await admin`drop database ${admin(qa)}`;
    console.log("REMOVED: temporary dispatch fixture database");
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
  const recipient = "qa-crm@example.invalid";
  await db`create schema if not exists vault`;
  await db`create table vault.decrypted_secrets(name text primary key, decrypted_secret text)`;
  await db`insert into vault.decrypted_secrets values ('dbmt_welstory_weight_sender', ${mailKey})`;
  await db`update welstory_private.weight_settings set accepting=true`;
  await db`insert into public.erp_roles (id, code, name) values (${role}, 'weightqa', 'Weight QA')`;
  await db`insert into public.erp_users (id, login_id, display_name, password_hash, role_id)
    values (${user}, 'weightqa', 'QA', 'unused', ${role})`;
  await db`insert into public.erp_user_sessions (token_hash, user_id, expires_at)
    values (encode(extensions.digest(${auth}, 'sha256'), 'hex'), ${user}, now()+interval '1 hour')`;
  await db`insert into public.erp_role_permissions(role_id,menu_code,can_view,can_create,can_update,can_delete,can_api_send)
    values (${role},'welstory_weight',true,true,true,false,true), (${role},'welstory_management',false,false,false,false,false)`;

  const requests: Body[] = [];
  let inFlight: unknown;
  const bridge: Parameters<typeof createHandler>[1] = async (key, body) => {
    assert.equal(key, mailKey);
    requests.push(body);
    if (body.action === "send") {
      inFlight = findRow(await lookup(), primary).previous;
      assert.equal(await denied("save", { input: body.input }), 409);
      return { status: "sent", messageId: "qa-sent" };
    }
    if (body.action === "opens") return { opens: [] };
    throw Error("Unexpected mock transport request");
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
    assert(!r.data.history && !r.data.masters && !r.data.drafts && !r.data.rows && !r.data.issues);
    return r.status;
  }
  const sends = () => requests.filter((r) => r.action === "send");
  const ref = (r: { id: string; version: number }) => ({ id: r.id, version: r.version });

  const shipDate = "2026-12-25", due = "2026-12-26";
  const checkedAt = "2026-12-25T02:15:00.000Z";
  const lookup = (date = shipDate) => ok("dispatch", { shipDate: date });
  const seeOrders = (allowed: boolean) =>
    db`update public.erp_role_permissions set can_view=${allowed}
      where role_id=${role} and menu_code='welstory_management'`;
  assert.equal(await denied("dispatch", { shipDate }, random()), 401);
  assert.equal(await denied("dispatch", { shipDate }), 403);
  await seeOrders(true);
  for (const column of ["can_view", "can_create", "can_update"]) {
    await db`update public.erp_role_permissions set ${
      db(column)
    }=false where role_id=${role} and menu_code='welstory_weight'`;
    assert.equal(await denied("dispatch", { shipDate }), 403);
    await db`update public.erp_role_permissions set ${
      db(column)
    }=true where role_id=${role} and menu_code='welstory_weight'`;
  }
  await denied("dispatch", {});
  await denied("dispatch", { shipDate: "2026-02-30" });
  const empty = await lookup();
  assert.equal(empty.checkedAt, null);
  assert.deepEqual(empty.rows, []);
  console.log("PASS: ERP session, both menu permissions, calendar validation and missing dispatch");

  async function register(itemCode: string, overrides: Body = {}): Promise<WeightMaster> {
    const input = {
      centerCode: "E100",
      siteCode: "00123456",
      siteName: "시험 사업장",
      itemCode,
      itemName: "등록 시험 제품",
      recipientName: "시험 담당자",
      recipient,
      ...overrides,
    };
    return (await ok("saveMaster", { input })).master;
  }
  const retired = await register("1000800123");
  await ok("setMasterActive", { ...ref(retired), active: false });
  const primary = await register(retired.itemCode);
  const gimhae = await register("1000800124", { centerCode: "E300" });
  const legacy = await register("1000800125");
  const missingKg = await register("1000800126");
  const inactive = await register("1000800127");
  await ok("setMasterActive", { ...ref(inactive), active: false });
  const ambiguous = await register("1000800128");
  await register(ambiguous.itemCode, { siteCode: "00123457" });

  const line = (master: WeightMaster, fields: Body = {}) => ({
    key: random(),
    name: "출고 표시 품목",
    center: "용인 1",
    store: master.siteName,
    itemCode: master.itemCode,
    unit: "KG",
    qty: 2,
    boxKg: null,
    ...fields,
  });
  const codes = { centerCode: primary.centerCode, siteCode: primary.siteCode, due };
  const first = line(primary, { ...codes, qty: 1.25 });
  const orders = [
    first,
    line(primary, { ...codes, center: "용인 2", qty: 2, unit: "BOX", boxKg: 5 }),
    line(primary, { ...codes, center: "용인 3", qty: 3, unit: "PAC", boxKg: 0.5 }),
    line(gimhae, { center: "김해 1" }),
    line(legacy),
    // The KG subtotal alone would understate the order when the BOX line cannot be converted.
    line(missingKg, codes),
    line(missingKg, { ...codes, unit: "BOX" }),
    line(inactive, codes),
    line(ambiguous),
    line(primary, { ...codes, siteCode: "09999999" }),
    line(primary, { ...codes, center: "왜관 1", centerCode: "E200" }),
    line(primary, { ...codes, itemCode: "9999999999" }),
  ];
  async function snapshot(date: string, rows: Body[]) {
    // additions is a comparison against a previous snapshot, already included in order_lines.
    await db`insert into welstory_private.dispatch_latest(ship_date, observed_at, checked_at, summary, order_lines, additions)
      values (${date},${checkedAt},${checkedAt},'[]',${db.json(rows as postgres.JSONValue)},${
      db.json(rows.slice(0, 1) as postgres.JSONValue)
    })
      on conflict (ship_date) do update set order_lines=excluded.order_lines, additions=excluded.additions`;
  }
  const state = async () =>
    (await db`select
    (select jsonb_agg(to_jsonb(a) order by a.id) from welstory_private.weight_audit a) audit,
    (select jsonb_agg(to_jsonb(w) order by w.id) from welstory_private.weight_adjustments w) drafts,
    (select jsonb_agg(to_jsonb(t) order by t.id) from welstory_private.weight_mail_attempts t) attempts,
    (select jsonb_agg(to_jsonb(m) order by m.id) from welstory_private.weight_masters m) masters,
    (select jsonb_agg(to_jsonb(d) order by d.ship_date) from welstory_private.dispatch_latest d) dispatch`)[0];
  const findRow = (result: { rows: Body[] }, master: WeightMaster) => {
    const row = result.rows.find((r) => r.masterId === master.id);
    assert(row);
    assert.equal(row.masterVersion, master.version);
    assert(row.source);
    return row;
  };
  await snapshot(shipDate, orders);
  await snapshot("2026-12-24", [line(gimhae, { center: "김해 1" })]);
  await snapshot("2026-12-23", []);
  const before = await state();
  const noOrders = await lookup("2026-12-23");
  assert(noOrders.checkedAt);
  assert.deepEqual(noOrders.rows, []);
  const result = await lookup();
  assert.equal(result.shipDate, shipDate);
  assert.equal(Date.parse(result.checkedAt), Date.parse(checkedAt));
  assert.equal(result.lineCount, orders.length);
  assert.equal(result.rows.length, 3);
  assert(result.masters.some((m: WeightMaster) => m.id === primary.id && m.itemName === primary.itemName));
  const row = findRow(result, primary);
  assert.equal(row.ordered, 12.75);
  assert.equal(row.date, due);
  assert.equal(row.previous, null);
  assert.equal(findRow(result, legacy).date, due);
  assert.equal(findRow(result, gimhae).date, "2026-12-28");
  assert.equal(findRow(await lookup("2026-12-24"), gimhae).date, due);
  for (const target of [missingKg, ambiguous]) {
    assert(result.issues.some((issue: Body) => issue.itemCode === target.itemCode && issue.reason));
  }
  assert.deepEqual(await lookup(), result);
  assert.deepEqual(await state(), before);
  assert.equal(requests.length, 0);
  console.log(
    "PASS: codes, legacy dates, KG/BOX/PAC, no double-counted additions, no inactive or ambiguous matches, read-only import",
  );

  const item = {
    masterId: primary.id,
    masterVersion: primary.version,
    centerCode: primary.centerCode,
    date: row.date,
    ordered: row.ordered,
    actual: 12.68,
    unit: "KG",
    dispatchShipDate: shipDate,
  };
  const draft = (changes: Body = {}) => ({ input: { items: [{ ...item, ...changes }] } });
  await seeOrders(false);
  assert.equal(await denied("save", draft()), 403);
  await seeOrders(true);
  await denied("save", { input: { items: [item, { ...item, key: "second" }] } });
  await denied("save", draft({ masterVersion: primary.version + 1 }));
  await denied("save", draft({ masterId: missingKg.id, masterVersion: missingKg.version, ordered: 2 }));
  await denied("save", draft({ unit: "BOX" }));
  await denied("save", draft({ ordered: 15 }));
  await denied("save", draft({ date: "2026-12-27" }));
  await denied("save", draft({ dispatchShipDate: "2026-12-23" }));
  await denied("save", draft({ dispatchShipDate: "2026-02-30" }));
  const changed = [{ ...first, qty: 2.25 }, ...orders.slice(1)];
  await snapshot(shipDate, changed);
  await denied("save", draft());
  assert.equal(findRow(await lookup(), primary).ordered, 13.75);
  await snapshot(shipDate, orders);
  assert.deepEqual(await state(), before);

  const { document } = await ok("save", draft());
  const saved = document.items[0];
  assert.equal(document.recipient, recipient);
  for (const field of ["centerCode", "siteCode", "siteName", "itemCode", "itemName"] as const) {
    assert.equal(saved[field], primary[field]);
  }
  for (const [field, value] of Object.entries(item)) assert.equal(saved[field], value);
  assert.equal(findRow(await lookup(), primary).previous, "draft");
  const originalDraft = await state();
  await seeOrders(false);
  assert.equal(await denied("send", ref(document)), 403);
  await seeOrders(true);
  assert.deepEqual(await state(), originalDraft);
  await snapshot(shipDate, changed);
  const pending = await state();
  await denied("send", ref(document));
  assert.deepEqual(await state(), pending);
  assert.equal(sends().length, 0);

  const { document: updated } = await ok("save", { ...ref(document), ...draft({ ordered: 13.75 }) });
  const sent = await ok("send", ref(updated));
  assert.equal(inFlight, "sending");
  assert.equal(sent.document.status, "sent");
  assert.equal(sent.attempt.items[0].ordered, 13.75);
  assert.equal(sent.attempt.items[0].actual, item.actual);
  assert.equal(sends().length, 1);
  assert.equal((sends()[0].input as Body).recipient, recipient);
  const history = await lookup();
  assert.equal(findRow(history, primary).previous, "sent");
  assert.equal(findRow(history, legacy).previous, null);
  assert.equal(findRow(history, gimhae).previous, null);
  assert.equal(findRow(await lookup("2026-12-24"), gimhae).previous, null);
  await seeOrders(false);
  const manual = await ok("save", draft({ dispatchShipDate: undefined, date: "2026-12-31", ordered: 11 }));
  assert.equal(manual.document.items[0].ordered, 11);
  assert.equal(manual.document.items[0].dispatchShipDate, undefined);
  assert.equal(sends().length, 1);
  console.log(
    "PASS: permissions & current orders checked on save and send, drafts, mock delivery, history and manual entry",
  );
}
