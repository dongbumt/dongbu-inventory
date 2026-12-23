import { useMemo, useRef, useState, type FormEvent } from "react";
import {
  maxWeightCcRecipients,
  weightCcRecipients,
  weightCcSummary,
  weightCenters,
  type WeightCcRecipient,
} from "../lib/weight-adjustment";
import {
  hasWeightMasterLocation,
  sameWeightRecipients,
  type WeightMaster,
  type WeightMasterInput,
} from "../lib/weight-master";
import { groupWeightMasters, type WeightMasterGroup } from "../lib/weight-master-groups";
import { WeightMasterGroupList } from "./weight-master-group-list";

type Common = Omit<WeightMasterInput, "centerCode" | "siteCode" | "siteName">;
type Contacts = Omit<Common, "itemCode" | "itemName">;
type Site = Pick<WeightMasterInput, "centerCode" | "siteCode" | "siteName">;
type SiteRow = Site & { key: string };
type AddSite = { groupKey: string; site: Site; error: string; message: string };
type BulkEdit = { group: WeightMasterGroup; contacts: Contacts; error: string };
type BulkResult = { groupKey: string; message: string; error?: string };
const maxSites = 50;
const blank = (): Common => ({
  itemCode: "",
  itemName: "",
  recipientName: "",
  recipient: "",
  ccName: "",
  cc: "",
  ccRecipients: [],
});
const blankSite = (centerCode = "E100", key = "first"): SiteRow => ({ key, centerCode, siteCode: "", siteName: "" });
const siteFields = ({ centerCode, siteCode, siteName }: Site): Site => ({ centerCode, siteCode, siteName });
const siteKey = (site: Site) => JSON.stringify([site.centerCode, site.siteCode, site.siteName]);
const productKey = (row: Pick<Common, "itemCode" | "itemName">) => JSON.stringify([row.itemCode, row.itemName]);
function contactFields(row: Contacts) {
  const ccRecipients = weightCcRecipients(row).map((r) => ({ ...r }));
  return {
    recipientName: row.recipientName,
    recipient: row.recipient,
    ccRecipients,
    ccName: ccRecipients[0]?.name ?? "",
    cc: ccRecipients[0]?.address ?? "",
  };
}

function WeightContactFields({
  value,
  choices,
  onChange,
}: {
  value: Contacts;
  choices?: WeightMaster[];
  onChange: (patch: Partial<Contacts>) => void;
}) {
  const ccRows = weightCcRecipients(value);
  const updateCc = (rows: WeightCcRecipient[]) =>
    onChange({ ccRecipients: rows, ccName: rows[0]?.name || "", cc: rows[0]?.address || "" });
  const contactId = choices?.find((master) => sameWeightRecipients(master, value))?.id ?? "";
  return (
    <div className="form-grid weight-form">
      {!!choices?.length && (
        <label className="weight-wide">
          기존 CRM·참조인 불러오기
          <select
            value={contactId}
            onChange={(e) => onChange(contactFields(choices.find((master) => master.id === e.target.value) ?? blank()))}
          >
            <option value="">새 CRM·참조인 입력</option>
            {choices.map((master) => (
              <option key={master.id} value={master.id}>
                {master.recipientName} &lt;{master.recipient}&gt; · 참조: {weightCcSummary(master)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        CRM 담당자명
        <input
          required
          maxLength={80}
          value={value.recipientName}
          onChange={(e) => onChange({ recipientName: e.target.value })}
        />
      </label>
      <label className="weight-span3">
        CRM 이메일
        <input
          required
          type="email"
          maxLength={200}
          value={value.recipient}
          placeholder="CRM 이메일 주소 한 개 입력"
          onChange={(e) => onChange({ recipient: e.target.value })}
        />
      </label>
      <div className="weight-wide weight-cc-editor">
        <div className="weight-cc-toolbar">
          <strong>참조인 (CC) · 최대 {maxWeightCcRecipients}명</strong>
          <button
            type="button"
            className="btn secondary small"
            disabled={ccRows.length >= maxWeightCcRecipients}
            onClick={() => updateCc([...ccRows, { name: "", address: "" }])}
          >
            ＋ 참조 추가
          </button>
        </div>
        {!ccRows.length && (
          <p className="weight-muted">영업사원 등 메일을 함께 받을 사람이 있으면 ‘참조 추가’를 누르세요.</p>
        )}
        {ccRows.map((row, index) => (
          <div className="weight-cc-row" key={index}>
            <label>
              참조인명 {index + 1}
              <input
                aria-label={`참조인명 ${index + 1}`}
                maxLength={80}
                required={!!row.address}
                value={row.name}
                placeholder="참조 담당자명"
                onChange={(e) => updateCc(ccRows.map((r, n) => (n === index ? { ...r, name: e.target.value } : r)))}
              />
            </label>
            <label>
              참조 이메일 {index + 1}
              <input
                aria-label={`참조 이메일 ${index + 1}`}
                type="email"
                maxLength={200}
                required={!!row.name}
                value={row.address}
                placeholder="이메일 주소 한 개 입력"
                onChange={(e) => updateCc(ccRows.map((r, n) => (n === index ? { ...r, address: e.target.value } : r)))}
              />
            </label>
            <button
              type="button"
              aria-label={`${index + 1}번 참조인 삭제`}
              className="btn secondary small"
              onClick={() => updateCc(ccRows.filter((_, n) => n !== index))}
            >
              삭제
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function WeightSiteFields({
  site,
  knownSites,
  allowMissingLocation = false,
  onChange,
}: {
  site: Site;
  knownSites?: Map<string, WeightMaster>;
  allowMissingLocation?: boolean;
  onChange: (patch: Partial<Site>) => void;
}) {
  return (
    <div className="form-grid weight-form">
      {!!knownSites?.size && (
        <label className="weight-wide">
          기존 사업장 불러오기
          <select
            value={knownSites.has(siteKey(site)) ? siteKey(site) : ""}
            onChange={(e) => {
              const row = knownSites.get(e.target.value);
              onChange(row ? siteFields(row) : { siteCode: "", siteName: "" });
            }}
          >
            <option value="">사업장 직접 입력</option>
            {[...knownSites].map(([key, row]) => (
              <option key={key} value={key}>
                {weightCenters[row.centerCode]} · {row.siteCode} · {row.siteName}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        센터
        <select
          required={!allowMissingLocation}
          value={site.centerCode}
          onChange={(e) => onChange({ centerCode: e.target.value })}
        >
          {(allowMissingLocation || !site.centerCode) && (
            <option value="">{allowMissingLocation ? "센터 미지정" : "센터 선택"}</option>
          )}
          {Object.entries(weightCenters).map(([code, name]) => (
            <option key={code} value={code}>
              {code} · {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        사업장 코드
        <input
          required={!allowMissingLocation}
          maxLength={40}
          value={site.siteCode}
          placeholder={allowMissingLocation ? undefined : "A0404154"}
          onChange={(e) => onChange({ siteCode: e.target.value })}
        />
      </label>
      <label className="weight-span2">
        사업장명
        <input
          required
          maxLength={120}
          value={site.siteName}
          onChange={(e) => onChange({ siteName: e.target.value })}
        />
      </label>
    </div>
  );
}

export function WeightMasterSettings({
  masters,
  onChanged,
  request,
  canManage,
  canDelete,
  busy,
  setBusy,
}: {
  masters: WeightMaster[];
  onChanged: () => Promise<void>;
  request: (body: unknown) => Promise<{ master?: WeightMaster; masters?: WeightMaster[] }>;
  canManage: boolean;
  canDelete: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const [form, setForm] = useState(blank);
  const [sites, setSites] = useState<SiteRow[]>(() => [blankSite()]);
  const [editing, setEditing] = useState<WeightMaster | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [adding, setAdding] = useState<AddSite | null>(null);
  const [bulkEdit, setBulkEdit] = useState<BulkEdit | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkResult | null>(null);
  const section = useRef<HTMLElement>(null);
  const groups = useMemo(() => groupWeightMasters(masters), [masters]);
  const addingGroup = groups.find((group) => group.key === adding?.groupKey);
  const pendingEdit = editing !== null && !hasWeightMasterLocation(editing);
  const active = masters.filter((m) => m.active);
  const products = new Map(active.map((m) => [productKey(m), m]));
  const knownSites = new Map(active.map((m) => [siteKey(m), m]));
  const contacts = active.filter((m, i) => !active.slice(0, i).some((other) => sameWeightRecipients(m, other)));
  const update = (key: keyof Common, value: string) => setForm((prev) => ({ ...prev, [key]: value }));
  const updateSite = (key: string, patch: Partial<Site>) =>
    setSites((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const reset = () => {
    setEditing(null);
    setForm(blank());
    setSites([blankSite()]);
    setError("");
    setMessage("");
  };
  function loadMaster(master: WeightMaster, copy: boolean) {
    setAdding(null);
    setBulkEdit(null);
    setEditing(copy ? null : master);
    setForm({ itemCode: master.itemCode, itemName: master.itemName, ...contactFields(master) });
    setSites([{ ...siteFields(master), key: "first" }]);
    setError("");
    setMessage(
      copy
        ? "새 입력으로 복사했습니다. 복사된 센터·사업장을 새 값으로 바꾸고 등록하세요. 원본은 그대로 유지됩니다."
        : "",
    );
    section.current?.scrollIntoView({ block: "start" });
  }
  function startAdding(group: WeightMasterGroup) {
    if (busy || adding?.groupKey === group.key) return;
    setBulkEdit(null);
    setBulkResult(null);
    setAdding({
      groupKey: group.key,
      site: siteFields(blankSite(group.representative.centerCode)),
      error: "",
      message: "",
    });
  }
  function startBulkEdit(group: WeightMasterGroup) {
    if (busy || bulkEdit?.group.key === group.key) return;
    setAdding(null);
    setBulkResult(null);
    setBulkEdit({ group, contacts: contactFields(group.representative), error: "" });
  }
  async function saveBulkEdit(event: FormEvent) {
    event.preventDefault();
    if (busy || !bulkEdit || sameWeightRecipients(bulkEdit.group.representative, bulkEdit.contacts)) return;
    const { group, contacts } = bulkEdit;
    setBusy(true);
    setBulkEdit({ ...bulkEdit, error: "" });
    try {
      const { masters: updated } = await request({
        action: "updateMasterGroupContacts",
        input: {
          groupKey: group.key,
          members: group.masters.map(({ id, version }) => ({ id, version })),
          ...contactFields(contacts),
        },
      });
      const updatedGroup = updated?.length ? groupWeightMasters(updated)[0] : undefined;
      const summary = `연결된 사업장 ${updated?.length ?? group.masters.length}곳의 CRM·참조인을 일괄 수정했습니다.`;
      setBulkEdit(null);
      try {
        await onChanged();
        setBulkResult({ groupKey: updatedGroup?.key ?? group.key, message: summary });
      } catch {
        setBulkResult({
          groupKey: group.key,
          message: summary,
          error: "변경은 저장됐지만 목록을 불러오지 못했습니다. 화면을 새로고침해주세요.",
        });
      }
    } catch (e) {
      setBulkEdit({ ...bulkEdit, error: e instanceof Error ? e.message : "일괄 수정하지 못했습니다." });
    } finally {
      setBusy(false);
    }
  }
  async function attachSite(event: FormEvent) {
    event.preventDefault();
    if (busy || !adding || !addingGroup) return;
    setBusy(true);
    setAdding({ ...adding, error: "", message: "" });
    const master = addingGroup.representative;
    try {
      await request({
        action: "saveMasterSites",
        input: {
          itemCode: master.itemCode,
          itemName: master.itemName,
          ...contactFields(master),
          sites: [siteFields(adding.site)],
        },
      });
      const next = {
        groupKey: adding.groupKey,
        site: siteFields(blankSite(adding.site.centerCode)),
        error: "",
        message: `사업장을 추가했습니다: ${adding.site.siteName.trim()}`,
      };
      setAdding(next);
      try {
        await onChanged();
      } catch {
        setAdding({ ...next, error: "추가는 완료했지만 목록을 불러오지 못했습니다. 화면을 새로고침해주세요." });
      }
    } catch (e) {
      setAdding({ ...adding, message: "", error: e instanceof Error ? e.message : "사업장을 추가하지 못했습니다." });
    } finally {
      setBusy(false);
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (editing) {
        const { master } = await request({
          action: "saveMaster",
          id: editing.id,
          version: editing.version,
          input: { ...form, ...siteFields(sites[0]) },
        });
        reset();
        setMessage(
          pendingEdit && master
            ? master.active
              ? "센터와 사업장 코드를 확인해 사용 중으로 전환했습니다."
              : "확인 대기 상태로 저장했습니다."
            : "선택한 사업장 기준정보를 수정했습니다.",
        );
      } else {
        const result = await request({ action: "saveMasterSites", input: { ...form, sites: sites.map(siteFields) } });
        const count = result.masters?.length ?? sites.length;
        setSites([blankSite(sites[0].centerCode)]);
        setMessage(
          `사업장 ${count}곳을 등록했습니다. 품목·CRM·참조인은 유지되어 다른 사업장을 바로 추가할 수 있습니다.`,
        );
      }
      try {
        await onChanged();
      } catch {
        setError("저장은 완료했지만 목록을 새로 불러오지 못했습니다. 화면을 새로고침해주세요.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }
  async function toggleMaster(master: WeightMaster) {
    const action = master.active ? "사용중지" : "사용재개";
    if (
      busy ||
      !canManage ||
      !window.confirm(master.siteName + " · " + master.itemName + " 항목을 " + action + "하시겠습니까?")
    )
      return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request({ action: "setMasterActive", id: master.id, version: master.version, active: !master.active });
      if (editing?.id === master.id) reset();
      setMessage(master.itemName + " 기준정보를 " + action + "했습니다.");
      try {
        await onChanged();
      } catch {
        setError("설정은 변경했지만 목록을 새로 불러오지 못했습니다. 화면을 새로고침해주세요.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "상태를 변경할 수 없습니다.");
    } finally {
      setBusy(false);
    }
  }
  async function removeMaster(master: WeightMaster) {
    if (!canManage || !canDelete) return;
    const center = [master.centerCode, weightCenters[master.centerCode]].filter(Boolean).join(" · ") || "—";
    if (
      busy ||
      !window.confirm(
        `이 기준정보를 삭제하시겠습니까?\n\n센터: ${center}\n사업장: ${master.siteCode || "—"} · ${master.siteName}\n품목: ${master.itemCode} · ${master.itemName}\n\n삭제하면 복구할 수 없습니다. 기존 발송 메일과 전송이력은 유지됩니다.\n이 항목을 사용한 미발송 초안은 다른 기준정보를 다시 선택해야 합니다.`,
      )
    )
      return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request({ action: "deleteMaster", id: master.id, version: master.version });
      if (editing?.id === master.id) reset();
      setMessage("기준정보를 삭제했습니다. 기존 발송 메일과 전송이력은 유지됩니다.");
      try {
        await onChanged();
      } catch {
        setError("삭제는 완료했지만 목록을 새로 불러오지 못했습니다. 새로고침해주세요.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "삭제하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="weight-menu">
      {canManage && (
        <section className="card weight-master-registration" ref={section}>
          <div className="section-header">
            <div className="card-title">
              <span className="title-bar" />
              <div>
                <h3>실중량 조정 기준정보 등록</h3>
                <p>품목과 메일 수신·참조 정보를 한 번 입력하고, 적용할 센터·사업장을 연결합니다.</p>
              </div>
            </div>
            {editing && (
              <span className="weight-status">
                {pendingEdit ? "확인 대기 기준정보 수정 중" : "선택한 사업장 1건 수정 중"}
              </span>
            )}
          </div>
          <div className="weight-registration-feedback">
            {error && (
              <div className="alert error" role="alert">
                <strong>확인 필요</strong>
                <span>{error}</span>
              </div>
            )}
            {message && (
              <div className="weight-message" role="status">
                {message}
              </div>
            )}
          </div>
          <form onSubmit={(event) => void save(event)}>
            <fieldset className="weight-fieldset" disabled={busy}>
              <div className="weight-registration-step">
                <h4>1. 품목</h4>
                <div className="form-grid weight-form">
                  {!editing && !!products.size && (
                    <label className="weight-wide">
                      기존 품목 불러오기
                      <select
                        value={products.has(productKey(form)) ? productKey(form) : ""}
                        onChange={(e) => {
                          const row = products.get(e.target.value);
                          if (row) setForm((prev) => ({ ...prev, itemCode: row.itemCode, itemName: row.itemName }));
                          else setForm((prev) => ({ ...prev, itemCode: "", itemName: "" }));
                        }}
                      >
                        <option value="">새 품목 입력</option>
                        {[...products].map(([key, row]) => (
                          <option key={key} value={key}>
                            {row.itemCode} · {row.itemName}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    품목코드
                    <input
                      required
                      maxLength={40}
                      value={form.itemCode}
                      onChange={(e) => update("itemCode", e.target.value)}
                    />
                  </label>
                  <label className="weight-span3">
                    품목명
                    <input
                      required
                      maxLength={250}
                      value={form.itemName}
                      onChange={(e) => update("itemName", e.target.value)}
                    />
                  </label>
                </div>
              </div>
              <div className="weight-registration-step">
                <h4>2. 담당 CRM과 참조인</h4>
                <WeightContactFields
                  value={form}
                  choices={editing ? undefined : contacts}
                  onChange={(patch) => setForm((prev) => ({ ...prev, ...patch }))}
                />
              </div>
              <div className="weight-registration-step">
                <div className="weight-cc-toolbar">
                  <h4>
                    3. 센터·사업장 연결 <small>{sites.length}곳</small>
                  </h4>
                  {!editing && (
                    <button
                      type="button"
                      className="btn secondary small"
                      disabled={sites.length >= maxSites}
                      onClick={() =>
                        setSites((prev) => [...prev, blankSite(prev[prev.length - 1].centerCode, crypto.randomUUID())])
                      }
                    >
                      ＋ 사업장 추가
                    </button>
                  )}
                </div>
                <p className="weight-muted">
                  {pendingEdit
                    ? "센터나 사업장 코드를 모르면 비워 둔 채 저장할 수 있습니다. 둘 다 입력해 저장하면 사용 중으로 바뀌고 발송할 품목으로 선택할 수 있습니다."
                    : editing
                      ? "이 연결만 변경합니다. 다른 사업장에는 적용되지 않습니다."
                      : "위의 품목·CRM·참조 정보를 아래에 추가한 모든 사업장에 적용합니다."}
                </p>
                {sites.map((site, index) => (
                  <div
                    key={site.key}
                    className="weight-registration-site"
                    role="group"
                    aria-label={`사업장 ${index + 1}`}
                  >
                    <div className="weight-cc-toolbar">
                      <strong>사업장 {index + 1}</strong>
                      {!editing && sites.length > 1 && (
                        <button
                          type="button"
                          className="btn secondary small"
                          aria-label={`${index + 1}번 사업장 입력 제거`}
                          onClick={() => setSites((prev) => prev.filter((row) => row.key !== site.key))}
                        >
                          입력 제거
                        </button>
                      )}
                    </div>
                    <WeightSiteFields
                      site={site}
                      knownSites={editing ? undefined : knownSites}
                      allowMissingLocation={pendingEdit}
                      onChange={(patch) => updateSite(site.key, patch)}
                    />
                  </div>
                ))}
              </div>
              <div className="button-row">
                <button type="button" className="btn secondary" onClick={reset}>
                  새 기준정보
                </button>
                <button className="btn primary" type="submit">
                  {busy ? "저장 중…" : editing ? "기준정보 수정 저장" : `사업장 ${sites.length}곳 등록`}
                </button>
              </div>
            </fieldset>
          </form>
        </section>
      )}
      <WeightMasterGroupList
        canManage={canManage}
        canDelete={canDelete}
        onToggle={(master) => void toggleMaster(master)}
        groups={groups}
        busy={busy}
        addingGroupKey={adding?.groupKey ?? null}
        bulkEditingKey={bulkEdit?.group.key ?? null}
        bulkResult={bulkResult}
        onAddSites={startAdding}
        onBulkEdit={startBulkEdit}
        onEdit={(master) => loadMaster(master, false)}
        onCopy={(master) => loadMaster(master, true)}
        onDelete={(master) => void removeMaster(master)}
        bulkEditForm={
          bulkEdit && (
            <form
              className="weight-group-add-form"
              onSubmit={(event) => void saveBulkEdit(event)}
              aria-label="CRM·참조인 일괄 수정"
            >
              <fieldset className="weight-fieldset" disabled={busy}>
                <div>
                  <strong>CRM·참조인 일괄 수정 · 사업장 {bulkEdit.group.masters.length}곳</strong>
                  <p className="weight-muted">
                    이 묶음의 모든 사업장에 적용합니다. 품목·센터·사업장 정보와 사용 상태는 바뀌지 않습니다.
                  </p>
                  <p className="weight-muted">
                    이미 발송한 메일은 그대로이며, 변경 전 초안은 기준정보를 다시 선택해야 합니다.
                  </p>
                </div>
                {bulkEdit.error && (
                  <div className="alert error" role="alert">
                    <strong>확인 필요</strong>
                    <span>{bulkEdit.error}</span>
                  </div>
                )}
                <WeightContactFields
                  value={bulkEdit.contacts}
                  choices={contacts}
                  onChange={(patch) =>
                    setBulkEdit((prev) => prev && { ...prev, contacts: { ...prev.contacts, ...patch }, error: "" })
                  }
                />
                <div className="button-row">
                  <button type="button" className="btn secondary" onClick={() => setBulkEdit(null)}>
                    취소
                  </button>
                  <button
                    type="submit"
                    className="btn primary"
                    disabled={sameWeightRecipients(bulkEdit.group.representative, bulkEdit.contacts)}
                  >
                    {busy ? "저장 중…" : `사업장 ${bulkEdit.group.masters.length}곳 일괄 저장`}
                  </button>
                </div>
              </fieldset>
            </form>
          )
        }
        addSitesForm={
          adding &&
          addingGroup && (
            <form
              className="weight-group-add-form"
              onSubmit={(event) => void attachSite(event)}
              aria-label="연결 사업장 추가"
            >
              <fieldset className="weight-fieldset" disabled={busy}>
                <div>
                  <strong>연결 사업장 추가</strong>
                  <p className="weight-muted">이 묶음의 품목과 CRM·참조인은 그대로 적용됩니다.</p>
                </div>
                {(adding.error || adding.message) && (
                  <div className="weight-group-add-feedback">
                    {adding.error && (
                      <div className="alert error" role="alert">
                        <strong>확인 필요</strong>
                        <span>{adding.error}</span>
                      </div>
                    )}
                    {adding.message && (
                      <div className="weight-message" role="status">
                        {adding.message}
                      </div>
                    )}
                  </div>
                )}
                <WeightSiteFields
                  site={adding.site}
                  knownSites={knownSites}
                  onChange={(patch) =>
                    setAdding((prev) => prev && { ...prev, site: { ...prev.site, ...patch }, error: "", message: "" })
                  }
                />
                <div className="button-row">
                  <button type="button" className="btn secondary" onClick={() => setAdding(null)}>
                    닫기
                  </button>
                  <button type="submit" className="btn primary">
                    {busy ? "저장 중…" : "추가 저장"}
                  </button>
                </div>
              </fieldset>
            </form>
          )
        }
      />
    </div>
  );
}
