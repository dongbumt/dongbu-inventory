// Run only against a disposable local database with the weight migration applied:
// deno run --no-lock --allow-env --allow-net=127.0.0.1:55479 tools/check-welstory-weight-db.ts
// Set PGDATABASE=weightqa, PGHOST=127.0.0.1, PGPORT=55479, PGUSER and PGPASSWORD.
// No mail driver, real e-mail addresses, production data or access keys are used.
import assert from "node:assert/strict";
import postgres from "npm:postgres@3.4.7";
import { act, WeightError } from "../supabase/functions/welstory-weight/data.ts";
import { groupWeightMasters } from "../supabase/functions/welstory-weight/weight-master-groups.ts";

const host = Deno.env.get("PGHOST"), port = Number(Deno.env.get("PGPORT")), database = Deno.env.get("PGDATABASE");
if (host !== "127.0.0.1" || !Number.isSafeInteger(port) || port < 1024 || port > 65535 || database !== "weightqa") {
  throw Error("Use a disposable local weightqa database.");
}
const sql = postgres({
  host,
  port,
  database,
  user: Deno.env.get("PGUSER"),
  password: Deno.env.get("PGPASSWORD"),
  max: 1,
  prepare: false,
});
const done = new Error("roll back QA");
try {
  await sql.begin(async (tx) => {
    assert.equal((await tx`select current_database() as db`)[0].db, "weightqa");
    // A savepoint mirrors the HTTP boundary for uniqueness and validation errors.
    const call = (action: string, fields = {}) => tx.savepoint((t) => act(t, { action, ...fields }));
    const reject = async (action: string, fields: object, expected?: number) => {
      await assert.rejects(
        call(action, fields),
        (e: unknown) => e instanceof WeightError && (!expected || e.status === expected),
      );
    };
    const ref = (r: { id: string; version: number }) => ({ id: r.id, version: r.version });
    const code = "QA" + crypto.randomUUID().slice(0, 8).toUpperCase();
    const base = {
      centerCode: "E100",
      siteCode: code + "A",
      siteName: "검증처 A",
      itemCode: code,
      itemName: "검증용 후지",
      recipientName: "QA",
      recipient: "qa@example.invalid",
      ccRecipients: [{ name: "참조1", address: "cc1@example.invalid" }, {
        name: "참조2",
        address: "cc2@example.invalid",
      }],
    };
    assert.equal((await call("list")).masters?.length, 0, "Use an empty sandbox");
    await reject("list", { page: -1 });
    await reject("unsupported", {});
    await reject("saveMaster", { input: { ...base, recipient: "bad" } });
    await reject("saveMaster", { input: { ...base, recipientName: "QA\r\nheader" } });
    await reject("saveMaster", { input: { ...base, ccRecipients: [base.ccRecipients[0], base.ccRecipients[0]] } });
    const sites = [base, { ...base, siteCode: code + "B", siteName: "검증처 B" }];
    const { masters } = await call("saveMasterSites", { input: { ...base, sites } });
    assert(masters && masters.length === 2);
    assert.deepEqual(masters[0].ccRecipients, base.ccRecipients);
    assert.match(masters[0].created_at, /Z$/);
    await reject("saveMasterSites", { input: { ...base, sites: [{ ...base, siteCode: "QA-OTHER" }, base] } }, 409);
    assert.equal((await call("list")).masters?.length, 2);
    const imported = await call("importMasterRows", {
      input: [base, { ...base, siteName: "미확인", centerCode: "", siteCode: "" }],
    });
    assert.equal(imported.skipped, 1);
    const pending = imported.masters?.[0];
    assert(pending && !pending.active);
    await reject("setMasterActive", { ...ref(pending), active: true });
    const fixed = (await call("saveMaster", { ...ref(pending), input: { ...base, siteCode: "QA-C" } })).master;
    assert(fixed && fixed.active === 1 && fixed.version === pending.version + 1);
    await reject("saveMaster", { ...ref(fixed), input: { ...base, ccRecipients: undefined } }, 409);
    await reject("deleteMaster", ref(pending), 409);
    const staleGroup = groupWeightMasters(masters)[0];
    await reject("updateMasterGroupContacts", {
      input: { ...base, groupKey: staleGroup.key, members: staleGroup.masters.map(ref) },
    }, 409);
    const group = groupWeightMasters([...masters, fixed])[0];
    const contactInput = {
      ...base,
      groupKey: group.key,
      members: group.masters.map(ref),
      recipient: "changed@example.invalid",
    };
    const changed = (await call("updateMasterGroupContacts", { input: contactInput })).masters;
    assert(changed?.length === 3 && changed.every((m) => m.recipient === contactInput.recipient));
    await reject("updateMasterGroupContacts", { input: contactInput }, 409);
    const [a, b, c] = changed;
    const disabled = (await call("setMasterActive", { ...ref(c), active: false })).master;
    assert(disabled && !disabled.active);
    const enabled = (await call("setMasterActive", { ...ref(disabled), active: true })).master;
    assert(enabled && enabled.active === 1);
    console.log(
      "PASS: master validation, atomic site batches, imports, pending, group versions, deactivation and activation",
    );

    const item = (m: typeof a) => ({
      centerCode: m.centerCode,
      date: "2026-12-27",
      masterId: m.id,
      masterVersion: m.version,
      ordered: 10,
      actual: 9.857,
      unit: "kg",
      itemName: "사용자 변경",
      request: "임의 요청",
    });
    const input = { recipient: "untrusted@example.invalid", subject: "임의 제목", items: [item(a), item(b)] };
    const first = (await call("save", { input })).document;
    assert(first && first.status === "draft");
    assert.equal(first.recipient, contactInput.recipient);
    assert.equal(first.items[0].request, "실중량조정");
    assert.equal(first.items[0].itemName, base.itemName);
    assert.equal(first.items[0].actual, 9.86);
    assert.equal(first.items[0].unit, "KG");
    assert.notEqual(first.subject, input.subject);
    await reject("save", { input: { items: [item(a), { ...item(b), date: "2026-12-28" }] } });
    await reject("save", { input: { items: [item(c)] } });
    const other =
      (await call("saveMaster", { ...ref(enabled), input: { ...enabled, recipient: "different@example.invalid" } }))
        .master;
    assert(other);
    await reject("save", { input: { items: [item(a), item(other)] } });
    await reject("save", { input: { items: [{ ...item(a), actual: -0.1 }] } });
    const empty = (await call("save", { input: { items: [{ ...item(a), actual: null }] } })).document;
    assert(empty);
    await reject("begin", ref(empty));
    await call("delete", ref(empty));
    await reject("delete", ref(empty), 409);
    const draft = (await call("save", { ...ref(first), input })).document;
    assert(draft && draft.version === first.version + 1);
    await reject("save", { ...ref(first), input }, 409);
    await reject("begin", ref(first), 409);
    const sending = await call("begin", { ...ref(draft), input: { ...input, recipient: "forged@example.invalid" } });
    assert(sending.attemptId && sending.document);
    const id = sending.attemptId;
    assert.equal(sending.document.recipient, contactInput.recipient);
    assert.equal((await call("list")).drafts?.length, 0);
    await reject("begin", ref(draft), 409);
    const uncertain = await call("finish", { id, status: "unknown", error: "QA" });
    assert(uncertain.document && uncertain.attempt?.status === "unknown");
    await reject("begin", ref(uncertain.document), 409);
    await reject("save", { ...ref(uncertain.document), input }, 409);
    const sent = await call("finish", { id, status: "sent", messageId: "qa-sent" });
    assert(sent.document && sent.document.status === "sent");
    const late = await call("finish", { id, status: "failed", error: "QA" });
    assert.equal(late.attempt?.status, "sent");
    assert.equal(late.document?.version, sent.document.version);
    assert.equal((await call("attempt", { id })).attempt?.message_id, "qa-sent");
    await reject("delete", ref(sent.document), 409);
    await reject("save", { ...ref(sent.document), input }, 409);
    console.log(
      "PASS: draft validation, server-selected recipients, locked send, duplicate rejection, uncertain and terminal states",
    );

    const retryDraft = (await call("save", { input })).document;
    assert(retryDraft);
    const firstSend = await call("begin", ref(retryDraft));
    const failed = await call("finish", { id: firstSend.attemptId, status: "failed", error: "QA rejected" });
    assert(failed.document?.status === "failed");
    assert.equal((await call("list")).drafts?.[0].id, retryDraft.id);
    const savedAgain = await call("save", { ...ref(failed.document), input });
    assert(savedAgain.document);
    await reject("delete", ref(savedAgain.document), 409);
    const secondSend = await call("begin", ref(savedAgain.document));
    assert.notEqual(secondSend.attemptId, firstSend.attemptId);
    const lateRetry = await call("finish", { id: firstSend.attemptId, status: "sent" });
    assert.equal(lateRetry.attempt?.status, "failed");
    assert.equal(lateRetry.document?.last_attempt_id, secondSend.attemptId);
    await call("finish", { id: secondSend.attemptId, status: "sent" });
    const staleDraft = (await call("save", { input })).document;
    assert(staleDraft);
    await tx`update welstory_private.weight_adjustments set recipient='forged@example.invalid' where id=${staleDraft.id}`;
    await reject("begin", ref(staleDraft), 409);
    await tx`update welstory_private.weight_adjustments set recipient=${contactInput.recipient} where id=${staleDraft.id}`;
    await call("deleteMaster", ref(a));
    await reject("begin", ref(staleDraft));
    const history = (await call("attempt", { id })).attempt;
    assert.deepEqual(history?.ccRecipients, base.ccRecipients);
    assert.equal(history?.items[0].itemName, base.itemName);
    assert.equal((await call("list")).history?.length, 3);
    console.log(
      "PASS: controlled retry, preserved snapshots, contact mismatch, deleted master and terminal retry protection",
    );

    const legacy = crypto.randomUUID();
    await tx`insert into welstory_private.weight_adjustments
      (id, recipient_name, recipient, cc_name, cc, subject, items, status)
      values (${legacy}, 'QA', 'qa@example.invalid', 'old', 'cc@example.invalid', 'old', '[]', 'sent')`;
    await tx`insert into welstory_private.weight_mail_attempts
      (id, adjustment_id, recipient_name, recipient, cc_name, cc, subject, items, status)
      select gen_random_uuid()::text, ${legacy}, 'QA', 'qa@example.invalid', 'old', 'cc@example.invalid', 'old', '[]', 'sent'
      from generate_series(1,48)`;
    const page1 = await call("list"), page2 = await call("list", { page: 1 });
    assert.equal(page1.history?.length, 50);
    assert.equal(page1.hasMore, true);
    assert.equal(page2.history?.length, 1);
    assert.equal(page2.hasMore, false);
    const all = [...page1.history!, ...page2.history!];
    assert.equal(new Set(all.map((i) => i.id)).size, 51);
    const old = all.find((h) => h.adjustment_id === legacy);
    assert(old && old.cc === "cc@example.invalid" && old.ccRecipients === undefined);
    console.log("PASS: legacy CC, history paging and complete non-overlapping results");
    const search = (historyFilter: object, page = 0) => call("list", { historyFilter, page });
    const lines = [
      { date: "2030-01-02", siteCode: "TEST_B", siteName: "두 번째 업체", itemCode: "ZERO01", itemName: "앞다리" },
      { date: "2030-01-03", siteCode: "TEST_C", siteName: "세 번째 업체", itemCode: "ZERO02", itemName: "뒷다리" },
    ];
    await tx`insert into welstory_private.weight_mail_attempts
      (id, adjustment_id, recipient_name, recipient, subject, items, status, created_at)
      select gen_random_uuid()::text, ${legacy}, 'QA', 'qa@example.invalid', '테스트 외 1곳',
        ${JSON.stringify(lines)}, 'sent', '2025-12-31'::timestamptz from generate_series(1,51)`;
    const filter = { from: "2030-01-03", to: "2030-01-03", company: "세번째", item: "zero02" };
    const filtered = await search(filter), last = await search(filter, 1);
    assert.equal(filtered.history?.length, 50);
    assert.equal(filtered.hasMore, true);
    assert.equal(last.history?.length, 1);
    assert.equal(last.hasMore, false);
    assert.deepEqual(last.history?.[0].items, lines, "retain the complete original mail");
    assert.equal((await search({ company: "test_c", item: "뒷 다리" })).history?.length, 50);
    assert.equal((await search({ company: "test_b", item: "뒷다리" })).history?.length, 0);
    assert.equal((await search({ ...filter, from: "2030-01-02", to: "2030-01-02" })).history?.length, 0);
    assert.equal((await search({ to: "2030-01-02", company: "test_c" })).history?.length, 0);
    assert.equal((await search({ from: "2030-01-03", item: "ZERO01" })).history?.length, 0);
    assert.equal((await search({ company: "TEST%" })).history?.length, 0);
    assert.equal((await search({ item: "ZERO" }, 1)).history?.length, 1, "matching two items returns one mail");
    for (const historyFilter of [
      { from: "2030-02-30" }, { from: "2030-01-04", to: "2030-01-03" }, { company: 1 }, { item: "a".repeat(101) },
    ]) await reject("list", { historyFilter }, 400);
    console.log("PASS: inclusive arrival dates, per-line company/item filters and paging before tracking lookup");
    throw done;
  });
} catch (e) {
  if (e !== done) throw e;
  console.log("ROLLED BACK: local PostgreSQL fixtures");
} finally {
  await sql.end();
}
