import { getDb } from "@/db";
import { watchlist } from "@/db/schema";

export type ReportLike = {
  ticker: string;
  companyName?: string | null;
  fairValue: number | null;
}

/** Record a research valuation without copying report thresholds into manual targets. */
export function addReportToWatchlist(report: ReportLike): void {
  const db = getDb();

  db.insert(watchlist)
    .values({
      ticker: report.ticker,
      companyName: report.companyName ?? null,
      intrinsicValue: report.fairValue,
      whyWatching: "Auto-added from research report",
    })
    .onConflictDoUpdate({
      target: watchlist.ticker,
      set: {
        companyName: report.companyName ?? null,
        intrinsicValue: report.fairValue,
      },
    })
    .run();
}
