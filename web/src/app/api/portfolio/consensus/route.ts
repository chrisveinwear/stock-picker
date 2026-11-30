import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { researchReports } from "@/db/schema";
import { desc } from "drizzle-orm";
import { reportFairValueAud } from "@/lib/report-currency";
import { reportThresholdDecision, VERIFIED_REPORT_SOURCE } from "@/lib/verified-report";
import { getLatestReport } from "@/lib/report-store";

export const dynamic = "force-dynamic";

// The latest sourced report supplies either decision levels or its withholding reason.
export type PortfolioConsensus = {
  ticker: string;
  reportDate: string;
  verdict: string | null;
  thresholdWithheldReason: string | null;
  consensusBuyBelow: number | null;
  consensusSellAbove: number | null;
  lenses: { name: string; buyBelow: number; fairValue?: number; sellAbove: number }[];
  fairValue: number | null;
  intrinsicValueLow: number | null;
  intrinsicValueHigh: number | null;
};

export async function GET() {
  try {
    const db = getDb();
    const rows = db
      .select()
      .from(researchReports)
      .orderBy(desc(researchReports.reportDate), desc(researchReports.id))
      .all();

    if (!rows.length) return NextResponse.json({});

    // Keep only the most recent report per ticker.
    const latestByTicker: Record<string, (typeof rows)[number]> = {};
    for (const r of rows) {
      const cur = latestByTicker[r.ticker];
      if (!cur || r.reportDate > cur.reportDate) latestByTicker[r.ticker] = r;
    }

    const result: Record<string, PortfolioConsensus> = {};
    for (const [ticker, r] of Object.entries(latestByTicker)) {
      const fm = getLatestReport(ticker)?.frontmatter;
      if (r.generatedBy !== VERIFIED_REPORT_SOURCE) continue;
      const {thresholds, reason} = reportThresholdDecision(r, fm);
      const matched = fm?.ticker === r.ticker && fm.reportDate === r.reportDate && !fm.archiveIdentityWarning &&
        fm.generatedBy === VERIFIED_REPORT_SOURCE && (fm.valuationRunId ?? null) === (r.valuationRunId ?? null);
      const fairValue = matched ? reportFairValueAud(fm, 1).fairValue : null;
      const lenses = thresholds ? [{ name: "Valuation model", ...thresholds, fairValue: fairValue ?? undefined }] : [];

      result[ticker] = {
        ticker,
        reportDate: r.reportDate,
        verdict: matched ? r.verdict : null,
        thresholdWithheldReason: reason,
        consensusBuyBelow: thresholds?.buyBelow ?? null,
        consensusSellAbove: thresholds?.sellAbove ?? null,
        lenses,
        fairValue: fairValue ?? null,
        intrinsicValueLow: matched ? r.intrinsicValueLow : null,
        intrinsicValueHigh: matched ? r.intrinsicValueHigh : null,
      };
    }

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
