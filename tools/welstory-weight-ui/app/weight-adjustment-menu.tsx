import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  defaultWeightArrivalDate,
  normalizeWeightInput,
  suggestedWeightSubject,
  weightAdjustmentLabel,
  weightCcRecipients,
  weightCcSummary,
  weightCenters,
  weightMailHtml,
  weightStatusLabels,
  weightUnit,
  type WeightAttempt,
  type WeightDocument,
  type WeightInput,
  type WeightItem,
} from "../lib/weight-adjustment";
import { applyWeightMasters, sameWeightRecipients, weightMasterForDate, type WeightMaster } from "../lib/weight-master";
import { weightOpenLabel } from "../lib/weight-open-tracking";
import { weightMailCenter } from "../lib/weight-mail-center";
import { WeightMasterSettings } from "./weight-master-settings";
import { WeightBatchEditor } from "./weight-batch-editor";
import { WeightDispatchDialog, type ImportedRow } from "./weight-dispatch-dialog";
import { WeightKgInput } from "./weight-kg-input";
import { WeightMasterPicker } from "./weight-master-picker";
import { commonWeightDate } from "../lib/weight-batch";

function newItem(base?: WeightItem): WeightItem {
  return {
    key: crypto.randomUUID(),
    centerCode: "E100",
    date: base?.date ?? defaultWeightArrivalDate(),
    siteCode: "",
    siteName: "",
    itemCode: "",
    itemName: "",
    ordered: null,
    actual: null,
    unit: base?.unit || "KG",
    request: "실중량조정",
  };
}
function newInput(): WeightInput {
  const item = newItem();
  return {
    recipientName: "",
    recipient: "",
    ccName: "",
    cc: "",
    subject: suggestedWeightSubject([item]),
    items: [item],
  };
}
function time(value: string) {
  return new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z").toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
type MailState = { introduction?: string; configured: boolean; sender?: string; error?: string };
const emptyHistoryFilter = { from: "", to: "", company: "", item: "" };
const historyFields = [
  { name: "from", label: "입고일 시작", type: "date" },
  { name: "to", label: "입고일 종료", type: "date" },
  { name: "company", label: "업체", type: "search", placeholder: "업체명 또는 사업장 코드" },
  { name: "item", label: "품목", type: "search", placeholder: "품목명 또는 품목코드" },
] as const;
type State = {
  drafts: WeightDocument[];
  history: WeightAttempt[];
  hasMore: boolean;
  mail: MailState;
  masters: WeightMaster[];
  openError?: string;
};

export type WeightOptions = {
  request: <T>(body: unknown) => Promise<T>;
  canEdit: boolean;
  canImport?: boolean;
  canSend: boolean;
  canManage: boolean;
  canDelete: boolean;
};

export function WeightAdjustmentMenu({ request: post, canEdit, canImport, canSend, canManage, canDelete }: WeightOptions) {
  const start = useRef<HTMLDivElement>(null);
  const [importing, setImporting] = useState(false);
  const [managing, setManaging] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [draftInput, setInput] = useState<WeightInput | null>(null);
  const [document, setDocument] = useState<WeightDocument | null>(null);
  const [selected, setSelected] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [view, setView] = useState<"compose" | "settings" | "history">("compose");
  const [masters, setMasters] = useState<WeightMaster[]>([]);
  // Resolve dated contacts for editable drafts and history copies, keeping sent mail untouched.
  const imported = !!draftInput?.items.some((row) => !!row.dispatchShipDate);
  const importReadOnly = imported && !canImport;
  const locked = importReadOnly || !!(document && ["sent", "sending", "unknown"].includes(document.status));
  const targets = canEdit && !locked && draftInput ? draftInput.items.flatMap((item) => {
    const source = masters.find((m) => m.active && m.id === item.masterId);
    return source ? [weightMasterForDate(source, item.date)] : [];
  }) : [];
  const first = targets[0];
  const mixedRecipients = targets.some((target) => !sameWeightRecipients(first, target));
  const hasHolidayCc = targets.some((m) =>
    m.holidayCc && weightCcRecipients(m).some((r) => r.address === m.holidayCc?.address.toLowerCase()));
  const input = draftInput && first ? {
    ...draftInput,
    recipientName: first.recipientName,
    recipient: first.recipient,
    ccName: first.ccName || "",
    cc: first.cc || "",
    ccRecipients: first.ccRecipients,
  } : draftInput;
  const [dirty, setDirty] = useState(false);
  const [drafts, setDrafts] = useState<WeightDocument[]>([]);
  const [history, setHistory] = useState<WeightAttempt[]>([]);
  const [historyFilter, setHistoryFilter] = useState(emptyHistoryFilter);
  const [filterDraft, setFilterDraft] = useState(emptyHistoryFilter);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [mail, setMail] = useState<MailState>({ configured: false });
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error || message) feedback.current?.scrollIntoView({ block: "nearest" });
  }, [error, message]);
  const [inspected, setInspected] = useState<WeightAttempt | null>(null);
  const [openError, setOpenError] = useState("");
  const loadList = useCallback(
    async (targetPage = 0, filter = emptyHistoryFilter) => {
      const data = await post<State>({
        action: "list",
        page: targetPage,
        ...(Object.values(filter).some(Boolean) ? { historyFilter: filter } : {}),
      });
      setLoaded(true);
      setDrafts(data.drafts);
      setHistory(data.history);
      setHistoryFilter(filter);
      setHasMore(data.hasMore);
      setMail(data.mail);
      setPage(targetPage);
      setMasters(data.masters);
      setOpenError(data.openError || "");
      setInspected((prev) => (prev ? data.history.find((a) => a.id === prev.id) || prev : null));
    },
    [post],
  );
  useEffect(() => {
    setInput(newInput());
    void loadList()
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [loadList]);
  // Refresh and pagination use the last successful query, not unsubmitted edits.
  function load(targetPage = 0) {
    return loadList(targetPage, historyFilter);
  }
  function searchHistory(filter: typeof emptyHistoryFilter) {
    void perform("조회", async () => {
      const { from, to, company, item } = filter;
      if (from && to && from > to) throw new Error("시작일은 종료일보다 늦을 수 없습니다.");
      const next = { from, to, company: company.trim(), item: item.trim() };
      await loadList(0, next);
      setFilterDraft(next);
    });
  }
  async function perform(label: string, fn: () => Promise<void>) {
    if (busy || managing || loading) return;
    setBusy(label);
    setMessage("");
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "요청을 처리하지 못했습니다.");
    } finally {
      setBusy("");
    }
  }
  async function reloadAfterWrite(summary: string) {
    try {
      await load();
      setMessage(summary);
    } catch {
      setError(summary + " 목록은 새로고침 후 확인해주세요.");
    }
  }
  function updateItems(items: WeightItem[]) {
    if (!input) return;
    setInput({ items, subject: suggestedWeightSubject(items), recipientName: "", recipient: "" });
    setDirty(true);
    setSelected((prev) => Math.min(prev, items.length - 1));
  }
  function editItem(patch: Partial<WeightItem>) {
    if (input)
      updateItems(
        input.items.map((item, n) =>
          patch.date !== undefined ? { ...item, date: patch.date } : n === selected ? { ...item, ...patch } : item,
        ),
      );
  }
  function openDraft(draft: WeightDocument) {
    const subject = suggestedWeightSubject(draft.items);
    setDocument(draft);
    setInput({
      recipientName: draft.recipientName,
      recipient: draft.recipient,
      ccName: draft.ccName || "",
      cc: draft.cc || "",
      ccRecipients: draft.ccRecipients,
      subject,
      items: draft.items,
    });
    setSelected(0);
    setDirty(subject !== draft.subject);
    setError("");
    setMessage("");
  }
  function reset() {
    setDocument(null);
    setInput(newInput());
    setSelected(0);
    setDetailsOpen(true);
    setDirty(false);
    setError("");
    setMessage("");
  }
  async function save() {
    if (!input || !canEdit) throw new Error("초안 작성 권한을 확인해주세요.");
    const result = await post<{ document: WeightDocument }>({
      action: "save",
      id: document?.id,
      version: document?.version,
      input,
    });
    setDocument(result.document);
    setInput(result.document);
    setDirty(false);
    return result.document;
  }
  function copyAttempt(attempt: WeightAttempt) {
    if (!canEdit || !canReplace()) return;
    setInspected(null);
    setView("compose");
    setDocument(null);
    setInput({
      recipientName: attempt.recipientName,
      recipient: attempt.recipient,
      ccName: attempt.ccName || "",
      cc: attempt.cc || "",
      ccRecipients: attempt.ccRecipients?.map((r) => ({ ...r })),
      subject: suggestedWeightSubject(attempt.items),
      items: attempt.items.map(({ dispatchShipDate, dispatchTxIds, ...i }) => ({ ...i, key: crypto.randomUUID() })),
    });
    setSelected(0);
    setDirty(true);
    setMessage("발송 당시 내용을 복사했습니다. 등록된 기준정보를 확인·선택한 뒤 저장·발송해주세요.");
    setError("");
    start.current?.scrollIntoView({ block: "start" });
  }
  function pickMaster(id: string) {
    if (!input) return;
    const source = masters.find((m) => m.id === id && m.active);
    if (!source) return;
    const old = input.items[selected];
    const master = weightMasterForDate(source, old.date);
    const other = input.items.find((row, n) => n !== selected && row.masterId);
    const otherMaster = masters.find((m) => m.id === other?.masterId);
    if (other && otherMaster && !sameWeightRecipients(weightMasterForDate(otherMaster, other.date), master)) {
      setError(
        "수신인과 참조인의 이름·이메일이 같은 품목만 함께 작성할 수 있습니다. 다른 수신·참조 정보는 새 요청으로 작성해주세요.",
      );
      return;
    }
    editItem({
      masterId: master.id,
      masterVersion: master.version,
      centerCode: master.centerCode,
      siteCode: master.siteCode,
      siteName: master.siteName,
      itemCode: master.itemCode,
      itemName: master.itemName,
      ...(old.masterId !== master.id ? { ordered: null, actual: null } : {}),
    });
    setError("");
  }
  function canReplace() {
    return !dirty || window.confirm("저장하지 않은 작성 내용을 버리시겠습니까?");
  }
  function applyDispatch(shipDate: string, rows: ImportedRow[], currentMasters: WeightMaster[]) {
    if (!canImport || !canEdit || !input) return;
    const previous = dirty ? input.items : [];
    const retained = new Set<WeightItem>();
    const items = rows.map(({ masterId, masterVersion, date, ordered, actual, dispatchTxIds }) => {
      const old = previous.find((i) => i.dispatchShipDate === shipDate && i.date === date &&
        i.masterId === masterId && i.masterVersion === masterVersion && i.ordered === ordered);
      if (old) retained.add(old);
      return { ...newItem(), masterId, masterVersion, date, ordered, dispatchShipDate: shipDate, actual, dispatchTxIds };
    });
    const next = applyWeightMasters({ ...newInput(), items }, currentMasters);
    if (previous.some((i) => !retained.has(i)) && !canReplace()) return;
    setDocument(null);
    setInput(next);
    setSelected(0);
    setMasters(currentMasters);
    setDirty(true);
    setMessage("");
    setError("");
    setImporting(false);
    requestAnimationFrame(() => {
      const fields = start.current?.querySelectorAll<HTMLInputElement>(".weight-batch-table input[type=number]");
      if (fields?.length) (Array.from(fields).find((field) => !field.value) ?? fields[0]).focus();
    });
  }
  if (!input || loading) return <section className="card">실중량 조정 메뉴를 불러오는 중입니다.</section>;
  if (!loaded)
    return (
      <section className="card">
        <p role="alert">{error || "실중량조정 정보를 불러오지 못했습니다."}</p>
        <button
          type="button"
          className="btn secondary"
          disabled={!!busy}
          onClick={() => void perform("조회", () => load())}
        >
          다시 조회
        </button>
      </section>
    );
  const item = input.items[selected];
  const receiving = input.recipientName
    ? `${input.recipientName} <${input.recipient || "이메일 미입력"}>`
    : input.recipient || "담당자 이메일 미입력";
  const activeMasters = masters.filter((m) => m.active);
  const selectedMaster = masters.find((m) => m.id === item.masterId);
  const stale = !!item.masterId && (!selectedMaster?.active || selectedMaster.version !== item.masterVersion);
  return (
    <div className="weight-menu" ref={start}>
      <nav className="weight-view-tabs" aria-label="실중량조정">
        <h2>실중량조정</h2>
        <button aria-pressed={view === "compose"} disabled={!!busy || managing} onClick={() => setView("compose")}>
          메일 작성
        </button>
        <button
          aria-pressed={view === "history"}
          disabled={!!busy || managing}
          onClick={() => {
            setView("history");
            void perform("조회", () => load(page));
          }}
        >
          전송이력
        </button>
        <button aria-pressed={view === "settings"} disabled={!!busy || managing} onClick={() => setView("settings")}>
          기준정보 설정
        </button>
      </nav>
      {error && (
        <div ref={feedback} className="alert error" role="alert">
          <strong>확인 필요</strong>
          <span>{error}</span>
        </div>
      )}
      {!error && message && (
        <div ref={feedback} className="weight-message" role="status">
          {message}
        </div>
      )}
      {view === "compose" && (
        <>
          {!canEdit && <p className="weight-message">조회 전용입니다. 저장된 초안과 전송이력을 확인할 수 있습니다.</p>}
          <div className="weight-toolbar">
            <label>
              저장된 초안
              <select
                aria-label="저장된 실중량 조정 초안"
                disabled={!!busy}
                value={document?.id || ""}
                onChange={(e) => {
                  const d = drafts.find((d) => d.id === e.target.value);
                  if (d && canReplace()) openDraft(d);
                }}
              >
                <option value="">초안 선택 ({drafts.length}건)</option>
                {drafts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {time(d.updated_at)} · {suggestedWeightSubject(d.items)}
                  </option>
                ))}
              </select>
            </label>
            <span>
              {importReadOnly
                ? "조회 전용 · 출고요청서 조회 권한 필요"
                : locked
                ? weightStatusLabels[document!.status]
                : dirty
                  ? "미저장 변경 있음"
                  : document
                    ? "초안 저장됨"
                    : "새 요청"}
            </span>
            {canEdit && canImport && (
              <button type="button" className="btn primary" disabled={!!busy} onClick={() => setImporting(true)}>
                출고요청서 불러오기
              </button>
            )}
            <button
              className="btn secondary"
              disabled={!!busy}
              onClick={() => {
                if (canReplace()) reset();
              }}
            >
              새 요청
            </button>
          </div>
          {importing && canEdit && canImport && (
            <WeightDispatchDialog request={post} previous={dirty ? input.items : []}
              onClose={() => setImporting(false)} onApply={applyDispatch} />
          )}
          <fieldset disabled={!!busy || locked || !canEdit} className="weight-fieldset">
            <section className="card">
              <div className="section-header">
                <div className="card-title">
                  <span className="title-bar" />
                  <div>
                    <h3>01 · 메일 수신 정보</h3>
                    <p>고정중량 발주 상품의 실제 출고중량 조정 요청</p>
                  </div>
                </div>
                <span className="weight-muted">발신: {mail.sender || "동부엠티 다음 메일"}</span>
              </div>
              <div className="form-grid weight-form">
                <label>
                  담당자명
                  <input readOnly value={input.recipientName} placeholder="기준정보 선택 시 자동 표시" />
                </label>
                <label className="weight-span3">
                  받는 사람
                  <input readOnly value={input.recipient} placeholder="등록된 담당자 이메일 자동 표시" />
                </label>
                <label>
                  참조인명
                  <input
                    readOnly
                    value={weightCcRecipients(input)
                      .map((r) => r.name)
                      .join(", ")}
                    placeholder="미지정"
                  />
                </label>
                <label className="weight-span3">
                  참조 (CC)
                  <input
                    readOnly
                    value={weightCcRecipients(input)
                      .map((r) => r.address)
                      .join("; ")}
                    placeholder="기준정보에 등록한 참조 이메일 자동 표시"
                  />
                </label>
                <label className="weight-wide">
                  메일 제목
                  <input readOnly value={input.subject} />
                </label>
              </div>
            </section>
            <section className="card">
              <div className="section-header">
                <div className="card-title">
                  <span className="title-bar" />
                  <div>
                    <h3>
                      02 · 조정 품목 <small>{input.items.length}건</small>
                    </h3>
                    <p>{imported
                      ? "출고요청서에서 불러온 발주량입니다. 실중량만 입력하세요. 직접 작성하려면 ‘새 요청’을 누르세요."
                      : "같은 입고일·같은 CRM의 여러 품목을 선택해 메일 1통으로 보냅니다. 품목별 중량은 소수 둘째 자리까지 표시됩니다."}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn secondary"
                  hidden={imported}
                  disabled={input.items.length >= 100 || !!busy || locked}
                  onClick={() => {
                    updateItems([...input.items, newItem(item)]);
                    setSelected(input.items.length);
                    setDetailsOpen(true);
                  }}
                >
                  ＋ 품목 개별 추가
                </button>
              </div>
              <WeightBatchEditor
                key={input.items[0].key}
                input={input}
                masters={masters}
                disabled={!!busy || locked}
                onChange={(items) => {
                  updateItems(items);
                  if (items.length > input.items.length) setDetailsOpen(false);
                }}
                onInspect={(index) => {
                  setSelected(index);
                  setDetailsOpen(true);
                }}
              />
              {!imported && <details
                className="weight-item-detail"
                open={detailsOpen}
                onToggle={(e) => setDetailsOpen(e.currentTarget.open)}
              >
                <summary>선택 품목 상세 입력</summary>
                <div className="weight-item-choices">
                  {input.items.map((row, n) => (
                    <button key={row.key} type="button" aria-pressed={selected === n} onClick={() => setSelected(n)}>
                      {n + 1} · {row.itemName || row.siteName || "새 품목"}
                    </button>
                  ))}
                </div>
                <div className="form-grid weight-form">
                  <WeightMasterPicker
                    key={item.key}
                    masters={activeMasters}
                    selectedMaster={selectedMaster}
                    onPick={pickMaster}
                  />
                  {!activeMasters.length && (
                    <div className="weight-wide weight-message">
                      등록된 기준정보가 없습니다.{" "}
                      <button type="button" className="btn secondary small" onClick={() => setView("settings")}>
                        기준정보 등록하기
                      </button>
                    </div>
                  )}
                  {stale && (
                    <div className="weight-wide weight-message" role="alert">
                      기준정보가 변경·삭제되었거나 사용중지되었습니다. 등록된 항목을 다시 선택해주세요.{" "}
                      {selectedMaster?.active ? (
                        <button
                          type="button"
                          className="btn secondary small"
                          onClick={() => pickMaster(selectedMaster.id)}
                        >
                          최신 기준정보 적용
                        </button>
                      ) : null}
                    </div>
                  )}
                  <label>
                    센터
                    <input
                      readOnly
                      value={item.masterId ? `${item.centerCode} · ${weightCenters[item.centerCode]}` : ""}
                    />
                  </label>
                  <label>
                    입고일 (모든 품목에 적용)
                    <input type="date" value={item.date} onChange={(e) => editItem({ date: e.target.value })} />
                  </label>
                  <label>
                    사업장 코드
                    <input readOnly value={item.siteCode} />
                  </label>
                  <label>
                    사업장명
                    <input readOnly value={item.siteName} />
                  </label>
                  <label>
                    품목코드
                    <input readOnly value={item.itemCode} />
                  </label>
                  <label className="weight-span3">
                    품목명
                    <input readOnly value={item.itemName} />
                  </label>
                  <label>
                    발주량
                    <WeightKgInput
                      key={`order-${item.key}`}
                      value={item.ordered}
                      onChange={(ordered) => editItem({ ordered })}
                    />
                  </label>
                  <label>
                    실중량
                    <WeightKgInput
                      key={`actual-${item.key}`}
                      value={item.actual}
                      onChange={(actual) => editItem({ actual })}
                    />
                  </label>
                  <label>
                    단위
                    <input
                      value={weightUnit(item)}
                      maxLength={12}
                      list="weight-unit-list"
                      onChange={(e) => editItem({ unit: e.target.value.toUpperCase() })}
                    />
                    <datalist id="weight-unit-list">
                      <option value="KG" />
                      <option value="PAC" />
                      <option value="EA" />
                      <option value="BOX" />
                    </datalist>
                  </label>
                  <div className="weight-output">
                    <span>증감 (자동 계산)</span>
                    <output aria-live="polite">
                      {weightAdjustmentLabel(item)}
                      {(item.ordered === null || item.actual === null) && <small>중량 입력</small>}
                    </output>
                  </div>
                  <label>
                    요청사항
                    <input readOnly value="실중량조정" />
                  </label>
                </div>
                <div className="button-row">
                  <button
                    className="btn secondary small"
                    disabled={input.items.length === 1 || !!busy || locked}
                    onClick={() => {
                      updateItems(input.items.filter((_, n) => n !== selected));
                      setSelected(Math.max(0, selected - 1));
                    }}
                  >
                    선택 품목 삭제
                  </button>
                </div>
              </details>}
            </section>
          </fieldset>
          <section className="card weight-preview">
            <div className="card-title">
              <span className="title-bar" />
              <div>
                <h3>03 · 메일 미리보기</h3>
                {mixedRecipients ? (
                  <p className="weight-message" role="alert">
                    선택한 입고일에는 품목별 수신·참조인이 다릅니다. 연락처가 다른 품목은 빼고 새 요청으로 작성해 주세요.
                  </p>
                ) : (
                  <p>{input.items.length}개 품목이 아래 표에 함께 담겨 메일 1통으로 발송됩니다.</p>
                )}
              </div>
            </div>
            <dl className="weight-envelope">
              <dt>받는 사람</dt>
              <dd>{receiving}</dd>
              <dt>참조 (CC)</dt>
              <dd>
                {mixedRecipients ? "품목별 참조인 확인 필요" : weightCcSummary(input)}
                {!mixedRecipients && hasHolidayCc &&
                  <small> · 주말·공휴일 배송분 추가 참조 적용</small>}
              </dd>
              <dt>제목</dt>
              <dd>{input.subject || "제목 미입력"}</dd>
            </dl>
            <div
              className="weight-mail-body"
              dangerouslySetInnerHTML={{ __html: weightMailHtml(input, mail.introduction) }}
            />
            <div className="weight-send-footer">
              <div>
                <span>{mail.configured ? "다음 메일 발송 연결됨" : mail.error || "메일 연결 확인 필요"}</span>
                <small>발송완료는 메일 서버 접수 결과입니다. 열람 감지는 전송이력에서 별도로 확인합니다.</small>
              </div>
              <div className="button-row">
                <button
                  className="btn secondary"
                  disabled={!canSend || !!busy}
                  onClick={() =>
                    void perform("연결 확인", async () => {
                      await post({ action: "verify" });
                      setMail((prev) => ({ ...prev, configured: true }));
                      setMessage("다음 메일 서버 연결과 계정 인증을 확인했습니다.");
                    })
                  }
                >
                  {busy === "연결 확인" ? "확인 중…" : "발송 연결 확인"}
                </button>
                <button
                  className="btn secondary"
                  disabled={!canEdit || !!busy || locked || mixedRecipients}
                  onClick={() =>
                    void perform("저장", async () => {
                      await save();
                      await reloadAfterWrite("초안을 저장했습니다.");
                    })
                  }
                >
                  {busy === "저장" ? "저장 중…" : "초안 저장"}
                </button>
                <button
                  className="btn primary"
                  disabled={!canEdit || !canSend || !!busy || locked || !mail.configured || mixedRecipients}
                  onClick={() =>
                    void perform("발송", async () => {
                      applyWeightMasters(normalizeWeightInput(input, true), masters);
                      if (!commonWeightDate(input.items))
                        throw new Error("공통 입고일을 선택해 모든 품목의 입고일을 맞춰주세요.");
                      if (
                        !window.confirm(
                          `${commonWeightDate(input.items)} 입고 · ${input.items.length}개 품목을 메일 1통으로 발송하시겠습니까?\n\n받는 사람: ${receiving}\n참조: ${weightCcSummary(input)}`,
                        )
                      )
                        return;
                      const saved = await save();
                      // Saving may resolve a legacy draft to more recent master data.
                      // If the saved email differs from the preview, require a fresh confirmation.
                      if (
                        !sameWeightRecipients(saved, input) ||
                        saved.subject !== input.subject ||
                        weightMailHtml(saved) !== weightMailHtml(input)
                      ) {
                        throw new Error(
                          "저장된 초안이 미리보기와 달라 발송을 중단했습니다. 변경된 내용을 확인해주세요.",
                        );
                      }
                      let result: { attempt: WeightAttempt; document: WeightDocument };
                      try {
                        result = await post({ action: "send", id: saved.id, version: saved.version });
                      } catch (error) {
                        setDocument({ ...saved, status: "unknown" });
                        await load().catch(() => {});
                        throw new Error(
                          (error instanceof Error ? error.message : "발송 결과를 확인하지 못했습니다.") +
                            " 전송이력을 확인한 후 진행해주세요.",
                        );
                      }
                      setDocument(result.document);
                      setDirty(false);
                      await reloadAfterWrite(
                        result.attempt.status === "sent"
                          ? `${input.items.length}개 품목을 메일 1통으로 발송했습니다. 전송이력에서 발송 내용을 확인할 수 있습니다.`
                          : result.attempt.error_message || weightStatusLabels[result.attempt.status],
                      );
                    })
                  }
                >
                  {busy === "발송" ? "메일 발송 중…" : `${input.items.length}개 품목 한 메일로 발송`}
                </button>
              </div>
            </div>
          </section>
          {canEdit && canDelete && !importReadOnly && document?.status === "draft" && !document.last_attempt_id && (
            <div className="weight-draft-delete">
              <button
                className="btn secondary small"
                disabled={!!busy}
                onClick={() =>
                  void perform("초안 삭제", async () => {
                    if (!window.confirm("저장된 초안을 삭제하시겠습니까?")) return;
                    await post({ action: "delete", id: document.id, version: document.version });
                    reset();
                    await reloadAfterWrite("미발송 초안을 삭제했습니다.");
                  })
                }
              >
                저장된 미발송 초안 삭제
              </button>
            </div>
          )}
        </>
      )}
      {view === "history" && (
        <section className="card" id="weight-mail-history">
          <div className="section-header">
            <div className="card-title">
              <span className="title-bar" />
              <div>
                <h3>전송이력</h3>
                <p>입고일·업체·품목 조건이 한 품목에서 모두 일치하는 메일을 조회합니다. 새로고침하면 최신 열람 정보를 조회합니다.</p>
              </div>
            </div>
            <button
              className="btn secondary"
              disabled={!!busy}
              onClick={() => void perform("새로고침", () => load(page))}
            >
              새로고침
            </button>
          </div>
          <form
            className="form-grid weight-history-search"
            aria-label="전송이력 검색"
            onSubmit={(e) => {
              e.preventDefault();
              searchHistory(filterDraft);
            }}
          >
            {historyFields.map((field) => (
              <label key={field.name}>
                {field.label}
                <input
                  type={field.type}
                  name={field.name}
                  placeholder={field.type === "search" ? field.placeholder : undefined}
                  maxLength={field.type === "search" ? 100 : undefined}
                  disabled={!!busy}
                  value={filterDraft[field.name]}
                  onChange={(e) => setFilterDraft({ ...filterDraft, [field.name]: e.target.value })}
                />
              </label>
            ))}
            <div className="button-row">
              <button className="btn primary" type="submit" disabled={!!busy}>
                조회
              </button>
              <button className="btn secondary" type="button" disabled={!!busy} onClick={() => searchHistory(emptyHistoryFilter)}>
                초기화
              </button>
            </div>
          </form>
          {!busy && historyFields.some(({ name }) => historyFilter[name] !== filterDraft[name]) && (
            <p className="weight-muted" role="status">변경한 검색 조건을 적용하려면 조회를 눌러주세요.</p>
          )}
          <p className="weight-muted">
            열람 감지는 이미지 요청 기준이며 실제 읽음을 확정하지 않습니다. 이미지 차단 시 미감지, 자동 미리 불러오기 시
            오감지가 가능합니다. 수신인·참조인·전달받은 사람은 구분하지 않습니다. 기능 추가 전 발송분은 미적용입니다.
          </p>
          {openError && (
            <p className="weight-message" role="alert">
              {openError}
            </p>
          )}
          {history.length ? (
            <div className="table-wrap weight-history">
              <table>
                <thead>
                  <tr>
                    <th>발송 요청일시</th>
                    <th>수신자 / 참조인</th>
                    <th>제목 / 센터</th>
                    <th className="num">품목 수</th>
                    <th>발송 결과</th>
                    <th>열람 감지 / 최초 시각</th>
                    <th>관리</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((a) => (
                    <tr key={a.id}>
                      <td>{time(a.created_at)}</td>
                      <td>
                        <div className="product-cell">
                          <strong>{a.recipientName || "담당자"}</strong>
                          <small>{a.recipient}</small>
                          {weightCcRecipients(a).map((r) => (
                            <small key={r.address}>
                              참조: {r.name} &lt;{r.address}&gt;
                            </small>
                          ))}
                        </div>
                      </td>
                      <td>
                        <div className="product-cell">
                          <strong>{a.subject}</strong>
                          <small>
                            {[...new Set(a.items.map((i) => weightMailCenter(i.centerCode, weightCenters)))].join(" · ")}
                          </small>
                        </div>
                      </td>
                      <td className="num">{a.items.length}건</td>
                      <td>
                        <span className="weight-status">{weightStatusLabels[a.status]}</span>
                      </td>
                      <td>
                        <WeightOpenStatus attempt={a} />
                      </td>
                      <td>
                        <div className="row-actions">
                          <button disabled={!!busy} aria-haspopup="dialog" onClick={() => setInspected(a)}>
                            상세 보기
                          </button>
                          {canSend && ["sending", "unknown"].includes(a.status) && (
                            <button
                              disabled={!!busy}
                              onClick={() =>
                                void perform("결과 확인", async () => {
                                  const r = await post<{ attempt: WeightAttempt; document: WeightDocument }>({
                                    action: "refresh",
                                    id: a.id,
                                  });
                                  if (document && r.document?.id === document.id && r.document.last_attempt_id === a.id)
                                    setDocument(r.document);
                                  await load(page);
                                  setMessage(weightStatusLabels[r.attempt.status]);
                                })
                              }
                            >
                              결과 확인
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty-state">
              {Object.values(historyFilter).some(Boolean) ? (
                <strong>검색 조건에 맞는 전송이력이 없습니다.</strong>
              ) : (
                <>
                  <strong>전송이력이 없습니다.</strong>
                  <span>메일 발송 요청 후 성공·실패 결과가 여기에 기록됩니다.</span>
                </>
              )}
            </div>
          )}
          {(page > 0 || hasMore) && (
            <div className="button-row">
              <button
                className="btn secondary"
                disabled={!!busy || page === 0}
                onClick={() => void perform("조회", () => load(page - 1))}
              >
                최근 이력
              </button>
              <span>{page + 1}페이지</span>
              <button
                className="btn secondary"
                disabled={!!busy || !hasMore}
                onClick={() => void perform("조회", () => load(page + 1))}
              >
                이전 이력
              </button>
            </div>
          )}
          {inspected && (
            <WeightHistoryDialog
              introduction={mail.introduction}
              canEdit={canEdit}
              attempt={inspected}
              busy={!!busy}
              onClose={() => setInspected(null)}
              onCopy={copyAttempt}
            />
          )}
        </section>
      )}
      <div hidden={view !== "settings"}>
        <WeightMasterSettings
          masters={masters}
          request={post}
          canManage={canManage}
          canDelete={canDelete}
          setBusy={setManaging}
          busy={managing}
          onChanged={() => load(page)}
        />
      </div>
    </div>
  );
}

function WeightHistoryDialog({
  introduction,
  canEdit,
  attempt,
  busy,
  onClose,
  onCopy,
}: {
  introduction?: string;
  canEdit: boolean;
  attempt: WeightAttempt;
  busy: boolean;
  onClose: () => void;
  onCopy: (attempt: WeightAttempt) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} className="weight-history-dialog" aria-labelledby={titleId} onClose={onClose}>
      <header className="weight-history-dialog-header">
        <div>
          <h4 id={titleId}>발송 당시 내용 · {weightStatusLabels[attempt.status]}</h4>
          <span className="weight-muted">
            {time(attempt.created_at)} · {attempt.recipient}
          </span>
        </div>
        <div className="row-actions">
          <button type="button" onClick={() => ref.current?.close()}>
            닫기
          </button>
          <button
            type="button"
            disabled={!canEdit || busy || ["sending", "unknown"].includes(attempt.status)}
            onClick={() => onCopy(attempt)}
          >
            새 요청으로 복사
          </button>
        </div>
      </header>
      <div className="weight-history-dialog-content">
        <p>열람 감지 / 최초 시각</p>
        <WeightOpenStatus attempt={attempt} />
        <p>참조 (CC): {weightCcSummary(attempt)}</p>
        <p>{attempt.subject}</p>
        {attempt.error_message && <p className="weight-message">{attempt.error_message}</p>}
        {attempt.message_id && <p className="weight-muted">메시지 번호: {attempt.message_id}</p>}
        <div className="weight-mail-body" dangerouslySetInnerHTML={{ __html: weightMailHtml(attempt, introduction) }} />
      </div>
    </dialog>
  );
}

function WeightOpenStatus({ attempt }: { attempt: WeightAttempt }) {
  return (
    <div className="product-cell weight-open-status">
      <span className="weight-status">{weightOpenLabel(attempt)}</span>
      {attempt.first_open_at ? (
        <small className="weight-muted">{time(attempt.first_open_at)}</small>
      ) : (
        <small className="weight-muted">
          {attempt.open_tracking === "enabled"
            ? "미열람 확정 아님"
            : attempt.open_tracking === "unavailable"
              ? "새로고침 후 확인"
              : "감지 이미지 미적용"}
        </small>
      )}
    </div>
  );
}
