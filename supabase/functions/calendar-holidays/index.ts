import { fetchKasiHolidays, fetchMpmHolidays } from "./sources.ts";

const base = Deno.env.get("SUPABASE_URL");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

async function rpc(name: string, body: Record<string, unknown>) {
  const res = await fetch(base + "/rest/v1/rpc/dbmt_calendar_sync_" + name, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: serviceKey!,
      Authorization: "Bearer " + serviceKey,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error("SYNC_RPC_FAILED");
  return await res.json() === true;
}

// Fixed upstream hosts and no user-supplied dates, addresses, ERP records or credentials.
Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (!base || !serviceKey) return new Response(null, { status: 503 });
  if (!request.headers.get("content-type")?.startsWith("application/json") ||
      !request.headers.get("content-length") || Number(request.headers.get("content-length")) > 512) {
    return new Response(null, { status: 400 });
  }
  try {
    const ticket = (await request.json().catch(() => null))?.ticket;
    if (typeof ticket !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(ticket) ||
        !await rpc("claim", { p_ticket: ticket })) return new Response(null, { status: 403 });
    const key = Deno.env.get("KASI_SERVICE_KEY")?.trim();
    const year = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Seoul", year: "numeric" }).format(new Date()));
    const result: Record<string, string> = {};
    const collect = async (source: string, query: () => Promise<Record<string, string>>) => {
      try {
        const days = await query();
        result[source] = "ok";
        return days;
      } catch (e) {
        result[source] = e instanceof Error && /^(MPM|KASI)_[A-Z0-9_]{1,24}$/.test(e.message)
          ? e.message : "unavailable";
        return {};
      }
    };
    if (!key) result.kasi = "not_configured";
    const [notices, ...years] = await Promise.all([
      collect("mpm", fetchMpmHolidays),
      ...(key ? [year, year + 1].map((y) => collect("kasi_" + y, () => fetchKasiHolidays(key, y))) : []),
    ]);
    const annual = Object.assign({}, ...years);
    const saved = await rpc("finish", { p_ticket: ticket, p_notices: notices, p_annual: annual, p_result: result });
    const ok = saved && !!(Object.keys(annual).length || Object.keys(notices).length);
    return Response.json({ ok, sources: result }, { status: ok ? 200 : 503 });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
});
