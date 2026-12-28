/**
 * Buy thresholds for reports the alerts code does not evaluate.
 *
 * getResearchAlerts() only covers tracked names (watch list, holdings, metal
 * positions). A report for anything else, such as COPPER when no copper is
 * held, used to reach /entry with no threshold and fall back to fair value
 * less 30% even though the report carries a code-stamped one. This applies the
 * same decision the alerts use (reportThresholdDecision) to those reports.
 */
import { desc } from "drizzle-orm";
import type { getDb } from "@/db";
import { researchReports } from "@/db/schema";
import type { ReportFrontmatter } from "../report-store";
import { reportThresholdDecision } from "../verified-report";
import type { EntryThreshold } from "./entry";

type Row = Parameters<typeof reportThresholdDecision>[0];

/** Decision for one report, from the newest stored row for its ticker. */
export function entryThresholdFor(rows: Row[], ticker: string, fm: ReportFrontmatter, asOf?: string): EntryThreshold | null {
  const row = rows.find(r => r.ticker === ticker);
  if (!row) return null;
  const decision = reportThresholdDecision(row, fm, asOf);
  return decision.thresholds
    ? { buyBelow: decision.thresholds.buyBelow, confidence: decision.confidence, note: decision.reason, withheldReason: null }
    : { buyBelow: null, confidence: null, note: null, withheldReason: decision.reason };
}

export async function reportThresholdLookup(db: ReturnType<typeof getDb>) {
  const rows = await db.select().from(researchReports)
    .orderBy(desc(researchReports.reportDate), desc(researchReports.id));
  return (ticker: string, fm: ReportFrontmatter) => entryThresholdFor(rows, ticker, fm);
}
