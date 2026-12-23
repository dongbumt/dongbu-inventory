export type WeightOpenInfo = { open_tracking: "enabled" | "disabled" | "unavailable"; first_open_at: string | null };
export type WeightOpenReceipt = { id: string; trackingEnabled: boolean; firstOpenAt: string | null };

export function weightOpenLabel(info: Partial<WeightOpenInfo>) {
  if (info.first_open_at) return "열람 감지";
  if (info.open_tracking === "enabled") return "미감지";
  if (info.open_tracking === "unavailable") return "조회 불가";
  return "미적용";
}
