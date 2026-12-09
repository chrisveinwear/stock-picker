import { MODEL_TEMPLATE, MODEL_VERSION } from "./model-template";
import { captureEquityObservations, normaliseEquityObservations, type EquityObservations } from "./inputs";
import { isExplicit, resolveAssumptions, QUALITY_MULTIPLES, type ResolvedAssumptions, type Tagged } from "./assumptions";
import { costOfEquity, grahamNumber, ownerEarningsMultiple, qualityTier } from "./dcf";
import { operatingCases, operatingDcf, reverseOperatingGrowth, type OperatingDcfParams } from "./operating-dcf";
import { applyMarketBenchmark } from "./macro";
import { equityDriverDiagnostics } from "./driver-diagnostics";
import { checkBeta } from "./beta-check";
import type { EquityFundamentals } from "../yahoo-finance";

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const positive = (value: unknown): value is number => finite(value) && value > 0;
function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const i = Math.floor(sorted.length/2);
  return sorted.length % 2 ? sorted[i] : (sorted[i-1] + sorted[i])/2;
}
/** Interquartile scenario band: one outlier year (e.g. a pandemic) must not become the stage-1 forecast. */
function quantile(sorted: number[], q: number) {
  const pos = (sorted.length-1)*q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi]-sorted[lo])*(pos-lo);
}
const range = (xs: number[]) => {
  if (xs.length < 2) return undefined;
  const sorted = [...xs].sort((a,b) => a-b);
  return {low:quantile(sorted,0.25), high:quantile(sorted,0.75)};
};
const TERMINAL_ROE_MIN = 0.08, TERMINAL_ROE_MAX = 0.20;
const derived = (value: number, note: string): Tagged => ({value, source:"derived", note});

function sectorExclusion(sector: string | null, industry: string | null, quoteType: string | null) {
  const profile = [sector,industry].join(" ").toLowerCase();
  if (quoteType && quoteType.toUpperCase() !== "EQUITY") return "The listed instrument requires a different valuation model.";
  if (/financial services|insurance|banks|capital markets|credit services|mortgage finance/.test(profile))
    return "Financial institutions require distributable-capital or residual-income valuation.";
  if (/real estate|realty|\breit\b/.test(profile)) return "Property businesses require a property NAV and AFFO valuation.";
  if (/midstream|pipelines|gas transmission|regulated|toll road|airport/.test(profile)) return "Pipeline valuation requires contracted volumes, regulated tariffs and financing assumptions.";
  if (/oil & gas|thermal coal|coking coal|mining|gold|silver|uranium|copper|aluminum|other industrial metals/.test(profile))
    return "Resource producers require asset-life and commodity-price scenarios.";
  if (sector?.toLowerCase() === "energy") return "This energy business requires a sector-specific operating model.";
  return null;
}

/** Every input, including effective policy and observation time, is passed by value for offline replay. */
export function valueEquitySnapshot(snapshot: EquityObservations, policy: ResolvedAssumptions) {
  const inputs = normaliseEquityObservations(snapshot,policy);
  const reasons = new Set(inputs.eligibilityReasons);
  const warnings = new Set(inputs.warnings);
  const a = {...policy};
  const reviewed = snapshot.businessProfile;
  const calendarChange = snapshot.filings.find(f => (f.forecastCalendarChange?.publishedAt ?? f.publishedAt) < snapshot.asOf.slice(0,10) &&
    f.forecastCalendarChange && (inputs.basePeriod ?? "") < f.forecastCalendarChange.firstComparableAnnualEnd)?.forecastCalendarChange;
  if (calendarChange) reasons.add(calendarChange.reason);
  const unsupported = reviewed && reviewed.model !== "operating-equity" ? reviewed.reason :
    sectorExclusion(reviewed?.sector ?? inputs.sector, reviewed?.industry ?? inputs.industry, inputs.quoteType);
  if (unsupported) reasons.add(unsupported);
  const sectorKnown = !!(reviewed?.sector ?? inputs.sector);
  if (!sectorKnown) reasons.add("Sector classification unavailable for this snapshot.");
  const dated = inputs.history.filter(y => y.date <= (inputs.basePeriod ?? ""));
  const latest = dated.at(-1);
  const profits = dated.flatMap(y => positive(y.totalRevenue) && finite(y.netIncome) ? [y.netIncome / y.totalRevenue] : []);
  const growths: number[] = [], roes: number[] = [];
  for (let i = 1; i < dated.length; i++) {
    const year = dated[i], prior = dated[i-1];
    const days = (Date.parse(year.date) - Date.parse(prior.date))/86_400_000;
    if (days < 350 || days > 378) continue;
    if (positive(year.totalRevenue) && positive(prior.totalRevenue)) growths.push(year.totalRevenue/prior.totalRevenue-1);
    if (positive(prior.stockholdersEquity) && positive(year.stockholdersEquity) && finite(year.netIncome))
      roes.push(year.netIncome / ((prior.stockholdersEquity + year.stockholdersEquity)/2));
  }
  const annualRevenue = positive(latest?.totalRevenue) ? latest.totalRevenue * inputs.fxFinToPrice : 0;
  const latestMargin = positive(latest?.totalRevenue) && finite(latest.netIncome) ? latest.netIncome/latest.totalRevenue : 0;
  const medianMargin = median(profits);
  // Normalised earnings: a one-off loss or impairment year must not set the starting margin.
  // Below half the multi-year median, the projection starts from the median instead.
  const normalise = medianMargin != null && medianMargin > 0 && profits.length >= 3 && latestMargin < medianMargin/2;
  const netMargin = normalise ? medianMargin : latestMargin;
  if (normalise) warnings.add(`Latest-year net margin ${(latestMargin*100).toFixed(1)}% is below half the ${profits.length}-year median of ${(medianMargin*100).toFixed(1)}%; the projection starts from the median (normalised earnings).`);
  if (!(netMargin>0 && netMargin<=1 && annualRevenue>0)) reasons.add("A positive, same-period annual operating revenue and profit margin are required.");
  const historicalGrowth = median(growths);
  if (!isExplicit(a.stage1Growth) && historicalGrowth != null) {
    a.stage1Growth = derived(clamp(historicalGrowth,a.stage1GrowthMin.value,a.stage1GrowthMax.value), "Median consecutive fiscal-year revenue growth, subject to growth policy bounds");
  }
  if (!isExplicit(a.targetNetMargin) && medianMargin != null)
    a.targetNetMargin = derived(medianMargin, "Median observed annual net profit margin");
  const historicalRoe = median(roes) ?? (positive(inputs.returnOnEquityPct) ? inputs.returnOnEquityPct/100 : null);
  const roe = historicalRoe ?? a.roeFallback.value;
  if (historicalRoe == null) reasons.add("Return on equity is unavailable and uses the configured fallback.");
  if (roe <= 0) reasons.add("The observed typical return on equity is nonpositive.");
  // Terminal returns fade toward competitive levels but keep part of a durable advantage.
  if (!isExplicit(a.terminalRoe) && historicalRoe != null && historicalRoe > 0)
    a.terminalRoe = derived(clamp(historicalRoe,TERMINAL_ROE_MIN,TERMINAL_ROE_MAX),
      `Median observed return on equity, bounded to ${TERMINAL_ROE_MIN*100}–${TERMINAL_ROE_MAX*100}% for the terminal period`);
  if (a.riskFreeRate.note?.includes("yield unavailable")) reasons.add(a.riskFreeRate.note);
  const currencyMatched = inputs.priceCurrency === "AUD" || isExplicit(a.riskFreeRate);
  if (!currencyMatched) reasons.add("A listing-currency discount-rate benchmark or explicit currency-specific override is required.");
  const capm = costOfEquity({beta:inputs.beta,riskFreeRate:a.riskFreeRate.value,equityRiskPremium:a.equityRiskPremium.value});
  const bounded = clamp(capm,a.discountRateFloor.value,a.discountRateCeiling.value);
  if (capm !== bounded) warnings.add("CAPM discount rate adjusted to the effective policy bounds.");
  // Fair value uses the cost of equity. The investor's hurdle sets the entry price
  // (requiredReturnCheck) and the margin of safety applies on top, so neither is double-counted.
  const discountRate = bounded;
  const p: OperatingDcfParams = {
    revenue:annualRevenue, netMargin, terminalMargin:a.targetNetMargin.value, roe, terminalRoe:a.terminalRoe.value,
    growth:a.stage1Growth.value, terminalGrowth:a.terminalGrowth.value, discountRate, shares:inputs.sharesOutstanding,
    years:MODEL_TEMPLATE.horizonYears, basePeriod:inputs.basePeriod ?? "", asOf:snapshot.asOf,
    baseCashFlow:inputs.baseOwnerEarnings, baseNetIncome:inputs.baseNetIncome,
    excessCash:inputs.netDebt != null && inputs.netDebt < 0 ? -inputs.netDebt : 0, growthRange:range(growths), marginRange:range(profits), roeRange:range(roes),
  };
  const cases = inputs.ok && !unsupported && !calendarChange && currencyMatched && sectorKnown ?operatingCases(p) : null;
  if (cases && (!cases.bear || !cases.bull || cases.grid.some(cell => cell.perShare == null)))
    reasons.add("One or more stressed projections have undefined economics. The displayed range spans only the valid scenarios.");
  const forecast = cases?.base ?? null;
  if (!forecast && inputs.ok && !unsupported && !calendarChange && currencyMatched) reasons.add("The operating projection cannot support a positive value under the effective terminal and operating assumptions.");
  const fair = forecast?.perShare ?? 0;
  const ok = positive(fair);
  if (forecast && !ok) reasons.add("The discounted operating forecast has no positive equity value.");
  const low = cases?.ivLow ?? 0, high = cases?.ivHigh ?? 0;
  const swingPct = ok ? 100*(high-low)/fair : 0;
  const lowConfidence = !ok || swingPct > MODEL_TEMPLATE.sensitivity.lowConfidenceSwingPct;
  if (lowConfidence && ok) reasons.add(`Scenario and sensitivity values span ${swingPct.toFixed(0)}% of the base value.`);
  const tier = qualityTier(inputs.returnOnEquityPct, inputs.profitMarginsPct);
  const cashMultiple = isExplicit(a.exitMultiple) ? a.exitMultiple.value :
    clamp(QUALITY_MULTIPLES[tier],a.exitMultipleMin.value,a.exitMultipleMax.value);
  if (!isExplicit(a.exitMultiple)) a.exitMultiple = derived(cashMultiple, `Diagnostic cash multiple for the ${tier} quality tier`);
  const reverseGrowth = ok ? reverseOperatingGrowth(inputs.price,p) : null;
  const entryValue = ok ? operatingDcf({...p,discountRate:a.requiredReturn.value})?.perShare ?? null : null;
  const marketBetaCheck = checkBeta(snapshot.betaEvidence, snapshot.asOf);
  const driverDiagnostics = equityDriverDiagnostics({snapshot,inputs,policy,applied:a,historicalGrowth,capm,discountRate});
  // Thresholds stay advisory until a versioned walk-forward calibration is approved: disclose, don't withhold.
  warnings.add("Thresholds are advisory: this model version has no approved out-of-sample calibration.");
  return {
    kind:"equity" as const, modelVersion:MODEL_VERSION, ticker:snapshot.ticker, runAt:snapshot.asOf, ok,
    currency:inputs.priceCurrency, price:inputs.price, codeIvLow:low, codeIvHigh:high, codeFairValue:fair,
    discountRate, qualityTier:tier, ownerEarningsMultiple:cashMultiple, exitMultiple:cashMultiple, stage1Growth:p.growth,
    netDebt:inputs.netDebt, methods:{dcf:fair, ownerEarningsMultiple:ownerEarningsMultiple(inputs.baseOwnerEarnings,p.shares,cashMultiple),
      graham:grahamNumber(inputs.epsTrailing,inputs.bookValuePerShare), impliedGrowth:reverseGrowth?.growth ?? null},
    analystTargetMean:inputs.analystTargetMean, baseOwnerEarnings:inputs.baseOwnerEarnings, baseBasis:inputs.baseBasis,
    assumptions:a, inputsProvenance:inputs.provenance, history:inputs.history, cashFlowBridge:inputs.cashFlowBridge,
    sensitivity:{ivLow:low,ivHigh:high,central:fair,swingPct,lowConfidence}, grid:cases?.grid ?? [], forecast,
    scenarios:cases ? {bear:cases.bear,base:cases.base,bull:cases.bull} : null, reverseGrowth,
    eligibility:{eligible:ok && reasons.size === 0,reasons:[...reasons]}, warnings:[...warnings], driverDiagnostics, marketBetaCheck,
    requiredReturnCheck:{rate:a.requiredReturn.value,maximumEntryPrice:entryValue},
  };
}
export type ValuationResult = ReturnType<typeof valueEquitySnapshot>;

export async function captureEquityRun(ticker: string, sector?: string | null, fundamentals?: EquityFundamentals | null) {
  const snapshot = await captureEquityObservations(ticker,fundamentals);
  const policy = resolveAssumptions(ticker,sector ?? snapshot.businessProfile?.sector ?? snapshot.fundamentals?.sector);
  const assumptions = await applyMarketBenchmark(policy,snapshot.fundamentals?.priceCurrency,snapshot.asOf);
  return { snapshot, assumptions, model:valueEquitySnapshot(snapshot,assumptions) };
}
export async function runEquityValuation(ticker: string, sector?: string | null, fundamentals?: EquityFundamentals | null) {
  return (await captureEquityRun(ticker,sector,fundamentals)).model;
}
