/**
 * What the valuation code may read from the filings pipeline.
 *
 * Only figures the owner has confirmed on /filings reach a valuation. Machine-read figures
 * stay on the review page until then, however well their quote checks out.
 */
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { getDb } from "@/db";
import { listFacts, type FactStatus } from "./store";
import type { FinancialYear, StatementMetric } from "../yahoo-finance";

export type FilingFact = {
  metric: string; label: string; period: string; periodEnd: string | null; periodType: string | null;
  value: number; unit: string; scale: number; status: FactStatus;
  source: { documentId: number; title: string; url: string; page: number; quote: string };
};

/** The app database when it exists; null in a fresh worktree or a test, so callers carry on without filings. */
function appDatabase(): Database.Database | null {
  if (!fs.existsSync(path.join(process.cwd(), "data", "stock-picker.db"))) return null;
  return getDb().$client;
}

function toFact(row: ReturnType<typeof listFacts>[number]): FilingFact {
  return {
    metric: row.metric, label: row.label, period: row.period, periodEnd: row.periodEnd, periodType: row.periodType,
    value: row.value, unit: row.unit, scale: row.scale, status: row.status,
    source: { documentId: row.documentId, title: row.documentTitle, url: row.documentUrl, page: row.page, quote: row.quote },
  };
}

/** Every figure for a ticker with the given statuses (default: confirmed only). */
export function filingFacts(ticker: string, opts: { db?: Database.Database | null; statuses?: FactStatus[] } = {}): FilingFact[] {
  const db = opts.db === undefined ? appDatabase() : opts.db;
  if (!db) return [];
  return listFacts(db, { ticker, statuses: opts.statuses ?? ["confirmed"] }).map(toFact);
}

/**
 * The newest figure for each metric and label: latest period end first, then the most recent
 * extraction. Guidance is kept apart from reported figures of the same metric.
 */
export function latestFilingFacts(ticker: string, opts: { db?: Database.Database | null; statuses?: FactStatus[] } = {}): FilingFact[] {
  return latestOf(filingFacts(ticker, opts));
}

export function latestOf(facts: FilingFact[]): FilingFact[] {
  const best = new Map<string, FilingFact>();
  for (const f of facts) {
    const key = `${f.metric}|${f.label.toLowerCase()}|${f.periodType === "guidance" ? "guidance" : "reported"}`;
    const current = best.get(key);
    if (!current || (f.periodEnd ?? "") > (current.periodEnd ?? "")) best.set(key, f);
  }
  return [...best.values()].sort((a, b) => a.metric.localeCompare(b.metric) || a.label.localeCompare(b.label));
}

/** Statutory filing metrics that map onto a provider statement field. */
export const STATEMENT_FIELD: Partial<Record<string, StatementMetric>> = {
  revenue: "totalRevenue", netProfit: "netIncome", operatingCashFlow: "operatingCashFlow",
  capex: "capitalExpenditure", sharesOnIssue: "ordinarySharesNumber",
};

const DAY = 86_400_000;
const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 7 * DAY;
const currencyOf = (row: FinancialYear) => Object.values(row.fieldCurrencies ?? {}).find(Boolean) ?? null;

/**
 * Fill fields the provider left empty from confirmed annual statutory figures. A provider value
 * is never replaced (disagreements are flagged on /filings instead), currencies are never
 * mixed, and each filled field records the document and page in `filingFacts`.
 */
export function fillFromFilingFacts(history: FinancialYear[], facts: FilingFact[]): { history: FinancialYear[]; notes: string[] } {
  const counts = new Map<string, number>();
  for (const row of history) for (const c of Object.values(row.fieldCurrencies ?? {})) if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  const common = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const notes: string[] = [];
  const out = history.map(year => {
    const row: FinancialYear = { ...year, fieldCurrencies: { ...year.fieldCurrencies } };
    const currency = currencyOf(year) ?? common;
    for (const f of facts) {
      const key = STATEMENT_FIELD[f.metric];
      if (!key || f.status !== "confirmed" || f.periodType !== "annual" || f.label || !f.periodEnd || !near(f.periodEnd, row.date)) continue;
      if (row[key] != null) continue;
      if (key !== "ordinarySharesNumber") {
        if (!currency || f.unit !== currency) continue;
        row.fieldCurrencies![key] = currency;
      } else if (f.unit !== "shares" && f.unit !== "securities" && f.unit !== "count" && f.unit !== "number") continue;
      const value = f.value * f.scale;
      row[key] = key === "capitalExpenditure" ? -Math.abs(value) : value;
      (row.filingFacts ??= {})[key] = `${f.source.title} p.${f.source.page}`;
      if (key === "operatingCashFlow") row.operatingCashFlowSource = `Confirmed filing figure (${f.source.title} p.${f.source.page})`;
      notes.push(`The provider omitted ${key} for ${row.date}; filled from the confirmed filing figure in ${f.source.title}, page ${f.source.page}.`);
    }
    return row;
  });
  return { history: out, notes };
}
