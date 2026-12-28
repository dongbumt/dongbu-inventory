import { createClient } from "@supabase/supabase-js";

type LookupPurpose = "work-order-slaughterhouse" | "manual-label-slaughterhouse" | "label-pork-slaughterhouse" | "label-cattle-slaughterhouse"
  | "welstory-stock-documents" | "inventory-stock-documents" | "transaction-stock-documents";

interface LookupRequest {
  sessionToken?: string;
  pin?: string;
  workOrderId?: string;
  traceNo?: string;
  speciesHint?: "cattle" | "pig";
  permissionAction?: "create" | "update";
  purpose?: LookupPurpose;
}

interface ErpSession {
  ok?: boolean;
  user?: {
    id?: string;
    loginId?: string;
    displayName?: string;
    roleCode?: string;
  };
  permissions?: Array<{
    menuCode?: string;
    canView?: boolean;
    canCreate?: boolean;
    canUpdate?: boolean;
  }>;
}

type TraceRow = Record<string, string> & { _optionNo?: string };

interface OptionResult {
  ok: boolean;
  optionNo: number;
  code: string;
  message: string;
  rows: TraceRow[];
}

const ALLOWED_ORIGINS = new Set([
  "https://dongbumt.github.io",
  "http://localhost",
  "http://127.0.0.1",
]);

function allowedOrigin(req: Request) {
  const origin = req.headers.get("origin") || "";
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return !origin || ALLOWED_ORIGINS.has(origin) || local;
}

function corsHeaders(req: Request) {
  const origin = req.headers.get("origin") || "";
  const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) || local
      ? origin
      : "https://dongbumt.github.io",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
  };
}

function json(req: Request, status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders(req) });
}

function cleanTraceNo(value: unknown) {
  return String(value || "").trim().replace(/[\s-]+/g, "").toUpperCase();
}

function decodeXml(value: string) {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

function tagText(xml: string, tag: string) {
  const match = xml.match(new RegExp(`<(?:[A-Za-z0-9_.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_.-]+:)?${tag}>`, "i"));
  return match ? decodeXml(match[1]) : "";
}

function itemRows(xml: string, optionNo: number) {
  const rows: TraceRow[] = [];
  const pattern = /<(?:[A-Za-z0-9_.-]+:)?item(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?item>/gi;
  for (const match of xml.matchAll(pattern)) {
    const row: TraceRow = { _optionNo: String(optionNo) };
    const fieldPattern = /<([A-Za-z0-9_.:-]+)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g;
    for (const field of match[1].matchAll(fieldPattern)) {
      const name = field[1].includes(":") ? field[1].split(":").at(-1) || field[1] : field[1];
      row[name] = decodeXml(field[2]);
    }
    rows.push(row);
  }
  return rows;
}

function serviceKeyValue(value: string) {
  const key = value.trim();
  if (!key.includes("%")) return key;
  try {
    return decodeURIComponent(key);
  } catch {
    return key;
  }
}

async function fetchEkapeRows(endpoint: URL, optionNo: number, signal: AbortSignal): Promise<OptionResult> {
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "GET",
      headers: { Accept: "application/xml, text/xml" },
      redirect: "follow",
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return { ok: false, optionNo, code: "HTTP", message: "축산물이력제 서버에 연결하지 못했습니다.", rows: [] };
  }
  const xml = await response.text();
  if (!response.ok) {
    return { ok: false, optionNo, code: String(response.status), message: `축산물이력제 조회 오류 (${response.status})`, rows: [] };
  }
  const code = tagText(xml, "resultCode");
  const message = tagText(xml, "resultMsg") || "조회 결과가 없습니다.";
  const rows = code === "00" ? itemRows(xml, optionNo) : [];
  return { ok: code === "00" && rows.length > 0, optionNo, code, message, rows };
}

function fetchOption(serviceKey: string, traceNo: string, optionNo: number, signal: AbortSignal, corpNo = "") {
  const endpoint = new URL("http://data.ekape.or.kr/openapi-data/service/user/animalTrace/traceNoSearch");
  endpoint.searchParams.set("serviceKey", serviceKeyValue(serviceKey));
  endpoint.searchParams.set("traceNo", traceNo);
  endpoint.searchParams.set("optionNo", String(optionNo));
  if (corpNo) endpoint.searchParams.set("corpNo", corpNo);
  return fetchEkapeRows(endpoint, optionNo, signal);
}

async function fetchOptions(serviceKey: string, traceNo: string, optionNos: number[]) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    return await Promise.all(optionNos.map((optionNo) => fetchOption(serviceKey, traceNo, optionNo, controller.signal)));
  } finally {
    clearTimeout(timeout);
  }
}

function stockDocumentMenu(purpose?: LookupPurpose) {
  return purpose === "inventory-stock-documents" ? "stock"
    : purpose === "transaction-stock-documents" ? "transactions"
    : purpose === "welstory-stock-documents" ? "welstory_management" : null;
}

function permissionGranted(session: ErpSession, action: "create" | "update", purpose?: LookupPurpose) {
  const stockMenu = stockDocumentMenu(purpose);
  if (stockMenu) return session.permissions?.some((row) => row.menuCode === stockMenu && row.canView === true);
  const menu = purpose === "work-order-slaughterhouse" ? "workorders"
    : purpose === "manual-label-slaughterhouse" ? "label" : "transactions";
  const row = (session.permissions || []).find((item) => item?.menuCode === menu);
  if (purpose && row?.canView !== true) return false;
  return action === "update" ? row?.canUpdate === true : row?.canCreate === true;
}

function isoDate(value: unknown) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length !== 8) return "";
  const normalized = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  const date = new Date(`${normalized}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === normalized ? normalized : "";
}

function distinct(rows: TraceRow[], fields: string[]) {
  const values = new Set<string>();
  for (const row of rows) {
    for (const field of fields) {
      const value = String(row[field] || "").trim();
      if (value) values.add(value);
    }
  }
  return [...values];
}

function distinctDates(rows: TraceRow[], fields: string[]) {
  return [...new Set(distinct(rows, fields).map(isoDate).filter(Boolean))].sort();
}

function inferSpecies(rows: TraceRow[]) {
  const types = distinct(rows, ["traceNoType"]).map((value) => value.toUpperCase());
  if (types.some((value) => value.startsWith("CATTLE/"))) return "cattle";
  if (types.some((value) => value.startsWith("PIG/"))) return "pig";
  if (distinct(rows, ["cattleNo"]).length) return "cattle";
  if (distinct(rows, ["pigNo", "pigLotNo", "lotPigNo"]).length) return "pig";
  return "";
}

// data.go.kr datasets 15057101 (issued certificates) and 15058923 (bundle members).
function providerAccessDenied(result: OptionResult) {
  return ["20","30","31","32"].includes(result.code) || /서비스키|인증키|승인|권한/i.test(result.message);
}

function checkedDocumentRows(result: OptionResult): TraceRow[] {
  if (result.code === "00" || result.code === "03") return result.rows;
  if (result.code === "22") throw new Error("축산물품질평가원 API 일일 조회 한도에 도달했습니다.");
  if (providerAccessDenied(result)) {
    throw new Error("축산물품질평가원 API 서비스키와 활용 승인을 확인해주세요.");
  }
  throw new Error("축산물품질평가원에서 확인서 정보를 조회하지 못했습니다.");
}

function domesticAnimalNo(traceNo: string) {
  // Domestic cattle numbers can include the ISO country code 410.
  return /^410\d{12}$/.test(traceNo) ? traceNo.slice(3) : traceNo;
}

async function bundleMembers(traceNo: string, key: string, signal: AbortSignal, initialDetail?: OptionResult) {
  const poultry = !/^L[01]/.test(traceNo);
  const field = poultry ? "histNo" : traceNo.startsWith("L0") ? "cattleNo" : "pigNo";
  const option = poultry ? 3 : 9;
  const memberNumbers = (rows: TraceRow[]) => {
    // Option 9 pig rows in EKAPE's guide have pigNo and omit the parent lotNo.
    const matching = rows.filter(row => (!row.lotNo || cleanTraceNo(row.lotNo) === traceNo) &&
      (!row.infoType || row.infoType === String(option)));
    return [...new Set(distinct(matching, [field]).map(value => domesticAnimalNo(cleanTraceNo(value)))
      .filter(value => /^\d{12}$/.test(value)))];
  };
  const detail = initialDetail ?? await fetchOption(key, traceNo, option, signal);
  const needsCompany = !detail.ok && !providerAccessDenied(detail) && /사업자|corpNo/i.test(detail.message);
  const numbers = needsCompany ? [] : memberNumbers(checkedDocumentRows(detail));
  if (numbers.length || poultry) return numbers;

  // Some lots require the packing company's number from the bundle header (option 8).
  const basic = checkedDocumentRows(await fetchOption(key, traceNo, 8, signal));
  const headers = basic.filter(row => cleanTraceNo(row.lotNo) === traceNo);
  const companies = distinct(headers, ["corpNo"]);
  if (companies.length > 1) throw new Error("축산물품질평가원에 같은 묶음번호의 포장업체가 여러 곳입니다.");
  if (companies.length === 1) {
    const matched = await fetchOption(key, traceNo, 9, signal, companies[0]);
    return memberNumbers(checkedDocumentRows(matched));
  }
  if (needsCompany) throw new Error("축산물품질평가원에서 묶음번호의 포장업체를 확인할 수 없습니다.");
  return [];
}

function labelHouseNames(rows: TraceRow[]) {
  const names = distinct(rows, ["butcheryPlaceNm", "butchPlaceNm"])
    .flatMap(name => name.split(/\s+\/\s+|[\r\n]+/))
    .map(name => name.trim().replace(/\s+/g, " ")).filter(Boolean);
  return [...new Set(names)];
}

async function labelSlaughterOptions(key: string, traceNo: string, species: "pig" | "cattle"): Promise<OptionResult[]> {
  const signal = AbortSignal.timeout(20000);
  const field = species === "cattle" ? "cattleNo" : "pigNo";
  const memberNo = (row: TraceRow) => domesticAnimalNo(cleanTraceNo(row[field]));
  const slaughter = async (animalNo: string) => {
    const result = await fetchOption(key, animalNo, 3, signal);
    const rows = result.rows.filter(row => !row[field] || memberNo(row) === animalNo);
    return { ...result, rows, ok: rows.length > 0 };
  };
  if (!traceNo.startsWith("L")) return [await slaughter(domesticAnimalNo(traceNo))];
  const detail = await fetchOption(key, traceNo, 9, signal);
  const members = detail.rows.filter(row => (!row.lotNo || cleanTraceNo(row.lotNo) === traceNo)
    && (!row.infoType || row.infoType === "9"));
  if (members.length && members.every(row => labelHouseNames([row]).length)) {
    return [{ ...detail, rows: members }];
  }
  // Some bundled shipments list just the animal numbers. Never auto-select a
  // single house from a partial response while another member is unresolved.
  const numbers = await bundleMembers(traceNo, key, signal, detail);
  if (!numbers.length || members.some(row => !numbers.includes(memberNo(row)))) {
    throw new Error("묶음번호의 이력번호를 모두 확인하지 못했습니다.");
  }
  const results: OptionResult[] = [];
  for (let i = 0; i < numbers.length; i += 4) {
    const batch = await Promise.all(numbers.slice(i, i + 4).map(slaughter));
    if (batch.some(result => !result.ok || !labelHouseNames(result.rows).length)) {
      throw new Error("묶음번호의 도축장을 모두 확인하지 못했습니다.");
    }
    results.push(...batch);
  }
  return results;
}

function certificateResponse(number: string, key: string, signal: AbortSignal) {
  const bundle = number.startsWith("L0");
  const operation = bundle ? "cattleLotIssueNo" : /^[235]/.test(number) ? "poultryIssueNo" : "issueNo";
  const url = new URL("http://data.ekape.or.kr/openapi-data/service/user/grade/confirm/" + operation);
  url.searchParams.set("serviceKey", serviceKeyValue(key));
  url.searchParams.set(bundle ? "lotNo" : "animalNo", number);
  return fetchEkapeRows(url, 0, signal);
}

async function gradeDocuments(traceNo: string, gradeKey: string, traceKey: string, signal: AbortSignal, includeSlaughterHouse: boolean) {
  const documents = new Map<string, {number: string; date: string; slaughterHouse?: string}>();
  function collect(result: OptionResult, field: string, requestedNo: string) {
    for (const row of checkedDocumentRows(result)) {
      if (domesticAnimalNo(cleanTraceNo(row[field])) !== requestedNo) continue;
      const number = (row.issueNo || "").trim();
      const date = isoDate(row.issueDate);
      const key = number + "|" + date;
      if ((!number && !date) || documents.has(key)) continue;
      // Preserve the first certificate and its own slaughterhouse, even for a mixed lot.
      const slaughterHouse = includeSlaughterHouse ? (row.abattNm || "").trim() : "";
      documents.set(key, slaughterHouse ? {number, date, slaughterHouse} : {number, date});
    }
  }

  if (traceNo.startsWith("L0")) {
    const direct = await certificateResponse(traceNo, gradeKey, signal);
    if (!providerAccessDenied(direct) || !traceKey) collect(direct, "lotNo", traceNo);
    if (documents.size || !traceKey) return [...documents.values()];
    // The cattle-bundle operation may need separate approval. Look up the declared
    // animals with the integrated trace API and use the standard per-animal certificates.
  }
  const numbers = traceNo.startsWith("L") ? await bundleMembers(traceNo, traceKey, signal) : [domesticAnimalNo(traceNo)];
  // Limit simultaneous public API calls for a bundle with many component animals.
  for (let start = 0; start < numbers.length; start += 4) {
    const group = numbers.slice(start, start+4);
    const results = await Promise.all(group.map(number => certificateResponse(number, gradeKey, signal)));
    results.forEach((result, index) => collect(result, "animalNo", group[index]));
  }
  return [...documents.values()];
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { error: "POST 요청만 지원합니다." });
  if (!allowedOrigin(req)) return json(req, 403, { error: "허용되지 않은 호출 출처입니다." });

  let payload: LookupRequest;
  try {
    payload = await req.json();
  } catch {
    return json(req, 400, { error: "요청 형식이 올바르지 않습니다." });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || (payload.purpose !== undefined && payload.purpose !== "work-order-slaughterhouse"
      && payload.purpose !== "manual-label-slaughterhouse" && payload.purpose !== "label-pork-slaughterhouse"
      && payload.purpose !== "label-cattle-slaughterhouse" && !stockDocumentMenu(payload.purpose))) {
    return json(req, 400, { error: "요청 형식이 올바르지 않습니다." });
  }

  const purpose = payload.purpose;
  const stockMenu = stockDocumentMenu(purpose);
  const sessionToken = String(payload.sessionToken || "").trim();
  const traceNo = cleanTraceNo(payload.traceNo);
  const kiosk = purpose === "label-pork-slaughterhouse" || purpose === "label-cattle-slaughterhouse";
  const workOrderId = String(payload.workOrderId || "").trim();
  const pin = String(payload.pin || "").trim();
  const speciesHint = purpose === "label-pork-slaughterhouse" ? "pig" : purpose === "label-cattle-slaughterhouse" ? "cattle"
    : purpose && !stockMenu ? (payload.speciesHint || "cattle") : payload.speciesHint;
  const labelLookup = !!purpose && !stockMenu;
  const permissionAction = purpose !== "manual-label-slaughterhouse" && payload.permissionAction === "update" ? "update" : "create";
  if (kiosk && (!pin || !workOrderId)) return json(req, 401, { error: "라벨전용 화면에서 작업지시를 선택해주세요." });
  if (!kiosk && !sessionToken) return json(req, 401, { error: "개인 사용자 로그인이 필요합니다." });
  if (!/^[0-9A-Z]{12,30}$/.test(traceNo)) {
    return json(req, 400, { error: "국내산 소·돼지 이력번호 또는 묶음번호를 확인해주세요." });
  }
  if (stockMenu && !/^(?:\d{12}|410\d{12}|L\d{14})$/.test(traceNo)) {
    return json(req, 400, { error: "국내산 이력번호 또는 묶음번호 형식을 확인해주세요." });
  }
  if (!stockMenu && speciesHint !== "cattle" && speciesHint !== "pig") {
    return json(req, 400, { error: "품목의 육종 정보를 확인해주세요." });
  }
  if (purpose === "label-cattle-slaughterhouse" && !/^(?:(?:410)?0\d{11}|L0\d{13})$/.test(traceNo)) {
    return json(req, 400, { error: "국내산 소 이력번호 또는 묶음번호를 확인해주세요." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const traceServiceKey = String(Deno.env.get("EKAPE_TRACE_SERVICE_KEY") || "").trim();
  if (!supabaseUrl || !anonKey || (!stockMenu && !serviceRoleKey)) return json(req, 503, { error: "ERP 서버 설정을 확인해주세요." });
  const client = createClient(supabaseUrl, kiosk ? serviceRoleKey : anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let session: ErpSession = {};
  if (kiosk) {
    const {data, error} = await client.rpc("dbmt_label_pork_trace", {
      p_pin: pin, p_work_order_id: workOrderId, p_trace_no: traceNo,
    });
    if (error || data?.ok !== true || !Array.isArray(data.slaughterHouses)) {
      return json(req, 403, { error: "라벨전용 연결과 작업지시의 출력 이력번호를 확인해주세요." });
    }
    if (data.slaughterHouses.length) return json(req, 200, { ok: true, traceNo, slaughterHouses: data.slaughterHouses });
  } else {
    const {data, error} = await client.rpc("dbmt_erp_session", {p_token: sessionToken});
    session = (data || {}) as ErpSession;
    if (error || session.ok !== true) {
      return json(req, 401, { error: "개인 사용자 로그인이 만료되었습니다. 다시 로그인해주세요." });
    }
    if (!permissionGranted(session, permissionAction, purpose)) {
      const error = purpose === "work-order-slaughterhouse" ? "작업지시를 등록하거나 수정할 권한이 없습니다."
        : purpose === "manual-label-slaughterhouse" ? "라벨을 출력할 권한이 없습니다."
        : stockMenu === "stock" ? "재고현황 조회 권한이 없습니다."
        : stockMenu === "transactions" ? "거래내역 조회 권한이 없습니다."
        : stockMenu === "welstory_management" ? "삼성 거래처·품목 재고 조회 권한이 없습니다."
        : "거래내역을 입력하거나 수정할 권한이 없습니다.";
      return json(req, 403, { error });
    }
  }

  if (stockMenu) {
    const gradeKey = Deno.env.get("EKAPE_GRADE_SERVICE_KEY")?.trim() || traceServiceKey;
    if (!gradeKey || (!traceServiceKey && traceNo.startsWith("L") && !traceNo.startsWith("L0"))) {
      return json(req, 503, { error: "축산물품질평가원 API 서비스키 설정을 확인해주세요." });
    }
    const signal = AbortSignal.timeout(20000);
    try {
      const documents = await gradeDocuments(traceNo, gradeKey, traceServiceKey, signal, stockMenu === "stock" || stockMenu === "transactions");
      return json(req, 200, { ok: true, traceNo, documents });
    } catch (error) {
      const message = signal.aborted ? "축산물품질평가원 확인서 조회 시간이 초과되었습니다."
        : error instanceof Error && error.message.startsWith("축산물품질평가원") ? error.message
        : "축산물품질평가원 확인서를 조회하지 못했습니다.";
      return json(req, 502, { error: message });
    }
  }

  if (!traceServiceKey) return json(req, 503, { error: "축산물이력제 공공데이터 서비스키가 설정되지 않았습니다." });
  if (labelLookup && speciesHint === "pig" && !/^(?:\d{12}|L1\d{13})$/.test(traceNo)) {
    return json(req, 400, { error: "국내산 돼지 이력번호 또는 묶음번호를 확인해주세요." });
  }
  let optionResults: OptionResult[];
  try {
    optionResults = labelLookup ? await labelSlaughterOptions(traceServiceKey, traceNo, speciesHint === "pig" ? "pig" : "cattle")
      : await fetchOptions(traceServiceKey, traceNo, [1, 3, 4]);
    if (!labelLookup && !optionResults.some((result) => result.ok)) {
      optionResults = optionResults.concat(await fetchOptions(traceServiceKey, traceNo, [8, 9]));
    }
  } catch (error) {
    const message = error instanceof DOMException && ["TimeoutError", "AbortError"].includes(error.name)
      ? "축산물이력제 조회 시간이 초과되었습니다."
      : labelLookup && error instanceof Error && error.message.startsWith("묶음번호의") ? error.message
      : "축산물이력제 서버에 연결하지 못했습니다.";
    return json(req, 502, { error: message });
  }

  const rows = optionResults.flatMap((result) => result.rows);
  if (!rows.length) {
    const keyError = optionResults.find((result) => ["20", "30", "31", "99"].includes(result.code));
    const message = keyError?.message || optionResults.find((result) => result.message)?.message || "조회 결과가 없습니다.";
    return json(req, keyError ? 503 : 404, { error: message });
  }

  const species = inferSpecies(rows) || speciesHint;
  if (species !== speciesHint) {
    return json(req, 409, { error: species === "cattle" ? "소 이력번호입니다. 소고기 품목을 선택해주세요." : "돼지 이력번호입니다. 돼지고기 품목을 선택해주세요." });
  }

  const slaughterDates = distinctDates(rows, ["butcheryYmd", "butchYmd"]);
  const processDates = distinctDates(rows, ["processYmd", "packYmd"]);
  const slaughterHouses = labelLookup ? labelHouseNames(rows) : distinct(rows, ["butcheryPlaceNm", "butchPlaceNm"]);
  const processCompanies = distinct(rows, ["processPlaceNm", "packPlaceNm"]);
  const grades = distinct(rows, ["gradeNm", "qgrade", "gradeCd"]);
  const inspectionResults = distinct(rows, ["inspectPassYn", "butchPassYn"]);
  const traceTypes = distinct(rows, ["traceNoType"]);
  const isBundle = traceNo.startsWith("L") || traceTypes.some((value) => /LOT_NO/i.test(value)) || optionResults.some((result) => result.ok && result.optionNo >= 8);
  const queriedAt = new Date().toISOString();

  const result = {
    ok: true,
    traceNo,
    species,
    animalType: species === "cattle" ? "소" : "돼지",
    isBundle,
    traceType: traceTypes[0] || "",
    slaughterDate: slaughterDates[0] || "",
    slaughterEndDate: slaughterDates.at(-1) || "",
    slaughterHouses,
    grades,
    inspectionResults,
    processDate: processDates[0] || "",
    processEndDate: processDates.at(-1) || "",
    processCompanies,
    breed: distinct(rows, ["lsTypeNm", "pigBreedNm"])[0] || "",
    queriedAt,
  };

  const serviceClient = kiosk ? client : createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const user = session.user || {};
  const { error: auditError } = await serviceClient.from("change_logs").insert({
    entity: "축산물이력제",
    action: "조회",
    entity_id: traceNo,
    summary: `${result.animalType} 이력조회: ${traceNo}${result.slaughterDate ? ` / 도축 ${result.slaughterDate}` : ""}`,
    payload: {
      traceNo,
      species,
      isBundle,
      slaughterDate: result.slaughterDate,
      slaughterEndDate: result.slaughterEndDate,
      processDate: result.processDate,
      processEndDate: result.processEndDate,
      queriedAt,
      authMode: kiosk ? "label_pin" : "personal_session",
      ...(kiosk ? {workOrderId} : {}),
      ...(purpose ? { purpose } : {}),
      userId: user.id || "",
      loginId: user.loginId || "",
      displayName: user.displayName || "",
      roleCode: user.roleCode || "",
    },
  });
  if (auditError) console.error("Livestock trace lookup audit failed", auditError.message);

  // The kiosk records the first name in lookup order. Office forms retain all alternatives.
  if (kiosk && slaughterHouses.length > 0) {
    const {data, error} = await serviceClient.rpc("dbmt_record_label_pork_trace", {
      p_work_order_id: workOrderId, p_trace_no: traceNo, p_slaughterhouse_name: slaughterHouses[0],
    });
    if (error || data?.ok !== true || !Array.isArray(data.slaughterHouses)) {
      return json(req, 409, { error: "작업지시의 도축장을 확인할 수 없습니다. 새로고침해주세요." });
    }
    return json(req, 200, {ok: true, traceNo, slaughterHouses: data.slaughterHouses});
  }
  return json(req, 200, purpose ? { ok: true, traceNo, slaughterHouses } : result);
});
