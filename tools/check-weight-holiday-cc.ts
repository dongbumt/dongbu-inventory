// Disposable local weightqa with the weight tables and weight_holiday_cc migration.
// deno run --no-lock --allow-env --allow-net=127.0.0.1:55479 tools/check-weight-holiday-cc.ts
// Only the SQL data layer is exercised. No mail bridge or SMTP calls.
import assert from "node:assert/strict";
import postgres from "npm:postgres@3.4.7";
import { act, WeightError } from "../supabase/functions/welstory-weight/data.ts";
import type { WeightMaster } from "../supabase/functions/welstory-weight/weight-master.ts";

const host = Deno.env.get("PGHOST"), port = Number(Deno.env.get("PGPORT")), database = Deno.env.get("PGDATABASE");
if (host !== "127.0.0.1" || database !== "weightqa" || !Number.isSafeInteger(port) || port < 1024 || port > 65535) {
  throw Error("Use the disposable local weightqa database.");
}
const sql = postgres({ host, port, database, user: Deno.env.get("PGUSER"), password: Deno.env.get("PGPASSWORD"), max: 1 });
const rollback = new Error("rollback");
try {
  await sql.begin(async (tx) => {
    const siteCode = "TEST-" + crypto.randomUUID().slice(0, 8).toUpperCase();
    const recipient = "to@example.invalid";
    const always = { name: "Always", address: "always@example.invalid" };
    const holiday = { name: "Holiday", address: "holiday@example.invalid" };
    await tx`insert into welstory_private.weight_holiday_cc(site_code,recipient,cc_name,cc)
      values (${siteCode}, ${recipient}, ${holiday.name}, ${holiday.address})`;
    const create = async (itemCode: string, site = siteCode, to = recipient) => {
      const input = {
        centerCode: "E500", siteCode: site, siteName: "Demo", itemCode, itemName: "QA",
        recipientName: "CRM", recipient: to, ccRecipients: [always],
      };
      const { master } = await act(tx, { action: "saveMaster", input });
      assert(master);
      return master;
    };
    const a = await create("A"), b = await create("B");
    const otherSite = await create("C", siteCode + "2");
    const otherCrm = await create("D", siteCode, "other@example.invalid");
    const catalog = (await act(tx, { action: "list" })).masters!;
    assert.deepEqual(catalog.find((m) => m.id === a.id)?.holidayCc, holiday);
    assert.equal(catalog.find((m) => m.id === otherSite.id)?.holidayCc, undefined);
    assert.equal(catalog.find((m) => m.id === otherCrm.id)?.holidayCc, undefined);

    const save = async (date: string, masters: WeightMaster[]) => {
      const items = masters.map((m) => ({
        centerCode: m.centerCode, masterId: m.id, masterVersion: m.version, date, ordered: 15, actual: 14.75,
      }));
      const input = { items, ccRecipients: [{ name: "Untrusted", address: "forged@example.invalid" }] };
      const { document } = await act(tx, { action: "save", input });
      assert(document);
      return document;
    };
    const reserve = (d: { id: string; version: number }) => act(tx, { action: "begin", id: d.id, version: d.version });
    const dates = ["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-02-09"];
    for (const date of dates) {
      const expected = date === "2026-12-31" ? [always] : [always, holiday];
      const draft = await save(date, [a, b]);
      assert.equal(draft.recipient, recipient);
      assert.deepEqual(draft.ccRecipients, expected);
      assert.equal(draft.cc, always.address);
      const { attemptId, document } = await reserve(draft);
      assert.deepEqual(document?.ccRecipients, expected);
      const { attempt } = await act(tx, { action: "attempt", id: attemptId });
      assert.deepEqual(attempt?.ccRecipients, expected);
    }
    for (const master of [otherSite, otherCrm]) {
      assert.deepEqual((await save("2027-01-02", [master])).ccRecipients, [always]);
    }
    assert.deepEqual((await save("2026-12-31", [a, otherSite])).ccRecipients, [always]);
    await assert.rejects(save("2027-01-02", [a, otherSite]), WeightError);
    const pending = await save("2027-01-02", [a]);
    await tx`delete from welstory_private.weight_holiday_cc where site_code=${siteCode} and recipient=${recipient}`;
    await assert.rejects(reserve(pending), (e) => e instanceof WeightError && e.status === 409);
    assert.equal((await tx`select 1 from welstory_private.weight_mail_attempts where adjustment_id=${pending.id}`).length, 0);

    // Reciprocal defaults apply to existing and newly registered sites by address, not display name.
    const beforeRule = await save("2027-01-02", [otherSite]);
    const primary = { name: "Primary", address: recipient };
    await tx`insert into welstory_private.weight_holiday_cc(site_code,recipient,cc_name,cc)
      values ('*', ${recipient}, ${holiday.name}, ${holiday.address}),
             ('*', ${holiday.address}, ${primary.name}, ${primary.address})`;
    await assert.rejects(reserve(beforeRule), (e) => e instanceof WeightError && e.status === 409);
    const reverse = await create("E", siteCode, holiday.address);
    const newSite = await create("F", siteCode + "3", holiday.address);
    const updated = (await act(tx, { action: "list" })).masters!;
    for (const m of [a, b, otherSite]) assert.deepEqual(updated.find((row) => row.id === m.id)?.holidayCc, holiday);
    for (const m of [reverse, newSite]) assert.deepEqual(updated.find((row) => row.id === m.id)?.holidayCc, primary);
    assert.deepEqual((await save("2027-01-02", [otherCrm])).ccRecipients, [always]);
    for (const date of dates) {
      for (const group of [[a, b, otherSite], [reverse, newSite]]) {
        const extra = group[0].recipient === recipient ? holiday : primary;
        const expected = date === "2026-12-31" ? [always] : [always, extra];
        const draft = await save(date, group);
        assert.equal(draft.recipient, group[0].recipient);
        assert.deepEqual(draft.ccRecipients, expected);
        assert.deepEqual((await reserve(draft)).document?.ccRecipients, expected);
      }
    }
    const override = { name: "Site", address: "site@example.invalid" };
    await tx`insert into welstory_private.weight_holiday_cc(site_code,recipient,cc_name,cc)
      values (${siteCode}, ${recipient}, ${override.name}, ${override.address})`;
    const scoped = (await act(tx, { action: "list" })).masters!;
    assert.equal(scoped.length, updated.length);
    assert.deepEqual((await save("2027-01-02", [a])).ccRecipients, [always, override]);
    assert.deepEqual((await save("2027-01-02", [otherSite])).ccRecipients, [always, holiday]);
    assert.deepEqual((await save("2027-01-02", [reverse])).ccRecipients, [always, primary]);
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log("PASS: weekdays, holidays, reciprocal defaults, site overrides, mixed recipients, stale drafts and snapshots. Rolled back.");
} finally {
  await sql.end();
}
