import {
  hasControl,
  normalizeWeightCc,
  suggestedWeightSubject,
  type WeightCcFields,
  type WeightCcRecipient,
  weightCcRecipients,
  weightCenters,
  WeightError,
  type WeightInput,
} from "./weight-adjustment.ts";
import { isWeightHoliday } from "./weight-holidays.ts";
export type WeightMasterInput = WeightCcFields & {
  centerCode: string;
  siteCode: string;
  siteName: string;
  itemCode: string;
  itemName: string;
  recipientName: string;
  recipient: string;
};
export type WeightMaster = WeightMasterInput & {
  id: string;
  holidayCc?: WeightCcRecipient;
  version: number;
  active: number;
  created_at: string;
  updated_at: string;
};
// The ERP arrival date is the customer delivery date. Keep the saved master
// unchanged when changing dates or displaying several dispatch groups.
export function weightMasterForDate(master: WeightMaster, date: string): WeightMaster {
  const extra = master.holidayCc;
  if (!extra) return master;
  const address = extra.address.trim().toLowerCase();
  const ccRecipients = weightCcRecipients(master).filter((r) => r.address.trim().toLowerCase() !== address);
  if (isWeightHoliday(date)) ccRecipients.push(extra);
  return { ...master, ...normalizeWeightCc({ ccRecipients }, master.recipient) };
}
export function hasWeightMasterLocation(master: Pick<WeightMasterInput, "centerCode" | "siteCode">) {
  return Object.hasOwn(weightCenters, master.centerCode) && Boolean(master.siteCode.trim());
}
export function normalizeWeightMaster(raw: unknown, { allowMissingLocation = false } = {}): WeightMasterInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new WeightError("기준정보를 입력해주세요.");
  const r = raw as Record<string, unknown>;
  function text(value: unknown, max: number) {
    const input = value ?? "";
    if (typeof input !== "string" || input.length > max || hasControl(input)) {
      throw new WeightError("입력 내용이 너무 길거나 허용하지 않는 문자가 있습니다.");
    }
    return input.trim();
  }
  const centerCode = text(r.centerCode, 20);
  const siteCode = text(r.siteCode, 40).toUpperCase();
  const siteName = text(r.siteName, 120);
  const itemCode = text(r.itemCode, 40).toUpperCase();
  const itemName = text(r.itemName, 250);
  const recipientName = text(r.recipientName, 80);
  const recipient = text(r.recipient, 200).toLowerCase();
  if ((centerCode || !allowMissingLocation) && !Object.hasOwn(weightCenters, centerCode)) {
    throw new WeightError("센터를 선택해주세요.");
  }
  if (!siteCode && !allowMissingLocation) throw new WeightError("사업장 코드를 입력해주세요.");
  if (!siteName || !itemCode || !itemName) throw new WeightError("사업장명, 품목코드와 품목명을 모두 입력해주세요.");
  if (!recipientName) throw new WeightError("담당자명을 입력해주세요.");
  if (!/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(recipient)) {
    throw new WeightError("수신 이메일 주소 한 개를 정확히 입력해주세요.");
  }
  return {
    centerCode,
    siteCode,
    siteName,
    itemCode,
    itemName,
    recipientName,
    recipient,
    ...normalizeWeightCc(r, recipient),
  };
}
export function sameWeightRecipients(
  a: Pick<WeightInput, "recipient" | "recipientName"> & WeightCcFields,
  b: Pick<WeightInput, "recipient" | "recipientName"> & WeightCcFields,
) {
  const ccKey = (value: WeightCcFields) =>
    JSON.stringify(
      weightCcRecipients(value).map((r) => [r.address.toLowerCase(), r.name]).sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right))
      ),
    );
  return a.recipient === b.recipient && a.recipientName === b.recipientName && ccKey(a) === ccKey(b);
}
export function applyWeightMasters(input: WeightInput, masters: WeightMaster[]): WeightInput {
  if (new Set(input.items.map((i) => i.date).filter(Boolean)).size > 1) {
    throw new WeightError("같은 입고일의 품목만 한 메일에 담을 수 있습니다. 공통 입고일을 일괄 적용해주세요.");
  }
  let recipient = "", recipientName = "", cc = "", ccName = "";
  let ccRecipients: WeightInput["ccRecipients"];
  const items = input.items.map((item, index) => {
    const source = masters.find((m) => m.id === item.masterId);
    if (!source) {
      throw new WeightError(
        `${index + 1}번째 품목의 기준정보가 삭제되었거나 찾을 수 없습니다. 등록된 기준정보를 다시 선택해주세요.`,
      );
    }
    const master = weightMasterForDate(source, item.date);
    if (!hasWeightMasterLocation(master)) {
      throw new WeightError(`${index + 1}번째 품목의 센터와 사업장 코드를 완성한 뒤 다시 선택해주세요.`);
    }
    if (!master.active) {
      throw new WeightError(
        `${index + 1}번째 품목의 등록된 기준정보를 선택해주세요. 사용중지된 항목은 발송할 수 없습니다.`,
      );
    }
    if (item.masterVersion !== master.version) {
      throw new WeightError(`${index + 1}번째 기준정보가 변경되었습니다. 항목을 다시 선택해주세요.`);
    }
    if (index === 0) {
      recipient = master.recipient;
      recipientName = master.recipientName;
      cc = master.cc || "";
      ccName = master.ccName || "";
      ccRecipients = master.ccRecipients;
    } else if (!sameWeightRecipients(master, { recipient, recipientName, cc, ccName, ccRecipients })) {
      throw new WeightError(
        "수신인과 참조인의 이름·이메일이 같은 품목만 한 메일에 함께 담을 수 있습니다. 다른 수신·참조 정보는 새 요청으로 작성해주세요.",
      );
    }
    return {
      ...item,
      centerCode: master.centerCode,
      siteCode: master.siteCode,
      siteName: master.siteName,
      itemCode: master.itemCode,
      itemName: master.itemName,
      request: "실중량조정",
    };
  });
  return {
    recipient,
    recipientName,
    cc,
    ccName,
    subject: suggestedWeightSubject(items),
    items,
    ...(ccRecipients !== undefined ? { ccRecipients: ccRecipients.map((r) => ({ ...r })) } : {}),
  };
}
