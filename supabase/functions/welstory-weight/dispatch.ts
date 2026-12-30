import type postgres from "npm:postgres@3.4.7";
import {
  isDispatchDate,
  type ShipmentCandidate,
  weightCenters,
  WeightError,
  type WeightInput,
  type WeightStatus,
} from "./weight-adjustment.ts";
import { hasWeightMasterLocation, type WeightMaster } from "./weight-master.ts";
import { loadShipments, verifyShipments } from "./dispatch-shipments.ts";

type Tx = postgres.TransactionSql;
type Line = Record<string, unknown>;
type Prior = Exclude<WeightStatus, "failed">;
type Issue = {
  center: string;
  store: string;
  itemCode: string;
  name: string;
  reason: string;
};
type Row = {
  masterId: string;
  masterVersion: number;
  date: string;
  ordered: number;
  source: string;
  previous: Prior | null;
  candidates?: ShipmentCandidate[];
};

const text = (v: unknown) =>
  typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
const norm = (v: unknown) =>
  text(v).normalize("NFKC").replace(/\s+/g, "").toUpperCase();
const tuple = (...s: string[]) => JSON.stringify(s);

function centerOf(line: Line) {
  const code = norm(line.centerCode);
  if (code) return Object.hasOwn(weightCenters, code) ? code : "";
  // Old snapshots only have a center label and optional gate number.
  const label = norm(line.center).replace(/(?:물류)?센터(?=\d*$)/, "").replace(
    /\d+$/,
    "",
  );
  return Object.keys(weightCenters).find((k) => weightCenters[k] === label) ||
    "";
}
function arrival(ship: string, center: string) {
  const day = new Date(ship);
  const offset = center === "E300" ? (day.getUTCDay() === 5 ? 3 : 2) : 1;
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}
function catalogIndex(masters: WeightMaster[]) {
  const index = new Map<string, WeightMaster[]>();
  for (const m of masters) {
    if (!hasWeightMasterLocation(m) || !m.itemCode.trim()) continue;
    for (const site of ["c" + norm(m.siteCode), "n" + norm(m.siteName)]) {
      for (const item of ["c" + norm(m.itemCode), "n" + norm(m.itemName)]) {
        const key = tuple(m.centerCode, site, item);
        const matches = index.get(key) || [];
        matches.push(m);
        index.set(key, matches);
      }
    }
  }
  return index;
}

// order_lines already includes both rounds and additions. Never add the
// summary or the change list again. Merge gates only for the same target/date.
export function matchDispatch(
  shipDate: string,
  lines: Line[],
  masters: WeightMaster[],
) {
  const catalog = catalogIndex(masters);
  const issues: Issue[] = [];
  const totals = new Map<string, Row>();
  const invalid = new Set<string>();
  for (const line of lines) {
    const center = centerOf(line);
    const store = text(line.store),
      name = text(line.name),
      itemCode = text(line.itemCode);
    const siteCode = text(line.siteCode);
    const reject = (reason: string) => {
      issues.push({
        center: text(line.center) || text(line.centerCode),
        store: store || siteCode,
        itemCode,
        name,
        reason,
      });
    };
    if (!center || !(siteCode || store) || !(itemCode || name)) {
      reject("센터·사업장·품목 정보 부족");
      continue;
    }
    // A supplied code must match. A name is only used on old lines where
    // its corresponding code is missing. Do not strip qualifiers or suffixes.
    const candidates = catalog.get(
      tuple(
        center,
        siteCode ? "c" + norm(siteCode) : "n" + norm(store),
        itemCode ? "c" + norm(itemCode) : "n" + norm(name),
      ),
    ) || [];
    const matches = candidates.filter((m) => m.active === 1);
    const [master] = matches;
    if (matches.length !== 1) {
      reject(
        matches.length > 1
          ? "기준정보가 여러 건 일치"
          : candidates.length
          ? "사용 중지된 기준정보"
          : "일치하는 기준정보 없음",
      );
      continue;
    }
    const date = text(line.due) || arrival(shipDate, center);
    if (!isDispatchDate(date) || date < shipDate) {
      reject("입고일 확인 필요");
      invalid.add(master.id);
      continue;
    }
    const key = tuple(master.id, date);
    const unit = norm(line.unit), qty = line.qty;
    const factor = unit === "KG"
      ? 1
      : ["BOX", "PAC"].includes(unit)
      ? line.boxKg
      : null;
    if (
      typeof qty !== "number" || !(qty > 0) || typeof factor !== "number" ||
      !(factor > 0)
    ) {
      invalid.add(key);
      reject("발주량 또는 단위당 중량 확인 필요 · 동일 품목 합산 제외");
      continue;
    }
    const row: Row = totals.get(key) || {
      masterId: master.id,
      masterVersion: master.version,
      date,
      ordered: 0,
      source: "",
      previous: null,
    };
    row.ordered += qty * factor;
    row.source += (row.source ? " + " : "") + `${qty} ${unit}` +
      (unit === "KG" ? "" : ` × ${factor} KG`);
    totals.set(key, row);
    if (!(row.ordered <= 10000000) || Math.round(qty * factor * 100) === 0) {
      invalid.add(key);
      reject("발주 중량 범위 확인 필요");
    }
  }
  const rows: Row[] = [];
  for (const [key, row] of totals) {
    if (invalid.has(key) || invalid.has(row.masterId)) continue;
    row.ordered = Math.round(row.ordered * 100) / 100;
    rows.push(row);
  }
  return { rows, issues };
}

async function markPrevious(sql: Tx, rows: Row[], masters: WeightMaster[]) {
  if (!rows.length) return;
  const dates = [...new Set(rows.map((r) => r.date))];
  const previous =
    await sql`select a.status, i->>'date' as due, i->>'masterId' as id,
      i->>'centerCode' as center, i->>'siteCode' as site, i->>'itemCode' as item
    from welstory_private.weight_adjustments a cross join lateral jsonb_array_elements(a.items::jsonb) i
    where i->>'date' in ${sql(dates)}`;
  const priority = { draft: 1, sent: 2, unknown: 3, sending: 4 };
  const found = new Map<string, Prior>();
  for (const p of previous) {
    const status: Prior = p.status === "failed" ? "draft" : p.status;
    for (
      const key of [
        tuple(p.due, p.id),
        tuple(p.due, norm(p.center), norm(p.site), norm(p.item)),
      ]
    ) {
      const old = found.get(key);
      if (!old || priority[status] > priority[old]) found.set(key, status);
    }
  }
  const catalog = new Map(masters.map((m) => [m.id, m]));
  for (const row of rows) {
    const m = catalog.get(row.masterId)!;
    const byId = found.get(tuple(row.date, m.id));
    const byCode = found.get(
      tuple(row.date, m.centerCode, norm(m.siteCode), norm(m.itemCode)),
    );
    row.previous = byId && (!byCode || priority[byId] > priority[byCode])
      ? byId
      : byCode || null;
  }
}

export async function readDispatch(
  sql: Tx,
  shipDate: unknown,
  masters: WeightMaster[],
  lock = false,
) {
  if (!isDispatchDate(shipDate)) {
    throw new WeightError("출고일을 확인해주세요.");
  }
  const [snapshot] =
    await sql`select checked_at, order_lines from welstory_private.dispatch_latest
    where ship_date=${shipDate}::date ${lock ? sql`for share` : sql``}`;
  const lines: Line[] = snapshot?.order_lines ?? [];
  const { rows, issues } = matchDispatch(shipDate, lines, masters);
  await markPrevious(sql, rows, masters);
  if (!lock && rows.length) {
    const ids = new Set(rows.map((row) => row.masterId));
    const targets = masters.filter((m) => ids.has(m.id));
    const shipments = await loadShipments(sql, shipDate, targets);
    // An unregistered store can still have ordered the same SKU at this center.
    // A lone shipment is then not proof it belongs to the registered store.
    for (const row of rows) {
      const m = targets.find((target) => target.id === row.masterId)!;
      const shared = lines.some((line) => centerOf(line) === m.centerCode &&
        norm(line.itemCode) === norm(m.itemCode) && (norm(line.siteCode)
          ? norm(line.siteCode) !== norm(m.siteCode)
          : norm(line.store) !== norm(m.siteName)));
      row.candidates = shipments.get(row.masterId) || [];
      if (shared && row.candidates.length === 1) row.candidates[0].manualOnly = true;
    }
  }
  return {
    shipDate,
    checkedAt: snapshot?.checked_at ?? null,
    lineCount: lines.length,
    rows,
    issues,
  };
}

export async function validateDispatch(
  sql: Tx,
  input: WeightInput,
  masters: WeightMaster[],
  canImport: boolean,
  draftId?: string,
) {
  const linked = input.items.filter((i) => i.dispatchShipDate);
  if (!linked.length) return;
  if (!canImport) {
    throw new WeightError("출고요청서 조회 권한이 필요합니다.", 403);
  }
  const shipDate = linked[0].dispatchShipDate;
  if (
    linked.some((i) => i.dispatchShipDate !== shipDate) ||
    new Set(input.items.map((i) => i.masterId)).size !== input.items.length
  ) {
    throw new WeightError("출고일이 다르거나 같은 조정 품목이 중복되었습니다.");
  }
  const { rows } = await readDispatch(sql, shipDate, masters, true);
  const picked = linked.filter((i) => i.dispatchTxIds?.length);
  const shipments = picked.length ? await loadShipments(
    sql, shipDate!, masters.filter((m) => picked.some((i) => i.masterId === m.id)),
    picked.flatMap((i) => i.dispatchTxIds!), draftId,
  ) : null;
  for (const i of linked) {
    const row = rows.find((r) =>
      r.masterId === i.masterId && r.date === i.date
    );
    if (
      !row || row.masterVersion !== i.masterVersion ||
      row.ordered !== i.ordered || i.unit !== "KG"
    ) {
      throw new WeightError(
        "출고요청서와 입고일 또는 발주량이 다릅니다. 출고요청서를 다시 불러와 확인해주세요.",
        409,
      );
    }
    if (row.previous === "sending" || row.previous === "unknown") {
      throw new WeightError(
        "발송 중이거나 발송 결과를 확인해야 하는 품목입니다. 전송이력을 확인해주세요.",
        409,
      );
    }
    if (i.dispatchTxIds) verifyShipments(i, shipments?.get(row.masterId) || []);
  }
}
