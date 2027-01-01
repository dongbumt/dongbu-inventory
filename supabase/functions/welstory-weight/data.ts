// All operations run in the caller's PostgreSQL transaction. The caller
// authorizes ERP sessions and takes the same advisory lock for every write.
// No mail transport runs inside this transaction.
import type postgres from "npm:postgres@3.4.7";
import {
  hasControl,
  isDispatchDate,
  isWeightId,
  normalizeWeightCc,
  normalizeWeightInput,
  type WeightAttempt,
  type WeightDocument,
  WeightError,
  type WeightInput,
  type WeightStatus,
} from "./weight-adjustment.ts";
import {
  applyWeightMasters,
  hasWeightMasterLocation,
  normalizeWeightMaster,
  sameWeightRecipients,
  type WeightMaster,
  type WeightMasterInput,
} from "./weight-master.ts";
import { groupWeightMasters } from "./weight-master-groups.ts";
import { validateDispatch } from "./dispatch.ts";

export { WeightError };
type Tx = postgres.TransactionSql;
type Body = Record<string, unknown>;
type Contacts = {
  recipient: string;
  recipient_name: string;
  cc_name: string;
  cc: string;
  cc_recipients: string | null;
};
type Stored = Contacts & {
  id: string;
  created_at: Date;
  updated_at: Date;
};
type MasterRow = Stored & {
  holiday_cc?: string | null;
  holiday_cc_name?: string | null;
  center_code: string;
  site_code: string;
  site_name: string;
  item_code: string;
  item_name: string;
  active: number;
  version: number;
};
type MailRow = Stored & { subject: string; items: string; status: WeightStatus };
type DraftRow = MailRow & { version: number; last_attempt_id: string | null };
type AttemptRow = MailRow & { adjustment_id: string; message_id: string | null; error_message: string };

function stale(message = "기준정보가 변경되었습니다. 새로고침 후 다시 확인해주세요."): never {
  throw new WeightError(message, 409);
}
function versioned(body: Body) {
  if (
    !isWeightId(body.id) || typeof body.version !== "number" || !Number.isSafeInteger(body.version) || body.version < 1
  ) {
    throw new WeightError("저장된 항목을 다시 선택해주세요.");
  }
  return { id: body.id, version: body.version };
}
function fields(input: unknown): Body {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new WeightError("입력 정보를 확인해주세요.");
  return input as Body;
}
// Keep the original single-CC fields when cc_recipients was absent. The old
// mailer's validation and duplicate check distinguish this from an empty list.
function contacts(r: Stored) {
  return {
    id: r.id,
    recipient: r.recipient,
    recipientName: r.recipient_name,
    ccName: r.cc_name || "",
    cc: r.cc || "",
    ...(r.cc_recipients == null ? {} : normalizeWeightCc({ ccRecipients: JSON.parse(r.cc_recipients) }, r.recipient)),
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString(),
  };
}
function readMaster(r: MasterRow): WeightMaster {
  return {
    ...contacts(r),
    ...(r.holiday_cc && r.holiday_cc_name
      ? { holidayCc: { name: r.holiday_cc_name, address: r.holiday_cc } }
      : {}),
    centerCode: r.center_code,
    siteCode: r.site_code,
    siteName: r.site_name,
    itemCode: r.item_code,
    itemName: r.item_name,
    version: r.version,
    active: r.active,
  };
}
function mail(r: MailRow) {
  return { ...contacts(r), subject: r.subject, items: JSON.parse(r.items) as WeightInput["items"], status: r.status };
}
function draft(r: DraftRow) {
  return { ...mail(r), version: r.version, last_attempt_id: r.last_attempt_id };
}
function attempt(r: AttemptRow) {
  return { ...mail(r), adjustment_id: r.adjustment_id, message_id: r.message_id, error_message: r.error_message };
}
function contactValues(m: WeightMasterInput | WeightInput): Contacts {
  return {
    recipient: m.recipient,
    recipient_name: m.recipientName,
    cc_name: m.ccName || "",
    cc: m.cc || "",
    cc_recipients: m.ccRecipients === undefined ? null : JSON.stringify(m.ccRecipients),
  };
}
function masterValues(m: WeightMasterInput) {
  return {
    center_code: m.centerCode,
    site_code: m.siteCode,
    site_name: m.siteName,
    item_code: m.itemCode,
    item_name: m.itemName,
    ...contactValues(m),
  };
}
export async function masters(sql: Tx) {
  // '*' covers every site for this recipient. A site override must not duplicate the master.
  const rows = await sql<MasterRow[]>`select m.*,
      coalesce(h.cc, g.cc) as holiday_cc, coalesce(h.cc_name, g.cc_name) as holiday_cc_name
    from welstory_private.weight_masters m
    left join welstory_private.weight_holiday_cc h on h.site_code=m.site_code and h.recipient=m.recipient
    left join welstory_private.weight_holiday_cc g on g.site_code='*' and g.recipient=m.recipient
    order by m.active desc, m.center_code, m.site_name, m.item_code, m.id`;
  return rows.map(readMaster);
}
async function insertMasters(sql: Tx, rows: WeightMasterInput[]) {
  if (!rows.length) return [];
  const values = rows.map((m) => ({
    id: crypto.randomUUID(),
    ...masterValues(m),
    active: Number(hasWeightMasterLocation(m)),
  }));
  const result = await sql<MasterRow[]>`insert into welstory_private.weight_masters ${sql(values)} returning *`;
  return result.map(readMaster);
}
async function saveMaster(sql: Tx, body: Body) {
  if (body.id == null) return (await insertMasters(sql, [normalizeWeightMaster(body.input)]))[0];
  const { id, version } = versioned(body);
  const [old] = await sql<
    MasterRow[]
  >`select * from welstory_private.weight_masters where id=${id} and version=${version} for update`;
  if (!old) stale();
  const pending = !old.center_code.trim() || !old.site_code.trim();
  const m = normalizeWeightMaster(body.input, { allowMissingLocation: pending });
  if (m.ccRecipients === undefined && (contacts(old).ccRecipients?.length ?? 0) > 1) {
    stale("참조인이 여러 명 등록된 항목입니다. 화면을 새로고침한 뒤 수정해주세요.");
  }
  const active = pending ? Number(hasWeightMasterLocation(m)) : old.active;
  const [row] = await sql<MasterRow[]>`update welstory_private.weight_masters set
    ${sql({ ...masterValues(m), active })}, version=version+1, updated_at=now()
    where id=${id} and version=${version} returning *`;
  if (!row) stale();
  return readMaster(row);
}
function saveMasterSites(sql: Tx, input: unknown) {
  const { itemCode, itemName, recipientName, recipient, ccName, cc, ccRecipients, sites } = fields(input);
  if (!Array.isArray(sites) || !sites.length || sites.length > 50) {
    throw new WeightError("연결할 사업장은 1~50곳까지 입력해주세요.");
  }
  const seen = new Set<string>();
  const rows = sites.map((site, index) => {
    const { centerCode, siteCode, siteName } = fields(site);
    const m = normalizeWeightMaster({
      centerCode,
      siteCode,
      siteName,
      itemCode,
      itemName,
      recipientName,
      recipient,
      ccName,
      cc,
      ccRecipients,
    });
    const key = JSON.stringify([m.centerCode, m.siteCode]);
    if (seen.has(key)) {
      throw new WeightError(`${index + 1}번째 사업장의 센터·사업장 코드가 입력 목록에 중복되어 있습니다.`);
    }
    seen.add(key);
    return m;
  });
  return insertMasters(sql, rows);
}
async function importMasters(sql: Tx, input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 50) {
    throw new WeightError("한 번에 기준정보 1~50행을 가져올 수 있습니다.");
  }
  const rows = input.map((value, i) => {
    try {
      return normalizeWeightMaster(value, { allowMissingLocation: true });
    } catch (e) {
      if (e instanceof WeightError) throw new WeightError(`${i + 1}번째 행: ${e.message}`);
      throw e;
    }
  });
  const known: WeightMasterInput[] = await masters(sql);
  const fresh: WeightMasterInput[] = [];
  // Prefer verified mappings and never overwrite a pending/disabled mapping.
  rows.sort((a, b) => Number(hasWeightMasterLocation(b)) - Number(hasWeightMasterLocation(a)));
  for (const m of rows) {
    const located = hasWeightMasterLocation(m);
    const duplicate = known.some((k) =>
      k.itemCode === m.itemCode && (
        (located && k.centerCode === m.centerCode && k.siteCode === m.siteCode) ||
        (k.siteName.trim().toLowerCase() === m.siteName.toLowerCase() &&
          (!hasWeightMasterLocation(k) ||
            (!located && (!m.centerCode || m.centerCode === k.centerCode) &&
              (!m.siteCode || m.siteCode === k.siteCode))))
      )
    );
    if (!duplicate) {
      known.push(m);
      fresh.push(m);
    }
  }
  return { masters: await insertMasters(sql, fresh), skipped: rows.length - fresh.length };
}
async function updateContacts(sql: Tx, input: unknown) {
  const { groupKey, members, recipientName, recipient, ccRecipients } = fields(input);
  if (typeof groupKey !== "string" || !groupKey || !Array.isArray(members) || !members.length) {
    throw new WeightError("수정할 묶음과 연결된 사업장을 확인해주세요.");
  }
  if (!Array.isArray(ccRecipients)) {
    throw new WeightError("참조인 목록을 확인해주세요. 참조인이 없으면 빈 목록으로 저장해주세요.");
  }
  const versions = new Map<string, number>();
  for (const member of members) {
    const { id, version } = versioned(fields(member));
    if (versions.has(id)) throw new WeightError("같은 기준정보가 중복되었습니다.");
    versions.set(id, version);
  }
  // The transaction advisory lock covers membership changes as well as edits.
  const group = groupWeightMasters(await masters(sql)).find((g) => g.key === groupKey);
  if (!group || group.masters.length !== versions.size || group.masters.some((m) => versions.get(m.id) !== m.version)) {
    stale("묶음의 연결 사업장 또는 기준정보가 변경되었습니다. 화면을 새로고침한 뒤 다시 일괄 수정해주세요.");
  }
  const source = group.representative;
  const next = normalizeWeightMaster({ ...source, recipientName, recipient, ccRecipients }, {
    allowMissingLocation: true,
  });
  if (sameWeightRecipients(source, next)) return group.masters;
  const rows = await sql<MasterRow[]>`update welstory_private.weight_masters set
    ${sql(contactValues(next))}, version=version+1, updated_at=now()
    where id in ${sql([...versions.keys()])} returning *`;
  if (rows.length !== group.masters.length) stale();
  return rows.map(readMaster);
}
async function setMasterActive(sql: Tx, body: Body) {
  const { id, version } = versioned(body);
  if (typeof body.active !== "boolean") throw new WeightError("기준정보 상태를 확인해주세요.");
  const [current] = await sql<
    MasterRow[]
  >`select * from welstory_private.weight_masters where id=${id} and version=${version} for update`;
  if (!current) stale();
  if (body.active && !hasWeightMasterLocation(readMaster(current))) {
    throw new WeightError("센터와 사업장 코드를 완성한 뒤 사용을 시작해주세요.");
  }
  const [row] = await sql<MasterRow[]>`update welstory_private.weight_masters set
    active=${Number(body.active)}, version=version+1, updated_at=now()
    where id=${id} and version=${version} returning *`;
  if (!row) stale();
  return readMaster(row);
}

function historyWhere(sql: Tx, filter: unknown = {}) {
  const { from = "", to = "", company = "", item = "" } = fields(filter);
  if ((from !== "" && !isDispatchDate(from)) || (to !== "" && !isDispatchDate(to)) || (from && to && from > to)) {
    throw new WeightError("입고일 검색 기간을 확인해주세요.");
  }
  function term(value: unknown) {
    if (typeof value !== "string" || value.length > 100 || hasControl(value)) {
      throw new WeightError("업체와 품목 검색어는 각각 100자 이내로 입력해주세요.");
    }
    return value.toLowerCase().replace(/\s+/g, "");
  }
  const site = term(company), product = term(item);
  if (!from && !to && !site && !product) return sql``;

  // Match one saved item, even when a single mail covers several sites or arrival dates.
  // ISO arrival dates are local dates. The mail timestamp is only used for ordering.
  return sql`where exists (
    select 1 from jsonb_array_elements(items::jsonb) as line
    where true
    ${from ? sql`and line->>'date' >= ${from}` : sql``}
    ${to ? sql`and nullif(line->>'date','') <= ${to}` : sql``}
    ${site ? sql`and (
      strpos(lower(regexp_replace(line->>'siteName','[[:space:]]+','','g')), ${site}) > 0 or
      strpos(lower(regexp_replace(line->>'siteCode','[[:space:]]+','','g')), ${site}) > 0
    )` : sql``}
    ${product ? sql`and (
      strpos(lower(regexp_replace(line->>'itemName','[[:space:]]+','','g')), ${product}) > 0 or
      strpos(lower(regexp_replace(line->>'itemCode','[[:space:]]+','','g')), ${product}) > 0
    )` : sql``}
  )`;
}

async function list(sql: Tx, page: unknown = 0, filter?: unknown) {
  if (typeof page !== "number" || !Number.isInteger(page) || page < 0 || page > 10000) {
    throw new WeightError("조회 페이지를 확인해주세요.");
  }
  const historyFilter = historyWhere(sql, filter);
  const drafts = await sql<
    DraftRow[]
  >`select * from welstory_private.weight_adjustments where status in ('draft','failed')
      order by updated_at desc, id desc limit 100`;
  const history = await sql<AttemptRow[]>`select * from welstory_private.weight_mail_attempts
      ${historyFilter}
      order by created_at desc, id desc limit 51 offset ${page * 50}`;
  return {
    drafts: drafts.map(draft),
    history: history.slice(0, 50).map(attempt),
    hasMore: history.length > 50,
    masters: await masters(sql),
  };
}

async function saveDraft(sql: Tx, body: Body, canImport: boolean) {
  // The browser supplies measurements and selected master IDs. The current
  // server-side master determines contacts, locations, items and subject.
  const catalog = await masters(sql);
  const input = applyWeightMasters(normalizeWeightInput(body.input), catalog);
  await validateDispatch(sql, input, catalog, canImport, body.id == null ? undefined : versioned(body).id);
  const values = { ...contactValues(input), subject: input.subject, items: JSON.stringify(input.items) };
  if (body.id == null) {
    const [row] = await sql<DraftRow[]>`insert into welstory_private.weight_adjustments
      ${sql({ id: crypto.randomUUID(), ...values, status: "draft" })} returning *`;
    return draft(row);
  }
  const { id, version } = versioned(body);
  const [row] = await sql<DraftRow[]>`update welstory_private.weight_adjustments set
    ${sql(values)}, status='draft', version=version+1, updated_at=now()
    where id=${id} and version=${version} and status in ('draft','failed') returning *`;
  if (!row) stale("다른 화면에서 변경되었거나 이미 발송한 요청입니다. 목록을 새로고침해주세요.");
  return draft(row);
}

async function begin(sql: Tx, body: Body, canImport: boolean) {
  const { id, version } = versioned(body);
  const [before] = await sql<DraftRow[]>`select * from welstory_private.weight_adjustments
    where id=${id} and version=${version} and status in ('draft','failed') for update`;
  if (!before) stale("이미 발송 중이거나 변경된 요청입니다. 전송이력을 확인해주세요.");
  const snapshot = normalizeWeightInput(draft(before), true);
  const catalog = await masters(sql);
  const current = applyWeightMasters(snapshot, catalog);
  await validateDispatch(sql, current, catalog, canImport, id);
  const keys = ["centerCode", "siteCode", "siteName", "itemCode", "itemName", "request"] as const;
  if (
    !sameWeightRecipients(current, snapshot) || current.subject !== snapshot.subject ||
    current.items.some((item, n) => keys.some((key) => item[key] !== snapshot.items[n][key]))
  ) {
    stale("기준정보가 변경되었습니다. 초안을 다시 저장한 뒤 발송해주세요.");
  }
  const attemptId = crypto.randomUUID();
  const [row] = await sql<DraftRow[]>`update welstory_private.weight_adjustments set
    status='sending', last_attempt_id=${attemptId}, version=version+1, updated_at=now()
    where id=${id} and version=${version} returning *`;
  // One commit creates the immutable outgoing snapshot and locks the draft.
  await sql`insert into welstory_private.weight_mail_attempts
      (id, adjustment_id, recipient, recipient_name, cc_name, cc, cc_recipients, subject, items, status)
    select ${attemptId}, id, recipient, recipient_name, cc_name, cc, cc_recipients, subject, items, 'sending'
      from welstory_private.weight_adjustments where id=${id}`;
  return { document: draft(row), attemptId };
}

async function getAttempt(sql: Tx, id: unknown) {
  if (!isWeightId(id)) throw new WeightError("전송이력을 확인해주세요.");
  const [row] = await sql<AttemptRow[]>`select * from welstory_private.weight_mail_attempts where id=${id}`;
  if (!row) throw new WeightError("전송이력을 찾을 수 없습니다.", 404);
  const [doc] = await sql<DraftRow[]>`select * from welstory_private.weight_adjustments where id=${row.adjustment_id}`;
  return { document: doc ? draft(doc) : null, attempt: attempt(row) };
}
async function finish(sql: Tx, body: Body) {
  const { id, status, messageId = null, error = "" } = body;
  if (
    !isWeightId(id) || typeof status !== "string" || !["sent", "failed", "sending", "unknown"].includes(status) ||
    (messageId !== null && typeof messageId !== "string") || typeof error !== "string"
  ) {
    throw new WeightError("메일 발송 결과를 확인해주세요.");
  }
  // A late response must never unlock a sent request or overwrite a newer retry.
  const changed = await sql`update welstory_private.weight_mail_attempts set status=${status},
    message_id=${messageId}, error_message=${error}, updated_at=now()
    where id=${id} and status in ('sending','unknown') returning adjustment_id`;
  if (changed.length) {
    await sql`update welstory_private.weight_adjustments set status=${status}, version=version+1, updated_at=now()
      where id=${changed[0].adjustment_id} and last_attempt_id=${id} and status in ('sending','unknown')`;
  }
  return getAttempt(sql, id);
}

// 'begin', 'attempt' and 'finish' are private transport operations. The HTTP
// entrypoint must not accept them as client actions.
export type WeightResult = {
  masters?: WeightMaster[];
  master?: WeightMaster;
  drafts?: WeightDocument[];
  history?: WeightAttempt[];
  hasMore?: boolean;
  skipped?: number;
  document?: WeightDocument | null;
  attemptId?: string;
  attempt?: WeightAttempt;
  ok?: boolean;
};
export async function act(sql: Tx, body: Body, canImport = false): Promise<WeightResult> {
  try {
    switch (body.action) {
      case "list":
        return await list(sql, body.page, body.historyFilter);
      case "saveMasterSites":
        return { masters: await saveMasterSites(sql, body.input) };
      case "importMasterRows":
        return await importMasters(sql, body.input);
      case "updateMasterGroupContacts":
        return { masters: await updateContacts(sql, body.input) };
      case "saveMaster":
        return { master: await saveMaster(sql, body) };
      case "setMasterActive":
        return { master: await setMasterActive(sql, body) };
      case "deleteMaster": {
        const { id, version } = versioned(body);
        const deleted = await sql`delete from welstory_private.weight_masters where id=${id} and version=${version}`;
        if (!deleted.count) stale();
        return { ok: true };
      }
      case "save":
        return { document: await saveDraft(sql, body, canImport) };
      case "delete": {
        const { id, version } = versioned(body);
        const deleted = await sql`delete from welstory_private.weight_adjustments
           where id=${id} and version=${version} and status='draft' and last_attempt_id is null`;
        if (!deleted.count) stale("발송이력이 없는 작성 중 초안만 삭제할 수 있습니다.");
        return { ok: true };
      }
      case "begin":
        return await begin(sql, body, canImport);
      case "finish":
        return await finish(sql, body);
      case "attempt":
        return await getAttempt(sql, body.id);
      default:
        throw new WeightError("지원하지 않는 요청입니다.");
    }
  } catch (e) {
    if ((e as { code?: string })?.code === "23505") {
      stale(
        "같은 센터·사업장 코드·품목코드가 이미 등록되어 있습니다. 중복 항목을 제외하거나 기존 항목을 수정해주세요.",
      );
    }
    throw e;
  }
}
