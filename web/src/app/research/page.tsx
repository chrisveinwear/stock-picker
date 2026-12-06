import { trackedSymbol } from "@/lib/tracked-symbol";
import { VERIFIED_REPORT_SOURCE } from "@/lib/verified-report";
import { listReports, readReport } from "@/lib/report-store";
import { getDb } from "@/db";
import { researchReports } from "@/db/schema";
import { reportAmounts } from "@/lib/report-currency";
import { getQuote } from "@/lib/yahoo-finance";
import { marginOfSafetyPct } from "@/lib/mos";
import { desc } from "drizzle-orm";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import Link from "next/link";
import CommentaryPicker from "./CommentaryPicker";
import RequestResearchButton from "./RequestResearchButton";
import MorningstarImportButton from "./MorningstarImportButton";
import RegenerateReportButton from "./RegenerateReportButton";
import RegenerateAllButton from "./RegenerateAllButton";
import DeleteReportButton from "./DeleteReportButton";

import { METAL_TICKERS as METALS } from "@/lib/metal-tickers";

export const dynamic = "force-dynamic";

const verdictStyles: Record<string, string> = {
  buy: "bg-emerald-900 text-emerald-300",
  watch: "bg-amber-900 text-amber-300",
  avoid: "bg-red-900 text-red-300",
  hold: "bg-blue-900 text-blue-300",
};

export default async function ResearchPage() {
  // Merge DB metadata with filesystem reports
  const db = getDb();
  const dbReports = db.select().from(researchReports).orderBy(desc(researchReports.reportDate)).all();
  const fsReports = listReports();

  // Build unified list — prefer DB metadata, fall back to frontmatter
  const allTickers = new Set([
    ...dbReports.map((r) => r.ticker),
    ...fsReports.map((r) => r.ticker),
  ]);

  const reportsByTicker = (await Promise.all(Array.from(allTickers).map(async (ticker) => {
    const db = dbReports.filter((r) => r.ticker === ticker)[0];
    // Classify from the newest report with REAL frontmatter — error stubs (a
    // 73-byte 401 message once became GOLD's latest file) carry no `commodity`
    // field and silently reclassified metals as stocks, so Regenerate then ran
    // the equity pipeline against the GOLD.AX ETF instead of physical gold.
    const fsCandidates = fsReports.filter((r) => r.ticker === ticker);
    const fs = fsCandidates[0];
    let report = null;
    for (const candidate of fsCandidates) {
      const parsed = readReport(candidate.filePath);
      if (parsed && (parsed.frontmatter.generatedBy === VERIFIED_REPORT_SOURCE || parsed.frontmatter.verdict != null || parsed.frontmatter.commodity != null)) {
        report = parsed;
        break;
      }
    }
    // Report type drives regeneration: a `commodity` frontmatter field marks a
    // commodity/metal report; a bare metal-name ticker (GOLD, SILVER…) is a
    // metal even if no valid report survives; everything else is an equity.
    const commodity = report?.frontmatter.commodity?.toString().toLowerCase();
    const type: "stock" | "metal" | "commodity" = commodity
      ? (METALS.has(commodity) ? "metal" : "commodity")
      : METALS.has(ticker.toLowerCase())
      ? "metal"
      : "stock";
    const companyName = db?.companyName ?? report?.frontmatter.company ?? report?.frontmatter.companyName ?? null;
    const archiveWarning = report?.frontmatter.archiveIdentityWarning;
    const refreshable = trackedSymbol(ticker) === ticker && !archiveWarning;
    const amounts = report ? await reportAmounts(report.frontmatter, fs?.date) : null;
    const intrinsicValueLow = archiveWarning ? null : amounts?.low ?? null;
    const intrinsicValueHigh = archiveWarning ? null : amounts?.high ?? null;
    let price = amounts?.spot ?? null;
    if (refreshable && !commodity && report?.frontmatter.generatedBy !== VERIFIED_REPORT_SOURCE) {
      try { price = (await getQuote(ticker)).lastPrice; } catch {}
    }
    const mos = marginOfSafetyPct(amounts?.fairValue, price);

    const integrityFlags = Array.isArray(report?.frontmatter.integrityFlags)
      ? (report.frontmatter.integrityFlags as string[])
      : [];

    return {
      ticker,
      companyName,
      type,
      generatedBy: db?.generatedBy ?? report?.frontmatter.generatedBy ?? null,
      integrityFlags, refreshable, archiveWarning: typeof archiveWarning === "string" ? archiveWarning : null,
      verdict: archiveWarning ? null : db?.verdict ?? report?.frontmatter.verdict ?? null,
      reportDate: db?.reportDate ?? fs?.date ?? null,
      thresholdWithheldReason: typeof report?.frontmatter.thresholdWithheldReason === "string" ? report.frontmatter.thresholdWithheldReason : null,
      intrinsicValueLow,
      intrinsicValueHigh,
      mos, fairValue: amounts?.fairValue ?? null, fairValueBasis: amounts?.fairValueBasis,
    };
  }))).sort((a, b) => (b.reportDate ?? "").localeCompare(a.reportDate ?? ""));

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Research Reports</h1>
          <p className="text-zinc-400 text-sm mt-1">Buffett-style analysis on ASX stocks, metals & commodities</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Badge className="bg-zinc-800 text-zinc-300">{reportsByTicker.length} reports</Badge>
          <a
            href="/api/morningstar/template"
            download
            title="Download an Excel template with the columns the Morningstar import expects — fill it in and upload it with Import Morningstar"
            className={`${buttonVariants({ variant: "outline" })} border-zinc-700 text-zinc-300 text-sm`}
          >
            ⤓ Template
          </a>
          <MorningstarImportButton />
          <RegenerateAllButton
            targets={reportsByTicker.filter(r => r.refreshable).map((r) => ({ ticker: r.ticker, type: r.type, name: r.companyName }))}
          />
          <RequestResearchButton />
        </div>
      </div>

      <CommentaryPicker />

      {reportsByTicker.length === 0 ? (
        <Card className="bg-zinc-900 border-zinc-800">
          <CardContent className="pt-6">
            <p className="text-zinc-400 text-sm">Generate a report to see the latest sourced data and valuation.</p>
            <pre className="mt-3 text-xs bg-zinc-800 rounded p-3 text-zinc-300">
              Analyse ASX:CBA as Warren Buffett would
            </pre>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {reportsByTicker.map((r) => (
            <div key={r.ticker} className="relative group">
              <Link href={`/research/${encodeURIComponent(r.ticker)}`}>
                <div className="flex items-center justify-between p-4 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 transition-colors">
                  <div className="flex items-center gap-4">
                    <div>
                      <span className="font-semibold">{r.ticker}</span>
                      {r.companyName && <span className="text-zinc-400 text-sm ml-2">{r.companyName}</span>}
                    </div>
                    {r.verdict && (
                      <Badge className={`capitalize text-xs ${verdictStyles[r.verdict] ?? "bg-zinc-700 text-zinc-300"}`}>
                        {r.verdict}
                      </Badge>
                    )}
                    {r.generatedBy && (
                      <span
                        className="text-[10px] uppercase tracking-wide text-zinc-600"
                        title={`Generated by ${r.generatedBy}`}
                      >
                        {r.generatedBy === VERIFIED_REPORT_SOURCE ? "Sourced model" : String(r.generatedBy).includes("nemotron")
                          ? "Nemotron"
                          : String(r.generatedBy).toLowerCase().includes("claude")
                          ? "Claude"
                          : String(r.generatedBy).split(":")[0]}
                      </span>
                    )}
                    {r.thresholdWithheldReason && <Badge title={r.thresholdWithheldReason} className="bg-zinc-800 text-zinc-300">{r.fairValue == null ? "Valuation withheld" : "Thresholds withheld"}</Badge>}
                    {r.archiveWarning && <Badge title={r.archiveWarning} className="bg-red-950 text-red-300">Instrument mismatch</Badge>}
                    {r.integrityFlags.length > 0 && (
                      <Badge
                        className="bg-red-950 text-red-400 text-[10px]"
                        title={`Integrity validation flagged:\n${r.integrityFlags.join("\n")}`}
                      >
                        ⚠ unverified data
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-6 text-sm text-zinc-400">
                    {r.fairValue != null && <span>{r.fairValueBasis === "legacy range" ? "Legacy reference" : "Fair value"} A${r.fairValue.toFixed(2)}</span>}
                    {r.intrinsicValueLow != null && r.intrinsicValueHigh != null && (
                      <span>IV A${r.intrinsicValueLow.toFixed(2)}–A${r.intrinsicValueHigh.toFixed(2)}</span>
                    )}
                    {r.mos != null && (
                      <span className={r.mos >= 30 ? "text-emerald-400" : r.mos < 0 ? "text-red-400" : ""}>
                        {r.mos.toFixed(0)}% MOS
                      </span>
                    )}
                    {r.reportDate && <span className="text-zinc-500">{r.reportDate}</span>}
                    {r.refreshable && <RegenerateReportButton ticker={r.ticker} type={r.type} name={r.companyName} />}
                    <DeleteReportButton ticker={r.ticker} />
                  </div>
                </div>
              </Link>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
