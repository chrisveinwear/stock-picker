/**
 * Closed fiscal years do not change. When the provider omits a field it has
 * returned before (Yahoo sometimes drops prior-year TotalRevenue), refill it
 * from the newest saved valuation snapshot that has it, and say so.
 * Values the provider does return are never overridden, so restatements win.
 */
import fs from "fs";
import { filesForTicker } from "../report-store";
import { statementMetrics, type FinancialYear } from "../yahoo-finance";

export type SavedHistory = { date: string; history: FinancialYear[] };

/** Saved equity statement histories for a ticker, newest report first. */
export function savedStatementHistories(ticker: string): SavedHistory[] {
  return filesForTicker(ticker)
    .sort((a, b) => b.date.localeCompare(a.date))
    .flatMap(report => {
      try {
        const p = report.filePath.replace(/\.md$/, ".valuation.json");
        if (!fs.existsSync(p)) return [];
        const model = JSON.parse(fs.readFileSync(p, "utf-8"))?.model;
        return model?.kind === "equity" && Array.isArray(model.history) ? [{ date: report.date, history: model.history }] : [];
      } catch {
        return [];
      }
    });
}

/**
 * Older snapshots carry no per-field currency. Their values are usable only when
 * the same year agrees, within 1%, with a monetary figure the provider returned
 * now, which shows the snapshot is in the same statement currency.
 */
function sameScale(fresh: FinancialYear, old: FinancialYear): boolean {
  return statementMetrics.some(key => {
    const a = fresh[key], b = old[key];
    return key !== "ordinarySharesNumber" && typeof a === "number" && typeof b === "number" && a !== 0 &&
      Math.abs(a - b) <= Math.abs(a) * 0.01;
  });
}

/** One currency per row: the provider's own currency for any field it reported. */
function rowCurrency(row: FinancialYear): string | null {
  return Object.values(row.fieldCurrencies ?? {}).find(Boolean) ?? null;
}

export function fillClosedYears(history: FinancialYear[], saved: SavedHistory[]): { history: FinancialYear[]; notes: string[] } {
  const filled = new Map<string, { fields: Set<string>; dates: Set<string> }>();
  const result = history.map(year => {
    const row: FinancialYear = { ...year, fieldCurrencies: { ...year.fieldCurrencies } };
    const currency = rowCurrency(year);
    for (const key of statementMetrics) {
      if (row[key] != null) continue;
      for (const snapshot of saved) {
        const old = snapshot.history.find(y => y.date === year.date);
        const value = old?.[key];
        if (typeof value !== "number" || !Number.isFinite(value)) continue;
        const labelled = key === "ordinarySharesNumber" ? null : old?.fieldCurrencies?.[key] ?? null;
        // Never mix currencies: a monetary value needs the same reported currency as this row.
        if (key !== "ordinarySharesNumber") {
          if (labelled ? currency != null && labelled !== currency : !(currency && old && sameScale(year, old))) continue;
        }
        const oldCurrency = key === "ordinarySharesNumber" ? null : labelled ?? currency;
        row[key] = value;
        if (oldCurrency) row.fieldCurrencies![key] = oldCurrency;
        const entry = filled.get(snapshot.date) ?? { fields: new Set(), dates: new Set() };
        entry.fields.add(key); entry.dates.add(year.date);
        filled.set(snapshot.date, entry);
        break;
      }
    }
    return row;
  });
  const notes = [...filled].map(([snapshotDate, { fields, dates }]) =>
    `The provider omitted ${[...fields].join(", ")} for ${[...dates].sort().join(", ")}; filled from the saved ${snapshotDate} valuation snapshot (closed fiscal years).`);
  return { history: result, notes };
}
