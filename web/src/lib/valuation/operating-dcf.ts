// A nominal, levered cash-flow model for a profitable operating company.
// All monetary fields are aggregate amounts in the projection currency except perShare.
import { MODEL_TEMPLATE } from "./model-template";

export type OperatingDcfParams = {
  revenue: number;
  netMargin: number;
  terminalMargin: number;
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
  discountFactor: number;
  presentValue: number;
};

export type OperatingForecast = {
  schedule: ForecastYear[];
  perShare: number;
  equityValue: number;
  pvExplicit: number;
  pvTerminal: number;
  terminalShare: number;
  terminalValue: number;
  terminalCashFlow: number;
  terminalReturnOnEquity: number;
  terminalRetention: number;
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
  return project(p, openingRetention(p));
}

/** Cash above earnings (e.g. depreciation ahead of capex) is credited up to this share of income. */
export const MAX_CASH_RELEASE = 0.5;

function openingRetention(p: OperatingDcfParams): number | null {
  // The base is a multi-year median, so a structural cash surplus is credited, capped and
  // faded to the terminal retention rate over the explicit horizon.
  if (p.baseCashFlow == null) return null;
  const income = p.baseNetIncome != null && p.baseNetIncome > 0 ? p.baseNetIncome : p.revenue * p.netMargin;
  return Math.max(-MAX_CASH_RELEASE, 1 - p.baseCashFlow / income);
}

function project(p: OperatingDcfParams, initialRetention: number | null): OperatingForecast | null {
  const { revenue, netMargin, terminalMargin, growth, terminalGrowth, roe, terminalRoe,
    discountRate, shares, years, baseCashFlow } = p;
  if (![revenue, netMargin, terminalMargin, growth, terminalGrowth, roe, terminalRoe, discountRate,
    shares, years].every(Number.isFinite) || !(revenue > 0 && shares > 0 && roe > 0 && terminalRoe > 0 &&
    terminalMargin > 0 && netMargin <= 1 && terminalMargin <= 1 &&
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
  let pvExplicit = 0;
  let profit = 0;
  for (let year = 1; year <= years; year++) {
    const progress = (year - 1) / (years - 1);
    const next = Math.min(1, year / (years - 1));
    const growthNow = interpolate(growth, terminalGrowth, progress);
    const nextGrowth = interpolate(growth, terminalGrowth, next);
    const margin = interpolate(netMargin, terminalMargin, progress);
    const nextMargin = interpolate(netMargin, terminalMargin, next);
    const returnOnEquity = interpolate(roe, terminalRoe, progress);
    sales *= 1 + growthNow;
    profit = sales * margin;
    // Equity reinvested this year funds next year's sales growth. Margin recovery on the
    // existing sales base needs no new equity, so it is not charged as reinvestment.
    const required = Math.max(0, sales * nextGrowth * nextMargin) / returnOnEquity;
    const retention = initialRetention == null ? 0 : interpolate(initialRetention, terminalRetention, progress);
    const historical = Math.max(0, profit) * retention;
    // A historical cash release is net of the reinvestment that growth still requires.
    const reinvestment = retention < 0 ? required + historical : Math.max(required, historical);
    const cashFlow = profit - reinvestment;
    if (year <= completed) continue;
    const remainingFraction = Math.min(1, year - elapsed);
    const discountFactor = (1 + discountRate) ** -(year - elapsed);
    // Stub assumes uniform generation through the period and an end-of-year distribution.
    const presentValue = cashFlow * remainingFraction * discountFactor;
    pvExplicit += presentValue;
    schedule.push({ year, periodEnd: new Date(anniversary(base, year)).toISOString().slice(0, 10),
      revenue: sales, netMargin: margin, netIncome: profit, growth: growthNow, returnOnEquity,
      reinvestment, cashFlow, remainingFraction, discountFactor, presentValue });
  }
  const terminalCashFlow = profit * (1 + terminalGrowth) * (1 - terminalRetention);
  const terminalValue = terminalCashFlow / (discountRate - terminalGrowth);
  const pvTerminal = terminalValue * (1 + discountRate) ** -(years - elapsed);
  const excessCash = Number.isFinite(p.excessCash) && p.excessCash! > 0 ? p.excessCash! : 0;
  const equityValue = pvExplicit + pvTerminal + excessCash;
  if (![equityValue, terminalValue, terminalCashFlow].every(Number.isFinite)) return null;
  return { schedule, perShare: Math.max(0, equityValue / shares), equityValue, pvExplicit, pvTerminal,
    terminalShare: equityValue > 0 ? pvTerminal / equityValue : 0, terminalValue, terminalCashFlow,
    terminalReturnOnEquity: terminalRoe, terminalRetention, exitMultipleImplied: terminalValue / profit };
}

export type OperatingGridCell = { discountRate: number; terminalGrowth: number; perShare: number | null };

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
  // Hold historical conversion fixed while stressing forecasts. Negative observed margins
  // remain valid downside cases for an otherwise profitable base company.
  const retention = openingRetention(p);
  const bear = project({ ...p, growth: Math.min(p.growth, p.growthRange?.low ?? p.growth),
    netMargin: Math.min(p.netMargin, p.marginRange?.low ?? p.netMargin),
    roe: Math.min(p.roe, p.roeRange?.low ?? p.roe), discountRate: p.discountRate + Math.max(...discountRateDeltas),
    terminalGrowth: p.terminalGrowth + Math.min(...terminalGrowthDeltas) }, retention);
  const bull = project({ ...p, growth: Math.max(p.growth, p.growthRange?.high ?? p.growth),
    netMargin: Math.max(p.netMargin, p.marginRange?.high ?? p.netMargin),
    roe: Math.max(p.roe, p.roeRange?.high ?? p.roe), discountRate: p.discountRate + Math.min(...discountRateDeltas),
    terminalGrowth: p.terminalGrowth + Math.max(...terminalGrowthDeltas) }, retention);
  const values = [base.perShare, bear?.perShare, bull?.perShare, ...grid.map(cell => cell.perShare)]
    .filter((n): n is number => n != null);
  return { base, bear, bull, grid, ivLow: Math.min(...values), ivHigh: Math.max(...values) };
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
