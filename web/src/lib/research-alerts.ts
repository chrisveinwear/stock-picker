import { getDb } from "@/db";
import { portfolioHoldings, researchReports, watchlist } from "@/db/schema";
import { desc } from "drizzle-orm";
import { getObservedQuote, getCommodityQuote } from "./yahoo-finance";
import { getLatestReport } from "./report-store";
import { getMetalPositions } from "./metals";
import { COMMODITY_DEFAULTS, normaliseCommodity } from "./valuation/commodity";
import { converted, getReferenceRate } from "./fx";
import { reportAmounts, VERIFIED_REPORT_SOURCE } from "./report-currency";
import { reportThresholdDecision } from "./verified-report";

export type Zone = "unknown" | "buy" | "sell" | "hold";

/** Gold and silver: priced by the monetary thesis, so a cost-curve sell level must not alert. */
export function isMonetaryMetal(ticker: string): boolean {
  return COMMODITY_DEFAULTS[normaliseCommodity(ticker)]?.thesis === "monetary";
}

export function priceZone(price: number | null, buy: number | null, sell: number | null): Zone {
  if (price == null || !(price > 0) || (buy == null && sell == null)) return "unknown";
  if (buy != null && price <= buy) return "buy";
  if (sell != null && price >= sell) return "sell";
  return "hold";
}

type Origin = "watchlist" | "portfolio" | "metals";
type Instrument = {
  ticker: string; origins: Origin[]; watch: typeof watchlist.$inferSelect | null; companyName: string | null;
};

/**
 * Everything the owner tracks: the watchlist, live-priced portfolio holdings and physical
 * metal positions (GOLD included). A name in more than one place is evaluated once.
 * Manually priced holdings (managed funds, super options) have no market quote and no
 * valuation model, so they are left out.
 */
async function trackedInstruments(db: ReturnType<typeof getDb>): Promise<Instrument[]> {
  const byTicker = new Map<string, Instrument>();
  const add = (ticker: string, origin: Origin, companyName: string | null, watch: Instrument["watch"] = null) => {
    const entry = byTicker.get(ticker) ?? { ticker, origins: [], watch: null, companyName: null };
    if (!entry.origins.includes(origin)) entry.origins.push(origin);
    entry.watch ??= watch;
    entry.companyName ??= companyName;
    byTicker.set(ticker, entry);
  };
  for (const w of await db.select().from(watchlist)) add(w.ticker, "watchlist", w.companyName, w);
  for (const h of await db.select().from(portfolioHoldings)) {
    if (h.priceType !== "manual" && h.shares > 0) add(h.ticker, "portfolio", h.companyName);
  }
  for (const m of await getMetalPositions(db)) {
    const ticker = normaliseCommodity(m.metal);
    if (m.ounces > 0 && Object.hasOwn(COMMODITY_DEFAULTS, ticker)) add(ticker, "metals", null);
  }
  return [...byTicker.values()];
}

export async function getResearchAlerts() {
  const db = getDb();
  const items = await trackedInstruments(db);
  const reports = await db.select().from(researchReports).orderBy(desc(researchReports.reportDate), desc(researchReports.id));
  const isPhysical = (ticker: string) => Object.hasOwn(COMMODITY_DEFAULTS, normaliseCommodity(ticker));
  const rows = await Promise.all(items.map(async item => {
    const w = item.watch;
    const r = reports.find(row => row.ticker === item.ticker);
    const fm = getLatestReport(item.ticker)?.frontmatter;
    const decision = r ? reportThresholdDecision(r, fm) : null;
    const trusted = decision?.thresholds;
    const isCommodity = isPhysical(item.ticker);
    const quote = isCommodity ? await getCommodityQuote(normaliseCommodity(item.ticker)) : await getObservedQuote(item.ticker);
    const fx = quote ? await getReferenceRate(quote.currency) : null;
    const currentPrice = converted(quote?.price, fx?.rate ?? null);
    // Legacy targets may be copies seeded by reports. Use the manual target
    // only for a watchlist entry with no report or report-created marker.
    const manualBuy = w && !r && !fm && w.whyWatching !== "Auto-added from research report" ? w.targetBuyPrice : null;
    const matched = fm && r && fm.ticker === r.ticker && fm.reportDate === r.reportDate &&
      (r.generatedBy === VERIFIED_REPORT_SOURCE) === (fm.generatedBy === VERIFIED_REPORT_SOURCE) &&
      (r.valuationRunId ?? null) === (fm.valuationRunId ?? null) && !fm.archiveIdentityWarning;
    const amounts = matched ? await reportAmounts(fm,r.reportDate) : null;
    const manualValue = w && !r && !fm ? w.intrinsicValue : null;
    const fairValue = amounts?.fairValue ?? manualValue;
    const fairValueBasis = amounts?.fairValueBasis ?? (manualValue == null ? null : "manual");
    const buyBelow = trusted?.buyBelow ?? manualBuy;
    // Monetary metals get no sell signal from the cost curve: the model withholds it (sellSignalWithheld).
    const sellAbove = isMonetaryMetal(item.ticker) ? null : trusted?.sellAbove ?? null;
    return {
      watchlistId: w?.id ?? null, ticker: item.ticker, companyName: item.companyName ?? r?.companyName,
      // Holdings and metal positions always alert; a watchlist entry can switch its alerts off.
      alertEnabled: w ? !!w.alertEnabled || item.origins.length > 1 : true,
      origins: item.origins, held: item.origins.some(o => o !== "watchlist"),
      source: r ? "research" as const : "manual" as const,
      reportDate: r?.reportDate ?? null, verdict: r?.verdict ?? null,
      currentPrice, asOf: quote?.asOf ?? null, fxDate: fx?.date ?? null,
      changePercent: quote?.changePercent ?? null, isCommodity, currency: "A$",
      fairValue, fairValueBasis,
      /** "provisional": thresholds exist but the model failed an eligibility check (see thresholdNote). */
      thresholdConfidence: trusted ? decision!.confidence : manualBuy != null ? "manual" as const : null,
      thresholdNote: trusted ? decision!.reason : null,
      /** Set only when there are no thresholds at all. */
      thresholdWithheldReason: trusted ? null : decision?.reason ?? (r || manualBuy != null ? null : "No research report yet."),
      intrinsicValueLow: amounts?.low ?? null,
      intrinsicValueHigh: amounts?.high ?? manualValue,
      buyBelow, sellAbove, consensusBuyBelow: buyBelow, consensusSellAbove: sellAbove,
      priceLenses: trusted ? [{ name: "Valuation model", ...trusted, fairValue: fairValue ?? undefined }] : null,
      zone: priceZone(currentPrice, buyBelow, sellAbove),
    };
  }));
  const order = { buy: 0, sell: 1, hold: 2, unknown: 3 };
  return rows.sort((a,b) => order[a.zone] - order[b.zone]);
}

export type ResearchAlert = Awaited<ReturnType<typeof getResearchAlerts>>[number];
export { alertCoverage } from "./alert-coverage";
