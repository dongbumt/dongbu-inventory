import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { weightCcRecipients, weightCenters } from "../lib/weight-adjustment";
import type { WeightMasterGroup } from "../lib/weight-master-groups";
import { searchWeightMasterGroups } from "../lib/weight-master-search";
import { hasWeightMasterLocation, type WeightMaster } from "../lib/weight-master";

type Props = {
  groups: WeightMasterGroup[];
  canManage: boolean;
  canDelete: boolean;
  onToggle: (master: WeightMaster) => void;
  busy: boolean;
  addingGroupKey: string | null;
  addSitesForm: ReactNode;
  bulkEditingKey: string | null;
  bulkEditForm: ReactNode;
  bulkResult: { groupKey: string; message: string; error?: string } | null;
  onAddSites: (group: WeightMasterGroup) => void;
  onBulkEdit: (group: WeightMasterGroup) => void;
  onEdit: (master: WeightMaster) => void;
  onCopy: (master: WeightMaster) => void;
  onDelete: (master: WeightMaster) => void;
};

export function WeightMasterGroupList({
  groups,
  busy,
  canManage,
  canDelete,
  onToggle,
  addingGroupKey,
  addSitesForm,
  bulkEditingKey,
  bulkEditForm,
  bulkResult,
  onAddSites,
  onBulkEdit,
  onEdit,
  onCopy,
  onDelete,
}: Props) {
  const [query, setQuery] = useState("");
  const statusId = useId();
  const searching = !!query.trim();
  const results = searchWeightMasterGroups(groups, query);
  const matchingCount = results.reduce((sum, result) => sum + result.matchingSites.length, 0);
  const connected = groups.reduce((sum, group) => sum + group.masters.length, 0);
  const pendingCount = groups.reduce(
    (sum, group) => sum + group.masters.filter((master) => !hasWeightMasterLocation(master)).length,
    0,
  );
  const updatedDetails = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!bulkResult || !updatedDetails.current) return;
    updatedDetails.current.open = true;
    updatedDetails.current.scrollIntoView({ block: "nearest" });
  }, [bulkResult]);

  return (
    <section className="card">
      <div className="section-header">
        <div className="card-title">
          <span className="title-bar" />
          <div>
            <h3>
              등록된 기준정보{" "}
              <small>
                {groups.length}개 조합 · 연결 {connected}건{pendingCount > 0 && ` · 확인 대기 ${pendingCount}건`}
              </small>
            </h3>
            <p>
              품목·CRM·참조인이 같은 기준정보를 한 줄로 표시합니다. 펼쳐서 사업장을 관리하거나 CRM·참조인을 일괄
              수정하세요.
            </p>
          </div>
        </div>
      </div>
      {groups.length > 0 && (
        <div className="form-grid weight-form weight-master-list-search">
          <div className="weight-wide weight-master-picker-search">
            <label>
              품목·업체·담당자 검색
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="예: 돈목전지 부천, 담당자 이름"
                aria-describedby={statusId}
              />
            </label>
            <button type="button" className="btn secondary" disabled={!query} onClick={() => setQuery("")}>
              검색 초기화
            </button>
          </div>
          <small id={statusId} className="weight-wide weight-muted" role="status">
            {searching
              ? `검색 결과: ${results.length}개 묶음 · 일치 사업장 ${matchingCount}건`
              : "품목명·코드, 업체(사업장)명·코드, 담당자(CRM) 이름·이메일로 검색할 수 있습니다."}
          </small>
        </div>
      )}
      {results.length ? (
        <>
          <div className="weight-master-group-list">
            <div className="weight-master-group-columns" aria-hidden="true">
              <span />
              <span>품목코드 / 품목명</span>
              <span>담당 CRM / 이메일</span>
              <span>참조인 (CC) / 이메일</span>
              <span>연결 사업장</span>
            </div>
            {results.map(({ group, matchingSites }) => {
              const { key, representative, masters } = group;
              const matchedSiteIds =
                searching && matchingSites.length < masters.length
                  ? new Set(matchingSites.map((master) => master.id))
                  : null;
              const cc = weightCcRecipients(representative);
              const pending = masters.filter((master) => !hasWeightMasterLocation(master)).length;
              const adding = addingGroupKey === key;
              const bulkEditing = bulkEditingKey === key;
              const result = bulkResult?.groupKey === key ? bulkResult : null;
              return (
                <details key={key} className="weight-master-group" ref={result ? updatedDetails : undefined}>
                  <summary className="weight-master-group-summary">
                    <span className="weight-master-group-marker" aria-hidden="true" />
                    <span className="weight-master-group-pair">
                      <strong>{representative.itemCode}</strong>
                      <span>{representative.itemName}</span>
                    </span>
                    <span className="weight-master-group-pair">
                      <strong>{representative.recipientName}</strong>
                      <span>{representative.recipient}</span>
                    </span>
                    <span className="weight-master-group-pair weight-master-group-cc">
                      {cc.length ? (
                        cc.map((r, index) => (
                          <span key={index}>
                            <strong>{r.name}</strong> · {r.address}
                          </span>
                        ))
                      ) : (
                        <span>참조인 미지정</span>
                      )}
                    </span>
                    <span className="weight-master-group-count">
                      사업장 {masters.length}건{pending > 0 && <small>확인 대기 {pending}건</small>}
                      {matchedSiteIds && <small>검색 일치 {matchingSites.length}건</small>}
                    </span>
                  </summary>
                  <div className="weight-master-group-detail">
                    <div className="weight-master-group-toolbar">
                      <h4>연결된 센터·사업장</h4>
                      {canManage && (
                        <div className="weight-master-group-actions">
                          <button
                            type="button"
                            className="btn secondary small"
                            disabled={busy || bulkEditing}
                            onClick={() => onBulkEdit(group)}
                          >
                            일괄 수정
                          </button>
                          <button
                            type="button"
                            className="btn secondary small"
                            disabled={busy || adding}
                            onClick={() => onAddSites(group)}
                          >
                            사업장 추가
                          </button>
                        </div>
                      )}
                    </div>
                    {result && (
                      <div className="weight-master-group-result">
                        <div className="weight-message" role="status">
                          {result.message}
                        </div>
                        {result.error && (
                          <div className="alert error" role="alert">
                            <strong>확인 필요</strong>
                            <span>{result.error}</span>
                          </div>
                        )}
                      </div>
                    )}
                    {adding && addSitesForm}
                    {bulkEditing && bulkEditForm}
                    <div className="table-wrap weight-master-group-sites">
                      <table aria-label="연결된 센터·사업장">
                        <thead>
                          <tr>
                            <th scope="col">센터</th>
                            <th scope="col">사업장 코드 / 사업장명</th>
                            <th scope="col">상태</th>
                            {canManage && <th scope="col">관리</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {masters.map((master) => (
                            <tr key={master.id}>
                              <td>
                                {[master.centerCode, weightCenters[master.centerCode]].filter(Boolean).join(" · ") ||
                                  "—"}
                              </td>
                              <td>
                                <div className="product-cell">
                                  <strong>{master.siteCode || "—"}</strong>
                                  <span>{master.siteName}</span>
                                  {master.holidayCc && <small>주말·공휴일 추가 참조 · {master.holidayCc.name}</small>}
                                  {matchedSiteIds?.has(master.id) && <small>검색 일치</small>}
                                </div>
                              </td>
                              <td>
                                <span className="weight-status">
                                  {!hasWeightMasterLocation(master)
                                    ? "확인 대기"
                                    : master.active
                                      ? "사용 중"
                                      : "사용중지"}
                                </span>
                              </td>
                              {canManage && (
                                <td>
                                  <div className="row-actions">
                                    <button type="button" disabled={busy} onClick={() => onEdit(master)}>
                                      수정
                                    </button>
                                    <button type="button" disabled={busy} onClick={() => onCopy(master)}>
                                      복사
                                    </button>
                                    {hasWeightMasterLocation(master) && (
                                      <button type="button" disabled={busy} onClick={() => onToggle(master)}>
                                        {master.active ? "사용중지" : "사용재개"}
                                      </button>
                                    )}
                                    {canDelete && (
                                      <button
                                        type="button"
                                        className="danger"
                                        disabled={busy}
                                        onClick={() => onDelete(master)}
                                      >
                                        삭제
                                      </button>
                                    )}
                                  </div>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </details>
              );
            })}
          </div>
          <p className="weight-muted weight-master-group-notice">
            수정·삭제해도 기존 발송 메일과 전송이력은 유지됩니다. 삭제한 기준정보는 복구할 수 없습니다.
          </p>
        </>
      ) : groups.length ? (
        <div className="empty-state">
          <strong>검색 결과가 없습니다.</strong>
          <span>다른 품목, 업체, 담당자로 검색하거나 검색을 초기화해 주세요.</span>
        </div>
      ) : (
        <div className="empty-state">
          <strong>등록된 기준정보가 없습니다.</strong>
          <span>위에서 품목, 담당 CRM과 참조인, 연결할 사업장을 등록해주세요.</span>
        </div>
      )}
    </section>
  );
}
