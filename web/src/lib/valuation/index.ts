import { MODEL_TEMPLATE, MODEL_VERSION } from "./model-template";
import { captureEquityObservations, normaliseEquityObservations, type EquityObservations } from "./inputs";
import { isExplicit, resolveAssumptions, QUALITY_MULTIPLES, type ResolvedAssumptions, type Tagged } from "./assumptions";
import { costOfEquity, grahamNumber, ownerEarningsMultiple, qualityTier } from "./dcf";
import { operatingCases, operatingDcf, reverseOperatingGrowth, type OperatingDcfParams } from "./operating-dcf";
import { applyMarketBenchmark } from "./macro";
import { equityDriverDiagnostics } from "./driver-diagnostics";
import { checkBeta } from "./beta-check";
import type { EquityFundamentals } from "../yahoo-finance";
import { ABSTAIN, RESOURCES_PENDING, routeEquityModel } from "./sector-route";
import { valueSectorSnapshot, type SectorModelDetail } from "./sector-models";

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
/** An effective tax rate well above the usual rate marks a non-deductible charge such as an impairment.
 * The adjustment phases in between these multiples of the usual rate, so no single ratio switches it on. */
const IMPAIRMENT_TAX_RATIO = { from: 1.25, full: 1.75 };
/** The bear case cannot assume returns on new capital below this share of the typical return. */
const BEAR_ROE_FLOOR = 0.5;
const derived = (value: number, note: string): Tagged => ({value, source:"derived", note});
const pct = (value: number, digits = 1) => (value*100).toFixed(digits) + "%";

type MarginYear = { date: string; statutory: number; margin: number; adjusted: boolean };
/**
 * Annual net margins, with impairment years moved toward underlying earnings where the
 * statements allow it. A tax charge far above the usual rate on a small pre-tax profit means
 * a non-deductible charge sits above the tax line, so earnings are rebuilt from the tax paid.
 * The rebuilt margin never exceeds the median of the other years.
 */
export function underlyingMargins(history: { date: string; totalRevenue: number | null; netIncome: number | null;
  pretaxIncome: number | null; taxProvision: number | null }[], taxRate: number): MarginYear[] {
  const years = history.flatMap(y => positive(y.totalRevenue) && finite(y.netIncome)
    ? [{ date: y.date, revenue: y.totalRevenue, statutory: y.netIncome / y.totalRevenue, tax: y.taxProvision, pretax: y.pretaxIncome }] : []);
  return years.map((y, i) => {
    const row = { date: y.date, statutory: y.statutory, margin: y.statutory, adjusted: false };
    if (!(taxRate > 0 && taxRate < 1) || !positive(y.tax) || !finite(y.pretax)) return row;
    const effective = y.pretax > 0 ? y.tax / y.pretax : Infinity;
    const weight = clamp((effective / taxRate - IMPAIRMENT_TAX_RATIO.from) / (IMPAIRMENT_TAX_RATIO.full - IMPAIRMENT_TAX_RATIO.from), 0, 1);
    if (!(weight > 0)) return row;
    const ceiling = median(years.filter((_, j) => j !== i).map(o => o.statutory));
    if (ceiling == null) return row;
    const implied = y.tax * (1 - taxRate) / taxRate / y.revenue;
    const margin = y.statutory + weight * Math.max(0, Math.min(implied, ceiling) - y.statutory);
    return margin > y.statutory ? { ...row, margin, adjusted: true } : row;
  });
}

/**
 * Starting margin as a continuous function of the latest margin. At or above the target the
 * latest year is used. Below it, the start moves halfway back to the target, and a loss year
 * starts at half the target. There is no threshold at which the result jumps.
 */
export function startingMargin(latest: number, target: number | null) {
  if (target == null || !(target > 0) || latest >= target) return latest;
  return target * (1 + Math.max(0, latest / target)) / 2;
}

/** The route for a snapshot: the reviewed profile first, then the provider's sector and industry. */
export function snapshotRoute(snapshot: EquityObservations) {
  const reviewed = snapshot.businessProfile, f = snapshot.fundamentals;
  return routeEquityModel({ ticker: snapshot.ticker, sector: reviewed?.sector ?? f?.sector, industry: reviewed?.industry ?? f?.industry,
    quoteType: f?.quoteType, reviewed });
}

/**
 * Every input, including effective policy and observation time, is passed by value for offline replay.
 * Banks, insurers, property trusts and regulated infrastructure go to their sector model. Everything
 * else runs the operating DCF, which abstains on the sectors that still have no model.
 */
export function valueEquitySnapshot(snapshot: EquityObservations, policy: ResolvedAssumptions): ValuationResult {
  const route = snapshotRoute(snapshot);
  if (route.kind === "sector") return valueSectorSnapshot(route, snapshot, policy);
  return valueOperatingEquity(snapshot, policy, route.kind === "abstain" ? route.reason : null);
}

function valueOperatingEquity(snapshot: EquityObservations, policy: ResolvedAssumptions, unsupported: string | null) {
  const inputs = normaliseEquityObservations(snapshot,policy);
  const reasons = new Set(inputs.eligibilityReasons);
  const notes = new Set(inputs.advisoryNotes);
  const warnings = new Set(inputs.warnings);
  const a = {...policy};
  const reviewed = snapshot.businessProfile;
  const calendarChange = snapshot.filings.find(f => (f.forecastCalendarChange?.publishedAt ?? f.publishedAt) < snapshot.asOf.slice(0,10) &&
    f.forecastCalendarChange && (inputs.basePeriod ?? "") < f.forecastCalendarChange.firstComparableAnnualEnd)?.forecastCalendarChange;
  if (calendarChange) reasons.add(calendarChange.reason);
  if (unsupported) reasons.add(unsupported);
  if (unsupported === ABSTAIN.resources || unsupported === ABSTAIN.energy) notes.add(RESOURCES_PENDING);
  const sectorKnown = !!(reviewed?.sector ?? inputs.sector);
  if (!sectorKnown) reasons.add("Sector classification unavailable for this snapshot.");
  const dated = inputs.history.filter(y => y.date <= (inputs.basePeriod ?? ""));
  const latest = dated.at(-1);
  // The usual rate is the policy tax rate, not the issuer's own median, which gains and losses distort.
  const marginYears = underlyingMargins(dated, a.taxRate.value);
  const profits = marginYears.map(y => y.margin);
  const underlying = new Map(marginYears.map(y => [y.date, y.margin]));
  /** Net income on the same underlying basis as the margin history. */
  const earnings = (y: typeof dated[number]) => underlying.has(y.date) && positive(y.totalRevenue) ? underlying.get(y.date)! * y.totalRevenue : y.netIncome;
  const growths: number[] = [], roes: number[] = [];
  for (let i = 1; i < dated.length; i++) {
    const year = dated[i], prior = dated[i-1];
    const days = (Date.parse(year.date) - Date.parse(prior.date))/86_400_000;
    if (days < 350 || days > 378) continue;
    if (positive(year.totalRevenue) && positive(prior.totalRevenue)) growths.push(year.totalRevenue/prior.totalRevenue-1);
    const earned = earnings(year);
    if (positive(prior.stockholdersEquity) && positive(year.stockholdersEquity) && finite(earned))
      roes.push(earned / ((prior.stockholdersEquity + year.stockholdersEquity)/2));
  }
  const cashDates = new Set(inputs.cashBaseDates);
  const matchedIncome = median(dated.flatMap(y => { const e = earnings(y); return cashDates.has(y.date) && finite(e) ? [e] : []; }));
  const baseNetIncome = matchedIncome != null ? matchedIncome * inputs.fxFinToPrice : inputs.baseNetIncome;
  const annualRevenue = positive(latest?.totalRevenue) ? latest.totalRevenue * inputs.fxFinToPrice : 0;
  const latestYear = marginYears.at(-1)?.date === latest?.date ? marginYears.at(-1) : undefined;
  const latestMargin = latestYear?.margin ?? 0;
  for (const y of marginYears.filter(y => y.adjusted))
    warnings.add(`${y.date}: the tax charge implies a non-deductible item such as an impairment. The margin history uses tax-implied earnings of ${pct(y.margin,2)} of revenue in place of the statutory ${pct(y.statutory,2)}.`);
  // The target is the median of the most recent years, so one impairment year cannot set it and
  // an older year entering or leaving the history cannot move it.
  const recentMargin = median(profits.slice(-MODEL_TEMPLATE.targetMarginYears));
  // A nonpositive recent median is kept: the projection then fails closed instead of assuming the default margin.
  if (!isExplicit(a.targetNetMargin) && recentMargin != null)
    a.targetNetMargin = derived(recentMargin, `Median net profit margin of the last ${Math.min(profits.length,MODEL_TEMPLATE.targetMarginYears)} annual periods, impairment years on tax-implied earnings`);
  const targetMargin = isExplicit(a.targetNetMargin) || recentMargin != null ? a.targetNetMargin.value : null;
  const netMargin = startingMargin(latestMargin, targetMargin);
  if (netMargin !== latestMargin && targetMargin != null) warnings.add(`Latest-year net margin ${pct(latestMargin)} is below the ${pct(targetMargin)} target; the projection starts at ${pct(netMargin)} and reaches the target in ${MODEL_TEMPLATE.marginFadeYears} years.`);
  if (!(netMargin>0 && netMargin<=1 && annualRevenue>0)) reasons.add("A positive, same-period annual operating revenue and profit margin are required.");
  const historicalGrowth = median(growths);
  if (!isExplicit(a.stage1Growth) && historicalGrowth != null) {
    // One or two observations are not a trend: they are averaged with the default growth rate.
    const needed = MODEL_TEMPLATE.minGrowthObservations, n = Math.min(growths.length, needed);
    const blended = (n * historicalGrowth + (needed - n) * a.stage1Growth.value) / needed;
    a.stage1Growth = derived(clamp(blended,a.stage1GrowthMin.value,a.stage1GrowthMax.value), n < needed
      ? `Median of ${growths.length} annual revenue growth observation${growths.length === 1 ? "" : "s"}, weighted ${n}/${needed} against the ${pct(policy.stage1Growth.value)} default, subject to growth policy bounds`
      : "Median consecutive fiscal-year revenue growth, subject to growth policy bounds");
    if (n < needed) notes.add(`Stage-1 growth rests on ${growths.length} annual observation${growths.length === 1 ? "" : "s"} and is weighted toward the default.`);
  }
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
  if (inputs.betaBasis.basis === "provider") notes.add("The 60-month market regression is unavailable, so the provider beta is used with the Blume adjustment.");
  const capm = costOfEquity({beta:inputs.beta,riskFreeRate:a.riskFreeRate.value,equityRiskPremium:a.equityRiskPremium.value});
  const bounded = clamp(capm,a.discountRateFloor.value,a.discountRateCeiling.value);
  if (capm !== bounded) warnings.add("CAPM discount rate adjusted to the effective policy bounds.");
  // Fair value uses the cost of equity. The investor's hurdle sets the entry price
  // (requiredReturnCheck) and the margin of safety applies on top, so neither is double-counted.
  const discountRate = bounded;
  const roeRange = range(roes);
  const p: OperatingDcfParams = {
    revenue:annualRevenue, netMargin, terminalMargin:a.targetNetMargin.value, marginFadeYears:MODEL_TEMPLATE.marginFadeYears,
    roe, terminalRoe:a.terminalRoe.value,
    growth:a.stage1Growth.value, terminalGrowth:a.terminalGrowth.value, discountRate, shares:inputs.sharesOutstanding,
    years:MODEL_TEMPLATE.horizonYears, basePeriod:inputs.basePeriod ?? "", asOf:snapshot.asOf,
    baseCashFlow:inputs.baseOwnerEarnings, baseNetIncome, creditCashRelease:inputs.cashLeaseAdjusted,
    excessCash:inputs.netDebt != null && inputs.netDebt < 0 ? -inputs.netDebt : 0, growthRange:range(growths), marginRange:range(profits),
    roeRange:roeRange && roe > 0 ? {low:Math.max(roeRange.low,roe*BEAR_ROE_FLOOR),high:roeRange.high} : roeRange,
  };
  const cases = inputs.ok && !unsupported && !calendarChange && currencyMatched && sectorKnown ?operatingCases(p) : null;
  if (cases && (!cases.bear || !cases.bull || cases.grid.some(cell => cell.perShare == null)))
    reasons.add("One or more stressed projections have undefined economics. The displayed range spans only the valid scenarios.");
  const forecast = cases?.base ?? null;
  if (!forecast && inputs.ok && !unsupported && !calendarChange && currencyMatched) reasons.add("The operating projection cannot support a positive value under the effective terminal and operating assumptions.");
  const fair = forecast?.perShare ?? 0;
  const ok = positive(fair);
  if (forecast && !ok) reasons.add("The discounted operating forecast has no positive equity value.");
  // Confidence is judged on the rate and terminal-growth grid alone, and the published range is
  // that grid. The operating bear and bull cases run at the base rate and are reported beside it,
  // not stacked on the worst grid corner.
  const gridLow = cases?.gridRange.low ?? 0, gridHigh = cases?.gridRange.high ?? 0;
  const low = gridLow, high = gridHigh;
  const scenarioLow = cases?.scenarioRange.low ?? 0, scenarioHigh = cases?.scenarioRange.high ?? 0;
  const swingPct = ok ? 100*(gridHigh-gridLow)/fair : 0;
  const scenarioSwingPct = ok ? 100*(scenarioHigh-scenarioLow)/fair : 0;
  const swingLimit = MODEL_TEMPLATE.sensitivity.lowConfidenceSwingPct;
  const lowConfidence = !ok || swingPct > swingLimit;
  if (lowConfidence && ok) reasons.add(`Discount-rate and terminal-growth sensitivity spans ${swingPct.toFixed(0)}% of the base value, above the ${swingLimit}% limit.`);
  if (forecast && forecast.pvStub !== 0) notes.add("Cash generated since the balance date is counted at face value. Dividends paid since that date are not deducted.");
  // Quality is judged on the multi-year record, so one impairment year does not relabel the business.
  const tier = qualityTier(historicalRoe != null ? historicalRoe*100 : inputs.returnOnEquityPct,
    targetMargin != null ? targetMargin*100 : inputs.profitMarginsPct);
  const cashMultiple = isExplicit(a.exitMultiple) ? a.exitMultiple.value :
    clamp(QUALITY_MULTIPLES[tier],a.exitMultipleMin.value,a.exitMultipleMax.value);
  if (!isExplicit(a.exitMultiple)) a.exitMultiple = derived(cashMultiple, `Diagnostic cash multiple for the ${tier} quality tier`);
  const reverseGrowth = ok ? reverseOperatingGrowth(inputs.price,p) : null;
  // The hurdle can only lower the entry price. Where the cost of equity already exceeds it,
  // the entry price is the fair value itself, never a figure above it.
  const valueAtRequiredReturn = ok ? operatingDcf({...p,discountRate:a.requiredReturn.value})?.perShare ?? null : null;
  const entryValue = valueAtRequiredReturn == null ? null : Math.min(valueAtRequiredReturn,fair);
  const marketBetaCheck = checkBeta(snapshot.betaEvidence, snapshot.asOf);
  const driverDiagnostics = equityDriverDiagnostics({snapshot,inputs,policy,applied:a,historicalGrowth,growthObservations:growths.length,capm,discountRate});
  // Thresholds stay advisory until a versioned walk-forward calibration is approved: disclose, don't withhold.
  warnings.add("Thresholds are advisory: this model version has no approved out-of-sample calibration.");
  for (const note of notes) warnings.add(note);
  return {
    kind:"equity" as const, modelVersion:MODEL_VERSION as string, ticker:snapshot.ticker, runAt:snapshot.asOf, ok,
    currency:inputs.priceCurrency, price:inputs.price, codeIvLow:low, codeIvHigh:high, codeFairValue:fair,
    discountRate, qualityTier:tier, ownerEarningsMultiple:cashMultiple, exitMultiple:cashMultiple, stage1Growth:p.growth,
    startingNetMargin:netMargin, marginHistory:marginYears,
    netDebt:inputs.netDebt, methods:{dcf:fair, ownerEarningsMultiple:ownerEarningsMultiple(inputs.baseOwnerEarnings,p.shares,cashMultiple),
      graham:grahamNumber(inputs.epsTrailing,inputs.bookValuePerShare), impliedGrowth:reverseGrowth?.growth ?? null},
    analystTargetMean:inputs.analystTargetMean, baseOwnerEarnings:inputs.baseOwnerEarnings, baseBasis:inputs.baseBasis,
    assumptions:a, inputsProvenance:inputs.provenance, history:inputs.history, cashFlowBridge:inputs.cashFlowBridge,
    sensitivity:{ivLow:low,ivHigh:high,central:fair,swingPct,lowConfidence,gridLow,gridHigh,scenarioLow,scenarioHigh,scenarioSwingPct}, grid:cases?.grid ?? [], forecast,
    scenarios:cases ? {bear:cases.bear,base:cases.base,bull:cases.bull} : null, reverseGrowth,
    eligibility:{eligible:ok && reasons.size === 0,reasons:[...reasons],notes:[...notes]}, warnings:[...warnings], driverDiagnostics, marketBetaCheck,
    requiredReturnCheck:{rate:a.requiredReturn.value,maximumEntryPrice:entryValue,valueAtRequiredReturn,
      cappedAtFairValue:valueAtRequiredReturn != null && valueAtRequiredReturn > fair},
  };
}
/** Sector runs add their workings. Operating DCF runs leave sectorModel undefined. */
export type ValuationResult = ReturnType<typeof valueOperatingEquity> & { sectorModel?: SectorModelDetail };

export async function captureEquityRun(ticker: string, sector?: string | null, fundamentals?: EquityFundamentals | null) {
  const snapshot = await captureEquityObservations(ticker,fundamentals);
  const policy = await resolveAssumptions(ticker,sector ?? snapshot.businessProfile?.sector ?? snapshot.fundamentals?.sector);
  const assumptions = await applyMarketBenchmark(policy,snapshot.fundamentals?.priceCurrency,snapshot.asOf);
  return { snapshot, assumptions, model:valueEquitySnapshot(snapshot,assumptions) };
}
export async function runEquityValuation(ticker: string, sector?: string | null, fundamentals?: EquityFundamentals | null) {
  return (await captureEquityRun(ticker,sector,fundamentals)).model;
}
