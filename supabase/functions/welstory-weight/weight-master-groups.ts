import { weightCcRecipients } from "./weight-adjustment.ts";
import type { WeightMaster } from "./weight-master.ts";

export type WeightMasterGroup = {
  key: string;
  representative: WeightMaster;
  masters: WeightMaster[];
};

export function groupWeightMasters(masters: readonly WeightMaster[]): WeightMasterGroup[] {
  const groups = new Map<string, WeightMasterGroup>();
  for (const master of masters) {
    // Match the mail composer: names are significant; CC order and address casing are not.
    const cc = weightCcRecipients(master).map((row) => JSON.stringify([row.address.toLowerCase(), row.name])).sort();
    const key = JSON.stringify([master.itemCode, master.itemName, master.recipientName, master.recipient, cc]);
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { key, representative: master, masters: [master] });
    } else {
      group.masters.push(master);
      if (!group.representative.active && master.active) group.representative = master;
    }
  }
  return [...groups.values()];
}
