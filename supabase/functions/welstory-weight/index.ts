import postgres from "npm:postgres@3.4.7";
import { type BridgeResult, createHandler } from "./handler.ts";
import { WeightError } from "./data.ts";

// The public publishable key identifies the project. createHandler checks the
// personal ERP session and menu permissions on every operation.
const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
  prepare: false,
  max: 1,
  fetch_types: false,
  idle_timeout: 10,
  connect_timeout: 8,
});
const url = new URL(
  "/functions/v1/send-weight-adjustment",
  Deno.env.get("SUPABASE_URL")!,
);
Deno.serve(createHandler(db, async (key, body) => {
  if (!key) throw new WeightError("메일 서버 연결을 확인해주세요.", 503);
  const duration = body.action === "send"
    ? 60000
    : body.action === "verify"
    ? 40000
    : 8000;
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(duration),
  });
  const data = await response.json() as BridgeResult;
  if (!response.ok) {
    if (body.action === "send" && data.notSent === true) {
      return {
        status: "failed",
        error: data.error || "메일 접수가 거절되었습니다.",
      };
    }
    throw new WeightError(
      body.action === "status"
        ? "아직 발송 결과를 확인할 수 없습니다. 전송이력에서 다시 확인해주세요."
        : "메일 서버 연결을 확인해주세요.",
      503,
    );
  }
  return data;
}));
