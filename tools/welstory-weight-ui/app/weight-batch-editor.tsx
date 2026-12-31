import { useEffect, useState } from "react";
import {
  weightAdjustmentLabel,
  weightCcSummary,
  weightCenters,
  weightKg,
  weightUnit,
  type WeightInput,
  type WeightItem,
} from "../lib/weight-adjustment";
import { appendWeightBatch, commonWeightDate, isEmptyWeightItem, weightMasterGroups } from "../lib/weight-batch";
import type { WeightMaster } from "../lib/weight-master";
import { WeightKgInput } from "./weight-kg-input";

export function WeightBatchEditor({
  input,
  masters,
  disabled,
  onChange,
  onInspect,
}: {
  input: WeightInput;
  masters: WeightMaster[];
  disabled: boolean;
  onChange: (items: WeightItem[]) => void;
  onInspect: (index: number) => void;
}) {
  const [groupId, setGroupId] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const date = commonWeightDate(input.items);
  const groups = weightMasterGroups(masters, date);
  const currentId = input.items.find((i) => i.masterId)?.masterId;
  const currentGroup = groups.find((g) => g.masters.some((m) => m.id === currentId));
  const group = groups.find((g) => g.id === groupId) ?? currentGroup;
  // The same CRM may cover different sets of sites on weekdays and holidays.
  useEffect(() => {
    setGroupId("");
    setSelectedIds([]);
    setError("");
  }, [date]);
  const imported = input.items.find((i) => i.dispatchShipDate);
  const included = new Set(input.items.map((i) => i.masterId));
  const available = group?.masters.filter((m) => !included.has(m.id)) ?? [];
  const capacity = 100 - input.items.filter((i) => !isEmptyWeightItem(i)).length;
  const incompatible = !!(currentGroup && group && currentGroup !== group);
  const changeItem = (index: number, patch: Partial<WeightItem>) =>
    onChange(input.items.map((i, n) => (n === index ? { ...i, ...patch } : i)));
  function add() {
    try {
      const items = appendWeightBatch(input.items, selectedIds, masters, date);
      onChange(items);
      setSelectedIds([]);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "품목을 담지 못했습니다.");
    }
  }
  return (
    <div className={imported ? "weight-batch-editor weight-imported" : "weight-batch-editor"}>
      {!imported && <>
      <div className="weight-batch-controls">
        <label>
          공통 입고일 (모든 품목에 적용)
          <input
            type="date"
            aria-label="공통 입고일"
            value={date}
            disabled={disabled}
            onChange={(e) => {
              onChange(input.items.map((i) => ({ ...i, date: e.target.value })));
              setError("");
            }}
          />
        </label>
        <label>
          CRM / 수신·참조인 그룹
          <select
            aria-label="CRM 품목 그룹"
            value={group?.id || ""}
            disabled={disabled}
            onChange={(e) => {
              setGroupId(e.target.value);
              setSelectedIds([]);
              setError("");
            }}
          >
            <option value="">CRM 담당자를 선택해주세요</option>
            {groups.map((g) => (
              <option value={g.id} key={g.id}>
                {g.master.recipientName} &lt;{g.master.recipient}&gt; · {g.masters.length}품목 · 참조:{" "}
                {weightCcSummary(g.master)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="weight-muted">
        같은 입고일·같은 CRM·같은 참조인의 품목을 선택해 한 번에 담으세요. 아래 표의 중량을 입력하면 메일 1통의 본문에
        함께 표시됩니다.
      </p>
      {!date && (
        <p className="weight-message" role="alert">
          입고일이 비어 있거나 서로 다릅니다. 공통 입고일을 선택해 일괄 적용해주세요.
        </p>
      )}
      {incompatible && (
        <p className="weight-message" role="alert">
          현재 작성 중인 품목과 수신·참조인이 다릅니다. 다른 CRM에게 보낼 때는 ‘새 요청’을 눌러주세요.
        </p>
      )}
      {group && (
        <>
          <div className="weight-batch-pick-header">
            <span>참조: {weightCcSummary(group.master)}</span>
            <button
              type="button"
              className="btn secondary small"
              disabled={disabled || incompatible || !available.length || capacity <= 0}
              onClick={() => setSelectedIds(available.slice(0, capacity).map((m) => m.id))}
            >
              추가 가능한 품목 전체 선택
            </button>
          </div>
          <div className="weight-batch-choices">
            {group.masters.map((m) => (
              <label key={m.id}>
                <input
                  type="checkbox"
                  aria-label={`품목 선택 ${m.siteName} ${m.itemCode}`}
                  checked={included.has(m.id) || selectedIds.includes(m.id)}
                  disabled={
                    disabled ||
                    incompatible ||
                    included.has(m.id) ||
                    (!selectedIds.includes(m.id) && selectedIds.length >= capacity)
                  }
                  onChange={(e) =>
                    setSelectedIds((prev) => (e.target.checked ? [...prev, m.id] : prev.filter((id) => id !== m.id)))
                  }
                />
                <span>
                  <strong>
                    {m.itemName} {included.has(m.id) ? "(이미 담음)" : ""}
                  </strong>
                  <small>
                    {m.centerCode} {weightCenters[m.centerCode]} · {m.siteName} · {m.itemCode}
                  </small>
                </span>
              </label>
            ))}
          </div>
          <div className="button-row">
            <button
              type="button"
              className="btn secondary"
              disabled={disabled || incompatible || !date || !selectedIds.length}
              onClick={add}
            >
              선택한 {selectedIds.length}개 품목을 한 메일에 담기
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="weight-message" role="alert">
          {error}
        </p>
      )}
      </>}
      <div className="weight-batch-summary">
        {imported ? <>
          <strong>출고일 {imported.dispatchShipDate} · 입고일 {date}</strong>
          <span>실중량 입력 {input.items.filter((i) => i.actual !== null).length} / {input.items.length}건 · Enter로 다음 품목 이동</span>
          {input.items.some((i) => i.dispatchTxIds) && <small>실중량을 직접 수정하면 해당 품목의 출고 연결이 해제됩니다.</small>}
        </> : <>
          <strong>한 메일에 담긴 품목 · {input.items.filter((i) => i.masterId).length}건</strong>
          <span>품목별 중량을 입력한 뒤 아래 메일 미리보기를 확인하세요.</span>
        </>}
      </div>
      <div className="table-wrap weight-batch-table">
        <table>
          <thead>
            <tr>
              <th>번호 / 입고일</th>
              <th>센터 / 사업장</th>
              <th>품목코드 / 품목명</th>
              <th>발주량</th>
              <th>실중량</th>
              <th>단위</th>
              <th>증감</th>
              <th>관리</th>
            </tr>
          </thead>
          <tbody>
            {input.items.map((i, n) => (
              <tr key={i.key}>
                <td>
                  <div className="product-cell">
                    <strong>{n + 1}</strong>
                    <small>{i.date || "입고일 필요"}</small>
                  </div>
                </td>
                <td>
                  <div className="product-cell">
                    <span>
                      {i.centerCode} {weightCenters[i.centerCode]}
                    </span>
                    <small>{i.siteName || "기준정보 선택 필요"}</small>
                  </div>
                </td>
                <td>
                  <div className="product-cell">
                    <strong>{i.itemName || "새 품목"}</strong>
                    <small>{i.itemCode || "상세 입력에서 품목을 선택하세요"}</small>
                  </div>
                </td>
                <td>
                  {imported ? <strong>{weightKg(i.ordered)}</strong> : <WeightKgInput
                    label={`${n + 1}번 품목 발주량`}
                    value={i.ordered}
                    onChange={(ordered) => changeItem(n, { ordered })}
                  />}
                </td>
                <td onKeyDown={(e) => {
                  if (imported && e.key === "Enter") {
                    e.preventDefault();
                    const next = e.currentTarget.closest("tr")?.nextElementSibling;
                    next?.querySelector<HTMLInputElement>("input[type=number]")?.focus();
                  }
                }}>
                  <WeightKgInput
                    label={`${n + 1}번 품목 실중량`}
                    value={i.actual}
                    onChange={(actual) => changeItem(n, { actual, dispatchTxIds: undefined })}
                  />
                  {i.dispatchTxIds && <small className="weight-muted">출고 {i.dispatchTxIds.length}건 연결</small>}
                </td>
                <td>
                  {imported ? weightUnit(i) : <input
                    aria-label={`${n + 1}번 품목 단위`}
                    maxLength={12}
                    value={weightUnit(i)}
                    onChange={(e) => changeItem(n, { unit: e.target.value.toUpperCase() })}
                  />}
                </td>
                <td>{weightAdjustmentLabel(i)}</td>
                <td>
                  <div className="row-actions">
                    {!imported && <button type="button" disabled={disabled} onClick={() => onInspect(n)}>
                      상세 입력
                    </button>}
                    <button
                      type="button"
                      aria-label={`${n + 1}번 품목 빼기`}
                      disabled={disabled || input.items.length === 1}
                      onClick={() => onChange(input.items.filter((_, index) => index !== n))}
                    >
                      빼기
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
