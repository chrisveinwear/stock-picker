/**
 * Test fixtures for the sector models, built from the Yahoo Finance records behind the saved
 * 2026-11-30 and 2026-12-12 reports (reports/<TICKER>.AX). Where a report shows only a ratio
 * (CBA's return on equity), the equity series is back-solved to reproduce it. Amounts in AUD.
 */
import { emptyFinancialYear, type FinancialYear } from "../yahoo-finance";
import { DEFAULTS, type AssumptionKey, type ResolvedAssumptions, type Tagged } from "./assumptions";
import type { EquityObservations } from "./inputs";

export const FIXTURE_AS_OF = "2026-12-11T06:00:00.000Z";
export const policy = (overrides: Partial<Record<AssumptionKey, number>> = {}) => Object.fromEntries(Object.entries(DEFAULTS).map(([k, value]) =>
  [k, k in overrides ? { value: overrides[k as AssumptionKey]!, source: "ticker" } : { value, source: "default" }])) as Record<AssumptionKey, Tagged> as ResolvedAssumptions;

type Row = Partial<Omit<FinancialYear, "date">>;
function history(rows: Record<string, Row>): FinancialYear[] {
  return Object.entries(rows).map(([date, fields]) => ({ ...emptyFinancialYear(date), ...fields,
    fieldCurrencies: Object.fromEntries(Object.keys(fields).filter(k => k !== "ordinarySharesNumber").map(k => [k, "AUD"])) }));
}
const B = 1e9, M = 1e6;

function snapshot(ticker: string, fundamentals: Record<string, unknown>, rows: Record<string, Row>, extra: Partial<EquityObservations> = {}): EquityObservations {
  return { ticker, asOf: FIXTURE_AS_OF, history: history(rows), filings: [], fx: null, betaEvidence: null,
    fundamentals: { ticker, priceCurrency: "AUD", financialCurrency: "AUD", priceAsOf: FIXTURE_AS_OF, quoteType: "EQUITY", ...fundamentals },
    ...extra } as EquityObservations;
}

/** Commonwealth Bank: no revenue, deposit-driven negative operating cash, ROE 14.0/13.0/13.3/13.8%. */
export const cba = (over: Record<string, unknown> = {}, rows?: Record<string, Row>) => snapshot("CBA.AX", {
  sector: "Financial Services", industry: "Banks - Diversified", price: 167.19, sharesOutstanding: 1.672 * B,
  trailingPE: 26.41, epsTrailing: 6.33, dividendYieldPct: 2.9, beta: 0.8, ...over,
}, rows ?? {
  "2022-06-30": { stockholdersEquity: 70.5 * B, ordinarySharesNumber: 1.70 * B },
  "2023-06-30": { netIncome: 9.998 * B, stockholdersEquity: 72.3 * B, operatingCashFlow: -8.39 * B, capitalExpenditure: -1.568 * B, ordinarySharesNumber: 1.68 * B },
  "2024-06-30": { netIncome: 9.394 * B, stockholdersEquity: 72.3 * B, operatingCashFlow: -25.623 * B, capitalExpenditure: -1.322 * B, ordinarySharesNumber: 1.67 * B },
  "2025-06-30": { netIncome: 10.116 * B, stockholdersEquity: 79.9 * B, operatingCashFlow: -0.825 * B, capitalExpenditure: -1.636 * B, ordinarySharesNumber: 1.67 * B },
  "2026-06-30": { netIncome: 10.866 * B, stockholdersEquity: 77.5 * B, operatingCashFlow: -6.503 * B, capitalExpenditure: -2.04 * B, ordinarySharesNumber: 1.672 * B },
});

/** nib holdings (NHF.AX), a health insurer Yahoo files under Insurance - Specialty. */
export const nhf = (over: Record<string, unknown> = {}) => snapshot("NHF.AX", {
  sector: "Financial Services", industry: "Insurance - Specialty", price: 7.25, sharesOutstanding: 490.69 * M,
  trailingPE: 19.75, epsTrailing: 7.25 / 19.75, dividendYieldPct: 3.9, beta: 0.6, ...over,
}, {
  "2023-06-30": { totalRevenue: 3123.4 * M, netIncome: 191.1 * M, stockholdersEquity: 980.9 * M, operatingCashFlow: 246.7 * M, capitalExpenditure: -52.3 * M, ordinarySharesNumber: 483.4 * M },
  "2024-06-30": { totalRevenue: 3402.2 * M, netIncome: 185.6 * M, stockholdersEquity: 1042.8 * M, operatingCashFlow: 257.1 * M, capitalExpenditure: -48.6 * M, ordinarySharesNumber: 485.1 * M },
  "2025-06-30": { totalRevenue: 3589.2 * M, netIncome: 199.8 * M, stockholdersEquity: 1111.1 * M, operatingCashFlow: 165.7 * M, capitalExpenditure: -53.6 * M, ordinarySharesNumber: 487.0 * M },
  "2026-06-30": { totalRevenue: 3775.6 * M, netIncome: 187.5 * M, stockholdersEquity: 1152.3 * M, operatingCashFlow: 199.1 * M, capitalExpenditure: -34.4 * M, ordinarySharesNumber: 488.9 * M },
});

/** Dexus (DXS.AX), REIT - Office: revaluation losses in 2023–24, operating cash steady. */
export const dxs = (over: Record<string, unknown> = {}) => snapshot("DXS.AX", {
  sector: "Real Estate", industry: "REIT - Office", price: 6.30, sharesOutstanding: 1063.67 * M,
  trailingPE: 11.0, epsTrailing: 6.30 / 11.0, dividendYieldPct: 5.9, beta: 0.784, ...over,
}, {
  "2023-06-30": { totalRevenue: 837.7 * M, netIncome: -685.2 * M, stockholdersEquity: 12264.3 * M, operatingCashFlow: 770.9 * M, capitalExpenditure: -8.0 * M, totalDebt: 5345.8 * M, cashAndCashEquivalents: 123.9 * M, ordinarySharesNumber: 1075.565 * M },
  "2024-06-30": { totalRevenue: 880.9 * M, netIncome: -1578.9 * M, stockholdersEquity: 10164.8 * M, operatingCashFlow: 613.5 * M, capitalExpenditure: -2.4 * M, totalDebt: 5004.5 * M, cashAndCashEquivalents: 54.0 * M, ordinarySharesNumber: 1075.565 * M },
  "2025-06-30": { totalRevenue: 921.2 * M, netIncome: 156.5 * M, stockholdersEquity: 9898.1 * M, operatingCashFlow: 811.3 * M, capitalExpenditure: -13.2 * M, totalDebt: 4829.2 * M, cashAndCashEquivalents: 65.3 * M, ordinarySharesNumber: 1075.565 * M },
  "2026-06-30": { totalRevenue: 662.1 * M, netIncome: 610.4 * M, stockholdersEquity: 9947.2 * M, operatingCashFlow: 545.5 * M, capitalExpenditure: -33.5 * M, totalDebt: 4654.4 * M, cashAndCashEquivalents: 57.8 * M, ordinarySharesNumber: 1072.59 * M },
});

export const APA_PROFILE = {
  ticker: "APA.AX", issuer: "APA Group", publishedAt: "2026-08-20", sector: "Utilities", industry: "Gas transmission infrastructure",
  model: "regulated-infrastructure",
  reason: "The stapled infrastructure interests require an estimate of distributions supported by regulated and contracted assets. Parent unitholder earnings and group operating cash cover different claims.",
  url: "https://admin.apa.com.au/media/no3bvy1y/fy26-annual-report.pdf",
};

/** APA Group (APA.AX): reviewed profile routes it to infrastructure; heavy capex, distributions above earnings. */
export const apa = (over: Record<string, unknown> = {}) => snapshot("APA.AX", {
  sector: "Utilities", industry: "Utilities - Regulated Gas", price: 11.50, sharesOutstanding: 1332.8 * M,
  trailingPE: 71.4, epsTrailing: 11.50 / 71.4, dividendYieldPct: 5.1, beta: 0.6, ...over,
}, {
  "2023-06-30": { totalRevenue: 2841 * M, netIncome: 263 * M, stockholdersEquity: 1343 * M, operatingCashFlow: 1206 * M, capitalExpenditure: -1180 * M, totalDebt: 11586 * M, cashAndCashEquivalents: 513 * M, ordinarySharesNumber: 1179.9 * M },
  "2024-06-30": { totalRevenue: 3030 * M, netIncome: 978 * M, stockholdersEquity: 3248 * M, operatingCashFlow: 1156 * M, capitalExpenditure: -1096 * M, totalDebt: 12992 * M, cashAndCashEquivalents: 676 * M, ordinarySharesNumber: 1283.35 * M },
  "2025-06-30": { totalRevenue: 3182 * M, netIncome: 99 * M, stockholdersEquity: 1920 * M, operatingCashFlow: 1284 * M, capitalExpenditure: -964 * M, totalDebt: 14019 * M, cashAndCashEquivalents: 800 * M, ordinarySharesNumber: 1304.49 * M },
  "2026-06-30": { totalRevenue: 3016 * M, netIncome: 207 * M, stockholdersEquity: 2063 * M, operatingCashFlow: 1252 * M, capitalExpenditure: -845 * M, totalDebt: 14153 * M, cashAndCashEquivalents: 1636 * M, ordinarySharesNumber: 1323.75 * M },
}, { businessProfile: APA_PROFILE });

/** A toll-road operator filed by Yahoo under Infrastructure Operations (as Transurban is). */
export const tollRoad = () => snapshot("TCL.AX", {
  sector: "Industrials", industry: "Infrastructure Operations", price: 14.2, sharesOutstanding: 3.10 * B,
  trailingPE: 90, epsTrailing: 14.2 / 90, dividendYieldPct: 4.6, beta: 0.7,
}, {
  "2024-06-30": { totalRevenue: 4.1 * B, netIncome: 0.25 * B, stockholdersEquity: 12.0 * B, operatingCashFlow: 2.1 * B, capitalExpenditure: -1.0 * B, ordinarySharesNumber: 3.09 * B },
  "2025-06-30": { totalRevenue: 4.3 * B, netIncome: 0.30 * B, stockholdersEquity: 11.5 * B, operatingCashFlow: 2.3 * B, capitalExpenditure: -0.9 * B, ordinarySharesNumber: 3.10 * B },
  "2026-06-30": { totalRevenue: 4.5 * B, netIncome: 0.35 * B, stockholdersEquity: 11.1 * B, operatingCashFlow: 2.4 * B, capitalExpenditure: -0.8 * B, ordinarySharesNumber: 3.10 * B },
});
