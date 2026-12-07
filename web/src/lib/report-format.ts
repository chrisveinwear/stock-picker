/**
 * Display rounding for code-generated reports. Prices keep 2dp (4dp below 10c so
 * sub-dime ASX quotes stay meaningful), percentages 1dp, ratios 2dp. The unrounded
 * values stay in the valuation sidecar for audit and replay.
 */
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const roundTo = (v: number, dp: number) => {
  const f = 10 ** dp;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
};

export const priceDecimals = (v: number) => Math.abs(v) >= 0.1 || v === 0 ? 2 : 4;

export function roundPrice(v: number): number;
export function roundPrice(v: number | null | undefined): number | null;
export function roundPrice(v: number | null | undefined) {
  return finite(v) ? roundTo(v, priceDecimals(v)) : null;
}
export function roundPct(v: number): number;
export function roundPct(v: number | null | undefined): number | null;
export function roundPct(v: number | null | undefined) {
  return finite(v) ? roundTo(v, 1) : null;
}
export function roundRatio(v: number | null | undefined) {
  return finite(v) ? roundTo(v, 2) : null;
}

const UNAVAILABLE = "Data unavailable";
const fixed = (v: number, dp: number) => v.toLocaleString("en-AU", { minimumFractionDigits: dp, maximumFractionDigits: dp });

/** A$-style price with fixed decimals, e.g. 3.85 or 0.0350. */
export const fmtPrice = (v: number | null | undefined, missing = UNAVAILABLE) =>
  finite(v) ? fixed(v, priceDecimals(v)) : missing;
/** A percentage already expressed in percent units (12.3 → "12.3%"). */
export const fmtPct = (v: number | null | undefined, missing = UNAVAILABLE) =>
  finite(v) ? `${fixed(roundTo(v, 1), 1)}%` : missing;
/** A decimal fraction shown as a percentage (0.123 → "12.3%"). */
export const fmtRate = (v: number | null | undefined, missing = UNAVAILABLE) =>
  finite(v) ? fmtPct(v * 100) : missing;
export const fmtSignedPct = (v: number | null | undefined, missing = UNAVAILABLE) =>
  finite(v) ? `${v > 0 ? "+" : ""}${fmtPct(v)}` : missing;
export const fmtRatio = (v: number | null | undefined, missing = UNAVAILABLE) =>
  finite(v) ? fixed(v, 2) : missing;
/** Whole-unit amounts such as cash flows in dollars. */
export const fmtAmount = (v: number | null | undefined, missing = UNAVAILABLE) =>
  finite(v) ? Math.round(v).toLocaleString("en-AU") : missing;
/** Millions with one decimal (1,592,618,000 → "1,592.6"). */
export const fmtMillions = (v: number | null | undefined, missing = UNAVAILABLE) =>
  finite(v) ? fixed(v / 1e6, 1) : missing;
/** General number: up to 2dp, no trailing zeros. */
export const fmtNumber = (v: number | null | undefined, missing = UNAVAILABLE) =>
  finite(v) ? v.toLocaleString("en-AU", { maximumFractionDigits: 2 }) : missing;
