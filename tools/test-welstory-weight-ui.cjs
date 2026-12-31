// Browser checks against a fixture origin. No outbound network or email requests.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path"),
  fs = require("node:fs"),
  os = require("node:os");
const { randomUUID } = require("node:crypto");
const file = path.resolve(__dirname, "../welstory-weight-ui.js");
const origin = "https://erp-weight.test";
const now = "2026-12-22 20:30:00";

async function test() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), "dbmt-weight-"));
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1330, height: 920 } });
  const errors = [],
    calls = [],
    warnings = [];
  let approve = true;
  page.setDefaultTimeout(4500);
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", async (d) => {
    warnings.push(d.message());
    if (approve) await d.accept();
    else await d.dismiss();
  });
  await page.route("**/*", (r) => {
    const req = r.request();
    if (req.method() === "GET" && req.url() === origin + "/")
      return r.fulfill({
        contentType: "text/html",
        body: '<!doctype html><meta charset="utf-8"><body style="background:#f0f2f5"><main id="host"></main></body>',
      });
    errors.push(req.method() + " " + req.url());
    return r.abort();
  });
  const contacts = {
    recipientName: "담당자",
    recipient: "test@example.invalid",
    ccName: "참조팀",
    cc: "cc@example.invalid",
    ccRecipients: [
      { name: "참조팀", address: "cc@example.invalid" },
      { name: "추가참조", address: "cc2@example.invalid" },
    ],
  };
  const masters = ["가상점A", "가상점B", "가상점C", "중지점"].map((siteName, index) => ({
    ...contacts,
    id: randomUUID(),
    ...(index === 0 ? { holidayCc: { name: "휴일담당", address: "holiday@example.invalid" } } : {}),
    ...(index === 2 ? { ccRecipients: [], cc: "", ccName: "" } : {}),
    version: 1,
    centerCode: index === 1 ? "E700" : "E100",
    siteCode: "A" + index,
    siteName,
    itemCode: "TEST001",
    itemName: "돼지고기 시험용",
    active: index === 3 ? 0 : 1,
    created_at: now,
    updated_at: now,
  }));
  const past = {
    id: randomUUID(),
    ...contacts,
    subject: "이전 요청",
    items: [
      {
        key: "a",
        masterId: masters[0].id,
        masterVersion: 1,
        centerCode: "E100",
        siteCode: "A0",
        siteName: "가상점A",
        itemCode: "TEST001",
        itemName: "과거 품목 <b>테스트</b>",
        ordered: 5,
        actual: 4.25,
        date: "2026-12-23",
        request: "실중량조정",
      },
    ],
    status: "sent",
    created_at: "2026-12-19 02:00:00",
    updated_at: now,
    first_open_at: "2026-12-23T09:21:00Z",
    open_tracking: "enabled",
  };
  const history = [past, { ...past, id: randomUUID(), status: "unknown", first_open_at: null }];
  let drafts = [],
    last,
    loseResponse = false;
  const mock = async (body) => {
    calls.push(body);
    if (body.action === "list") {
      // Give matching attempts one row per page so this small fixture exercises pagination.
      const filter = body.historyFilter;
      const matches = filter
        ? history.filter((a) =>
            a.items.some(
              (i) =>
                (!filter.from || i.date >= filter.from) &&
                (!filter.to || i.date <= filter.to) &&
                i.siteName.includes(filter.company) &&
                i.itemCode.includes(filter.item),
            ),
          )
        : history;
      return {
        masters,
        history: filter ? matches.slice(body.page, body.page + 1) : matches,
        hasMore: !!filter && matches.length > body.page + 1,
        drafts,
        mail: { configured: true, sender: "qa@example.invalid", introduction: "가상 발신자 소개" },
      };
    }
    if (body.action === "save") {
      last = {
        ...body.input,
        id: body.id || randomUUID(),
        status: "draft",
        version: (body.version || 0) + 1,
        updated_at: now,
      };
      drafts = [last];
      return { document: last };
    }
    if (body.action === "send") {
      assert.equal(body.id, last.id);
      assert.equal(body.version, last.version);
      const attempt = {
        ...last,
        adjustment_id: last.id,
        id: randomUUID(),
        status: loseResponse ? "unknown" : "sent",
        created_at: now,
      };
      history.unshift(attempt);
      drafts = [];
      if (loseResponse) throw new Error("발송 결과가 불확실합니다.");
      return { document: { ...last, status: "sent", last_attempt_id: attempt.id }, attempt };
    }
    if (body.action === "refresh") {
      const attempt = history.find((h) => h.id === body.id);
      attempt.status = "sent";
      return { attempt, document: { ...attempt, last_attempt_id: attempt.id } };
    }
    if (body.action === "verify") return { verified: true };
    if (body.action === "delete") {
      drafts = [];
      return { ok: true };
    }
    if (body.action === "setMasterActive") {
      const master = masters.find((m) => m.id === body.id);
      assert.equal(master.version, body.version);
      master.active = Number(body.active);
      master.version++;
      return { master };
    }
    if (body.action === "saveMasterSites") {
      const created = body.input.sites.map((site) => ({
        ...body.input,
        ...site,
        id: randomUUID(),
        version: 1,
        active: 1,
      }));
      masters.push(...created);
      return { masters: created };
    }
    if (body.action === "deleteMaster") {
      masters.splice(
        masters.findIndex((m) => m.id === body.id),
        1,
      );
      return { ok: true };
    }
    if (body.action === "updateMasterGroupContacts") {
      const involved = masters.filter((m) => body.input.members.some((r) => r.id === m.id && r.version === m.version));
      assert.equal(involved.length, body.input.members.length);
      for (const master of involved)
        Object.assign(master, { recipientName: body.input.recipientName, version: master.version + 1 });
      return { masters: involved };
    }
    throw Error("Unexpected action " + body.action);
  };
  try {
    await page.goto(origin + "/");
    await page.addScriptTag({ path: file });
    await page.exposeFunction("mockWeightRequest", mock);
    const mount = async (permissions = {}) => {
      await page.evaluate((perms) => {
        window.stopWeight?.();
        window.stopWeight = window.DBMTWelstoryWeightUI.mount(document.querySelector("main"), {
          request: window.mockWeightRequest,
          canManage: true,
          canSend: true,
          canEdit: true,
          canDelete: true,
          ...perms,
        });
      }, permissions);
      await page.locator(".weight-toolbar").waitFor();
    };
    const click = (name, root = page) => root.getByRole("button", { name, exact: true }).click();
    const input = (name) => page.getByLabel(name, { exact: true });
    const layout = async (name) => {
      for (const width of [1330, 768, 360]) {
        await page.setViewportSize({ width, height: 920 });
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          name + " overflow at " + width,
        );
        if (width === 1330 || width === 360)
          await page.screenshot({ path: path.join(artifacts, name + "-" + width + ".png"), fullPage: true });
      }
      await page.setViewportSize({ width: 1330, height: 920 });
    };
    await mount();
    await input("공통 입고일").fill("2027-01-01");
    await input("CRM 품목 그룹").selectOption(masters[0].id);
    await click("추가 가능한 품목 전체 선택");
    await click("선택한 1개 품목을 한 메일에 담기");
    for (const [date, holiday] of [["2027-01-01", true], ["2027-01-04", false], ["2027-01-03", true]]) {
      await input("공통 입고일").fill(date);
      const cc = await page.locator(".weight-preview .weight-envelope").innerText();
      assert(cc.includes("cc@example.invalid") && cc.includes("cc2@example.invalid"));
      assert.equal(cc.split("holiday@example.invalid").length - 1, holiday ? 1 : 0);
    }
    await mount();
    await input("공통 입고일").fill("2026-12-24");
    assert.equal(await page.locator(".weight-master-picker option").count(), 4);
    await input("CRM 품목 그룹").selectOption(masters[0].id);
    await click("추가 가능한 품목 전체 선택");
    await click("선택한 2개 품목을 한 메일에 담기");
    await input("공통 입고일").fill("2026-12-24");
    await input("1번 품목 발주량").fill("20");
    await input("1번 품목 실중량").fill("20.35");
    await input("2번 품목 발주량").fill("15");
    await input("2번 품목 실중량").fill("14.8");
    await input("2번 품목 실중량").blur();
    assert.equal(await input("2번 품목 실중량").inputValue(), "14.80");
    const preview = await page.locator(".weight-preview").innerText();
    assert.deepEqual(await page.locator(".weight-preview tbody td:first-child").allTextContents(),
      ["E100 용인센터", "E700 오산센터"]);
    for (const part of ["2026.12.24", "가상 발신자 소개", "추가 0.35 KG", "차감 0.20 KG", "cc2@example.invalid"])
      assert(preview.includes(part), part);
    await input("공통 입고일").fill("2026-12-25");
    await page.locator(".weight-preview [role=alert]").waitFor();
    for (const name of ["초안 저장", "2개 품목 한 메일로 발송"])
      assert(await page.getByRole("button", { name, exact: true }).isDisabled());
    await input("공통 입고일").fill("2026-12-24");
    assert.equal(await page.locator(".weight-preview [role=alert]").count(), 0);
    console.log("PASS: holiday CC changes with delivery date, fixed CC retained, mixed recipients blocked");
    await input("CRM 품목 그룹").selectOption(masters[2].id);
    assert(await page.getByRole("button", { name: "추가 가능한 품목 전체 선택" }).isDisabled());
    await input("CRM 품목 그룹").selectOption(masters[0].id);
    await layout("compose");
    await click("초안 저장");
    await page.getByText("초안을 저장했습니다.").waitFor();
    assert.equal(last.items.length, 2);
    assert.deepEqual(last.items.map((line) => line.centerCode), ["E100", "E700"]);
    await click("새 요청");
    await input("저장된 실중량 조정 초안").selectOption(last.id);
    assert.equal(await input("1번 품목 실중량").inputValue(), "20.35");
    await click("발송 연결 확인");
    await page.getByText(/계정 인증을 확인했습니다/).waitFor();
    approve = false;
    await click("2개 품목 한 메일로 발송");
    assert(warnings.at(-1).includes("cc2@example.invalid"));
    assert(!calls.some((c) => c.action === "send"));
    approve = true;
    await click("2개 품목 한 메일로 발송");
    await page.getByText(/메일 1통으로 발송했습니다/).waitFor();
    assert(await page.getByRole("button", { name: "2개 품목 한 메일로 발송" }).isDisabled());
    assert.equal(calls.filter((c) => c.action === "send").length, 1);
    await click("전송이력");
    await page.locator(".weight-history tbody tr").nth(2).waitFor();
    await layout("history");
    await click("상세 보기", page.locator(".weight-history tbody tr").nth(1));
    const dialog = page.getByRole("dialog");
    assert((await dialog.innerText()).includes("과거 품목 <b>테스트</b>"));
    assert.equal(await dialog.locator(".weight-mail-body tbody td").first().innerText(), "E100 용인센터");
    assert.equal(await dialog.locator(".weight-mail-body b").count(), 0);
    assert((await dialog.innerText()).includes("열람 감지"));
    await click("닫기", dialog);
    await click("결과 확인");
    await page.getByRole("button", { name: "결과 확인" }).waitFor({ state: "detached" });
    await click("상세 보기", page.locator(".weight-history tbody tr").nth(1));
    await click("새 요청으로 복사", dialog);
    assert.equal(await input("1번 품목 실중량").inputValue(), "4.25");
    await click("전송이력");
    await page.locator(".weight-history").waitFor();
    assert.equal(await dialog.count(), 0);
    await click("메일 작성");
    await click("초안 저장");
    await click("저장된 미발송 초안 삭제");
    await page.getByText("미발송 초안을 삭제했습니다.").waitFor();
    console.log("PASS: grouped CC, dates, adjustment signs, staging, confirmation, history and copy");
    await click("기준정보 설정");
    const registration = page.locator(".weight-master-registration");
    await registration.getByLabel("품목코드").fill("QA002");
    await registration.getByLabel("품목명").fill("시험 품목");
    await registration.getByLabel("CRM 담당자명").fill("신규");
    await registration.getByLabel("CRM 이메일").fill("new@example.invalid");
    await click("＋ 참조 추가");
    await input("참조인명 1").fill("신규참조");
    await input("참조 이메일 1").fill("newcc@example.invalid");
    await registration.getByLabel("사업장 코드").fill("X01");
    await registration.getByLabel("사업장명").fill("신규점");
    await click("사업장 1곳 등록");
    await page.getByText(/사업장 1곳을 등록했습니다/).waitFor();
    await page.locator(".weight-master-list-search input").fill("QA002");
    const group = page.locator(".weight-master-group").first();
    await group.locator("summary").click();
    await layout("settings");
    await click("사용중지", group);
    await click("사용재개", group);
    await click("삭제", group);
    await page.getByText(/기준정보를 삭제했습니다/).waitFor();
    assert.equal(masters.length, 4);
    assert.equal(calls.filter((c) => c.action === "setMasterActive").length, 2);
    await page.locator(".weight-master-list-search input").fill("가상점A");
    await group.locator("summary").click();
    await click("일괄 수정", group);
    await group.getByLabel("CRM 담당자명").fill("변경된 담당자");
    await group.getByRole("button", { name: /곳 일괄 저장/ }).click();
    await group.getByText(/CRM·참조인을 일괄 수정했습니다/).waitFor();
    assert.equal(masters[1].recipientName, "변경된 담당자");
    assert.equal(masters[2].recipientName, "담당자");
    await click("메일 작성");
    await input("발송 품목 기준정보").selectOption(masters[0].id);
    await input("1번 품목 발주량").fill("4");
    await input("1번 품목 실중량").fill("4.23");
    loseResponse = true;
    await click("1개 품목 한 메일로 발송");
    await page.getByRole("alert").filter({ hasText: "전송이력" }).waitFor();
    assert(await page.getByRole("button", { name: "1개 품목 한 메일로 발송" }).isDisabled());
    assert.equal(calls.filter((c) => c.action === "send").length, 2);
    await mount({ canDelete: false, canSend: false });
    assert(await page.getByRole("button", { name: "1개 품목 한 메일로 발송" }).isDisabled());
    await click("기준정보 설정");
    await group.locator("summary").click();
    assert.equal(await group.getByRole("button", { name: "삭제" }).count(), 0);
    assert(await group.getByRole("button", { name: "일괄 수정" }).isEnabled());
    await mount({ canEdit: false, canManage: false, canSend: false, canDelete: false });
    assert(await page.getByRole("button", { name: "초안 저장" }).isDisabled());
    assert(await page.getByRole("button", { name: "발송 연결 확인" }).isDisabled());
    assert(await input("공통 입고일").isDisabled());
    await click("기준정보 설정");
    assert.equal(await registration.count(), 0);
    await group.locator("summary").click();
    assert.equal(await group.getByRole("button").count(), 0);
    await click("전송이력");
    const panel = page.locator("#weight-mail-history");
    const field = (name) => panel.locator(`input[name="${name}"]`);
    const historyRows = panel.locator("tbody tr");
    await historyRows.nth(history.length - 1).waitFor();
    assert.match(await panel.locator(".weight-history-search").innerText(), /입고일/);
    const filters = { from: "2026-12-23", to: "2026-12-23", company: "가상점A", item: "TEST001" };
    const beforeSearch = calls.length;
    for (const [name, value] of Object.entries(filters)) await field(name).fill(value);
    assert.equal(calls.length, beforeSearch, "editing filters must not send requests");
    await field("item").press("Enter");
    await panel.getByText("1페이지", { exact: true }).waitFor();
    assert.deepEqual(calls.at(-1), { action: "list", page: 0, historyFilter: filters });
    assert.equal(await historyRows.count(), 1);
    assert((await historyRows.first().innerText()).includes(past.subject), "arrival date can differ from the sent date");
    await click("이전 이력", panel);
    await panel.getByText("2페이지", { exact: true }).waitFor();
    assert.deepEqual(calls.at(-1), { action: "list", page: 1, historyFilter: filters });
    const beforeRefresh = calls.length;
    await click("새로고침", panel);
    await panel.locator("button:enabled").filter({ hasText: "새로고침" }).waitFor();
    assert.equal(calls.length, beforeRefresh + 1);
    assert.deepEqual(calls.at(-1), { action: "list", page: 1, historyFilter: filters });
    await field("item").fill("UNKNOWN");
    await click("조회", panel);
    await panel.locator(".empty-state").waitFor();
    assert.deepEqual(calls.at(-1), { action: "list", page: 0, historyFilter: { ...filters, item: "UNKNOWN" } });
    const beforeInvalid = calls.length;
    await field("from").fill("2026-12-25");
    await click("조회", panel);
    await page.getByRole("alert").filter({ hasText: /시작일.*종료일/ }).waitFor();
    assert.equal(calls.length, beforeInvalid);
    await click("초기화", panel);
    await historyRows.nth(history.length - 1).waitFor();
    assert.deepEqual(calls.at(-1), { action: "list", page: 0 });
    for (const name of Object.keys(filters)) assert.equal(await field(name).inputValue(), "");
    console.log("PASS: read-only history search, date validation, Enter, pagination, refresh, empty results, reset");
    await page.evaluate(() => window.stopWeight());
    assert.equal(await page.locator(".weight-menu").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS: master settings, lifecycle, permissions, session cleanup, 360/768/1330px, network isolation");
    console.log("Screenshots:", artifacts);
  } catch (e) {
    console.error(
      errors,
      calls.map((c) => c.action),
      artifacts,
    );
    await page.screenshot({ path: path.join(artifacts, "error.png") });
    throw e;
  } finally {
    await browser.close();
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
