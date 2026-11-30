import { getDb } from "@/db";
import { researchReports, watchlist } from "@/db/schema";
import { desc } from "drizzle-orm";
import { getObservedQuote, getCommodityQuote } from "./yahoo-finance";
import { getLatestReport } from "./report-store";
import { COMMODITY_DEFAULTS, normaliseCommodity } from "./valuation/commodity";
import { converted, getReferenceRate } from "./fx";
import { reportAmounts, VERIFIED_REPORT_SOURCE } from "./report-currency";
import { reportThresholdDecision } from "./verified-report";

export function priceZone(price: number | null, buy: number | null, sell: number | null): "unknown" | "buy" | "sell" | "hold" {
  if (price == null || !(price > 0) || (buy == null && sell == null)) return "unknown";
  if (buy != null && price <= buy) return "buy";
  if (sell != null && price >= sell) return "sell";
  return "hold";
}

export async function getResearchAlerts() {
  const db = getDb();
  const items = db.select().from(watchlist).all();
  const reports = db.select().from(researchReports).orderBy(desc(researchReports.reportDate), desc(researchReports.id)).all();
  const isPhysical = (ticker: string) => Object.hasOwn(COMMODITY_DEFAULTS, normaliseCommodity(ticker));
  const rows = await Promise.all(items.map(async w => {
    const r = reports.find(row => row.ticker === w.ticker);
    const fm = getLatestReport(w.ticker)?.frontmatter;
    const decision = r ? reportThresholdDecision(r, fm) : null;
    const trusted = decision?.thresholds;
    const isCommodity = isPhysical(w.ticker);
    const quote = isCommodity ? await getCommodityQuote(normaliseCommodity(w.ticker)) : await getObservedQuote(w.ticker);
    const fx = quote ? await getReferenceRate(quote.currency) : null;
    const currentPrice = converted(quote?.price, fx?.rate ?? null);
    // Legacy targets may be copies seeded by reports. Use the manual target
    // only for a watchlist entry with no report or report-created marker.
    const manualBuy = !r && !fm && w.whyWatching !== "Auto-added from research report" ? w.targetBuyPrice : null;
    const matched = fm && r && fm.ticker === r.ticker && fm.reportDate === r.reportDate &&
      (r.generatedBy === VERIFIED_REPORT_SOURCE) === (fm.generatedBy === VERIFIED_REPORT_SOURCE) &&
      (r.valuationRunId ?? null) === (fm.valuationRunId ?? null) && !fm.archiveIdentityWarning;
    const amounts = matched ? await reportAmounts(fm,r.reportDate) : null;
    const manualValue = !r && !fm ? w.intrinsicValue : null;
    const fairValue = amounts?.fairValue ?? manualValue;
    const fairValueBasis = amounts?.fairValueBasis ?? (manualValue == null ? null : "manual");
    const buyBelow = trusted?.buyBelow ?? manualBuy;
    const sellAbove = trusted?.sellAbove ?? null;
    return {
      watchlistId: w.id, ticker: w.ticker, companyName: w.companyName ?? r?.companyName,
      alertEnabled: !!w.alertEnabled, source: r ? "research" as const : "manual" as const,
      reportDate: r?.reportDate ?? null, verdict: r?.verdict ?? null,
      currentPrice, asOf: quote?.asOf ?? null, fxDate: fx?.date ?? null,
      changePercent: quote?.changePercent ?? null, isCommodity, currency: "A$",
      fairValue, fairValueBasis,
      thresholdWithheldReason: decision?.reason ?? null,
      intrinsicValueLow: amounts?.low ?? null,
      intrinsicValueHigh: amounts?.high ?? manualValue,
      buyBelow, sellAbove, consensusBuyBelow: buyBelow, consensusSellAbove: sellAbove,
      priceLenses: trusted ? [{ name: "Valuation model", ...trusted, fairValue: fairValue ?? undefined }] : null,
      zone: priceZone(currentPrice, buyBelow, sellAbove),
    };
  }));
  const order = { buy: 0, hold: 1, sell: 2, unknown: 3 };
  return rows.sort((a,b) => order[a.zone] - order[b.zone]);
}

export type ResearchAlert = Awaited<ReturnType<typeof getResearchAlerts>>[number];
