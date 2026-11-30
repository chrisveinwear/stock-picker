import { getDb } from "@/db";
import { researchReports, watchlist } from "@/db/schema";
import { desc } from "drizzle-orm";
import { getObservedQuote, getCommodityQuote } from "./yahoo-finance";
import { getLatestReport } from "./report-store";
import { COMMODITY_DEFAULTS, normaliseCommodity } from "./valuation/commodity";
import { converted, getReferenceRate } from "./fx";
import { convertLenses, reportCurrency, thresholdCurrency } from "./report-currency";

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
    const isCommodity = isPhysical(w.ticker);
    const quote = isCommodity ? await getCommodityQuote(normaliseCommodity(w.ticker)) : await getObservedQuote(w.ticker);
    const fx = quote ? await getReferenceRate(quote.currency) : null;
    const currentPrice = converted(quote?.price, fx?.rate ?? null);
    const currency = fm ? reportCurrency(fm) : isCommodity ? "USD" : "AUD";
    const reportRate = (await getReferenceRate(currency))?.rate ?? null;
    const thresholdBase = fm && r ? thresholdCurrency(fm, r.buyBelow, r.sellAbove) : currency;
    const thresholdRate = thresholdBase === currency ? reportRate : (await getReferenceRate(thresholdBase))?.rate ?? null;
    const buyBelow = r?.buyBelow != null ? converted(r.buyBelow, thresholdRate) : w.targetBuyPrice;
    const sellAbove = converted(r?.sellAbove, thresholdRate);
    return {
      watchlistId: w.id, ticker: w.ticker, companyName: w.companyName ?? r?.companyName,
      alertEnabled: !!w.alertEnabled, source: r?.buyBelow != null ? "research" as const : "manual" as const,
      reportDate: r?.reportDate ?? null, verdict: r?.verdict ?? null,
      currentPrice, asOf: quote?.asOf ?? null, fxDate: fx?.date ?? null,
      changePercent: quote?.changePercent ?? null, isCommodity, currency: "A$",
      intrinsicValueLow: converted(r?.intrinsicValueLow, reportRate),
      intrinsicValueHigh: r ? converted(r.intrinsicValueHigh, reportRate) : w.intrinsicValue,
      buyBelow, sellAbove, consensusBuyBelow: buyBelow, consensusSellAbove: sellAbove,
      priceLenses: fm?.priceLenses && reportRate != null ? convertLenses(fm.priceLenses, reportRate) : null,
      zone: priceZone(currentPrice, buyBelow, sellAbove),
    };
  }));
  const order = { buy: 0, hold: 1, sell: 2, unknown: 3 };
  return rows.sort((a,b) => order[a.zone] - order[b.zone]);
}

export type ResearchAlert = Awaited<ReturnType<typeof getResearchAlerts>>[number];
