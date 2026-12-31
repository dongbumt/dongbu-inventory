// Playwright isolation test. Every API call is an in-memory fixture.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const now = "2026-12-22T16:00:00Z";
const today = "2026-12-23",
  tomorrow = "2026-12-24";
const masters = Array.from({ length: 8 }, (_, i) => ({
  id: randomUUID(),
  version: 1,
  active: 1,
  created_at: now,
  updated_at: now,
  centerCode: i === 1 ? "E200" : "E100",
  siteCode: "QA" + i,
  siteName: "가상점" + i,
  itemCode: "IT" + i,
  itemName: "가상품목" + i,
  recipientName: "시험담당",
  recipient: "test@example.invalid",
  ccName: "참조팀",
  ...(i === 7 ? { holidayCc: { name: "휴일담당", address: "holiday@example.invalid" } } : {}),
  cc: i === 6 ? "other@example.invalid" : "cc@example.invalid",
}));
const rows = masters.map((m, i) => ({
  masterId: m.id,
  masterVersion: m.version,
  date: i === 7 ? "2026-12-25" : tomorrow,
  ordered: 10 + i,
  source: i === 0 ? "2 BOX × 5 KG" : 10 + i + " KG",
  previous: [null, null, "sent", "draft", "sending", "unknown", null, null][i],
}));
const issues = [{ center: "용인", store: "미등록", itemCode: "TEST", name: "<b>품목</b>", reason: "기준정보 미등록" }];
const shipmentDate = "2026-12-03";
const shipment = (weight, lot, extra = {}) => ({
  id: randomUUID(), weight, lot, product: "가상품목", origin: "국내산", brand: "시험", note: "", boxes: 1,
  used: false, manualOnly: false, ...extra,
});
const unique = shipment(9.21, "QA01");
const shared = [shipment(14.22, "QA02"), shipment(15.83, "QA03")];
const parts = [shipment(6.91, "QA04"), shipment(7.72, "QA05"), shipment(1.23, "QA06", { used: true })];
const review = shipment(13.56, "QA07", { manualOnly: true });
const contested = shipment(7.17, "QA08");
const shipmentRows = [[unique], [], shared, shared, parts, [review], [contested], [contested]].map((candidates, i) => ({
  ...rows[i], date: "2026-12-04", previous: null, candidates,
}));

async function test() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  const page = await browser.newPage({ serviceWorkers: "block", timezoneId: "America/Los_Angeles" });
  const calls = [],
    errors = [],
    confirms = [],
    drafts = [];
  let stale,
    history = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", async (d) => {
    confirms.push(d.message());
    await d.dismiss();
  });
  const origin = "https://erp-weight.test/";
  await page.route("**/*", (r) => {
    if (r.request().url() === origin)
      return r.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><main></main>' });
    errors.push(r.request().url());
    return r.abort();
  });
  await page.exposeFunction("mockWeightRequest", async (body) => {
    calls.push(body);
    if (body.action === "list") return { masters, drafts, history, mail: { configured: true }, hasMore: false };
    if (body.action === "dispatch") {
      const shipDate = body.shipDate;
      const result = { shipDate, checkedAt: now, lineCount: rows.length + 1, rows, masters, issues };
      if (shipDate === shipmentDate)
        return { ...result, lineCount: shipmentRows.length, rows: shipmentRows, issues: [] };
      if (shipDate === "2026-12-01")
        return new Promise((resolve) => {
          stale = () => resolve(result);
        });
      if (shipDate === "2026-12-02") throw Error("시험 조회 실패");
      if (shipDate === tomorrow) return { ...result, lineCount: 0, rows: [], issues: [] };
      return result;
    }
    if (body.action === "save") {
      const document = {
        ...body.input,
        id: body.id || randomUUID(),
        version: 1,
        status: "draft",
        created_at: now,
        updated_at: now,
      };
      drafts.push(document);
      return { document };
    }
    errors.push(body.action);
    throw Error("Unexpected action");
  });
  const launch = "출고요청서 불러오기";
  const mount = async (canImport, canEdit) => {
    await page.evaluate(
      ([canImport, canEdit]) => {
        window.stopWeight?.();
        window.stopWeight = window.DBMTWelstoryWeightUI.mount(document.querySelector("main"), {
          request: window.mockWeightRequest,
          canEdit,
          canImport,
          canManage: false,
          canSend: true,
          canDelete: true,
        });
      },
      [canImport, canEdit],
    );
    await page.locator(".weight-toolbar").waitFor();
  };
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  const click = (name, root) => button(name, root).click();
  const input = (name) => page.getByLabel(name, { exact: true });
  const dialog = page.getByRole("dialog", { name: launch });
  const group = input("입고일 및 수신 그룹");
  const actual = input("1번 품목 실중량");
  const check = (i) => dialog.getByRole("checkbox").nth(i);
  const layout = async (name) => {
    for (const width of [360, 768, 1330]) {
      await page.setViewportSize({ width, height: 860 });
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        name + " overflow " + width,
      );
      if (await dialog.isVisible()) {
        assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), name + " dialog overflow " + width);
        for (const part of [".weight-history-dialog-content", ".weight-dispatch-rows"])
          assert(
            await dialog.locator(part).evaluate((el) => el.scrollWidth <= el.clientWidth),
            part + " overflow " + width,
          );
      } else {
        await actual.scrollIntoViewIfNeeded();
      }
      if (process.env.WEIGHT_SCREEN_DIR)
        await page.screenshot({ path: path.join(process.env.WEIGHT_SCREEN_DIR, name + "-" + width + ".png") });
    }
  };
  try {
    await page.clock.setFixedTime(new Date(now));
    await page.goto(origin);
    await page.addScriptTag({ path: path.resolve(__dirname, "../welstory-weight-ui.js") });
    await mount(false, true);
    assert.equal(await button(launch).count(), 0);
    await mount(true, false);
    assert.equal(await button(launch).count(), 0);
    await mount(true, true);
    assert(!calls.some((c) => c.action === "dispatch"));
    await click(launch);
    await group.waitFor();
    assert.deepEqual(calls.at(-1), { action: "dispatch", shipDate: today });
    assert.equal(await group.locator("option").count(), 3);
    assert.equal(await dialog.getByRole("checkbox").count(), 6);
    for (let i = 0; i < 6; i++) {
      assert.equal(await check(i).isChecked(), i < 2);
      assert.equal(await check(i).isDisabled(), i >= 4);
    }
    assert((await dialog.innerText()).includes("2 BOX × 5 KG"));
    await dialog.locator("summary").click();
    assert((await dialog.innerText()).includes("기준정보 미등록"));
    assert.equal(await dialog.locator("b").count(), 0);
    await layout("dispatch");
    await check(2).check();
    await check(3).check();
    await button("선택한 4건 불러오기").waitFor();
    await group.selectOption("1");
    assert((await dialog.innerText()).includes("other@example.invalid"));
    assert.equal(await dialog.getByRole("checkbox").count(), 1);
    await group.selectOption("2");
    assert((await group.locator("option:checked").innerText()).includes("2026-12-25"));
    for (const address of ["cc@example.invalid", "holiday@example.invalid"])
      assert((await group.locator("option:checked").innerText()).includes(address));
    await group.selectOption("0");
    assert(!(await group.locator("option:checked").innerText()).includes("holiday@example.invalid"));
    await click("전체 해제");
    assert(await button("선택한 0건 불러오기").isDisabled());
    await click("신규 전체 선택");
    await click("선택한 2건 불러오기");
    await actual.waitFor();
    await page.waitForFunction(
      () =>
        document.querySelector("main div").shadowRoot.activeElement?.getAttribute("aria-label") === "1번 품목 실중량",
    );
    assert.equal(await actual.inputValue(), "");
    for (const field of ["1번 품목 발주량", "1번 품목 단위", "공통 입고일", "CRM 품목 그룹"])
      assert(!(await input(field).isVisible()));
    assert(!(await page.locator(".weight-item-detail").isVisible()));
    assert(!(await button("＋ 품목 개별 추가").isVisible()));
    await actual.fill("9.5");
    await actual.press("Enter");
    assert(await input("2번 품목 실중량").evaluate((el) => el.matches(":focus")));
    await input("2번 품목 실중량").fill("11.25");
    const preview = await page.locator(".weight-preview").innerText();
    for (const s of [
      "시험담당",
      "cc@example.invalid",
      "2026.12.24",
      "E100",
      "E200",
      "가상점0",
      "가상품목1",
      "10.00",
      "차감 0.50 KG",
      "추가 0.25 KG",
    ])
      assert(preview.includes(s), s);
    await layout("imported");
    await click(launch);
    await click("선택한 2건 불러오기");
    assert.equal(await actual.inputValue(), "9.50");
    assert.equal(await page.locator(".weight-batch-table tbody tr").count(), 2);
    assert.equal(confirms.length, 0);
    await click(launch);
    await group.selectOption("1");
    await click("선택한 1건 불러오기");
    assert.equal(confirms.length, 1);
    await click("닫기", dialog);
    assert.equal(await actual.inputValue(), "9.50");
    assert(calls.every((c) => ["list", "dispatch"].includes(c.action)));
    await click("초안 저장");
    await page.getByText("초안을 저장했습니다.").waitFor();
    const saved = drafts[0];
    assert.deepEqual(
      saved.items.map((i) => [i.masterId, i.dispatchShipDate, i.date, i.ordered, i.actual, i.unit]),
      [
        [masters[0].id, today, tomorrow, 10, 9.5, "KG"],
        [masters[1].id, today, tomorrow, 11, 11.25, "KG"],
      ],
    );
    await click(launch);
    await input("출고일").fill("2026-12-01");
    await click("조회");
    await click("내일");
    await dialog.getByText(/출고요청 내역이 없습니다/).waitFor();
    stale();
    await input("출고일").fill("2026-12-02");
    await click("조회");
    await dialog.getByText(/시험 조회 실패/).waitFor();
    assert.equal(await group.count(), 0);
    await click("오늘");
    await click("선택한 2건 불러오기");
    assert.equal(await actual.inputValue(), "");
    await click("2번 품목 빼기");
    await actual.fill("9.3");
    await click("초안 저장");
    await page.getByText("초안을 저장했습니다.").waitFor();
    assert.notEqual(drafts[1].id, saved.id);
    assert.equal(drafts[1].items.length, 1);
    await click("새 요청");
    await input("저장된 실중량 조정 초안").selectOption(saved.id);
    assert.equal(await actual.inputValue(), "9.50");
    assert(!(await input("1번 품목 발주량").isVisible()));
    history = [{ ...saved, status: "sent", first_open_at: null, open_tracking: "enabled" }];
    await click("전송이력");
    await click("상세 보기", page.locator(".weight-history tbody tr").first());
    await click("새 요청으로 복사", page.getByRole("dialog"));
    assert(await input("1번 품목 발주량").isVisible());
    await click("초안 저장");
    await page.getByText("초안을 저장했습니다.").waitFor();
    assert(drafts[2].items.every((i) => !i.dispatchShipDate));
    await mount(false, true);
    await input("저장된 실중량 조정 초안").selectOption(saved.id);
    assert(await actual.isDisabled());
    assert(await button("초안 저장").isDisabled());
    await click("새 요청");
    assert(await actual.isEnabled());

    await mount(true, true);
    await click(launch);
    await group.waitFor();
    await input("출고일").fill(shipmentDate);
    await click("조회", dialog);
    const openShipments = (n) => click(`출고 선택 ${masters[n].siteName}`, dialog);
    const pick = (n, c) => dialog.getByRole("checkbox", {
      name: `출고 선택 ${masters[n].siteName} ${c.weight.toFixed(2)}kg ${c.lot}`, exact: true,
    });
    await button("선택한 7건 불러오기", dialog).waitFor();
    // Even a single candidate must not be assigned automatically if two mail groups share it.
    await group.selectOption("1");
    await openShipments(6);
    assert(!(await pick(6, contested).isChecked()));
    await pick(6, contested).check();
    await group.selectOption("0");
    await openShipments(7);
    assert(await pick(7, contested).isDisabled());
    await group.selectOption("1");
    await click("전체 해제", dialog);
    await group.selectOption("0");
    assert(await pick(7, contested).isEnabled());
    await check(6).uncheck();
    await openShipments(0);
    assert(await pick(0, unique).isChecked());
    await openShipments(2);
    for (const c of shared) assert(!(await pick(2, c).isChecked()));
    await pick(2, shared[0]).check();
    await openShipments(3);
    assert(await pick(3, shared[0]).isDisabled());
    await pick(3, shared[1]).check();
    await openShipments(4);
    assert(await pick(4, parts[2]).isDisabled());
    await pick(4, parts[0]).check();
    await pick(4, parts[1]).check();
    await layout("shipment-selection");
    await click("선택한 6건 불러오기", dialog);
    await dialog.waitFor({ state: "hidden" });
    const weights = page.locator(".weight-imported .weight-batch-table input[type=number]");
    await weights.first().waitFor();
    assert.deepEqual(await weights.evaluateAll((els) => els.map((el) => el.value)),
      ["9.21", "", "14.22", "15.83", "14.63", ""]);
    await input("2번 품목 실중량").fill("10.68");
    await input("4번 품목 실중량").fill("15.33");
    await input("6번 품목 실중량").fill("13.09");
    await click("초안 저장");
    await page.getByText("초안을 저장했습니다.").waitFor();
    const linked = drafts.at(-1).items;
    assert.deepEqual(linked.map((i) => i.actual), [9.21, 10.68, 14.22, 15.33, 14.63, 13.09]);
    assert.deepEqual(linked.map((i) => i.dispatchTxIds ?? []),
      [[unique.id], [], [shared[0].id], [], [parts[0].id, parts[1].id], []]);
    assert(calls.every((c) => ["list", "dispatch", "save"].includes(c.action)));
    assert.deepEqual(errors, []);
    console.log(
      "PASS: dispatch access, KST dates and stale responses, grouping, previous requests, locked fields, automatic KG preview, draft protection, manual copy, shipment matching, duplicate prevention, manual overrides, responsive layouts, no network/send",
    );
  } finally {
    await browser.close();
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
