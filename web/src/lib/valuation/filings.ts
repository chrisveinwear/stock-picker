import fs from "node:fs";
import path from "node:path";
import catalogue from "../../../filings/annual.json";
import operatingStatements from "../../../filings/operating-statements.json";
import { statementMetrics, type StatementMetric } from "../yahoo-finance";

export const equityCashAdjustments = [
  "borrowingProceeds", "borrowingsRepaid", "leasePrincipal", "financingInterest",
  "netBusinessInvestment", "assetDisposalProceeds",
] as const;
export type FilingField = Exclude<StatementMetric, "ordinarySharesNumber" | "freeCashFlow"> | typeof equityCashAdjustments[number] | "nonCommonEquityAdjustment";
export type FilingPeriod = {
  start: string; end: string; vendorEnd?: string;
  periodType?: "annual" | "interim" | "stub";
  facts: Partial<Record<FilingField, number>>;
};
export type IssuerFiling = {
  ticker: string; issuer: string; publishedAt: string; currency: string; scale: number;
  reference: string; url: string; periods: FilingPeriod[];
  commonEquity?: "sole-claim" | "allocation-required";
  forecastCalendarChange?: {publishedAt?:string; url?:string; firstComparableAnnualEnd: string; reason: string};
  materialEvents?: { publishedAt?:string; url?:string; effectiveDate: string; description: string }[];
};

export function isAnnualPeriod(period: FilingPeriod) {
  const days = (Date.parse(period.end) - Date.parse(period.start)) / 86400000 + 1;
  return (period.periodType ?? "annual") === "annual" && days >= 350 && days <= 378;
}

/** Signed consolidated cash left for equity after capex, investments, interest,
 * lease principal and net debt funding. Sum in the original statement units. */
export function filedConsolidatedCashFlow(filing: IssuerFiling, period: FilingPeriod): number | null {
  if (!isAnnualPeriod(period)) return null;
  const fields = ["operatingCashFlow","capitalExpenditure",...equityCashAdjustments] as const;
  if (!fields.every(key => Number.isFinite(period.facts[key]))) return null;
  return fields.reduce((total, key) => total + period.facts[key]!, 0) * filing.scale;
}

export function filedEquityCashFlow(filing: IssuerFiling, period: FilingPeriod): number | null {
  const consolidated = filedConsolidatedCashFlow(filing, period);
  if (consolidated == null) return null;
  if (filing.commonEquity === "sole-claim") return consolidated;
  const allocation = period.facts.nonCommonEquityAdjustment;
  return filing.commonEquity === "allocation-required" && Number.isFinite(allocation)
    ? consolidated + allocation! * filing.scale : null;
}

/** Date-only filing releases become available after that UTC calendar date,
 * so an intraday replay never sees a filing before its unknown release time. */
export function availableFiling(filing: IssuerFiling, asOf: string) {
  return filing.publishedAt < asOf.slice(0,10);
}

function day(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
}

export function validateFilings(raw: unknown): IssuerFiling[] {
  if (!Array.isArray(raw)) throw new Error("Annual filings must be a JSON array.");
  const keys = new Set<string>([...statementMetrics.filter(k => k !== "ordinarySharesNumber" && k !== "freeCashFlow"), ...equityCashAdjustments,"nonCommonEquityAdjustment"]);
  for (const f of raw as IssuerFiling[]) {
    if (f?.forecastCalendarChange && (!day(f.forecastCalendarChange.firstComparableAnnualEnd) ||
        (f.forecastCalendarChange.publishedAt != null && !day(f.forecastCalendarChange.publishedAt)) ||
        !f.forecastCalendarChange.reason?.trim())) throw new Error("Invalid forecast calendar change.");
    if (!f || !/^[A-Z0-9][A-Z0-9.-]*$/.test(f.ticker) || !f.issuer || !day(f.publishedAt) ||
        !/^[A-Z]{3}$/.test(f.currency) || ![1,1000,1000000].includes(f.scale) ||
        !/^https:\/\//.test(f.url) || !f.reference || !Array.isArray(f.periods) || !f.periods.length) {
      throw new Error("Invalid annual filing identity, release, currency, scale or source.");
    }
    if (f.commonEquity != null && !["sole-claim","allocation-required"].includes(f.commonEquity)) {
      throw new Error(`Invalid common equity treatment for ${f.ticker}.`);
    }
    if (f.materialEvents && (!Array.isArray(f.materialEvents) || f.materialEvents.some(e =>
        !day(e.effectiveDate) || (e.publishedAt != null && !day(e.publishedAt)) || typeof e.description !== "string" || !e.description.trim()))) {
      throw new Error(`Invalid material event for ${f.ticker}.`);
    }
    const dates = new Set<string>();
    for (const p of f.periods) {
      if (!p || !day(p.start) || !day(p.end) || p.start >= p.end || p.end > f.publishedAt ||
          dates.has(p.end) || (p.vendorEnd != null && (!day(p.vendorEnd) || Math.abs(Date.parse(p.vendorEnd) - Date.parse(p.end)) > 7 * 86400000)) ||
          !p.facts || typeof p.facts !== "object" || !Object.keys(p.facts).length) {
        throw new Error(`Invalid annual filing period for ${f.ticker}.`);
      }
      if (!["annual","interim","stub"].includes(p.periodType ?? "annual") ||
          ((p.periodType ?? "annual") === "annual" && !isAnnualPeriod(p))) {
        throw new Error(`Unexpected annual period length or type for ${f.ticker} ${p.end}. Mark interim or stub explicitly.`);
      }
      dates.add(p.end);
      for (const [key, value] of Object.entries(p.facts)) {
        if (!keys.has(key) || !Number.isFinite(value) ||
            (["capitalExpenditure","borrowingsRepaid","leasePrincipal","financingInterest"].includes(key) && value > 0) ||
            (["borrowingProceeds","assetDisposalProceeds"].includes(key) && value < 0)) {
          throw new Error(`Invalid signed filing fact ${f.ticker} ${p.end} ${key}.`);
        }
      }
    }
  }
  return raw as IssuerFiling[];
}

export function filingsAsOf(ticker: string, asOf: string): IssuerFiling[] {
  if (!/^[A-Z0-9][A-Z0-9.-]*$/.test(ticker)) throw new Error("Invalid filing ticker");
  const supplemental = process.env.VALUATION_FILINGS_DIR;
  let extra: IssuerFiling[] = [];
  if (supplemental) {
    const file = path.join(supplemental, ticker + ".json");
    try {
      extra = validateFilings(JSON.parse(fs.readFileSync(file, "utf8")));
      if (extra.some(f => f.ticker !== ticker)) throw new Error("Filing file contains an unexpected instrument");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !fs.statSync(supplemental).isDirectory()) throw error;
    }
  }
  return [...validateFilings(catalogue), ...validateFilings(operatingStatements), ...extra]
    .filter(f => f.ticker === ticker && availableFiling(f, asOf))
    .map(f => {
      const entry = {...f};
      if (entry.materialEvents) entry.materialEvents = entry.materialEvents.filter(e=>(e.publishedAt ?? f.publishedAt)<asOf.slice(0,10));
      if (entry.forecastCalendarChange?.publishedAt && entry.forecastCalendarChange.publishedAt>=asOf.slice(0,10)) delete entry.forecastCalendarChange;
      return entry;
    })
    .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
}
