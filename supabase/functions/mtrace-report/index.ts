import { createClient } from "npm:@supabase/supabase-js@2";
import { buildItem, normalizeLot, parseReceipt, reportItems, resolveRecordedBundle } from "./protocol.mjs";

const env = (key: string) => Deno.env.get(key)?.trim() || "";
const endpoint = env("MTRACE_REPORT_BASE_URL");
const mode = env("MTRACE_REPORT_MODE");
const legacySmEndpoint = "http://api.mtrace.go.kr";
const allowedEndpoint = endpoint === legacySmEndpoint || /^https:\/\/[a-z0-9.-]+\.mtrace\.go\.kr$/i.test(endpoint);
const ready = allowedEndpoint
  && ["T", "R"].includes(mode) && !!env("MTRACE_REPORT_USER_ID") && !!env("MTRACE_REPORT_API_KEY");
const origins = /^https:\/\/dongbumt\.github\.io$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false },
});
const registry = () => db.from("trace_submission_registry");
const columns = "id,date,type,origin,lot,weight,prod_id,is_stock_adjust,raw,updated_at";
type Source = {
  id: string; date: string; type: string; origin: string; lot: string; weight: number;
  prod_id: string; is_stock_adjust: boolean; updated_at: string; raw: Record<string, unknown>;
};
type Entry = { id: string; updatedAt: string; partCode?: string; partName?: string; slaughterNo?: string };
type RegistryItem = { source_key: string; provider: string; report_type: string; status: string; last_error: string };

async function digest(input: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function rowsFor(entries: Entry[], species: string, kind: string) {
  const ids = entries.map(row => row.id);
  const { data, error } = await db.from("transactions").select(columns).in("id", ids).is("deleted_at", null);
  if (error || !data || data.length !== ids.length) throw Error("원본 거래를 다시 조회하세요.");
  const byId = new Map((data as Source[]).map(row => [row.id, row]));
  const expected = { inbound: ["입고"], bundle: ["입고", "사용"], packaging: ["생산입고"], outbound: ["출고"] };
  return [...entries].sort((a,b)=>a.id.localeCompare(b.id)).map(entry => {
    const row = byId.get(entry.id)!;
    if (!row.origin?.includes("국내") || row.is_stock_adjust ||
      !expected[kind as keyof typeof expected].includes(row.type)) throw Error("신고 유형에 맞는 국내산 거래를 선택하세요.");
    if (entry.updatedAt !== row.updated_at && Date.parse(entry.updatedAt) !== Date.parse(row.updated_at)) {
      throw Error("조회 후 원본 거래가 변경되었습니다. 거래를 다시 조회하세요.");
    }
    const code = String(row.raw.nationalPartCode || entry.partCode || "");
    const meat = String(row.raw.productCode || "");
    if ((meat.startsWith("1") && species !== "cattle") || (meat.startsWith("2") && species !== "pig")) {
      throw Error("거래의 축종이 신고 축종과 일치하지 않습니다.");
    }
    return { ...row, partCode: code, partName: String(row.raw.nationalPartName || entry.partName || ""),
      slaughterNo: String(entry.slaughterNo || "").trim() };
  });
}

async function requirePackLineage(row: Source, provider: string) {
  if (!row.prod_id) throw Error("작업번호가 연결된 포장육 생산 거래를 선택하세요.");
  const { data, error } = await db.from("transactions").select("lot")
    .eq("prod_id", row.prod_id).eq("type", "사용").is("deleted_at", null).limit(201);
  if (error || !data?.length || data.length > 200 || data.some(item => !normalizeLot(item.lot))) {
    throw Error("작업의 원육 이력번호를 모두 확인하세요.");
  }
  const inputs = [...new Set(data.map(item => normalizeLot(item.lot)))];
  if (inputs.length === 1 && inputs[0] === normalizeLot(row.lot)) return;
  const { data: record } = await registry().select("status,request_snapshot")
    .eq("provider", provider).eq("report_type", "bundle")
    .eq("source_key", `mtrace:${mode}:lot:${normalizeLot(row.lot)}`).maybeSingle();
  const members = record?.request_snapshot?.members;
  if (record?.status !== "succeeded" || !Array.isArray(members) ||
    members.length !== inputs.length || inputs.some(lot => !members.includes(lot))) {
    throw Error("생산품의 묶음번호로 투입 원육 전부를 먼저 등록하세요.");
  }
}

async function bundleOptions(rows: Source[], species: string, options: Record<string, unknown>) {
  const workId = rows[0]?.prod_id;
  if (!workId || rows.some(row => row.type !== "사용" || row.prod_id !== workId)) {
    throw Error("묶음 구성은 같은 생산작업의 원육 사용 건만 선택하세요.");
  }
  const { data, error } = await db.from("transactions").select("id,type,lot")
    .eq("prod_id", workId).in("type", ["사용", "생산입고"]).is("deleted_at", null).limit(501);
  if (error || !data || data.length > 500) throw Error("생산작업의 원육·생산입고 연결 정보를 확인할 수 없습니다.");
  const operatorCode = env("MTRACE_REPORT_OPERATOR_CODE");
  const bundle = resolveRecordedBundle({ species, operatorCode, rows, workRows: data });
  return { ...options, ...bundle, operatorCode };
}

async function listBundles(species: string, from: unknown, to: unknown) {
  const dates = [from,to].map(value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(value) : NaN);
  if (dates.some(value => !Number.isFinite(value)) || dates[1] < dates[0] || dates[1]-dates[0] > 370 * 86400000) {
    throw Error("조회 기간을 1년 이내로 지정하세요.");
  }
  const operatorCode = env("MTRACE_REPORT_OPERATOR_CODE");
  if (!/^\d{4}$/.test(operatorCode)) throw Error("이력제 영업자코드 설정을 확인하세요.");
  const { data: outputs, error } = await db.from("transactions").select("prod_id,date")
    .eq("type", "생산입고").is("deleted_at", null).not("prod_id", "is", null)
    .gte("date", from).lte("date", to).ilike("lot", `L${species === "cattle" ? "0" : "1"}______${operatorCode}___`)
    .order("date").limit(501);
  if (error || !outputs) throw Error("생산입고의 묶음번호를 불러오지 못했습니다.");
  if (outputs.length > 500) throw Error("생산입고가 500건을 초과했습니다. 조회 기간을 좁혀주세요.");
  const workDates = new Map<string,string>();
  for (const output of outputs) {
    if (output.prod_id && !workDates.has(output.prod_id)) workDates.set(output.prod_id, output.date);
  }
  const workIds = [...workDates.keys()];
  const workRows = new Map<string,Source[]>();
  for (let offset = 0; offset < workIds.length; offset += 25) {
    const { data, error } = await db.from("transactions").select(columns)
      .in("prod_id", workIds.slice(offset, offset+25)).in("type", ["사용", "생산입고"])
      .is("deleted_at", null).order("id").limit(501);
    if (error || !data) throw Error("생산작업의 투입 원육을 불러오지 못했습니다.");
    if (data.length > 500) throw Error("생산작업 자료가 많습니다. 조회 기간을 좁혀주세요.");
    for (const row of data as Source[]) {
      if (!workRows.has(row.prod_id)) workRows.set(row.prod_id, []);
      workRows.get(row.prod_id)!.push(row);
    }
  }
  const rows = [];
  for (const [workId, workDate] of workDates) {
    const related = workRows.get(workId) || [];
    const inputs = related.filter(row => row.type === "사용");
    if (!inputs.length || inputs.some(row => !row.origin?.includes("국내") || row.is_stock_adjust)) continue;
    let bundle;
    try {
      bundle = resolveRecordedBundle({species,operatorCode,rows:inputs,workRows:related});
    } catch {
      continue;
    }
    const outputProducts = [...new Set(related.filter(row => row.type === "생산입고")
      .map(row => String(row.raw?.product || "")).filter(Boolean))];
    for (const row of inputs) {
      rows.push({ transactionId:row.id, date:row.date, workDate, sourceKey:`prod:${workId}`, ...bundle, outputProducts,
        product:String(row.raw?.product || ""), origin:row.origin, lot:row.lot, weight:row.weight, updatedAt:row.updated_at,
        boxCount:row.raw?.boxCount, livestockGrades:row.raw?.livestockGrades, labelProductId:row.raw?.labelProductId,
        partCode:row.raw?.nationalPartCode, partName:row.raw?.nationalPartName, slaughterNo:row.raw?.slaughterNo });
      if (rows.length > 500) throw Error("투입 원육이 500건을 초과했습니다. 조회 기간을 좁혀주세요.");
    }
  }
  return rows;
}

async function submit(species: string, kind: string, entries: Entry[], options: Record<string, unknown>) {
  const provider = `domestic_${species}`;
  const rows = await rowsFor(entries, species, kind);
  if (kind === "packaging") await requirePackLineage(rows[0], provider);
  const resolved = kind === "bundle" ? await bundleOptions(rows, species, options) : options;
  if (kind === "bundle" && resolved.bundleNo !== options.expectedBundleNo) {
    throw Error("생산입고 묶음번호를 다시 확인한 후 전송하세요.");
  }
  const source = `mtrace:${mode}:${kind === "bundle" ? `lot:${resolved.bundleNo}` : `tx:${entries[0].id}`}`;
  if (source.length > 180) throw Error("ERP 원본 번호가 너무 깁니다.");
  const key = await digest(`${provider}|${kind}|${source}`);
  const refNo = `DBMT-${key.slice(0, 32)}`;
  const item = buildItem({ species, kind, refNo, rows, options:resolved });
  const itemKey = reportItems[kind as keyof typeof reportItems];
  const snapshot = {
    [itemKey]: item, refNo, sources: rows.map(row => ({ id: row.id, updatedAt: row.updated_at })),
    ...(kind === "bundle" ? { members: [...new Set(rows.map(row => normalizeLot(row.lot)))] } : {}),
  };
  const fingerprint = await digest(JSON.stringify(snapshot));
  const now = new Date().toISOString();
  const { data: insert, error } = await registry().insert({
    provider, report_type: kind, source_key: source, idempotency_key: key, source_fingerprint: fingerprint,
    status: "sending", request_snapshot: snapshot, attempt_count: 1, last_attempted_at: now,
  }).select("id").single();
  if (error?.code === "23505") {
    const { data: prior } = await registry().select("status,source_fingerprint,last_error")
      .eq("idempotency_key", key).single();
    if (prior?.status === "succeeded" && prior.source_fingerprint === fingerprint) {
      return { status:"succeeded", refNo, message:"이미 접수된 신고입니다." };
    }
    throw Error(prior?.status === "succeeded"
      ? "기존 접수 이후 자료가 변경되었습니다. 기관 접수 내역에서 정정이 필요합니다."
      : `이전 전송이 기록돼 있습니다. 재전송 전에 기관에서 관리번호 ${refNo}의 접수 여부를 확인하세요.`);
  }
  if (error || !insert) throw Error("신고 기록을 저장하지 못해 전송을 시작하지 않았습니다.");
  let result: ReturnType<typeof parseReceipt> | null = null;
  try {
    const response = await fetch(`${endpoint}/rest/${species}/process/uploadProcessDist`, {
      method:"POST", redirect:"error", signal:AbortSignal.timeout(12000),
      headers:{"Content-Type":"application/json; charset=utf-8", Accept:"application/xml"},
      body:JSON.stringify({userId:env("MTRACE_REPORT_USER_ID"), apiKey:env("MTRACE_REPORT_API_KEY"),
        callType:mode, procType:"C", [itemKey]:[item]}),
    });
    if (response.ok) result = parseReceipt((await response.text()).slice(0, 65536));
  } catch { /* The institution may have received the request before the connection was interrupted. */ }
  const status = result?.accepted ? "succeeded" : result?.rejected ? "failed" : "correction_required";
  const message = result?.accepted ? "기관 접수 완료" : result?.rejected
    ? `기관이 신고를 반려했습니다${result.returnCd ? ` (${result.returnCd})` : ""}.`
    : "기관 접수 여부를 확인할 수 없습니다. 관리번호로 접수 여부를 확인하세요.";
  const { error: writeError } = await registry().update({
    status, response_snapshot:result || {}, last_error:result?.accepted ? null : message,
    completed_at:result?.accepted ? new Date().toISOString() : null, updated_at:new Date().toISOString(),
  }).eq("id", insert.id).eq("status", "sending");
  if (writeError) throw Error(`결과를 저장하지 못했습니다. 기관에서 관리번호 ${refNo}를 확인하세요.`);
  return { status, refNo, message };
}

Deno.serve(async req => {
  const origin = req.headers.get("origin") || "";
  const allowed = !origin || origins.test(origin);
  const headers = {
    "Access-Control-Allow-Origin": allowed && origin ? origin : "https://dongbumt.github.io",
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
  const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers });
  if (!allowed) return json({error:"허용되지 않은 접속입니다."},403);
  if (req.method === "OPTIONS") return new Response(null,{status:204,headers});
  if (req.method !== "POST") return json({error:"지원하지 않는 요청입니다."},405);
  try {
    const raw = await req.text();
    if (raw.length > 64000) return json({error:"요청이 너무 큽니다."},413);
    const { sessionToken, action, species, kind, entries, options, from, to } = JSON.parse(raw);
    if (typeof sessionToken !== "string" || !sessionToken || sessionToken.length > 512) {
      return json({error:"ERP에 다시 로그인하세요."},401);
    }
    const { data: authorized } = await db.rpc("dbmt_erp_edge_authorized", {
      p_token:sessionToken, p_menu_code:"trace_integration", p_action:action === "send" ? "api_send" : "view",
    });
    if (authorized !== true) return json({error:"국내산 이력 신고 권한을 확인하세요."},403);
    if (action === "bundle-list") {
      if (!["cattle","pig"].includes(species)) return json({error:"국내산 소·돼지를 선택하세요."},400);
      return json({rows:await listBundles(species,from,to)});
    }
    if (action === "status") {
      const result = await registry().select("source_key,provider,report_type,status,last_error")
        .like("source_key", `mtrace:${mode === "R" ? "R" : "T"}:%`).order("updated_at",{ascending:false}).limit(20);
      if (result.error) return json({error:"신고 기록을 조회하지 못했습니다."},503);
      const history = (result.data as RegistryItem[]).map(({source_key, provider, report_type, status, last_error})=>
        ({source:source_key.split(":").slice(2).join(":"),provider,kind:report_type,status,message:last_error}));
      const operatorCode = env("MTRACE_REPORT_OPERATOR_CODE");
      return json({ready,mode:ready ? mode : null,operatorCode:/^\d{4}$/.test(operatorCode) ? operatorCode : null,history});
    }
    const bundlePreview = action === "bundle-preview" && kind === "bundle";
    if ((!bundlePreview && action !== "send") || !["cattle","pig"].includes(species) || !Object.hasOwn(reportItems,kind) ||
      !options || typeof options !== "object" || !Array.isArray(entries) || !entries.length ||
      entries.length > (kind === "bundle" ? 100 : 1) ||
      !entries.every(entry => typeof entry?.id === "string" && entry.id && entry.id.length <= 150
        && typeof entry.updatedAt === "string" && Number.isFinite(Date.parse(entry.updatedAt))) ||
      new Set(entries.map(entry=>entry.id)).size !== entries.length) {
      return json({error:"신고 유형과 원본 거래를 확인하세요."},400);
    }
    if (!ready) return json({error:"사업장 신고 API 접속 설정이 필요합니다."},503);
    if (options.mode !== mode) return json({error:"신고 모드가 바뀌었습니다. 연결 상태를 다시 확인하세요."},409);
    if (bundlePreview) {
      const rows = await rowsFor(entries, species, kind);
      const resolved = await bundleOptions(rows, species, options);
      buildItem({ species, kind, refNo:"PREVIEW", rows, options:resolved });
      return json({ bundleNo:resolved.bundleNo, bundleDate:resolved.bundleDate });
    }
    return json(await submit(species,kind,entries,options));
  } catch (error) {
    return json({error:error instanceof Error && /[가-힣]/.test(error.message) ? error.message : "신고 요청을 처리하지 못했습니다."},400);
  }
});
