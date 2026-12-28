import { trackedSymbol } from "@/lib/tracked-symbol";
import { VERIFIED_REPORT_SOURCE } from "@/lib/verified-report";
import { getReportsByTicker } from "@/lib/report-store";
import { getQuote } from "@/lib/yahoo-finance";
import { MDXRemote } from "next-mdx-remote/rsc";
import remarkGfm from "remark-gfm";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { notFound } from "next/navigation";
import Link from "next/link";
import DeleteReportButton from "../DeleteReportButton";
import PriceRangeChart from "@/components/PriceRangeChart";
import FairValueHistoryChart from "@/components/FairValueHistoryChart";
import ValuationCard from "@/components/ValuationCard";
import MorningstarCard from "@/components/MorningstarCard";
import { readValuationSidecar } from "@/lib/valuation/store";
import { reportAmounts } from "@/lib/report-currency";
import { FX_SOURCE } from "@/lib/fx";
import { marginOfSafetyPct } from "@/lib/mos";

export const dynamic = "force-dynamic";

const verdictStyles: Record<string, string> = {
  buy: "bg-emerald-900 text-emerald-300 border-emerald-700",
  watch: "bg-amber-900 text-amber-300 border-amber-700",
  avoid: "bg-red-900 text-red-300 border-red-700",
  hold: "bg-blue-900 text-blue-300 border-blue-700",
};

export default async function ReportPage({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker } = await params;
  const decodedTicker = decodeURIComponent(ticker);
  const reports = getReportsByTicker(decodedTicker);
  const latest = reports[0];

  if (!latest) notFound();

  const fm = latest.frontmatter;
  const mismatch = typeof fm.archiveIdentityWarning === "string" ? fm.archiveIdentityWarning : null;
  const commentary = fm.commentary && typeof fm.commentary === "object"
    ? fm.commentary as { model?: unknown; text?: unknown; status?: unknown; hint?: unknown } : null;

  // Code valuation sidecar (audit/transparency), keyed by the report's file date.
  const reportDateStr = latest.filePath.match(/(\d{4}-\d{2}-\d{2})\.md$/)?.[1] ?? null;
  const sidecar = reportDateStr ? await readValuationSidecar(decodedTicker, reportDateStr, fm.valuationRunId) : null;
  const valuationSidecar = sidecar?.model.ticker === fm.ticker && (fm.valuationRunId ?? null) === (sidecar.valuationRunId ?? null)
    ? sidecar : null;

  // Commodity reports (gold, silver, etc.) use AUD frontmatter fields and spot price —
  // not a live Yahoo Finance equity quote
  const isCommodity = !!fm.commodity;

  const sourced = fm.generatedBy === VERIFIED_REPORT_SOURCE;
  let quote = null;
  if (!isCommodity && !sourced && !mismatch && trackedSymbol(decodedTicker) === decodedTicker) {
    try { quote = await getQuote(decodedTicker); } catch {}
  }

  const amounts = await reportAmounts(fm, reportDateStr ?? undefined);
  const modelBacked = !sourced && amounts.fairValueBasis === "model";
  const { low: ivLow, high: ivHigh, unit: priceUnit, rate } = amounts;
  let fxNote = "";
  if (typeof fm.fxSource === "string" && typeof fm.fxDate === "string") {
    fxNote = `FX · ${fm.fxSource} · 1 USD = A$${fm.fxUsdToAud} · ${fm.fxDate}`;
  } else if (amounts.fx && amounts.fx.base !== "AUD") {
    fxNote = `FX · ${FX_SOURCE} · 1 ${amounts.fx.base} = A$${amounts.fx.rate} · ${amounts.fx.date}`;
  } else if (!amounts.fx) {
    fxNote = rate ? `FX from archived report · 1 USD = A$${rate.toFixed(4)}` : "AUD conversion unavailable";
  }
  const displayPrice = isCommodity || sourced ? amounts.spot : quote?.lastPrice ?? null;

  const mos = marginOfSafetyPct(amounts.fairValue, displayPrice);

  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold">{fm.ticker ?? decodedTicker}</h1>
            {!mismatch && fm.verdict && (
              <Badge className={`capitalize text-sm px-3 py-1 border ${verdictStyles[fm.verdict] ?? "bg-zinc-700 text-zinc-300"}`}>
                {fm.verdict}
              </Badge>
            )}
          </div>
          {(fm.companyName || fm.company) && <p className="text-zinc-400 mt-1">{fm.companyName ?? fm.company}</p>}
          {isCommodity && fxNote && <p className="text-xs text-zinc-400">{fxNote}</p>}
          <p className="text-zinc-500 text-sm mt-0.5">Report date: {fm.reportDate ?? fm.date}</p>
        </div>
        {displayPrice && (
          <div className="sm:text-right">
            <p className="text-2xl font-bold">${displayPrice.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{priceUnit ? ` ${priceUnit}` : ""}</p>
            {!isCommodity && quote?.changePercent != null && (
              <p className={`text-sm ${quote.changePercent >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                {quote.changePercent >= 0 ? "+" : ""}{quote.changePercent.toFixed(2)}% today
              </p>
            )}
            {(isCommodity || sourced) && <p className="text-xs text-zinc-500 mt-0.5">
              {sourced ? `${fm.priceInstrument === "futures proxy" ? "Futures proxy" : "Market price"} · ${fm.priceAsOf}`
                : modelBacked ? `Spot at generation${fm.spotDate ? ` · ${fm.spotDate}` : ""}` : "Archived report price"}
            </p>}
          </div>
        )}
      </div>

      {mismatch && <p className="rounded-md border border-red-800 p-3 text-sm text-red-300"><strong>Instrument mismatch.</strong> {mismatch}</p>}
      {!sourced && !mismatch && (modelBacked
        ? <p className="rounded-md border border-zinc-700 p-3 text-sm text-zinc-300">
            AI-written report{fm.generatedBy ? ` (${String(fm.generatedBy)})` : ""}. The fair value and zones come from the code valuation model; narrative figures not in the supplied data are the writer&apos;s estimates.
          </p>
        : <p className="rounded-md border border-amber-800 p-3 text-sm text-amber-300">
            Archived report. Its facts, price labels, and thresholds predate source validation. Regenerate to refresh it from sourced inputs.
          </p>)}

      {!mismatch && (ivLow != null || ivHigh != null || amounts.fairValue != null) && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {ivLow != null && ivHigh != null && (
            <Card className="bg-zinc-900 border-zinc-800">
              <CardContent className="pt-4">
                <p className="text-xs text-zinc-400 uppercase tracking-wide">
                  {isCommodity ? "Incentive Price Range" : "Intrinsic Value"}
                </p>
                <p className="text-lg font-bold mt-1">
                  ${ivLow.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}–${ivHigh.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
                {isCommodity && priceUnit && <p className="text-xs text-zinc-500 mt-0.5">{priceUnit}</p>}
              </CardContent>
            </Card>
          )}
          {amounts.fairValue != null && (
            <Card className="bg-zinc-900 border-zinc-800">
              <CardContent className="pt-4">
                <p className="text-xs text-zinc-400 uppercase tracking-wide">
                  {amounts.fairValueBasis === "legacy range" ? "Legacy range reference" : "Model fair value"}
                </p>
                <p className="text-lg font-bold mt-1">
                  ${amounts.fairValue.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
                {isCommodity && priceUnit && <p className="text-xs text-zinc-500 mt-0.5">{priceUnit}</p>}
              </CardContent>
            </Card>
          )}
          {mos != null && (
            <Card className={`border ${mos >= 30 ? "bg-emerald-950 border-emerald-800" : "bg-zinc-900 border-zinc-800"}`}>
              <CardContent className="pt-4">
                <p className="text-xs text-zinc-400 uppercase tracking-wide">{amounts.fairValueBasis === "legacy range" ? "MOS to legacy range reference" : "Margin of safety"}</p>
                <p className={`text-lg font-bold mt-1 ${mos >= 30 ? "text-emerald-400" : mos >= 0 ? "text-amber-400" : "text-red-400"}`}>
                  {mos.toFixed(1)}%
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {sourced && valuationSidecar?.dbThresholds && typeof fm.modelFairValue === "number" && (
        <Card className="bg-zinc-900 border-zinc-800">
          <CardContent className="pt-5 pb-4">
            <p className="text-xs text-zinc-400 uppercase tracking-wider mb-4 font-medium">
              Model alert thresholds at publication
            </p>
            <PriceRangeChart
              lenses={[{ name: "Valuation model", ...valuationSidecar.dbThresholds, fairValue: fm.modelFairValue }]}
              consensusBuyBelow={valuationSidecar.dbThresholds.buyBelow}
              consensusSellAbove={valuationSidecar.dbThresholds.sellAbove}
              fairValue={amounts.fairValue}
              currentPrice={displayPrice ?? undefined}
              currency="A$"
            />
          </CardContent>
        </Card>
      )}

      {/* Code valuation model vs report IV vs analyst — transparency & reconciliation */}
      {!mismatch && valuationSidecar && <ValuationCard sidecar={valuationSidecar} reportRate={rate} date={fm.reportDate ?? fm.date ?? reportDateStr!} />}

      {/* Morningstar's analyst view from the latest browser capture */}
      {!isCommodity && <MorningstarCard
        ticker={fm.ticker ?? decodedTicker}
        ourFairValue={mismatch ? null : amounts.fairValue ?? null}
        ourCostOfEquity={(() => {
          const m = valuationSidecar?.model as { sectorModel?: { costOfEquity?: number }; discountRate?: number } | undefined;
          return m?.sectorModel?.costOfEquity ?? m?.discountRate ?? null;
        })()}
      />}

      {/* Fair value vs price over time — fills out as monthly refreshes accumulate */}
      {!mismatch && <Card className="bg-zinc-900 border-zinc-800">
        <CardContent className="pt-5 pb-4">
          <p className="text-xs text-zinc-400 uppercase tracking-wider mb-4 font-medium">
            {isCommodity ? "Incentive Price and Commodity Price History" : "Price vs Fair Value — History"}
          </p>
          <FairValueHistoryChart
            ticker={fm.ticker ?? decodedTicker}
            isCommodity={isCommodity}
            currency="A$"
          />
        </CardContent>
      </Card>}

      {commentary && <section className="space-y-2 rounded-lg border border-zinc-800 p-4">
        <h2 className="font-semibold">Research commentary</h2>
        {typeof commentary.model === "string" && <p className="text-xs text-zinc-400">{commentary.model}</p>}
        {typeof commentary.text === "string" && <p className="whitespace-pre-line text-sm">{commentary.text}</p>}
        {typeof commentary.hint === "string" && <p className="text-sm font-medium text-amber-300">{commentary.hint}</p>}
        {typeof commentary.status === "string" && <p className="text-sm text-zinc-400">
          {typeof commentary.hint === "string" ? commentary.status.replace(`Commentary failed. ${commentary.hint} `, "") : commentary.status}
        </p>}
        {typeof commentary.status === "string" && <p className="text-xs text-zinc-500">Use “Test model” in the research commentary settings to see the raw error.</p>}
      </section>}

      {reports.length > 1 && (
        <div className="flex gap-2 text-sm">
          <span className="text-zinc-500">Previous reports:</span>
          {reports.slice(1).map((r, i) => {
            const d = (r.frontmatter.reportDate ?? r.frontmatter.date) as string | undefined;
            return <span key={d ?? i} className="text-zinc-400">{d ?? "—"}</span>;
          })}
        </div>
      )}

      <article className="prose prose-invert prose-zinc max-w-none prose-headings:text-zinc-100 prose-p:text-zinc-300 prose-li:text-zinc-300 prose-strong:text-zinc-100 prose-code:text-zinc-200 prose-pre:bg-zinc-900 prose-hr:border-zinc-700 prose-table:w-full prose-thead:border-zinc-700 prose-tr:border-zinc-800 prose-th:text-zinc-300 prose-th:font-semibold prose-th:px-3 prose-th:py-2 prose-td:text-zinc-400 prose-td:px-3 prose-td:py-2">
        <MDXRemote
          source={latest.content}
          options={{ mdxOptions: { format: "md", remarkPlugins: [remarkGfm] } }}
          // Wide report tables scroll inside their own box instead of widening the page on phones.
          components={{ table: (props) => <div className="overflow-x-auto"><table {...props} /></div> }}
        />
      </article>

      <div className="pt-4 flex items-center justify-between">
        <Link href="/research" className="text-sm text-zinc-500 hover:text-zinc-300 transition-colors">← All reports</Link>
        <DeleteReportButton ticker={decodedTicker} redirectTo="/research" />
      </div>
    </div>
  );
}
