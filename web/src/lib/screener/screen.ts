/**
 * Quantitative screen against the thresholds in the repo-root CLAUDE.md.
 * Pure functions, no I/O. Every metric ends in exactly one of four states:
 *   pass | fail  – the data was there and the threshold was applied
 *   gap          – the data was missing; never counted as a pass or a fail
 *   na           – the ratio does not describe this kind of business
 */
import { yearMetrics } from "../equity-research";
import type { EquityFundamentals, FinancialYear } from "../yahoo-finance";
import { METRICS, METRIC_LABELS, type MetricKey, type MetricStatus, type MetricResult } from "./metrics";

export const THRESHOLDS = {
  peMax: 20, peIdeal: 15, pbMax: 2.5, roeMin: 0.15, netMarginMin: 0.10,
  debtToEquityMax: 1, interestCoverMin: 5, fcfYears: 3, roeMinYears: 3,
} as const;

export { METRICS, METRIC_LABELS, type MetricKey, type MetricStatus, type MetricResult };
export type FinancialKind = "bank" | "insurer" | "reit";

/** Ratios that do not describe these businesses, and why. */
const NOT_APPLICABLE: Record<FinancialKind, Partial<Record<MetricKey, string>>> = {
  bank: {
    netMargin: "A bank's revenue is net interest income, so net margin is not comparable.",
    debtToEquity: "Deposits and wholesale funding are a bank's raw material; judge capital by CET1 instead.",
    interestCover: "Interest is a bank's cost of goods, not a financing charge.",
    fcf: "Loan and deposit flows sit in operating cash flow, so free cash flow is not meaningful.",
  },
  insurer: {
    interestCover: "Investment income and claims reserves distort EBIT for an insurer.",
    fcf: "Premium float and reserve movements dominate an insurer's cash flow.",
  },
  reit: {
    pe: "Statutory profit includes property revaluations; use price to funds from operations.",
    roe: "Statutory profit includes property revaluations.",
    netMargin: "Statutory profit includes property revaluations.",
    fcf: "Trusts distribute most cash; judge by funds from operations and gearing.",
  },
};

/** Classify by Yahoo industry first; the index sector label is only a fallback for trusts. */
export function financialKind(sector: string | null | undefined, industry: string | null | undefined, name?: string | null): FinancialKind | null {
  const i = (industry ?? "").toLowerCase();
  if (/\bbanks?\b/.test(i)) return "bank";
  if (/insurance/.test(i) && !/broker/.test(i)) return "insurer";
  if (/\breit\b/.test(i)) return "reit";
  if (!i && /real estate/i.test(sector ?? "") && /\b(reit|trust)\b/i.test(name ?? "")) return "reit";
  return null;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const latest = <T,>(xs: T[], pick: (x: T) => number | null) => {
  for (let i = xs.length - 1; i >= 0; i--) { const v = pick(xs[i]); if (finite(v)) return v; }
  return null;
};
const judged = (value: number | null, ok: (v: number) => boolean, gapNote: string, note?: string): MetricResult =>
  value == null ? { value: null, status: "gap", note: gapNote } : { value, status: ok(value) ? "pass" : "fail", ...(note ? { note } : {}) };

export type ScreenOutcome = {
  kind: FinancialKind | null;
  metrics: Record<MetricKey, MetricResult>;
  passes: number; fails: number; gaps: number; notApplicable: number;
  peIdeal: boolean;
  roeYears: number;
  statementYears: number;
  latestStatementDate: string | null;
};

export function screenCompany(input: {
  sector?: string | null; name?: string | null;
  fundamentals: EquityFundamentals | null;
  history: FinancialYear[] | null;
}): ScreenOutcome {
  const f = input.fundamentals;
  const years = yearMetrics(input.history ?? []);
  const sorted = [...(input.history ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  const kind = financialKind(f?.sector ?? input.sector, f?.industry, f?.companyName ?? input.name);
  const T = THRESHOLDS;

  // P/E: Yahoo reports no trailing P/E for a loss-maker, which is a fail, not a gap.
  const pe: MetricResult = finite(f?.trailingPE) && f.trailingPE > 0
    ? { value: f.trailingPE, status: f.trailingPE < T.peMax ? "pass" : "fail", ...(f.trailingPE < T.peIdeal ? { note: "Below the ideal 15×" } : {}) }
    : finite(f?.epsTrailing) && f.epsTrailing <= 0 ? { value: null, status: "fail", note: "Trailing earnings are zero or negative" }
    : { value: null, status: "gap", note: "No trailing P/E from Yahoo Finance" };

  const pb: MetricResult = finite(f?.priceToBook)
    ? f.priceToBook > 0 ? { value: f.priceToBook, status: f.priceToBook < T.pbMax ? "pass" : "fail" }
      : { value: f.priceToBook, status: "fail", note: "Book value is zero or negative" }
    : { value: null, status: "gap", note: "No price-to-book from Yahoo Finance" };

  const roes = years.map(y => y.roe).filter(finite);
  const roeAvg = roes.length ? roes.reduce((s, v) => s + v, 0) / roes.length : null;
  const roe: MetricResult = roes.length >= T.roeMinYears
    ? { value: roeAvg, status: roeAvg! > T.roeMin ? "pass" : "fail", note: `Average of ${roes.length} years (threshold is written for 10)` }
    : { value: roeAvg, status: "gap", note: `Only ${roes.length} year${roes.length === 1 ? "" : "s"} of ROE; need ${T.roeMinYears}` };

  const marginFromStatements = latest(years, y => y.netMargin);
  const netMarginValue = marginFromStatements ?? (finite(f?.profitMarginsPct) ? f.profitMarginsPct / 100 : null);
  const netMargin = judged(netMarginValue, v => v > T.netMarginMin, "No net income and revenue pair",
    marginFromStatements == null && netMarginValue != null ? "Trailing figure from Yahoo; no annual statement" : undefined);

  // Yahoo's summary debt/equity is a percentage.
  const deFromStatements = latest(years, y => y.debtToEquity);
  const deValue = deFromStatements ?? (finite(f?.debtToEquity) ? f.debtToEquity / 100 : null);
  const debtToEquity = judged(deValue, v => v < T.debtToEquityMax, "No total debt and equity pair",
    deFromStatements == null && deValue != null ? "Latest-quarter figure from Yahoo; no annual statement" : undefined);

  const last = sorted.at(-1);
  const cover = latest(years.slice(-1), y => y.interestCoverage);
  const interestCover: MetricResult = cover != null ? { value: cover, status: cover > T.interestCoverMin ? "pass" : "fail" }
    : last && last.totalDebt === 0 ? { value: null, status: "pass", note: "No debt reported" }
    : { value: null, status: "gap", note: "No EBIT and interest expense pair for the latest year" };

  const recent = years.slice(-T.fcfYears).map(y => y.freeCashFlow);
  const known = recent.filter(finite);
  const positiveYears = known.filter(v => v > 0).length;
  const fcf: MetricResult = known.some(v => v <= 0)
    ? { value: positiveYears, status: "fail", note: `Positive in ${positiveYears} of the last ${known.length} reported years` }
    : known.length === T.fcfYears && recent.length === T.fcfYears ? { value: positiveYears, status: "pass" }
    : { value: positiveYears, status: "gap", note: `Free cash flow reported for ${known.length} of the last ${T.fcfYears} years` };

  const metrics: Record<MetricKey, MetricResult> = { pe, pb, roe, netMargin, debtToEquity, interestCover, fcf };
  if (kind) for (const key of METRICS) {
    const reason = NOT_APPLICABLE[kind][key];
    if (reason) metrics[key] = { value: metrics[key].value, status: "na", note: reason };
  }
  const count = (s: MetricStatus) => METRICS.filter(k => metrics[k].status === s).length;
  return {
    kind, metrics, passes: count("pass"), fails: count("fail"), gaps: count("gap"), notApplicable: count("na"),
    peIdeal: metrics.pe.status === "pass" && finite(metrics.pe.value) && metrics.pe.value < T.peIdeal,
    roeYears: roes.length, statementYears: sorted.length, latestStatementDate: last?.date ?? null,
  };
}
