// The ERP web client and Edge Function use identical inputs and validation.
import { weightMailCenter } from "./weight-mail-center";
import {
  type WeightStatus,
  type WeightItem,
  type WeightCcFields,
  type WeightInput,
  weightCcRecipients,
  weightCenters,
} from "../../../supabase/functions/welstory-weight/weight-adjustment";
export {
  type WeightCcRecipient,
  type WeightAttempt,
  type WeightInput,
  type WeightDocument,
  type WeightItem,
  maxWeightCcRecipients,
  normalizeWeightInput,
  weightCcRecipients,
  weightCenters,
  suggestedWeightSubject,
} from "../../../supabase/functions/welstory-weight/weight-adjustment";

export const weightStatusLabels: Record<WeightStatus, string> = {
  draft: "작성 중",
  sending: "발송 처리 중",
  sent: "발송완료",
  failed: "발송실패",
  unknown: "결과 확인 필요",
};
const seoulArrivalDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function weightSeoulDate(now = new Date(), daysAhead = 0): string {
  const parts = seoulArrivalDate.formatToParts(now);
  const part = (type: "year" | "month" | "day") => Number(parts.find((value) => value.type === type)?.value);
  // Advance the Seoul calendar date independently of the user's device time zone.
  return new Date(Date.UTC(part("year"), part("month") - 1, part("day") + daysAhead)).toISOString().slice(0, 10);
}
export function defaultWeightArrivalDate(now = new Date()): string {
  return weightSeoulDate(now, 1);
}
export function weightCcSummary(value: WeightCcFields) {
  return (
    weightCcRecipients(value)
      .map((r) => `${r.name} <${r.address}>`)
      .join(", ") || "미지정"
  );
}
export function weightKg(v: number | null) {
  return v === null || !Number.isFinite(v)
    ? "—"
    : v.toLocaleString("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function weightDifference(item: WeightItem) {
  return item.ordered === null || item.actual === null
    ? null
    : Math.round((item.ordered - item.actual) * 100) / 100 || 0;
}
export function weightUnit(item: WeightItem) {
  return item.unit ?? "KG";
}
export function weightAdjustmentLabel(item: WeightItem) {
  const difference = weightDifference(item);
  if (difference === null || !Number.isFinite(difference)) return "—";
  if (difference === 0) return "변동 없음";
  return `${difference < 0 ? "추가" : "차감"} ${weightKg(Math.abs(difference))} ${weightUnit(item)}`;
}
const weightAdjustmentGuide = "실중량이 발주량보다 많으면 추가, 적으면 차감으로 표시합니다.";
const escapeHtml = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
export function weightMailTable(input: WeightInput) {
  const headers = [
    "센터",
    "입고일",
    "사업장",
    "사업장명",
    "품목코드",
    "품목명",
    "발주량",
    "실중량",
    "단위",
    "증감",
    "요청사항",
  ];
  const style = "border:1px solid #bfc3c8;padding:8px 6px;font-size:12px;vertical-align:middle;";
  return `<table style="width:100%;border-collapse:collapse;color:#222;font-family:Malgun Gothic,Arial,sans-serif;line-height:1.5"><thead><tr>${headers.map((h) => `<th style="${style}background:#eeeeee;text-align:center;white-space:nowrap;font-weight:500">${h}</th>`).join("")}</tr></thead><tbody>${input.items.map((i) => `<tr>${[weightMailCenter(i.centerCode, weightCenters), i.date.replaceAll("-", "."), i.siteCode, i.siteName, i.itemCode, i.itemName, weightKg(i.ordered), weightKg(i.actual), weightUnit(i), weightAdjustmentLabel(i), i.request].map((v, n) => `<td style="${style}background:#ffffff;text-align:${n === 5 ? "left" : "center"};${n === 5 ? "min-width:180px" : n === 0 || n === 9 ? "white-space:nowrap" : ""}">${escapeHtml(v) || "—"}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}
export function weightMailHtml(input: WeightInput, introduction?: string) {
  return `<div style="font-family:Malgun Gothic,Arial,sans-serif;font-size:14px;line-height:1.8;color:#222;background:#fff"><p>안녕하세요, ${escapeHtml(input.recipientName || "담당자")}님.<br>${escapeHtml(introduction || "주식회사 동부엠티입니다.")}<br>아래 상품의 실중량 조정 부탁드립니다.</p>${weightMailTable(input)}<p style="font-size:12px;color:#555">${weightAdjustmentGuide}</p><p>감사합니다.<br>주식회사 동부엠티 드림</p></div>`;
}
