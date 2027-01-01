type Holidays = Record<string, string>;

// Only public holiday dates leave this module. In particular, never surface a fetch
// exception, upstream response body or URL containing the public-data service key.
async function read(url: URL, signal: AbortSignal, source: "MPM" | "KASI"): Promise<string> {
  try {
    const response = await fetch(url, { signal, redirect: "error" });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(source + "_HTTP_" + response.status);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "", size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > 512 * 1024) {
        await reader.cancel();
        throw new Error(source + "_SIZE");
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    if (error instanceof Error && /^(MPM|KASI)_(HTTP_\d{3}|SIZE)$/.test(error.message)) throw error;
    throw new Error(source + (signal.aborted ? "_TIMEOUT" : "_NETWORK"));
  }
}

function isoDate(year: number, month: number, day: number, source: string): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(source + "_DATE");
  }
  return date.toISOString().slice(0, 10);
}

// 인사혁신처 공고. 링크의 숫자 ID만 읽고, 공고일 대신 지정 문장의 날짜를 사용한다.
const board = "https://www.mpm.go.kr/mpm/comm/noti/mpmNotice/index.jsp?boardId=bbs_0000000000000205";

export async function fetchMpmHolidays(): Promise<Holidays> {
  const signal = AbortSignal.timeout(15000);
  const search = new URL(board + "&mode=list&searchCondition=title&searchKeyword=공휴일");
  const page = await read(search, signal, "MPM");
  const ids = new Set<string>();
  for (const [anchor] of page.matchAll(/<a\s+[^>]*>/gi)) {
    if (!/title=["'][^"']*임시\s*공휴일\s*지정(?:\s*공고)?\s*["']/.test(anchor)) continue;
    const id = /[?&](?:amp;)?cntId=(\d{1,10})(?:&|["'])/.exec(anchor)?.[1];
    if (!id || !anchor.includes("mode=view")) throw new Error("MPM_LIST");
    ids.add(id);
  }
  if (!ids.size || ids.size > 10) throw new Error("MPM_LIST");
  const result: Holidays = {};
  const pending = [...ids];
  while (pending.length) {
    await Promise.all(pending.splice(0, 4).map(async (id) => {
      const detail = await read(new URL(board + "&cntId=" + id + "&mode=view"), signal, "MPM");
      const content = /<div\s+[^>]*id=["']boardContent["'][^>]*>([\s\S]*?)<\/div>/i.exec(detail)?.[1];
      const plain = content?.replace(/<[^>]*>|&nbsp;|&#160;/gi, " ") ?? "";
      const dates = plain.matchAll(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일\s*(?:\(\s*[월화수목금토일](?:요일)?\s*\)\s*)?[을를]\s*임시\s*공휴일로\s*지정(?:하였기에|하였으므로|하여|하고)\s*(?:이를\s*)?공고합니다/g);
      let found = false;
      for (const [, y, m, d] of dates) {
        const date = isoDate(Number(y), Number(m), Number(d), "MPM");
        if (Number(y) >= 2023) result[date] = "임시공휴일";
        found = true;
      }
      if (!found) throw new Error("MPM_DETAIL");
    }));
  }
  if (!Object.keys(result).length) throw new Error("MPM_EMPTY");
  return result;
}

// 한국천문연구원 특일 정보 https://www.data.go.kr/data/15012690/openapi.do
const restDays = "https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo";

export async function fetchKasiHolidays(key: string, year: number): Promise<Holidays> {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) throw new Error("KASI_YEAR");
  let serviceKey: string;
  try {
    serviceKey = decodeURIComponent(key.trim());
  } catch {
    throw new Error("KASI_KEY");
  }
  if (!serviceKey) throw new Error("KASI_KEY");
  const signal = AbortSignal.timeout(18000);
  const result: Holidays = {};
  async function query(month: string) {
    const url = new URL(restDays);
    url.search = new URLSearchParams({
      serviceKey, solYear: String(year), solMonth: month, pageNo: "1", numOfRows: "100", _type: "json",
    }).toString();
    const raw = await read(url, signal, "KASI");
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new Error("KASI_JSON");
    }
    const { header, body } = payload?.response ?? {};
    const code = String(header?.resultCode ?? payload?.OpenAPI_ServiceResponse?.cmmMsgHeader?.returnReasonCode);
    if (!/^0{1,4}$/.test(code) || !body) throw new Error("KASI_RESPONSE");
    const items = body.items?.item;
    const rows = Array.isArray(items) ? items : items == null ? [] : [items];
    if (!/^\d{1,3}$/.test(String(body.totalCount)) || Number(body.totalCount) !== rows.length ||
        rows.length > 100 || Number(body.pageNo ?? 1) !== 1) throw new Error("KASI_COUNT");
    for (const row of rows) {
      const parts = /^(\d{4})(\d{2})(\d{2})$/.exec(String(row?.locdate));
      if (!parts || Number(parts[1]) !== year || parts[2] !== month) throw new Error("KASI_DATE");
      const date = isoDate(year, Number(parts[2]), Number(parts[3]), "KASI");
      const name = typeof row.dateName === "string" ? row.dateName.trim() : "";
      if (row.isHoliday !== "Y" || !/[가-힣]/.test(name) || name.length > 50 ||
          /[<>\p{Cc}\p{Cf}]/u.test(name) || name.includes(serviceKey)) throw new Error("KASI_ITEM");
      if (!result[date]) result[date] = name;
      else if (!result[date].split("·").includes(name)) result[date] += "·" + name;
    }
  }
  // solYear and solMonth are both required. Stop on a rejected key before starting other months.
  await query("01");
  for (let first = 2; first <= 12; first += 3) {
    const months = [first, first + 1, first + 2].filter((m) => m <= 12);
    await Promise.all(months.map((m) => query(String(m).padStart(2, "0"))));
  }
  const dates = Object.keys(result);
  const fixed = ["01-01", "03-01", "05-05", "06-06", "08-15", "10-03", "10-09", "12-25"];
  if (dates.length < 14 || fixed.some((md) => !result[year + "-" + md]) ||
      dates.filter((date) => /설날|설연휴/.test(result[date])).length < 3 ||
      dates.filter((date) => result[date].includes("추석")).length < 3) {
    throw new Error("KASI_INCOMPLETE");
  }
  return result;
}
