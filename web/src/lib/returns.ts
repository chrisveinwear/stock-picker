// Return arithmetic for the portfolio report. Pure functions, no I/O.

/** A dated cash flow from the investor's side: negative = invested, positive = received. */
export type Flow = { date: string; amount: number };

export const HURDLE_PCT = 10;
const DAY_MS = 86400000;
const years = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS / 365.25;

export type MoneyWeighted = {
  /** Annualised internal rate of return, %. Null when the history is under a year. */
  annualisedPct: number | null;
  /** Return over the whole period, not annualised, %. */
  periodPct: number;
  years: number;
  from: string;
};

/**
 * Money-weighted return: the single yearly rate at which every dated cash flow,
 * plus today's value, nets to zero. It weights each dollar by how long it was
 * invested, so it answers "what did my money earn", which a simple gain over
 * cost does not.
 */
export function moneyWeightedReturn(flows: Flow[], terminalValue: number, asOf: string): MoneyWeighted | null {
  const dated = flows.filter(f => Number.isFinite(f.amount) && f.amount !== 0 && f.date <= asOf)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!dated.length || !Number.isFinite(terminalValue) || terminalValue < 0) return null;
  const from = dated[0].date;
  const span = years(from, asOf);
  if (!(span > 7 / 365.25)) return null; // too short to say anything
  const all = [...dated.map(f => ({ t: years(from, f.date), amount: f.amount })), { t: span, amount: terminalValue }];
  if (!all.some(f => f.amount < 0) || !all.some(f => f.amount > 0)) return null;
  const npv = (rate: number) => all.reduce((sum, f) => sum + f.amount / Math.pow(1 + rate, f.t), 0);
  // Net present value falls as the rate rises when money goes in first, so bisect.
  let low = -0.9999, high = 100;
  let atLow = npv(low), atHigh = npv(high);
  if (!Number.isFinite(atLow) || !Number.isFinite(atHigh) || atLow * atHigh > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (low + high) / 2, atMid = npv(mid);
    if (atMid === 0 || high - low < 1e-10) { low = high = mid; break; }
    if (atMid * atLow > 0) { low = mid; atLow = atMid; } else { high = mid; atHigh = atMid; }
  }
  const rate = (low + high) / 2;
  return {
    annualisedPct: span >= 1 ? rate * 100 : null,
    periodPct: (Math.pow(1 + rate, span) - 1) * 100,
    years: span,
    from,
  };
}

/** Gain over cost, %. Takes no account of when the money went in. */
export function simpleReturnPct(gain: number | null, cost: number | null): number | null {
  return gain != null && cost != null && Number.isFinite(gain) && cost > 0 ? gain / cost * 100 : null;
}

/** Compound a simple return over the time since the first purchase. Null under a year. */
export function annualisedSimplePct(simplePct: number | null, firstBought: string | null | undefined, asOf: string): number | null {
  if (simplePct == null || !firstBought || !/^\d{4}-\d{2}-\d{2}/.test(firstBought)) return null;
  const span = years(firstBought.slice(0, 10), asOf);
  if (!(span >= 1) || simplePct <= -100) return null;
  return (Math.pow(1 + simplePct / 100, 1 / span) - 1) * 100;
}

export type PricePoint = { date: string; close: number };

/** Last close on or before the date, if one exists within two weeks. */
export function priceOn(history: PricePoint[], date: string): number | null {
  let found: PricePoint | null = null;
  for (const p of history) {
    if (p.date > date) break;
    found = p;
  }
  return found && Date.parse(date) - Date.parse(found.date) <= 14 * DAY_MS ? found.close : null;
}

/**
 * What the same cash flows would be worth today in a benchmark fund. Every buy
 * buys benchmark units that day and every withdrawal sells them, using
 * dividend-adjusted prices. Null when the benchmark history does not cover
 * every flow, so a partial comparison is never shown as a full one.
 */
export function benchmarkValue(flows: Flow[], history: PricePoint[], asOf: string): number | null {
  const latest = priceOn(history, asOf);
  if (latest == null || !flows.length) return null;
  let units = 0;
  for (const f of [...flows].sort((a, b) => a.date.localeCompare(b.date))) {
    const price = priceOn(history, f.date);
    if (price == null) return null;
    units -= f.amount / price;
  }
  return units >= 0 ? units * latest : null;
}
