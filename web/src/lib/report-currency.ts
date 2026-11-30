import type { ReportFrontmatter } from "./report-store";
import { converted, getReferenceRate } from "./fx";

export const VERIFIED_REPORT_SOURCE = "sourced-model-v1";

export function reportCurrency(fm: ReportFrontmatter): string {
  return fm.commodity ? (fm.unit?.split("/")[0]?.toUpperCase() ?? "USD") : String(fm.currency ?? "AUD");
}

export async function reportAmounts(fm: ReportFrontmatter, fileDate?: string) {
  const date = fm.reportDate ?? fm.date ?? fileDate;
  const base = reportCurrency(fm);
  const fx = await getReferenceRate(base, "AUD", date);
  const spot = base === "AUD" ? fm.spotPriceAUD ?? fm.spotPrice : fm.spotPrice ?? fm.spotPriceBrent ?? fm.spotPriceWTI;
  // Historical reports can carry an explicit pair of simultaneous USD and AUD prices.
  const archivedRate = base === "USD" && spot && fm.spotPriceAUD && fm.spotPriceAUD > 0 ? fm.spotPriceAUD / spot : null;
  const rate = fx?.rate ?? archivedRate;
  return {
    rate, fx, spot: converted(spot, rate), low: converted(fm.intrinsicValueLow, rate),
    high: converted(fm.intrinsicValueHigh, rate),
    unit: fm.unit ? fm.unit.replace(/^[A-Z]{3}/, "AUD") : "AUD",
  };
}

export function convertLenses(lenses: NonNullable<ReportFrontmatter["priceLenses"]>, rate: number) {
  return lenses.map(l => ({ ...l, buyBelow: l.buyBelow * rate, sellAbove: l.sellAbove * rate,
    fairValue: l.fairValue == null ? undefined : l.fairValue * rate }));
}

// Legacy commodity reports sometimes express their narrative in AUD while their
// stored alert thresholds came from the USD cost-curve model.
export function thresholdCurrency(fm: ReportFrontmatter, buy: number | null, sell: number | null) {
  if (fm.commodity && typeof fm.modelBuyBelow === "number" && buy === fm.modelBuyBelow && sell === fm.modelSellAbove) return String(fm.modelCurrency ?? "USD").split("/")[0];
  return reportCurrency(fm);
}

export function commodityModelInAud(model: import("./valuation/commodity").CommodityValuationResult, rate: number) {
  const curve = model.costCurve;
  const assumptions = { ...model.assumptions };
  for (const key of ["aisc50", "aisc90", "incentivePrice"]) {
    if (assumptions[key]) assumptions[key] = { ...assumptions[key], value: assumptions[key].value * rate };
  }
  return { ...model, assumptions, currency: model.currency.replace(/^[A-Z]{3}/, "AUD"),
    price: model.price * rate, codeIvLow: model.codeIvLow * rate, codeIvHigh: model.codeIvHigh * rate,
    codeFairValue: model.codeFairValue * rate, buyBelow: model.buyBelow * rate, sellAbove: model.sellAbove * rate,
    costCurve: { ...curve, aisc50: curve.aisc50 * rate, aisc90: curve.aisc90 * rate, incentivePrice: curve.incentivePrice * rate },
  };
}
