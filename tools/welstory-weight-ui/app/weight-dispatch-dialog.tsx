import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ShipmentCandidate } from "../../../supabase/functions/welstory-weight/weight-adjustment";
import {
  defaultWeightArrivalDate,
  weightCcSummary,
  weightCenters,
  weightKg,
  weightSeoulDate,
  weightStatusLabels,
  type WeightItem,
} from "../lib/weight-adjustment";
import { sameWeightRecipients, weightMasterForDate, type WeightMaster } from "../lib/weight-master";

export type DispatchRow = {
  masterId: string;
  masterVersion: number;
  date: string;
  ordered: number;
  source: string;
  previous: "draft" | "sent" | "sending" | "unknown" | null;
  candidates?: ShipmentCandidate[];
};
export type ImportedRow = DispatchRow & Pick<WeightItem, "actual" | "dispatchTxIds">;
type Picked = { ids: string[]; auto?: boolean; retained?: number };
type DispatchResult = {
  shipDate: string;
  checkedAt: string | null;
  lineCount: number;
  masters: WeightMaster[];
  rows: DispatchRow[];
  issues: { center: string; store: string; itemCode: string; name: string; reason: string }[];
};
type DispatchGroup = {
  date: string;
  master: WeightMaster;
  rows: (DispatchRow & { master: WeightMaster })[];
};

function groupRows(result: DispatchResult) {
  const groups: DispatchGroup[] = [];
  const masters = new Map(result.masters.map((m) => [m.id, m]));
  for (const row of result.rows) {
    const source = masters.get(row.masterId);
    if (!source || !source.active || source.version !== row.masterVersion)
      throw new Error("기준정보가 변경되었습니다. 출고요청서를 다시 조회해주세요.");
    const master = weightMasterForDate(source, row.date);
    let group = groups.find((g) => g.date === row.date && sameWeightRecipients(g.master, master));
    if (!group) {
      group = { date: row.date, master, rows: [] };
      groups.push(group);
    }
    if (group.rows.some((r) => r.masterId === row.masterId))
      throw new Error("같은 입고일·기준정보의 발주량이 중복됩니다. 출고요청서를 확인해주세요.");
    group.rows.push({ ...row, master });
  }
  return groups;
}

function total(candidates: ShipmentCandidate[]) {
  return candidates.length ? candidates.reduce((sum, c) => sum + Math.round(c.weight * 100), 0) / 100 : null;
}

function initialPicks(groups: DispatchGroup[], date: string, previous: WeightItem[]) {
  const rows = groups.flatMap((g) => g.rows);
  const claims = new Map<string, number>();
  for (const row of rows) {
    for (const c of row.candidates ?? []) claims.set(c.id, (claims.get(c.id) ?? 0) + 1);
  }
  const picks = new Map<DispatchRow, Picked>();
  for (const row of rows) {
    const old = previous.find(
      (i) =>
        i.dispatchShipDate === date &&
        i.date === row.date &&
        i.masterId === row.masterId &&
        i.masterVersion === row.masterVersion &&
        i.ordered === row.ordered,
    );
    const candidates = row.candidates ?? [];
    const [only] = candidates;
    if (old?.actual != null && !old.dispatchTxIds) {
      picks.set(row, { ids: [], retained: old.actual });
    } else if (old?.dispatchTxIds) {
      const kept = candidates.filter((c) => !c.used && old.dispatchTxIds?.includes(c.id));
      if (kept.length === old.dispatchTxIds.length && total(kept) === old.actual)
        picks.set(row, { ids: old.dispatchTxIds });
    } else if (candidates.length === 1 && !only.used && !only.manualOnly && claims.get(only.id) === 1) {
      picks.set(row, { ids: [only.id], auto: true });
    }
  }
  return picks;
}

export function WeightDispatchDialog({
  request,
  onClose,
  onApply,
  previous,
}: {
  request: <T>(body: unknown) => Promise<T>;
  onClose: () => void;
  onApply: (shipDate: string, rows: ImportedRow[], masters: WeightMaster[]) => void;
  previous: WeightItem[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const requestId = useRef(0);
  const [shipDate, setShipDate] = useState(() => weightSeoulDate());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<(DispatchResult & { groups: DispatchGroup[] }) | null>(null);
  const [index, setIndex] = useState(0);
  const [checks, setChecks] = useState<Map<DispatchRow, boolean>>(new Map());
  const [picks, setPicks] = useState<Map<DispatchRow, Picked>>(new Map());
  const [expanded, setExpanded] = useState<DispatchRow | null>(null);
  const group = result?.groups[index];
  const selected = useMemo(() => group?.rows.filter((r) => checks.get(r) ?? !r.previous) ?? [], [group, checks]);
  const owners = new Map<string, DispatchRow>();
  for (const [row, pick] of picks) {
    if (checks.get(row) ?? !row.previous) for (const id of pick.ids) owners.set(id, row);
  }
  function setChecked(rows: DispatchRow[], checked: boolean, newOnly = false) {
    const updated = new Map(checks);
    const kept = new Map(picks);
    for (const row of rows) {
      const active = checked && !(newOnly && row.previous);
      updated.set(row, active);
      // A shipment freed by unchecking a row may subsequently go to a different store.
      if (!active && !kept.get(row)?.auto && kept.get(row)?.ids.length) kept.delete(row);
    }
    setChecks(updated);
    setPicks(kept);
  }
  function importRow(row: DispatchRow): ImportedRow {
    const pick = picks.get(row);
    const chosen = row.candidates?.filter((c) => pick?.ids.includes(c.id)) ?? [];
    return {
      ...row,
      actual: pick?.retained ?? total(chosen),
      ...(chosen.length ? { dispatchTxIds: chosen.map((c) => c.id) } : {}),
    };
  }
  function changeDate(value: string) {
    requestId.current++;
    setShipDate(value);
    setResult(null);
    setError("");
    setPending(false);
  }
  async function lookup(date: string) {
    changeDate(date);
    const id = requestId.current;
    setPending(true);
    try {
      const data = await request<DispatchResult>({ action: "dispatch", shipDate: date });
      if (id !== requestId.current) return;
      if (data.shipDate !== date) throw new Error("조회한 출고일이 다릅니다. 다시 조회해주세요.");
      const groups = groupRows(data);
      setPicks(initialPicks(groups, date, previous));
      setExpanded(null);
      setResult({ ...data, groups });
      setIndex(
        Math.max(
          0,
          groups.findIndex((g) => g.rows.some((r) => !r.previous)),
        ),
      );
      setChecks(new Map());
    } catch (e) {
      if (id === requestId.current) setError(e instanceof Error ? e.message : "출고요청서를 불러오지 못했습니다.");
    } finally {
      if (id === requestId.current) setPending(false);
    }
  }
  useEffect(() => {
    dialog.current?.showModal();
    void lookup(shipDate);
    return () => {
      requestId.current++;
    };
  }, []);

  return (
    <dialog ref={dialog} className="weight-history-dialog weight-dispatch" aria-labelledby={title} onClose={onClose}>
      <header className="weight-history-dialog-header">
        <div>
          <h4 id={title}>출고요청서 불러오기</h4>
          <p className="weight-muted">
            출고가 한 건으로 확인되면 실중량을 자동 입력합니다. 여러 건은 직접 선택해 합산할 수 있습니다.
          </p>
        </div>
        <button className="btn small" type="button" onClick={() => dialog.current?.close()}>
          닫기
        </button>
      </header>
      <div className="weight-history-dialog-content">
        <div className="button-row weight-dispatch-search">
          <label>
            출고일{" "}
            <input type="date" aria-label="출고일" value={shipDate} onChange={(e) => changeDate(e.target.value)} />
          </label>
          <button className="btn" type="button" onClick={() => void lookup(weightSeoulDate())}>
            오늘
          </button>
          <button className="btn" type="button" onClick={() => void lookup(defaultWeightArrivalDate())}>
            내일
          </button>
          <button
            className="btn primary"
            type="button"
            disabled={!shipDate || pending}
            onClick={() => void lookup(shipDate)}
          >
            조회
          </button>
          {pending && <span role="status">출고요청서를 조회하고 있습니다.</span>}
          {result && (
            <span className="weight-muted">
              출고요청 {result.lineCount}건 · 조정 대상 {result.rows.length}건 · 메일 {result.groups.length}그룹
              {result.checkedAt &&
                " · 최종 확인 " + new Date(result.checkedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}
            </span>
          )}
        </div>
        {result && !group && (
          <p className="empty-state">
            {result.lineCount
              ? "기준정보와 일치하는 조정 대상이 없습니다."
              : "선택한 출고일에 출고요청 내역이 없습니다."}
          </p>
        )}
        {result && group && (
          <>
            <div className="form-grid">
              <label>
                입고일 및 수신 그룹
                <select
                  aria-label="입고일 및 수신 그룹"
                  value={index}
                  onChange={(e) => {
                    setIndex(Number(e.target.value));
                    setError("");
                  }}
                >
                  {result.groups.map((g, n) => (
                    <option key={n} value={n}>
                      {n + 1}. {g.date} 입고 · {g.master.recipientName} &lt;{g.master.recipient}&gt; · {g.rows.length}건
                      · 참조 {weightCcSummary(g.master)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="weight-batch-pick-header">
              <span>참조(CC) · {weightCcSummary(group.master)}</span>
              <div className="button-row">
                {[true, false].map((all) => (
                  <button
                    className="btn small"
                    type="button"
                    key={String(all)}
                    onClick={() => setChecked(group.rows, all, true)}
                  >
                    {all ? "신규 전체 선택" : "전체 해제"}
                  </button>
                ))}
              </div>
            </div>
            {group.rows.some((r) => r.previous) && (
              <p className="weight-message">
                초안·발송완료 품목은 다시 요청할 때만 선택하세요. 발송 중이거나 결과 확인이 필요한 품목은 선택할 수
                없습니다.
              </p>
            )}
            <div className="table-wrap weight-dispatch-rows">
              <table>
                <thead>
                  <tr>
                    <th>선택</th>
                    <th>센터 / 사업장</th>
                    <th>품목명 / 코드</th>
                    <th className="num">발주량</th>
                    <th className="num">실중량 (KG)</th>
                    <th>상태</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((r) => {
                    const { actual } = importRow(r);
                    const pick = picks.get(r);
                    const candidates = r.candidates ?? [];
                    const available = candidates.filter(
                      (c) => !c.used && (!owners.has(c.id) || owners.get(c.id) === r),
                    );
                    return (
                      <Fragment key={r.masterId}>
                        <tr>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`조정 선택 ${r.master.siteName} ${r.master.itemName}`}
                              checked={selected.includes(r)}
                              disabled={r.previous === "sending" || r.previous === "unknown"}
                              onChange={(e) => setChecked([r], e.target.checked)}
                            />
                          </td>
                          <td>
                            <div className="product-cell">
                              {weightCenters[r.master.centerCode]} ({r.master.centerCode})
                              <small>
                                {r.master.siteName} · {r.master.siteCode}
                              </small>
                            </div>
                          </td>
                          <td>
                            <div className="product-cell">
                              <strong>{r.master.itemName}</strong>
                              <small>{r.master.itemCode}</small>
                            </div>
                          </td>
                          <td className="num">
                            <div className="product-cell">
                              <strong>{weightKg(r.ordered)} KG</strong>
                              <small>{r.source}</small>
                            </div>
                          </td>
                          <td className="num weight-shipment-cell">
                            {candidates.length ? (
                              <button
                                className="btn small"
                                type="button"
                                aria-label={`출고 선택 ${r.master.siteName}`}
                                aria-expanded={expanded === r}
                                disabled={!selected.includes(r)}
                                onClick={() => setExpanded(expanded === r ? null : r)}
                              >
                                {actual !== null ? (
                                  <>
                                    <strong>{weightKg(actual)} KG</strong>
                                    <small>
                                      {pick?.auto
                                        ? "자동"
                                        : pick?.retained != null
                                          ? "기존 입력"
                                          : pick?.ids.length === 1
                                            ? "선택"
                                            : `${pick?.ids.length}건 합산`}
                                    </small>
                                  </>
                                ) : available.length ? (
                                  `출고 선택 (${available.length}건)`
                                ) : (
                                  "이미 사용 중"
                                )}
                                {expanded === r ? " ▴" : " ▾"}
                              </button>
                            ) : (
                              <span className="weight-muted">
                                {actual !== null ? `${weightKg(actual)} KG · 기존 입력` : "일치 없음 · 직접 입력"}
                              </span>
                            )}
                          </td>
                          <td>
                            {r.previous === "draft"
                              ? "초안 있음"
                              : r.previous
                                ? weightStatusLabels[r.previous]
                                : "신규"}
                          </td>
                        </tr>
                        {expanded === r && selected.includes(r) && (
                          <tr className="weight-shipment-detail">
                            <td colSpan={6}>
                              <div className="weight-shipment-heading">
                                <strong>{r.master.siteName} · 출고내역 선택</strong>
                                <button
                                  className="btn small"
                                  type="button"
                                  onClick={() => setPicks(new Map(picks).set(r, { ids: [] }))}
                                >
                                  선택 해제 · 직접 입력
                                </button>
                              </div>
                              {candidates.map((c, n) => {
                                const taken = owners.has(c.id) && owners.get(c.id) !== r;
                                const disabled = taken || c.used;
                                return (
                                  <label key={c.id} className="weight-shipment-option" aria-disabled={disabled}>
                                    <input
                                      type="checkbox"
                                      disabled={disabled}
                                      checked={pick?.ids.includes(c.id) ?? false}
                                      aria-label={`출고 선택 ${r.master.siteName} ${c.weight.toFixed(2)}kg ${c.lot}`}
                                      onChange={(e) => {
                                        const ids = new Set(pick?.ids);
                                        if (e.target.checked) ids.add(c.id);
                                        else ids.delete(c.id);
                                        setPicks(new Map(picks).set(r, { ids: [...ids] }));
                                      }}
                                    />
                                    <strong>{weightKg(c.weight)} KG</strong>
                                    <span>
                                      {[
                                        c.product,
                                        c.origin,
                                        c.brand,
                                        c.lot ? "이력번호 " + c.lot : "이력번호 없음",
                                        c.boxes != null && c.boxes + "박스",
                                        c.note,
                                      ]
                                        .filter(Boolean)
                                        .join(" · ")}
                                    </span>
                                    <small>
                                      {c.used
                                        ? "초안·발송 내역에 사용"
                                        : taken
                                          ? "다른 품목에서 선택"
                                          : c.manualOnly
                                            ? "직접 확인 필요"
                                            : `출고 ${n + 1}`}
                                    </small>
                                  </label>
                                );
                              })}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        {!!result?.issues.length && (
          <details open={!group}>
            <summary>자동 입력 제외 {result.issues.length}건 · 사유 확인</summary>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>센터 / 사업장</th>
                    <th>품목명 / 코드</th>
                    <th>제외 사유</th>
                  </tr>
                </thead>
                <tbody>
                  {result.issues.map((r, n) => (
                    <tr key={n}>
                      <td>
                        {r.center} / {r.store}
                      </td>
                      <td>
                        {r.name} {r.itemCode}
                      </td>
                      <td>{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </div>
      <footer className="weight-dispatch-footer">
        <div>
          {error && (
            <p role="alert" className="alert error">
              {error}
            </p>
          )}
          {selected.length > 100 && <p role="alert">한 번에 최대 100개 품목까지 선택해주세요.</p>}
          <small>출고를 선택하지 않은 품목은 불러온 뒤 실중량을 직접 입력하세요. 자동 저장·발송되지 않습니다.</small>
        </div>
        <button
          className="btn primary"
          type="button"
          disabled={!result || !selected.length || selected.length > 100}
          onClick={() => {
            if (!result) return;
            try {
              onApply(result.shipDate, selected.map(importRow), result.masters);
            } catch (e) {
              setError(e instanceof Error ? e.message : "선택한 품목을 확인해주세요.");
            }
          }}
        >
          선택한 {selected.length}건 불러오기
        </button>
      </footer>
    </dialog>
  );
}
