/**
 * Closed fiscal years do not change. When the provider omits a field or a whole year it
 * has returned before (Yahoo sometimes drops prior-year TotalRevenue), refill it from the
 * newest saved valuation snapshot that has it, and say so. Without this the number of
 * usable years, and with it every multi-year median, changes from one run to the next.
 * Values the provider does return are never overridden, so restatements win.
 *
 * Saved histories are the normalised ones: they also hold filed facts and earlier refills.
 * Filed facts are never taken from a snapshot (the filing overlay reapplies them from the
 * source), and a refilled value keeps the date of the snapshot it first came from in
 * `filledFrom`, so it is never presented as a fresh provider figure.
 */
import fs from "fs";
import { filesForTicker } from "../report-store";
import { emptyFinancialYear, statementMetrics, type FinancialYear, type StatementMetric } from "../yahoo-finance";

/** A statement year plus the snapshot date each refilled field first came from. */
export type FilledYear = FinancialYear & { filledFrom?: Partial<Record<StatementMetric, string>> };
export type SavedHistory = { date: string; history: FilledYear[] };

const DAY = 86_400_000;
/** A provider year-end and the issuer's actual 52/53-week close can differ by up to a week. */
const FISCAL_DATE_TOLERANCE_DAYS = 7;
/** Whole years are restored only this far behind the newest year the provider returned. */
const RESTORE_WINDOW_YEARS = 6;
const monetary = (key: StatementMetric) => key !== "ordinarySharesNumber";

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
 * Older snapshots carry no per-field currency. Their values are usable only when the same
 * year agrees with what the provider returned now: at least two monetary figures within 1%,
 * and no more disagreeing than agreeing. One matching figure can be a coincidence.
 */
function sameScale(fresh: FinancialYear, old: FinancialYear): boolean {
  let agree = 0, differ = 0;
  for (const key of statementMetrics) {
    const a = fresh[key], b = old[key];
    if (!monetary(key) || typeof a !== "number" || typeof b !== "number" || a === 0) continue;
    if (Math.abs(a - b) <= Math.abs(a) * 0.01) agree++; else differ++;
  }
  return agree >= 2 && agree >= differ;
}

/** One currency per row: the provider's own currency for any field it reported. */
function rowCurrency(row: FinancialYear): string | null {
  return Object.values(row.fieldCurrencies ?? {}).find(Boolean) ?? null;
}

/** The currency most fresh fields are labelled with. Null when the provider labelled nothing. */
function statementCurrency(history: FinancialYear[]): string | null {
  const counts = new Map<string, number>();
  for (const row of history) for (const c of Object.values(row.fieldCurrencies ?? {})) if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

const apart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;
/** The saved row for a provider year: the same date, or a filed row re-dated to the issuer's close. */
function savedYear(snapshot: SavedHistory, date: string): FilledYear | undefined {
  return snapshot.history.find(y => y.date === date) ??
    snapshot.history.find(y => y.filing && apart(y.date, date) <= FISCAL_DATE_TOLERANCE_DAYS);
}
/** A value the snapshot took from a filing is not provider data. */
const filed = (old: FilledYear, key: StatementMetric) => !!old.filing?.fields.includes(key) || !!old.filingFacts?.[key];

export function fillClosedYears(history: FinancialYear[], saved: SavedHistory[]): { history: FilledYear[]; notes: string[] } {
  const filled = new Map<string, { fields: Set<string>; dates: Set<string> }>();
  const mark = (origin: string, key: string, date: string) => {
    const entry = filled.get(origin) ?? { fields: new Set(), dates: new Set() };
    entry.fields.add(key); entry.dates.add(date);
    filled.set(origin, entry);
  };
  const common = statementCurrency(history);
  const result: FilledYear[] = history.map(year => {
    const row: FilledYear = { ...year, fieldCurrencies: { ...year.fieldCurrencies } };
    const currency = rowCurrency(year) ?? common;
    for (const key of statementMetrics) {
      if (row[key] != null) continue;
      for (const snapshot of saved) {
        const old = savedYear(snapshot, year.date);
        const value = old?.[key];
        if (!old || typeof value !== "number" || !Number.isFinite(value) || filed(old, key)) continue;
        if (monetary(key)) {
          // Never mix currencies: the fresh statements must name a currency, and the saved value
          // must carry the same label or, if unlabelled, sit on a row that demonstrably matches.
          const labelled = old.fieldCurrencies?.[key] ?? null;
          if (!currency || (labelled ? labelled !== currency : !sameScale(year, old))) continue;
          row.fieldCurrencies![key] = currency;
        }
        row[key] = value;
        const origin = old.filledFrom?.[key] ?? snapshot.date;
        (row.filledFrom ??= {})[key] = origin;
        mark(origin, key, year.date);
        break;
      }
    }
    return row;
  });

  // Restore whole closed years the provider no longer returns. Only labelled rows in the
  // statement currency qualify: an unlabelled row has nothing fresh to be checked against.
  const newest = history.map(y => y.date).sort().at(-1);
  if (newest && common) {
    const earliest = new Date(Date.parse(newest) - RESTORE_WINDOW_YEARS * 365.25 * DAY).toISOString().slice(0, 10);
    for (const snapshot of saved) {
      for (const old of snapshot.history) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(old.date) || old.date >= newest || old.date < earliest) continue;
        if (result.some(y => apart(y.date, old.date) <= FISCAL_DATE_TOLERANCE_DAYS)) continue;
        const row: FilledYear = { ...emptyFinancialYear(old.date), fieldCurrencies: {}, filledFrom: {} };
        for (const key of statementMetrics) {
          const value = old[key];
          if (typeof value !== "number" || !Number.isFinite(value) || filed(old, key)) continue;
          if (monetary(key)) {
            if (old.fieldCurrencies?.[key] !== common) continue;
            row.fieldCurrencies![key] = common;
          }
          row[key] = value;
          row.filledFrom![key] = old.filledFrom?.[key] ?? snapshot.date;
        }
        // A year needs a monetary figure to be worth restoring.
        if (!statementMetrics.some(key => monetary(key) && row[key] != null)) continue;
        for (const [key, origin] of Object.entries(row.filledFrom!)) mark(origin, key, old.date);
        result.push(row);
      }
    }
    result.sort((a, b) => a.date.localeCompare(b.date));
  }

  const notes = [...filled].sort((a, b) => b[0].localeCompare(a[0])).map(([snapshotDate, { fields, dates }]) =>
    `The provider omitted ${[...fields].join(", ")} for ${[...dates].sort().join(", ")}; filled from the saved ${snapshotDate} valuation snapshot (closed fiscal years).`);
  return { history: result, notes };
}
