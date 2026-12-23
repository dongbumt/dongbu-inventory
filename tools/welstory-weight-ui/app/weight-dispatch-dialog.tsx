import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  defaultWeightArrivalDate,
  weightCcSummary,
  weightCenters,
  weightKg,
  weightSeoulDate,
  weightStatusLabels,
} from "../lib/weight-adjustment";
import { sameWeightRecipients, type WeightMaster } from "../lib/weight-master";

export type DispatchRow = {
  masterId: string;
  masterVersion: number;
  date: string;
  ordered: number;
  source: string;
  previous: "draft" | "sent" | "sending" | "unknown" | null;
};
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
    const master = masters.get(row.masterId);
    if (!master || !master.active || master.version !== row.masterVersion)
      throw new Error("기준정보가 변경되었습니다. 출고요청서를 다시 조회해주세요.");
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

export function WeightDispatchDialog({
  request,
  onClose,
  onApply,
}: {
  request: <T>(body: unknown) => Promise<T>;
  onClose: () => void;
  onApply: (shipDate: string, rows: DispatchRow[], masters: WeightMaster[]) => void;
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
  const group = result?.groups[index];
  const selected = useMemo(() => group?.rows.filter((r) => checks.get(r) ?? !r.previous) ?? [], [group, checks]);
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
          <p className="weight-muted">입고일·CRM 담당자·참조인이 같은 품목을 한 메일로 작성합니다.</p>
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
                    onClick={() => {
                      const updated = new Map(checks);
                      for (const row of group.rows) updated.set(row, all && !row.previous);
                      setChecks(updated);
                    }}
                  >
                    {all ? "신규 전체 선택" : "전체 해제"}
                  </button>
                ))}
              </div>
            </div>
            {group.rows.some((r) => r.previous) && (
              <p className="weight-message">
                초안·발송완료 품목은 다시 요청할 때만 선택하세요. 발송 중이거나 결과 확인이 필요한 품목은 선택할 수 없습니다.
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
                    <th>상태</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map((r) => (
                    <tr key={r.masterId}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`조정 선택 ${r.master.siteName} ${r.master.itemName}`}
                          checked={selected.includes(r)}
                          disabled={r.previous === "sending" || r.previous === "unknown"}
                          onChange={(e) => setChecks(new Map(checks).set(r, e.target.checked))}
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
                      <td>
                        {r.previous === "draft" ? "초안 있음" : r.previous ? weightStatusLabels[r.previous] : "신규"}
                      </td>
                    </tr>
                  ))}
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
          <small>선택한 그룹으로 새 요청을 작성합니다. 기존 초안은 유지되며 자동 저장·발송되지 않습니다.</small>
        </div>
        <button
          className="btn primary"
          type="button"
          disabled={!result || !selected.length || selected.length > 100}
          onClick={() => {
            if (!result) return;
            try {
              onApply(result.shipDate, selected, result.masters);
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
