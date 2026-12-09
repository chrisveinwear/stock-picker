// A nominal, levered cash-flow model for a profitable operating company.
// All monetary fields are aggregate amounts in the projection currency except perShare.
import { MODEL_TEMPLATE } from "./model-template";

export type OperatingDcfParams = {
  revenue: number;
  /** Starting margin (year 1). It reaches terminalMargin after marginFadeYears. */
  netMargin: number;
  terminalMargin: number;
  /** Years for the margin to move from start to target. Defaults to the model template. */
  marginFadeYears?: number;
  roe: number;
  terminalRoe: number;
  growth: number;
  terminalGrowth: number;
  discountRate: number;
  shares: number;
  years: number;
  basePeriod: string;
  asOf?: string;
  baseCashFlow?: number | null;
  /** Net income on the same periods as baseCashFlow, so opening retention compares like with like. */
  baseNetIncome?: number | null;
  /** False when the cash base is not net of lease payments: cash above the model's own
   * estimate is then not credited. Defaults to true. */
  creditCashRelease?: boolean;
  /** Cash above debt, in projection currency; added to equity value (FCFE excludes the stock of cash). */
  excessCash?: number;
  growthRange?: { low: number; high: number };
  marginRange?: { low: number; high: number };
  roeRange?: { low: number; high: number };
};

export type ForecastYear = {
  year: number;
  periodEnd: string;
  revenue: number;
  netMargin: number;
  netIncome: number;
  growth: number;
  returnOnEquity: number;
  reinvestment: number;
  cashFlow: number;
  /** Fraction of the year's cash generation still ahead of the valuation date. */
  remainingFraction: number;
  /** Mid-period factor: the remaining cash arrives evenly, so it is discounted from its midpoint. */
  discountFactor: number;
  presentValue: number;
};

export type OperatingForecast = {
  schedule: ForecastYear[];
  perShare: number;
  equityValue: number;
  /** Stub plus the discounted remaining explicit cash flows. */
  pvExplicit: number;
  /** Cash generated between the balance date and the valuation date, at face value (part of pvExplicit). */
  pvStub: number;
  pvTerminal: number;
  excessCash: number;
  terminalShare: number;
  terminalValue: number;
  terminalCashFlow: number;
  terminalReturnOnEquity: number;
  terminalRetention: number;
  /** Opening gap between observed and modelled retention, as a share of income, after the cap. */
  conversionGap: number;
  /** Terminal equity value divided by final explicit net income. */
  exitMultipleImplied: number;
};

const interpolate = (a: number, b: number, fraction: number) => a + (b - a) * fraction;

function day(value: string): number {
  const iso = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return NaN;
  const ms = Date.parse(iso + "T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(iso) ? ms : NaN;
}

function anniversary(base: Date, year: number): number {
  const y = base.getUTCFullYear() + year;
  const m = base.getUTCMonth();
  const d = Math.min(base.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate());
  return Date.UTC(y, m, d);
}

export function operatingDcf(p: OperatingDcfParams): OperatingForecast | null {
  if (!(p.netMargin > 0)) return null;
  return project(p, conversionGap(p));
}

/**
 * Observed cash conversion can differ from what growth x margin / ROE predicts. The
 * difference is treated the same way in both directions: capped at this share of income
 * and faded to zero over the explicit horizon. Cash above the model (e.g. depreciation
 * ahead of capex) is credited, and cash below it (historical over-investment) is charged.
 */
export const MAX_CONVERSION_GAP = 0.5;
/** @deprecated Name kept for callers of the earlier one-sided cap. */
export const MAX_CASH_RELEASE = MAX_CONVERSION_GAP;

const marginAt = (p: OperatingDcfParams, year: number) => {
  const fade = p.marginFadeYears ?? MODEL_TEMPLATE.marginFadeYears;
  return interpolate(p.netMargin, p.terminalMargin, fade > 0 ? Math.min(1, (year - 1) / fade) : 1);
};
const growthAt = (p: OperatingDcfParams, year: number) =>
  interpolate(p.growth, p.terminalGrowth, Math.min(1, (year - 1) / (p.years - 1)));
/** Equity needed this year to fund next year's sales growth, as currency. Margin recovery on
 * the existing sales base needs no new equity, so it is not charged. */
const requiredReinvestment = (p: OperatingDcfParams, year: number, sales: number, roe: number) =>
  Math.max(0, sales * growthAt(p, year + 1) * marginAt(p, year + 1)) / roe;

export function conversionGap(p: OperatingDcfParams): number {
  if (p.baseCashFlow == null) return 0;
  const sales = p.revenue * (1 + p.growth);
  const profit = sales * p.netMargin;
  const income = p.baseNetIncome != null && p.baseNetIncome > 0 ? p.baseNetIncome : p.revenue * p.netMargin;
  if (!(profit > 0 && income > 0 && p.roe > 0)) return 0;
  const observed = 1 - p.baseCashFlow / income;
  const modelled = requiredReinvestment(p, 1, sales, p.roe) / profit;
  const floor = p.creditCashRelease === false ? 0 : -MAX_CONVERSION_GAP;
  return Math.max(floor, Math.min(MAX_CONVERSION_GAP, observed - modelled));
}

function project(p: OperatingDcfParams, gap: number): OperatingForecast | null {
  const { revenue, netMargin, terminalMargin, growth, terminalGrowth, roe, terminalRoe,
    discountRate, shares, years, baseCashFlow } = p;
  const fade = p.marginFadeYears ?? MODEL_TEMPLATE.marginFadeYears;
  if (![revenue, netMargin, terminalMargin, growth, terminalGrowth, roe, terminalRoe, discountRate,
    shares, years, fade, gap].every(Number.isFinite) || !(revenue > 0 && shares > 0 && roe > 0 && terminalRoe > 0 &&
    terminalMargin > 0 && netMargin <= 1 && terminalMargin <= 1 && fade >= 0 &&
    growth > -1 && terminalGrowth > -1 && discountRate > 0 && discountRate > terminalGrowth &&
    terminalRoe > terminalGrowth && Number.isInteger(years) && years >= 2 && years <= 100) ||
    (baseCashFlow != null && !Number.isFinite(baseCashFlow))) return null;

  const baseTime = day(p.basePeriod);
  const at = day(p.asOf ?? p.basePeriod);
  const base = new Date(baseTime);
  if (!(at >= baseTime && at < anniversary(base, years))) return null;
  let completed = 0;
  while (anniversary(base, completed + 1) <= at) completed++;
  const start = anniversary(base, completed);
  const elapsed = completed + (at - start) / (anniversary(base, completed + 1) - start);

  const terminalRetention = Math.max(0, terminalGrowth) / terminalRoe;
  const schedule: ForecastYear[] = [];
  let sales = revenue;
  let pvRemaining = 0;
  let pvStub = 0;
  let profit = 0;
  for (let year = 1; year <= years; year++) {
    const progress = (year - 1) / (years - 1);
    const growthNow = growthAt(p, year);
    const margin = marginAt(p, year);
    const returnOnEquity = interpolate(roe, terminalRoe, progress);
    sales *= 1 + growthNow;
    profit = sales * margin;
    const reinvestment = requiredReinvestment(p, year, sales, returnOnEquity) + Math.max(0, profit) * gap * (1 - progress);
    const cashFlow = profit - reinvestment;
    // Cash generated since the balance date belongs to today's owner. It is counted at face
    // value: it has not been paid out through the balance-date net cash used elsewhere.
    const elapsedFraction = Math.max(0, Math.min(1, elapsed - (year - 1)));
    pvStub += cashFlow * elapsedFraction;
    if (year <= completed) continue;
    const remainingFraction = 1 - elapsedFraction;
    // Mid-period convention: the remaining cash arrives evenly between now and the year end.
    const discountFactor = (1 + discountRate) ** -((Math.max(year - 1, elapsed) + year) / 2 - elapsed);
    const presentValue = cashFlow * remainingFraction * discountFactor;
    pvRemaining += presentValue;
    schedule.push({ year, periodEnd: new Date(anniversary(base, year)).toISOString().slice(0, 10),
      revenue: sales, netMargin: margin, netIncome: profit, growth: growthNow, returnOnEquity,
      reinvestment, cashFlow, remainingFraction, discountFactor, presentValue });
  }
  const terminalCashFlow = profit * (1 + terminalGrowth) * (1 - terminalRetention);
  const terminalValue = terminalCashFlow / (discountRate - terminalGrowth);
  // Terminal cash also arrives through each year, so the perpetuity is discounted half a year less.
  const pvTerminal = terminalValue * (1 + discountRate) ** -(years - elapsed - 0.5);
  const excessCash = Number.isFinite(p.excessCash) && p.excessCash! > 0 ? p.excessCash! : 0;
  const pvExplicit = pvStub + pvRemaining;
  const equityValue = pvExplicit + pvTerminal + excessCash;
  if (![equityValue, terminalValue, terminalCashFlow].every(Number.isFinite)) return null;
  return { schedule, perShare: Math.max(0, equityValue / shares), equityValue, pvExplicit, pvStub, pvTerminal, excessCash,
    terminalShare: equityValue > 0 ? pvTerminal / equityValue : 0, terminalValue, terminalCashFlow,
    terminalReturnOnEquity: terminalRoe, terminalRetention, conversionGap: gap, exitMultipleImplied: terminalValue / profit };
}

export type OperatingGridCell = { discountRate: number; terminalGrowth: number; perShare: number | null };

const span = (values: (number | null | undefined)[]) => {
  const valid = values.filter((n): n is number => n != null && Number.isFinite(n));
  return valid.length ? { low: Math.min(...valid), high: Math.max(...valid) } : null;
};

export function operatingCases(p: OperatingDcfParams) {
  const base = operatingDcf(p);
  if (!base) return null;
  const grid: OperatingGridCell[] = [];
  const { discountRateDeltas, terminalGrowthDeltas } = MODEL_TEMPLATE.sensitivity;
  for (const dr of discountRateDeltas) {
    for (const dg of terminalGrowthDeltas) {
      const discountRate = p.discountRate + dr;
      const terminalGrowth = p.terminalGrowth + dg;
      grid.push({ discountRate, terminalGrowth, perShare: operatingDcf({ ...p, discountRate, terminalGrowth })?.perShare ?? null });
    }
  }
  // Operating scenarios stress growth, margin and returns at the base discount rate and terminal
  // growth. The rate grid is reported separately: stacking the two measured duration, not the business.
  // Historical conversion is held fixed. Negative observed margins remain valid downside starts.
  const gap = conversionGap(p);
  const lowMargin = p.marginRange?.low, highMargin = p.marginRange?.high;
  const bear = project({ ...p, growth: Math.min(p.growth, p.growthRange?.low ?? p.growth),
    netMargin: Math.min(p.netMargin, lowMargin ?? p.netMargin),
    terminalMargin: lowMargin != null && lowMargin > 0 ? Math.min(p.terminalMargin, lowMargin) : p.terminalMargin,
    roe: Math.min(p.roe, p.roeRange?.low ?? p.roe) }, gap);
  const bull = project({ ...p, growth: Math.max(p.growth, p.growthRange?.high ?? p.growth),
    netMargin: Math.max(p.netMargin, highMargin ?? p.netMargin),
    terminalMargin: highMargin != null && highMargin <= 1 ? Math.max(p.terminalMargin, highMargin) : p.terminalMargin,
    roe: Math.max(p.roe, p.roeRange?.high ?? p.roe) }, gap);
  const gridRange = span([base.perShare, ...grid.map(cell => cell.perShare)])!;
  const scenarioRange = span([base.perShare, bear?.perShare, bull?.perShare])!;
  return { base, bear, bull, grid, gridRange, scenarioRange,
    ivLow: Math.min(gridRange.low, scenarioRange.low), ivHigh: Math.max(gridRange.high, scenarioRange.high) };
}

export type ReverseOperatingGrowth = { status: "solved" | "outside-range" | "unavailable" | "ambiguous";
  growth: number | null; lower: number; upper: number };

export function reverseOperatingGrowth(price: number, p: OperatingDcfParams): ReverseOperatingGrowth {
  const lower = -0.2, upper = 0.4;
  const result = (status: ReverseOperatingGrowth["status"], growth: number | null = null) => ({ status, growth, lower, upper });
  if (!(Number.isFinite(price) && price > 0)) return result("unavailable");
  const diff = (growth: number) => {
    const forecast = operatingDcf({ ...p, growth });
    return forecast ? forecast.perShare - price : NaN;
  };
  // Reinvestment can make value non-monotonic in growth. Detect multiple bracketed
  // roots on a one-percentage-point grid before refining the unique candidate.
  const roots: number[] = [];
  const tolerance = Math.max(price * 1e-10, Number.EPSILON);
  let left = lower;
  let fLeft = diff(left);
  if (!Number.isFinite(fLeft)) return result("unavailable");
  if (Math.abs(fLeft) <= tolerance) roots.push(left);
  for (let i = 1; i <= 60; i++) {
    const right = lower + (upper - lower) * i / 60;
    const fRight = diff(right);
    if (!Number.isFinite(fRight)) return result("unavailable");
    if (Math.abs(fRight) <= tolerance) roots.push(right);
    else if (Math.abs(fLeft) > tolerance && Math.sign(fLeft) !== Math.sign(fRight)) {
      let a = left, b = right;
      for (let j = 0; j < 52; j++) {
        const mid = (a + b) / 2;
        if (Math.sign(diff(mid)) === Math.sign(fLeft)) a = mid;
        else b = mid;
      }
      roots.push((a + b) / 2);
    }
    if (roots.length > 1) return result("ambiguous");
    left = right;
    fLeft = fRight;
  }
  if (!roots.length) return result("outside-range");
  return Math.abs(diff(roots[0])) <= tolerance ? result("solved", roots[0]) : result("unavailable");
}
