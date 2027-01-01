// deno test tools/test-calendar-holiday-sources.ts
// Optional live notice check: append --allow-net=www.mpm.go.kr -- --live
import { fetchKasiHolidays, fetchMpmHolidays } from "../supabase/functions/calendar-holidays/sources.ts";

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function fixture(reply: (url: URL) => Response, test: () => Promise<void>) {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (input, init) => {
      check(init?.redirect === "error" && init.signal, "No redirects and bounded request");
      return Promise.resolve(reply(new URL(String(input))));
    };
    await test();
  } finally {
    globalThis.fetch = original;
  }
}

async function fails(call: () => Promise<unknown>, expected: string) {
  try {
    await call();
  } catch (error) {
    check(error instanceof Error && error.message === expected, "Expected sanitized " + expected);
    return;
  }
  throw new Error("Expected rejection " + expected);
}

const listing = '<a href="?boardId=bbs_0000000000000205&amp;mode=view&amp;cntId=904&amp;category=" title="[인사혁신처 공고 제 2025-28호] 임시공휴일 지정">';
const notice = '<div id="boardContent" class="board_content">임시공휴일 지정<br />2025년 1월 27일을 임시공휴일로 지정하였기에 이를 공고합니다.<br>2025년 1월 15일</div>';

Deno.test("MPM identifies the designated date, not publication date, and deduplicates the same notice", async () => {
  let calls = 0;
  await fixture((url) => {
    calls++;
    check(url.origin === "https://www.mpm.go.kr", "Only the official host");
    if (url.searchParams.get("mode") === "list") return new Response(listing + listing);
    check(url.searchParams.get("cntId") === "904", "Notice ID");
    return new Response(notice);
  }, async () => {
    const holidays = await fetchMpmHolidays();
    check(calls === 2 && Object.keys(holidays).length === 1 && holidays["2025-01-27"] === "임시공휴일", "Designated date");
  });
});

Deno.test("MPM recognizes a new confirmed designation with a weekday and inline markup", async () => {
  const detail = notice.replace("2025년 1월 27일을", "<b>2029년 1월 29일</b> (월요일)을").replace("지정하였기에", "지정하여");
  await fixture((url) => new Response(url.searchParams.has("cntId") ? detail : listing), async () => {
    check((await fetchMpmHolidays())["2029-01-29"] === "임시공휴일", "New designated date");
  });
});

Deno.test("MPM empty, rearranged or invalid responses cannot replace cached dates", async () => {
  await fixture(() => new Response("<html>no data</html>"), () => fails(fetchMpmHolidays, "MPM_LIST"));
  for (const [detail, code] of [[notice.replace("지정하였기에", "검토중이기에"), "MPM_DETAIL"], [notice.replace("1월 27일", "2월 29일"), "MPM_DATE"]]) {
    await fixture((url) => new Response(url.searchParams.has("cntId") ? detail : listing), () => fails(fetchMpmHolidays, code));
  }
});

const rows = [
  ["0101", "1월1일"], ["0127", "임시공휴일"], ["0128", "설날"], ["0129", "설날"], ["0130", "설날"],
  ["0301", "삼일절"], ["0505", "어린이날"], ["0505", "부처님오신날"], ["0606", "현충일"], ["0815", "광복절"],
  ["1003", "개천절"], ["1005", "추석"], ["1006", "추석"], ["1007", "추석"], ["1009", "한글날"], ["1225", "기독탄신일"],
].map(([md, dateName]) => ({ locdate: Number("2025" + md), dateName, isHoliday: "Y" }));
const serviceKey = "fixture+/=";
const yearly = () => fetchKasiHolidays(encodeURIComponent(serviceKey), 2025);
const result = (data: typeof rows, count = data.length) => Response.json({
  response: {
    header: { resultCode: "00" },
    body: { pageNo: 1, totalCount: count, items: data.length ? { item: data.length === 1 ? data[0] : data } : "" },
  },
});

const monthRows = (month: string | null) => rows.filter((row) => String(row.locdate).slice(4, 6) === month);

Deno.test("KASI monthly requests, encoded key and multiple names on one date", async () => {
  await fixture((url) => {
    check(url.origin === "https://apis.data.go.kr" && url.pathname.endsWith("/getRestDeInfo"), "Holiday endpoint");
    check(url.searchParams.get("serviceKey") === serviceKey, "Single key encoding");
    const month = url.searchParams.get("solMonth");
    check(url.searchParams.get("solYear") === "2025" && month && /^(0[1-9]|1[0-2])$/.test(month), "Year and month request");
    check(url.searchParams.get("_type") === "json" && url.searchParams.get("numOfRows") === "100", "Full JSON page");
    return result(monthRows(month));
  }, async () => {
    const holidays = await yearly();
    check(holidays["2025-05-05"] === "어린이날·부처님오신날" && holidays["2025-01-27"] === "임시공휴일", "Merged holidays");
  });
});

Deno.test("KASI handles empty, singleton and multi-item months", async () => {
  let requests = 0;
  await fixture((url) => {
    requests++;
    const month = url.searchParams.get("solMonth");
    return result(monthRows(month));
  }, async () => {
    check((await yearly())["2025-12-25"] === "기독탄신일" && requests === 12, "Whole year");
  });
});

Deno.test("KASI rejects partial data and upstream failures without logging the credential", async () => {
  const cases: [(url: URL) => Response, string][] = [
    [() => result(rows, rows.length + 1), "KASI_COUNT"],
    [(url) => result(monthRows(url.searchParams.get("solMonth")).filter((row) => row.locdate !== 20250101)), "KASI_INCOMPLETE"],
    [() => result([{ ...rows[0], locdate: 20250132 }]), "KASI_DATE"],
    [() => result([{ ...rows[0], locdate: 20250301 }]), "KASI_DATE"],
    [() => result([{ ...rows[0], locdate: 20260101 }]), "KASI_DATE"],
    [() => result([{ ...rows[0], dateName: "<b>새해</b>" }]), "KASI_ITEM"],
    [() => result([{ ...rows[0], isHoliday: "N" }]), "KASI_ITEM"],
    [(url) => new Response(url.href, { status: 401 }), "KASI_HTTP_401"],
    [(url) => new Response(url.href), "KASI_JSON"],
    [(url) => { throw new Error(url.href); }, "KASI_NETWORK"],
    [() => Response.json({ response: { header: { resultCode: "30" } } }), "KASI_RESPONSE"],
  ];
  for (const [reply, code] of cases) await fixture(reply, () => fails(yearly, code));
});

if (Deno.args.includes("--live")) {
  Deno.test("Live MPM public notices contain the designated holidays", async () => {
    const days = await fetchMpmHolidays();
    for (const day of ["2023-10-02", "2024-10-01", "2025-01-27", "2025-06-03"]) {
      check(days[day] === "임시공휴일", "Missing notice " + day);
    }
  });
}
