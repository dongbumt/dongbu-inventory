// Validation shared with the settlement workflow. Only these explicit errors
// are safe to display to the user. Database and transport errors stay private.
export class WeightError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
export const weightCenters: Record<string, string> = {
  E100: "용인",
  E200: "왜관",
  E300: "김해",
  E400: "광주",
  E500: "평택",
  E600: "제주",
  E700: "오산",
};
export type WeightStatus = "draft" | "sending" | "sent" | "failed" | "unknown";
export type ShipmentCandidate = {
  id: string;
  product: string;
  origin: string;
  brand: string;
  lot: string;
  note: string;
  weight: number;
  boxes: number | null;
  used: boolean;
  manualOnly: boolean;
};
export type WeightItem = {
  key: string;
  centerCode: string;
  date: string;
  siteCode: string;
  siteName: string;
  itemCode: string;
  itemName: string;
  ordered: number | null;
  actual: number | null;
  request: string;
  unit?: string;
  masterId?: string;
  masterVersion?: number;
  dispatchShipDate?: string;
  dispatchTxIds?: string[];
};
export type WeightCcRecipient = { name: string; address: string };
export type WeightCcFields = { ccName?: string; cc?: string; ccRecipients?: WeightCcRecipient[] };
export const maxWeightCcRecipients = 20;
// Never allow a newline, NUL or other ASCII control in a message header.
export function hasControl(value: string) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
export type WeightInput = WeightCcFields & {
  recipientName: string;
  recipient: string;
  subject: string;
  items: WeightItem[];
};
export function weightCcRecipients(value: WeightCcFields): WeightCcRecipient[] {
  return value.ccRecipients ?? (value.cc ? [{ name: value.ccName || "", address: value.cc }] : []);
}
export function normalizeWeightCc(input: Record<string, unknown>, recipient: string): WeightCcFields {
  const hasList = input.ccRecipients !== undefined;
  if (hasList && (!Array.isArray(input.ccRecipients) || input.ccRecipients.length > maxWeightCcRecipients)) {
    throw new WeightError(`참조인은 최대 ${maxWeightCcRecipients}명까지 등록할 수 있습니다.`);
  }
  const raw = hasList ? input.ccRecipients as unknown[] : [{ name: input.ccName ?? "", address: input.cc ?? "" }];
  const seen = new Set<string>();
  const recipients: WeightCcRecipient[] = [];
  for (const value of raw) {
    if (!value || typeof value !== "object") throw new WeightError("참조인명과 참조 이메일을 확인해주세요.");
    const r = value as Record<string, unknown>;
    if (
      typeof r.name !== "string" || typeof r.address !== "string" || r.name.length > 80 || r.address.length > 200 ||
      hasControl(r.name + r.address)
    ) throw new WeightError("참조인명과 이메일에 허용하지 않는 문자가 있거나 너무 깁니다.");
    const name = r.name.trim(), address = r.address.trim().toLowerCase();
    if (!name && !address) continue;
    if (!name || !address) {
      throw new WeightError("참조인명과 참조 이메일을 함께 입력해주세요. 불필요한 참조인은 삭제해주세요.");
    }
    if (!/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(address)) {
      throw new WeightError("참조 이메일 주소는 한 칸에 한 개씩 정확히 입력해주세요.");
    }
    if (address === recipient.toLowerCase()) throw new WeightError("참조 이메일은 수신 이메일과 다르게 입력해주세요.");
    if (seen.has(address)) throw new WeightError("동일한 참조 이메일을 중복 등록할 수 없습니다.");
    seen.add(address);
    recipients.push({ name, address });
  }
  return {
    ccName: recipients[0]?.name || "",
    cc: recipients[0]?.address || "",
    ...(hasList ? { ccRecipients: recipients } : {}),
  };
}
export type WeightDocument = WeightInput & {
  id: string;
  status: WeightStatus;
  version: number;
  last_attempt_id: string | null;
  created_at: string;
  updated_at: string;
};
export type WeightAttempt = WeightInput & {
  id: string;
  adjustment_id: string;
  status: WeightStatus;
  message_id: string | null;
  error_message: string;
  created_at: string;
  updated_at: string;
  open_tracking?: "enabled" | "disabled" | "unavailable";
  first_open_at?: string | null;
};
export const isWeightId = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
export function isDispatchDate(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function suggestedWeightSubject(items: WeightItem[]) {
  const sites = [...new Set(items.map((i) => i.siteName.trim()).filter(Boolean))];
  const siteName = sites.length > 1 ? `${sites[0]} 외 ${sites.length - 1}곳` : sites[0] || "사업장 미선택";
  return `[동부엠티] ${siteName} 실중량 조정요청`;
}
export function normalizeWeightInput(raw: unknown, forSend = false): WeightInput {
  if (!raw || typeof raw !== "object") throw new WeightError("조정 내용을 확인해주세요.");
  const input = raw as Record<string, unknown>;
  function text(value: unknown, max: number) {
    if (typeof value !== "string" || value.length > max || hasControl(value)) {
      throw new WeightError("입력 내용이 너무 길거나 허용하지 않는 문자가 있습니다.");
    }
    return value.trim();
  }
  const recipientName = text(input.recipientName ?? "", 80);
  const recipient = text(input.recipient ?? "", 200);
  const subject = text(input.subject ?? "", 180);
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 100) {
    throw new WeightError("조정 품목은 1~100건까지 입력해주세요.");
  }
  const selectedTx = new Set<string>();
  const items: WeightItem[] = input.items.map((value: unknown, index: number) => {
    if (!value || typeof value !== "object") throw new WeightError(`${index + 1}번째 품목을 확인해주세요.`);
    const r = value as Record<string, unknown>;
    const centerCode = text(r.centerCode, 20);
    if (!Object.hasOwn(weightCenters, centerCode)) throw new WeightError(`${index + 1}번째 센터를 확인해주세요.`);
    const date = text(r.date ?? "", 10);
    if (
      date &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date)
    ) throw new WeightError(`${index + 1}번째 입고일을 확인해주세요.`);
    function kg(value: unknown) {
      if (value === null || value === undefined || value === "") return null;
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 10000000) {
        throw new WeightError(`${index + 1}번째 중량은 0 이상의 숫자로 입력해주세요.`);
      }
      return Math.round(value * 100) / 100;
    }
    const unit = text(r.unit ?? "KG", 12).toUpperCase();
    if (unit && !/^[A-Z0-9가-힣 _-]+$/.test(unit)) throw new WeightError(`${index + 1}번째 단위를 확인해주세요.`);
    if (
      r.masterId !== undefined &&
      (!isWeightId(r.masterId) || !Number.isInteger(r.masterVersion) || Number(r.masterVersion) < 1)
    ) throw new WeightError(`${index + 1}번째 기준정보를 다시 선택해주세요.`);
    if (r.dispatchShipDate !== undefined && !isDispatchDate(r.dispatchShipDate)) {
      throw new WeightError("출고요청서의 출고일을 확인해주세요.");
    }
    const txIds = r.dispatchTxIds;
    if (txIds !== undefined) {
      if (!r.dispatchShipDate || !r.masterId || !Array.isArray(txIds) || !txIds.length || txIds.length > 500) {
        throw new WeightError("출고요청서의 선택 내역을 확인해주세요.");
      }
      for (const id of txIds) {
        if (typeof id !== "string" || !id.trim() || id.length > 200 || hasControl(id) || selectedTx.has(id)) {
          throw new WeightError("출고 선택이 중복되었거나 올바르지 않습니다.");
        }
        selectedTx.add(id);
      }
    }
    const row: WeightItem = {
      key: text(r.key ?? String(index), 80),
      centerCode,
      date,
      siteCode: text(r.siteCode ?? "", 40),
      siteName: text(r.siteName ?? "", 120),
      itemCode: text(r.itemCode ?? "", 40),
      itemName: text(r.itemName ?? "", 250),
      ordered: kg(r.ordered),
      actual: kg(r.actual),
      request: text(r.request ?? "실중량조정", 100),
      unit,
      ...(r.masterId ? { masterId: r.masterId as string, masterVersion: Number(r.masterVersion) } : {}),
      ...(r.dispatchShipDate ? { dispatchShipDate: r.dispatchShipDate } : {}),
      ...(txIds ? { dispatchTxIds: txIds } : {}),
    };
    if (
      forSend &&
      (!row.date || !row.siteCode || !row.siteName || !row.itemCode || !row.itemName || row.ordered === null ||
        row.actual === null || !row.request || !unit)
    ) throw new WeightError(`${index + 1}번째 품목의 입고일, 사업장, 상품, 중량과 단위를 모두 입력해주세요.`);
    return row;
  });
  if (recipient && !/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(recipient)) {
    throw new WeightError("수신 이메일 주소 한 개를 정확히 입력해주세요.");
  }
  const { ccName, cc, ccRecipients } = normalizeWeightCc(input, recipient);
  if (forSend && (!recipient || !subject)) throw new WeightError("수신 이메일과 메일 제목을 입력해주세요.");
  // Omit the new field for legacy inputs to retain their canonical payload/hash.
  return {
    recipientName,
    recipient,
    ccName,
    cc,
    subject,
    items,
    ...(ccRecipients !== undefined ? { ccRecipients } : {}),
  };
}
