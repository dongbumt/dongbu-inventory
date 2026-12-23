import { useId, useState } from "react";
import { weightCenters } from "../lib/weight-adjustment";
import { searchWeightMasters } from "../lib/weight-master-search";
import type { WeightMaster } from "../lib/weight-master";

function masterOption(master: WeightMaster) {
  return (
    <option key={master.id} value={master.id}>
      {master.centerCode} {weightCenters[master.centerCode]} · {master.siteCode} {master.siteName} · {master.itemCode}{" "}
      {master.itemName} · {master.recipientName} ({master.recipient})
    </option>
  );
}

export function WeightMasterPicker({
  masters,
  selectedMaster,
  onPick,
}: {
  masters: WeightMaster[];
  selectedMaster?: WeightMaster;
  onPick: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const countId = useId();
  const results = searchWeightMasters(masters, query);
  const current = selectedMaster?.active ? selectedMaster : undefined;
  const showCurrent = current && !results.some((result) => result.id === current.id);
  const hasQuery = !!query.trim();

  return (
    <div className="weight-wide weight-master-picker">
      {masters.length > 0 && (
        <>
          <div className="weight-master-picker-search">
            <label>
              기준정보 검색
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="사업장명, 품목명, 코드 또는 담당자"
                aria-describedby={countId}
              />
            </label>
            <button type="button" className="btn secondary" onClick={() => setQuery("")} disabled={!query}>
              검색 초기화
            </button>
          </div>
          <small id={countId} className="weight-muted" role="status">
            {hasQuery
              ? results.length
                ? `검색 결과 ${results.length}건 / 전체 ${masters.length}건`
                : "검색 결과가 없습니다. 다른 검색어를 입력하거나 검색을 초기화해 주세요."
              : `센터·사업장·품목·담당자로 검색할 수 있습니다. 전체 ${masters.length}건`}
          </small>
        </>
      )}
      <label>
        등록된 기준정보
        <select
          aria-label="발송 품목 기준정보"
          aria-describedby={masters.length > 0 ? countId : undefined}
          value={current?.id ?? ""}
          disabled={!current && !results.length}
          onChange={(e) => onPick(e.target.value)}
        >
          <option value="" disabled>
            {hasQuery
              ? results.length
                ? "검색 결과에서 선택"
                : "검색 결과 없음"
              : "센터 · 사업장 · 품목 · 담당자 선택"}
          </option>
          {showCurrent && <optgroup label="현재 선택">{masterOption(current)}</optgroup>}
          {results.map(masterOption)}
        </select>
      </label>
    </div>
  );
}
