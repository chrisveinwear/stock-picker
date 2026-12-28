import { trustedReportThresholds, VERIFIED_REPORT_SOURCE } from "./verified-report";
import { converted } from "./fx";
import { marginOfSafetyPct } from "./mos";
import { reportAmounts, type FairValueBasis } from "./report-currency";
import { getReportsByTicker } from "./report-store";
/**
 * Report history — the persistent memory layer.
 *
 * Every research report already accumulates as a dated row in `research_reports`
 * (the generate route never overwrites a different date). This module turns that
 * accumulated series into (a) prompt context so each new report is aware of how
 * the thesis and valuation have evolved, and (b) a material-change detector that
 * feeds the alert log.
 */
import { getDb } from "@/db";
import { researchReports } from "@/db/schema";
import { eq, desc } from "drizzle-orm";

export type ReportSnapshot = {
  reportDate: string;
  generatedBy?: string | null;
  verdict: string | null;
  fairValue?: number | null;
  valuationRunId?: string | null;
  fairValueBasis?: FairValueBasis;
  intrinsicValueLow: number | null;
  intrinsicValueHigh: number | null;
  marginOfSafety: number | null;
  buyBelow: number | null;
  sellAbove: number | null;
};

/** Prior reports for a ticker, newest first, optionally excluding a given date. */
export async function getReportHistory(
  ticker: string,
  opts?: { limit?: number; excludeDate?: string }
): Promise<ReportSnapshot[]> {
  const db = getDb();
  const rows = await db
    .select({
      reportDate: researchReports.reportDate,
      generatedBy: researchReports.generatedBy,
      verdict: researchReports.verdict,
      fairValue: researchReports.fairValue,
      valuationRunId: researchReports.valuationRunId,
      intrinsicValueLow: researchReports.intrinsicValueLow,
      intrinsicValueHigh: researchReports.intrinsicValueHigh,
      marginOfSafety: researchReports.marginOfSafety,
      buyBelow: researchReports.buyBelow,
      sellAbove: researchReports.sellAbove,
    })
    .from(researchReports)
    .where(eq(researchReports.ticker, ticker))
    .orderBy(desc(researchReports.reportDate));

  const filtered = opts?.excludeDate
    ? rows.filter((r) => r.reportDate !== opts.excludeDate)
    : rows;
  return opts?.limit ? filtered.slice(0, opts.limit) : filtered;
}

export async function getReportHistoryAud(ticker: string): Promise<ReportSnapshot[]> {
  const rows = await getReportHistory(ticker);
  const files = getReportsByTicker(ticker);
  return Promise.all(rows.map(async row => {
    const fm = files.find(f => (f.frontmatter.reportDate ?? f.frontmatter.date ?? f.filePath.slice(-13, -3)) === row.reportDate)?.frontmatter;
    const matched = fm && !fm.archiveIdentityWarning &&
      (row.generatedBy === VERIFIED_REPORT_SOURCE) === (fm.generatedBy === VERIFIED_REPORT_SOURCE) &&
      (row.valuationRunId ?? null) === (fm.valuationRunId ?? null);
    const amounts = matched ? await reportAmounts(fm, row.reportDate) : null;
    const rate = amounts?.rate ?? null;
    const thresholds = trustedReportThresholds({ ...row, ticker, generatedBy: row.generatedBy ?? null }, fm, row.reportDate);
    const fairValue = amounts?.fairValue ?? null;
    return { ...row, fairValue, fairValueBasis: amounts?.fairValueBasis ?? null,
      marginOfSafety: amounts?.spot != null ? marginOfSafetyPct(fairValue, amounts.spot)
        : amounts?.fairValueBasis === "legacy range" ? row.marginOfSafety : null,
      intrinsicValueLow: converted(row.intrinsicValueLow, rate),
      intrinsicValueHigh: converted(row.intrinsicValueHigh, rate),
      buyBelow: thresholds?.buyBelow ?? null, sellAbove: thresholds?.sellAbove ?? null };
  }));
}

/**
 * Render prior reports as a compact "Historical Context" block for the prompt.
 * Returns "" when there's no history, so callers can append unconditionally.
 */
export function formatHistoryForPrompt(ticker: string, history: ReportSnapshot[]): string {
  if (!history.length) return "";

  const lines = history.map((h) => {
    const fv = h.fairValue;
    const parts = [
      h.reportDate,
      h.verdict ? `verdict=${h.verdict}` : null,
      fv != null ? `${h.fairValueBasis === "legacy range" ? "legacyRangeReference" : "fairValue"}=${fv.toFixed(2)}` : null,
      h.intrinsicValueLow != null && h.intrinsicValueHigh != null
        ? `IV=${h.intrinsicValueLow}–${h.intrinsicValueHigh}`
        : null,
      h.buyBelow != null ? `buyBelow=${h.buyBelow}` : null,
      h.sellAbove != null ? `sellAbove=${h.sellAbove}` : null,
      h.marginOfSafety != null ? `MOS=${h.marginOfSafety}%` : null,
    ].filter(Boolean);
    return `- ${parts.join(" · ")}`;
  });

  return `\n\n## Historical Context — prior reports for ${ticker} (AUD)

These are this asset's own previous research reports (newest first). Treat them as institutional memory: note how the verdict, fair value and margin of safety have drifted, comment explicitly on any change in your thesis versus the last report, and explain whether the change in fair value is justified by new fundamentals or is just estimate noise.

${lines.join("\n")}`;
}

export type MaterialChange = {
  kind: "verdict_change" | "fv_change";
  detail: string;
  previousFairValue: number | null;
  newFairValue: number | null;
  changePct: number | null; // signed % change in fair value
};

/** % move in fair value beyond which we consider it material. */
export const FV_MATERIAL_PCT = 10;

/**
 * Compare a freshly-generated report against the previous one and return any
 * material changes worth alerting on (verdict flip, or fair value move ≥ threshold).
 */
export function detectMaterialChange(
  prev: ReportSnapshot | null,
  curr: {
    verdict?: string | null;
    modelFairValue?: number | null;
  },
  opts?: { fvThresholdPct?: number }
): MaterialChange[] {
  if (!prev) return []; // first ever report — nothing to compare against
  const threshold = opts?.fvThresholdPct ?? FV_MATERIAL_PCT;
  const changes: MaterialChange[] = [];

  const prevFv = prev.fairValueBasis === "legacy range" ? null : prev.fairValue ?? null;
  const newFv = curr.modelFairValue ?? null;

  if (prev.verdict && curr.verdict && prev.verdict !== curr.verdict) {
    changes.push({
      kind: "verdict_change",
      detail: `Verdict changed ${prev.verdict} → ${curr.verdict}`,
      previousFairValue: prevFv,
      newFairValue: newFv,
      changePct: prevFv && newFv ? ((newFv - prevFv) / prevFv) * 100 : null,
    });
  }

  if (prevFv != null && newFv != null && prevFv !== 0) {
    const pct = ((newFv - prevFv) / prevFv) * 100;
    if (Math.abs(pct) >= threshold) {
      changes.push({
        kind: "fv_change",
        detail: `Fair value ${pct >= 0 ? "up" : "down"} ${Math.abs(pct).toFixed(1)}% (${prevFv.toFixed(2)} → ${newFv.toFixed(2)})`,
        previousFairValue: prevFv,
        newFairValue: newFv,
        changePct: pct,
      });
    }
  }

  return changes;
}

/** Full fair-value / verdict time series for a ticker, oldest first (for charting). */
export async function getFairValueSeries(ticker: string) {
  return (await getReportHistoryAud(ticker))
    .map((h) => ({
      date: h.reportDate,
      verdict: h.verdict,
      fairValue: h.fairValue ?? null,
      fairValueBasis: h.fairValueBasis,
      intrinsicValueLow: h.intrinsicValueLow,
      intrinsicValueHigh: h.intrinsicValueHigh,
      buyBelow: h.buyBelow,
      sellAbove: h.sellAbove,
      marginOfSafety: h.marginOfSafety,
    }))
    .reverse();
}
