/**
 * Compare statutory figures read from filings with what Yahoo reports for the same year.
 * A difference over 2% is flagged on the fact; neither side is changed.
 */
import type { FinancialYear } from "../yahoo-finance";
import { STATEMENT_FIELD } from "./facts";
import type { FilingFactRow } from "./store";

export const DISAGREEMENT = 0.02;
const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 7 * 86_400_000;

const fmt = (n: number) => Math.abs(n) >= 1e9 ? `${(n / 1e9).toFixed(2)}bn` : Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}m` : n.toLocaleString("en-AU");

/** The flag text for one fact, null when it agrees or cannot be compared. */
export function crossCheckFact(fact: Pick<FilingFactRow, "metric" | "label" | "periodEnd" | "periodType" | "value" | "scale" | "unit">, history: FinancialYear[]): string | null {
  const key = STATEMENT_FIELD[fact.metric];
  if (!key || fact.label || fact.periodType !== "annual" || !fact.periodEnd) return null;
  const year = history.find(y => near(y.date, fact.periodEnd!));
  const provider = year?.[key];
  if (year == null || typeof provider !== "number" || !Number.isFinite(provider)) return null;
  if (key !== "ordinarySharesNumber") {
    const currency = year.fieldCurrencies?.[key];
    if (currency && currency !== fact.unit) return `Not compared: Yahoo reports ${key} in ${currency}, the filing in ${fact.unit}`;
  }
  const filed = key === "capitalExpenditure" ? -Math.abs(fact.value * fact.scale) : fact.value * fact.scale;
  if (filed === 0) return provider === 0 ? null : `Yahoo ${fmt(provider)} vs filed 0`;
  const gap = provider / filed - 1;
  if (Math.abs(gap) <= DISAGREEMENT) return null;
  return `Yahoo ${fmt(provider)} for ${year.date} is ${(Math.abs(gap) * 100).toFixed(1)}% ${gap > 0 ? "higher" : "lower"} than the filing`;
}
