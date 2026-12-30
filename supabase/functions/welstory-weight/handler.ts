import type postgres from "npm:postgres@3.4.7";
import { act, masters, WeightError, type WeightResult } from "./data.ts";
import { readDispatch } from "./dispatch.ts";
import {
  normalizeWeightInput,
  type WeightAttempt,
} from "./weight-adjustment.ts";

type Body = Record<string, unknown>;
export type BridgeResult = {
  configured?: boolean;
  sender?: string;
  verified?: boolean;
  status?: "sending" | "sent" | "unknown" | "failed";
  messageId?: string | null;
  error?: string;
  notSent?: boolean;
  opens?: {
    id: string;
    trackingEnabled: boolean;
    firstOpenAt: string | null;
  }[];
};
type Bridge = (token: string, body: Body) => Promise<BridgeResult>;
const actions = new Set([
  "list",
  "dispatch",
  "saveMasterSites",
  "importMasterRows",
  "saveMaster",
  "updateMasterGroupContacts",
  "deleteMaster",
  "setMasterActive",
  "save",
  "delete",
  "verify",
  "send",
  "refresh",
]);
const transport = new Set(["send", "refresh", "verify"]);
const removal = new Set(["delete", "deleteMaster"]);
const uncertain =
  "발송 결과를 확인하지 못했습니다. 전송이력에서 ‘결과 확인’을 눌러주세요. 중복 발송을 방지하기 위해 다시 보내기가 잠겨 있습니다.";

async function authorize(
  sql: postgres.TransactionSql,
  token: string,
  action: string,
) {
  const [p] = await sql`select public.dbmt_erp_session_user(${token}) as actor,
    public.dbmt_erp_has_permission(${token},'welstory_weight','view') as readable,
    public.dbmt_erp_has_permission(${token},'welstory_weight','create')
      and public.dbmt_erp_has_permission(${token},'welstory_weight','update') as editable,
    public.dbmt_erp_has_permission(${token},'welstory_weight','delete') as removable,
    public.dbmt_erp_has_permission(${token},'welstory_management','view') as dispatch_view,
    public.dbmt_erp_has_permission(${token},'welstory_weight','api_send') as sendable`;
  if (!p?.actor) throw new WeightError("로그인 후 다시 시도해주세요.", 401);
  if (
    !p.readable || (action !== "list" && !p.editable) ||
    (action === "dispatch" && !p.dispatch_view) ||
    (transport.has(action) && !p.sendable) ||
    (removal.has(action) && !p.removable)
  ) throw new WeightError("실중량조정 작업 권한이 없습니다.", 403);
  return { actor: p.actor as string, canImport: !!p.dispatch_view };
}
async function audit(
  sql: postgres.TransactionSql,
  actor: string,
  action: string,
  result: WeightResult,
  id: unknown,
) {
  const ids = [
    result.document?.id,
    result.attemptId,
    result.attempt?.id,
    result.master?.id,
    ...(result.masters || []).map((m) => m.id),
    ...(removal.has(action) ? [id] : []),
  ].filter((v): v is string => typeof v === "string");
  await sql`insert into welstory_private.weight_audit(actor,operation,entity_ids)
    values(${actor},${action},array(select jsonb_array_elements_text(${
    sql.json(ids)
  })))`;
}
async function withOpens(rows: WeightAttempt[], key: string, bridge: Bridge) {
  let opens: BridgeResult["opens"] = [], openError = "";
  if (rows.length) {
    try {
      opens = (await bridge(key, {
        action: "opens",
        ids: rows.map((r) => r.id),
      })).opens;
      if (!Array.isArray(opens)) throw new Error();
    } catch {
      opens = [];
      openError =
        "열람 감지 정보를 조회하지 못했습니다. 잠시 후 새로고침해주세요.";
    }
  }
  return {
    history: rows.map((r) => {
      const o = opens?.find((v) => v.id === r.id);
      return {
        ...r,
        open_tracking: o
          ? o.trackingEnabled ? "enabled" : "disabled"
          : "unavailable",
        first_open_at: o?.trackingEnabled && o.firstOpenAt &&
            Number.isFinite(Date.parse(o.firstOpenAt))
          ? o.firstOpenAt
          : null,
      };
    }),
    openError,
  };
}
async function processAction(db: postgres.Sql, bridge: Bridge, body: Body) {
  const { p_token, action } = body;
  if (typeof action !== "string" || !actions.has(action)) {
    throw new WeightError("지원하지 않는 요청입니다.");
  }
  if (typeof p_token !== "string" || !p_token || p_token.length > 512) {
    throw new WeightError("ERP 로그인이 필요합니다.", 401);
  }
  if (action === "dispatch") {
    return await db.begin(
      "isolation level repeatable read read only",
      async (sql) => {
        await authorize(sql, p_token, action);
        const catalog = await masters(sql);
        return {
          ...await readDispatch(sql, body.shipDate, catalog),
          masters: catalog,
        };
      },
    );
  }
  const write = action !== "list" && action !== "verify";
  // Commit the versioned draft and its attempt together BEFORE any SMTP call.
  // Never hold a DB connection/lock while waiting for an external mail server.
  const { actor, key, introduction, result } = await db.begin(async (sql) => {
    const { actor, canImport } = await authorize(sql, p_token, action);
    if (write) await sql`select pg_advisory_xact_lock(61223921)`;
    const [settings] =
      await sql`select introduction,accepting from welstory_private.weight_settings where singleton`;
    if (!settings?.accepting && write) {
      throw new WeightError(
        "기준정보와 전송이력 이관을 확인 중입니다. 잠시 후 다시 시도해주세요.",
        409,
      );
    }
    let key = "";
    if (action === "list" || transport.has(action)) {
      const [row] =
        await sql`select decrypted_secret from vault.decrypted_secrets where name='dbmt_welstory_weight_sender'`;
      key = row?.decrypted_secret || "";
      if (!key && transport.has(action)) {
        throw new WeightError("메일 발송 연결을 확인해주세요.", 503);
      }
    }
    const result: WeightResult = action === "verify" ? {} : await act(
      sql,
      action === "send"
        ? { action: "begin", id: body.id, version: body.version }
        : action === "refresh"
        ? { action: "attempt", id: body.id }
        : body,
      canImport,
    );
    if (write && action !== "refresh") {
      await audit(sql, actor, action, result, body.id);
    }
    return { actor, key, introduction: settings?.introduction || "", result };
  });
  if (action === "list") {
    const [mail, tracking] = await Promise.all([
      bridge(key, { action: "health" }).then((h) => ({
        configured: h.configured === true,
        sender: h.sender,
      })).catch(() => ({
        configured: false,
        error: "메일 발송 연결을 확인해주세요.",
      })),
      withOpens(result.history || [], key, bridge),
    ]);
    return { ...result, ...tracking, mail: { ...mail, introduction } };
  }
  if (action === "verify") {
    const verified = await bridge(key, { action: "verify" });
    if (!verified.verified) {
      throw new WeightError("메일 서버 연결을 확인해주세요.", 503);
    }
    return { verified: true, configured: true, sender: verified.sender };
  }
  if (action !== "send" && action !== "refresh") return result;
  let status: BridgeResult | undefined;
  const id = result.attemptId || result.attempt?.id;
  if (action === "send") {
    try {
      const input = normalizeWeightInput(result.document, true);
      // ERP transaction references stay inside the adjustment workflow.
      input.items = input.items.map(({ dispatchTxIds: _ids, ...item }) => item);
      status = await bridge(key, {
        action: "send",
        id,
        input,
      });
    } catch {
      status = { status: "unknown", error: uncertain };
    }
    if (!status.status) status = { status: "unknown", error: uncertain };
  } else if (
    result.attempt?.status !== "sent" && result.attempt?.status !== "failed"
  ) {
    status = await bridge(key, { action: "status", id });
    if (!status.status) {
      throw new WeightError(
        "아직 발송 결과를 확인할 수 없습니다. 잠시 후 다시 확인해주세요.",
        409,
      );
    }
  }
  const response = status
    ? await db.begin(async (sql) => {
      await sql`select pg_advisory_xact_lock(61223921)`;
      const current = await act(sql, {
        action: "finish",
        id,
        status: status.status,
        messageId: status.messageId || null,
        error: status.error || "",
      });
      await audit(
        sql,
        actor,
        action === "send" ? "result" : "refresh",
        current,
        id,
      );
      return current;
    })
    : result;
  if (!response.attempt) {
    throw new WeightError("전송이력을 다시 확인해주세요.", 409);
  }
  const tracking = await withOpens([response.attempt], key, bridge);
  return { document: response.document, attempt: tracking.history[0] };
}

export function createHandler(db: postgres.Sql, bridge: Bridge) {
  return async (req: Request): Promise<Response> => {
    const origin = req.headers.get("origin") || "";
    const headers = {
      "Access-Control-Allow-Origin":
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
          ? origin
          : "https://dongbumt.github.io",
      "Access-Control-Allow-Headers":
        "authorization, apikey, content-type, x-client-info",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Cache-Control": "no-store",
      "Vary": "Origin",
    };
    const json = (value: unknown, status = 200) =>
      Response.json(value, { status, headers });
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }
    if (req.method !== "POST") {
      return json({ error: "POST 요청만 지원합니다." }, 405);
    }
    if (!req.headers.get("content-type")?.startsWith("application/json")) {
      return json({ error: "JSON 형식이 필요합니다." }, 415);
    }
    try {
      if (Number(req.headers.get("content-length")) > 600000) {
        throw new WeightError("요청 크기를 확인해주세요.", 413);
      }
      const raw = await req.text();
      if (raw.length > 151000) {
        throw new WeightError("한 요청은 최대 100개 품목까지 가능합니다.", 413);
      }
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new WeightError("요청 형식을 확인해주세요.");
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new WeightError("요청 형식을 확인해주세요.");
      }
      return json(await processAction(db, bridge, body));
    } catch (e) {
      if (e instanceof WeightError) return json({ error: e.message }, e.status);
      // Do not expose credentials, recipients, query parameters or driver errors.
      console.error(
        "Weight adjustment request failed",
        e instanceof Error ? e.name : "error",
      );
      return json({
        error:
          "처리 결과를 확인할 수 없습니다. 다시 발송하기 전에 전송이력을 확인해주세요.",
      }, 500);
    }
  };
}
