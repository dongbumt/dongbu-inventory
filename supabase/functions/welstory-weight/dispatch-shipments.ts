import type postgres from "npm:postgres@3.4.7";
import { type ShipmentCandidate, weightCenters, WeightError, type WeightItem } from "./weight-adjustment.ts";
import type { WeightMaster } from "./weight-master.ts";

type Link = { product_id: string; product_name: string; memos?: string[] };
type Shipment = Omit<ShipmentCandidate, "used" | "manualOnly"> & {
  trader: string;
  productId: string;
};
type Target = Pick<WeightMaster, "centerCode" | "itemName" | "itemCode">;
const norm = (s: string) => (s || "").normalize("NFKC").replace(/\s/g, "").toUpperCase();
const productKey = (s: string) => norm(s).replace(/\((?:작업|분쇄육|다짐육)\)$/, "");
const country = (s: string) => norm(s).replace(/^(?:한국산?|국산|한우|한돈)$/, "국내").replace(/산$/, "");
const origins =
  /(?:국내|미국|호주|캐나다|독일|스페인|오스트리아|덴마크|네덜란드|칠레|멕시코|뉴질랜드|브라질|프랑스|폴란드|아일랜드|영국|벨기에|이탈리아|헝가리|수입)산/;

// Never infer a cut from a substring (후지 and 미후지 are separate products).
function orderProduct(name: string) {
  const body = norm(name).replace(/^\([^()]*\)/, "");
  if (body.startsWith("수입쇠고기,") && body.includes(",미티백립,")) return "미티백립";
  if (body.startsWith("한우우둔살,냉장,")) return "냉장우둔";
  return body.split(/[,(/]/)[0]
    .replace(/^수입/, "").replace(/^냉장우살치살$/, "냉장살치살")
    .replace(/^냉장우둔살$/, "냉장우둔")
    .replace(/^우(곱창|차돌양지|아롱사태)$/, "$1")
    .replace(/^돈(목전지|후지|미후지|미전지|삼겹살|항정살)$/, "$1")
    .replace(/^냉장돈미박삼겹$/, "냉장미박삼겹");
}

export function matchShipment(
  master: Target,
  links: Link[],
  t: Shipment,
  used: boolean,
): ShipmentCandidate | null {
  const center = weightCenters[master.centerCode];
  const trader = norm(t.trader).replace(/^삼성웰스토리/, "삼성");
  if (!center || (trader !== `삼성(${center}센터)` && trader !== `삼성${center}센터`)) return null;
  const name = norm(master.itemName);
  const expected = name.match(origins)?.[0];
  const origin = country(t.origin);
  if (expected && origin && (expected === "수입산" ? origin === "국내" : country(expected) !== origin)) return null;
  if (name.includes(",시몬,") && t.brand && !/시몬|SIMON/.test(norm(t.brand))) return null;
  const key = productKey(t.product);
  if (!key || !Number.isFinite(t.weight) || t.weight <= 0 || t.weight > 10000000) return null;
  const exact = links.filter((l) => l.product_id && l.product_id === t.productId);
  // The catalog can link raw meat while the shipment is its processed (작업) form.
  const matched = exact.length ? exact : links.filter((l) => productKey(l.product_name) === key);
  if (!matched.length && (links.length || orderProduct(name) !== key)) return null;
  const note = norm(t.note);
  const memoOk = !matched.length ||
    matched.some((l) => !l.memos?.length || l.memos.some((m) => norm(m) && note.includes(norm(m))));
  if (!memoOk && note) return null;
  const manualOnly = !memoOk || !!(expected && !origin) || (name.includes(",시몬,") && !t.brand);
  const { trader: _trader, productId: _id, ...candidate } = t;
  return { ...candidate, used, manualOnly };
}

// One posted ERP transaction is one selectable shipment, whether scanned or
// entered by hand. Do not add the underlying PDA events a second time.
export async function loadShipments(
  sql: postgres.TransactionSql,
  shipDate: string,
  targets: WeightMaster[],
  selectedIds?: string[],
  draftId?: string,
) {
  const codes = [...new Set(targets.map((m) => m.itemCode))];
  const catalog = await sql<{ code: string; links: Link[] }[]>`
    select code, links from welstory_private.catalog_items where code in ${sql(codes)}`;
  const byCode = new Map(catalog.map((c) => [c.code, c.links]));
  const usedRows = await sql`
    select jsonb_array_elements_text(i->'dispatchTxIds') as id
    from welstory_private.weight_adjustments a cross join lateral jsonb_array_elements(a.items::jsonb) i
    where i ? 'dispatchTxIds' and a.id::text <> ${draftId || ""}`;
  const used = new Set(usedRows.map((r) => r.id));
  // Same exclusions as Samsung delivery history. Lock only the chosen rows
  // when committing a draft or starting a send, never during a popup lookup.
  const txs = await sql<Shipment[]>`
    select t.id,t.trader,t.product,coalesce(t.lot,'') as lot,coalesce(t.origin,'') as origin,
      coalesce(t.raw->>'brand','') as brand,coalesce(nullif(t.raw->>'stockNote',''),t.note,'') as note,
      coalesce(nullif(t.raw->>'labelProductId',''),t.raw->>'productId','') as "productId",
      round(t.weight,2)::float8 as weight,
      case when t.raw->>'boxCount' ~ '^[0-9]{1,8}$' then (t.raw->>'boxCount')::int end as boxes
    from public.transactions t
    where t.date=${shipDate}::date and t.type='출고' and t.deleted_at is null and t.weight>0
      and t.is_prod_use is not true and t.is_prod_out is not true and nullif(t.prod_id,'') is null
      and t.raw->>'_isProdUse' is distinct from 'true' and t.raw->>'_isProdOut' is distinct from 'true'
      and nullif(t.raw->>'_prodId','') is null
      and nullif(t.raw->>'deletedAt','') is null and nullif(t.raw->>'_deletedAt','') is null
      and t.raw->>'_pdaProvisional' is distinct from 'true'
      and welstory_private.match_key(t.trader) like '삼성%'
      ${selectedIds ? sql`and t.id in ${sql(selectedIds)}` : sql``}
    order by t.id ${selectedIds ? sql`for share of t` : sql``}`;
  return new Map(targets.map((m) => {
    const candidates = txs.map((t) => matchShipment(m, byCode.get(m.itemCode) || [], t, used.has(t.id)))
      .filter((c): c is ShipmentCandidate => !!c);
    return [m.id, candidates];
  }));
}

export function verifyShipments(item: WeightItem, candidates: ShipmentCandidate[]) {
  let hundredths = 0;
  for (const id of item.dispatchTxIds || []) {
    const match = candidates.find((c) => c.id === id);
    if (match?.used) {
      throw new WeightError("다른 초안 또는 발송 내역에서 이미 사용한 출고 건입니다. 다시 조회해주세요.", 409);
    }
    if (!match) {
      throw new WeightError("선택한 출고내역이 변경되거나 삭제되었습니다. 출고요청서를 다시 불러와주세요.", 409);
    }
    hundredths += Math.round(match.weight * 100);
  }
  if (item.actual !== hundredths / 100) {
    throw new WeightError("선택한 출고 중량이 변경되었습니다. 출고요청서를 다시 불러와 실중량을 확인해주세요.", 409);
  }
}
