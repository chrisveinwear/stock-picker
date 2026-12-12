import { converted, getReferenceRate } from "@/lib/fx";
import { getAllLatestMorningstar } from "@/lib/morningstar";
import { reportAmounts } from "@/lib/report-currency";
import { listReports, readReport } from "@/lib/report-store";
import { getResearchAlerts, type ResearchAlert } from "@/lib/research-alerts";
import { buildEntryRows, morningstarView, type ReportRef } from "@/lib/screener/entry";
import { getObservedQuote } from "@/lib/yahoo-finance";
import { getDb } from "@/db";
import { reportThresholdLookup } from "@/lib/screener/report-thresholds";
import EntryTable from "./EntryTable";

export const dynamic = "force-dynamic";

async function livePrice(ticker: string): Promise<number | null> {
  const quote = await getObservedQuote(ticker);
  if (!quote) return null;
  if (quote.currency === "AUD") return quote.price;
  const fx = await getReferenceRate(quote.currency);
  return converted(quote.price, fx?.rate ?? null);
}

export default async function EntryPage() {
  const now = new Date();
  // listReports is newest first, so the first file seen per ticker is its current report.
  const reports: ReportRef[] = [];
  const seen = new Set<string>();
  for (const file of listReports()) {
    if (seen.has(file.ticker)) continue;
    seen.add(file.ticker);
    const report = readReport(file.filePath);
    if (report) reports.push({ ticker: file.ticker, date: file.date, frontmatter: report.frontmatter });
  }

  let alerts: ResearchAlert[] = [];
  let alertsError: string | null = null;
  try { alerts = await getResearchAlerts(); }
  catch (err) { alertsError = err instanceof Error ? err.message : String(err); }

  const rows = await buildEntryRows({
    reports, alerts, amounts: reportAmounts, livePrice, today: now,
    threshold: reportThresholdLookup(getDb()),
  });
  const morningstar = morningstarView(getAllLatestMorningstar(), now);
  const atEntry = rows.filter(r => r.fallToEntryPct != null && r.fallToEntryPct <= 0).length;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Entry Prices</h1>
        <p className="mt-1 max-w-3xl text-sm text-zinc-400">
          Every instrument with a current research report, ordered by how far its price must fall to become a buy.
          Entry is the model&rsquo;s buy threshold where one is published, otherwise fair value less the 30% margin of safety.
        </p>
      </div>

      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
        <span className="text-zinc-400">{rows.length} instruments · {atEntry} at or below entry</span>
        <span className={morningstar.stale || !morningstar.latestAsOf ? "text-amber-400" : "text-zinc-400"}>
          {morningstar.message}{morningstar.stale ? " Price to fair value moves with the share price, so treat it as out of date." : ""}
        </span>
        {alertsError && <span className="text-amber-400">Buy thresholds could not be loaded ({alertsError}); every entry price below is fair value less 30%.</span>}
      </div>

      {rows.length === 0
        ? <p className="rounded-lg border border-zinc-800 bg-zinc-900 p-6 text-sm text-zinc-400">No research reports yet. Request one from the Research or Screener page.</p>
        : <EntryTable rows={rows} morningstar={morningstar.byTicker} />}
    </div>
  );
}
