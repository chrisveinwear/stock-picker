/**
 * Loads distance-to-entry rows for every current report. Used by /entry and
 * by the weekly digest, so both show the same entry prices.
 */
import { getDb } from "@/db";
import { converted, getReferenceRate } from "../fx";
import { reportAmounts } from "../report-currency";
import { listReports, readReport } from "../report-store";
import type { ResearchAlert } from "../research-alerts";
import { getObservedQuote } from "../yahoo-finance";
import { buildEntryRows, type EntryRow, type ReportRef } from "./entry";
import { reportThresholdLookup } from "./report-thresholds";

async function livePrice(ticker: string): Promise<number | null> {
  const quote = await getObservedQuote(ticker);
  if (!quote) return null;
  if (quote.currency === "AUD") return quote.price;
  const fx = await getReferenceRate(quote.currency);
  return converted(quote.price, fx?.rate ?? null);
}

/** The newest report per ticker. listReports is newest first. */
export function currentReports(): ReportRef[] {
  const reports: ReportRef[] = [];
  const seen = new Set<string>();
  for (const file of listReports()) {
    if (seen.has(file.ticker)) continue;
    seen.add(file.ticker);
    const report = readReport(file.filePath);
    if (report) reports.push({ ticker: file.ticker, date: file.date, frontmatter: report.frontmatter });
  }
  return reports;
}

export async function loadEntryRows(alerts: ResearchAlert[], today = new Date(), reports = currentReports()): Promise<EntryRow[]> {
  return buildEntryRows({
    reports, alerts, amounts: reportAmounts, livePrice, today,
    threshold: await reportThresholdLookup(getDb()),
  });
}
