import type { WeightItem } from "./weight-adjustment";
import { sameWeightRecipients, weightMasterForDate, type WeightMaster } from "./weight-master";

export type WeightMasterGroup = { id: string; master: WeightMaster; masters: WeightMaster[] };
export function weightMasterGroups(masters: WeightMaster[], date = "") {
  const groups: WeightMasterGroup[] = [];
  for (const source of masters.filter((m) => m.active)) {
    const master = weightMasterForDate(source, date);
    const group = groups.find((g) => sameWeightRecipients(g.master, master));
    if (group) group.masters.push(master);
    else groups.push({ id: master.id, master, masters: [master] });
  }
  return groups;
}
export function commonWeightDate(items: WeightItem[]) {
  const dates = [...new Set(items.map((i) => i.date))];
  return dates.length === 1 ? dates[0] : "";
}
export function isEmptyWeightItem(item: WeightItem) {
  return (
    !item.masterId &&
    !item.siteCode &&
    !item.siteName &&
    !item.itemCode &&
    !item.itemName &&
    item.ordered === null &&
    item.actual === null
  );
}
export function appendWeightBatch(
  items: WeightItem[],
  ids: string[],
  masters: WeightMaster[],
  date: string,
  key = () => crypto.randomUUID(),
): WeightItem[] {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw new Error("공통 입고일을 먼저 선택해주세요.");
  if (!ids.length) throw new Error("한 메일에 담을 품목을 선택해주세요.");
  const selected = [...new Set(ids)].map((id) => {
    const master = masters.find((m) => m.id === id && m.active);
    if (!master) throw new Error("선택한 기준정보가 삭제되거나 사용중지되었습니다. 새로고침해주세요.");
    return weightMasterForDate(master, date);
  });
  const kept = items.filter((i) => !isEmptyWeightItem(i));
  if (kept.some((i) => i.date !== date))
    throw new Error("기존 품목의 입고일이 다릅니다. 공통 입고일을 일괄 적용해주세요.");
  for (const master of selected) {
    if (!sameWeightRecipients(selected[0], master))
      throw new Error("같은 CRM과 참조인인 품목만 한 메일에 담을 수 있습니다.");
  }
  for (const item of kept.filter((i) => i.masterId)) {
    const existing = masters.find((m) => m.id === item.masterId && m.active);
    if (!existing || !sameWeightRecipients(weightMasterForDate(existing, date), selected[0]))
      throw new Error("작성 중인 품목의 수신·참조인이 다릅니다. 다른 CRM에게 보낼 내용은 ‘새 요청’으로 작성해주세요.");
  }
  const newMasters = selected.filter((m) => !kept.some((i) => i.masterId === m.id));
  if (kept.length + newMasters.length > 100) throw new Error("한 메일에는 최대 100개 품목까지 담을 수 있습니다.");
  const added = newMasters.map((m) => ({
    key: key(),
    masterId: m.id,
    masterVersion: m.version,
    centerCode: m.centerCode,
    date,
    siteCode: m.siteCode,
    siteName: m.siteName,
    itemCode: m.itemCode,
    itemName: m.itemName,
    ordered: null,
    actual: null,
    unit: "KG",
    request: "실중량조정",
  }));
  return [...kept, ...added];
}
