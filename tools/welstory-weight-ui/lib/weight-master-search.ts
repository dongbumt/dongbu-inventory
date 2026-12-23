import { weightCenters } from "./weight-adjustment";
import type { WeightMasterGroup } from "./weight-master-groups";
import type { WeightMaster } from "./weight-master";

const normalize = (value: string) => value.normalize("NFC").toLowerCase();
const searchTerms = (query: string) => normalize(query).trim().split(/\s+/u).filter(Boolean);

function matches(terms: string[], values: (string | undefined)[]) {
  const fields = values.map((value) => normalize(value ?? "").replace(/\s+/gu, ""));
  return terms.every((term) => fields.some((field) => field.includes(term)));
}

export function searchWeightMasters(masters: readonly WeightMaster[], query: string): WeightMaster[] {
  const terms = searchTerms(query);
  return masters.filter((master) => {
    if (!master.active) return false;
    if (!terms.length) return true;
    return matches(terms, [
      master.centerCode,
      weightCenters[master.centerCode],
      master.siteCode,
      master.siteName,
      master.itemCode,
      master.itemName,
      master.recipientName,
      master.recipient,
    ]);
  });
}

export function searchWeightMasterGroups(
  groups: readonly WeightMasterGroup[],
  query: string,
): { group: WeightMasterGroup; matchingSites: WeightMaster[] }[] {
  const terms = searchTerms(query);
  return groups.flatMap((group) => {
    if (!terms.length) return [{ group, matchingSites: group.masters }];
    const matchingSites = group.masters.filter((master) =>
      matches(terms, [
        master.itemCode,
        master.itemName,
        master.siteCode,
        master.siteName,
        master.recipientName,
        master.recipient,
      ]),
    );
    // Return the complete group so bulk edits still include every linked site.
    return matchingSites.length ? [{ group, matchingSites }] : [];
  });
}
