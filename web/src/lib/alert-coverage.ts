// Kept free of server imports so client pages can use it.

/** Counts behind "N of M names have live thresholds (K provisional)". */
export function alertCoverage(rows: { buyBelow: number | null; sellAbove: number | null; thresholdConfidence: string | null }[]) {
  const live = rows.filter(r => r.buyBelow != null || r.sellAbove != null);
  return { total: rows.length, live: live.length, provisional: live.filter(r => r.thresholdConfidence === "provisional").length };
}
