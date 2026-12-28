import { getReferenceRate, FX_SOURCE, type FxRate } from "../fx";
import { adjustedBeta, checkBeta, type BetaEvidence } from "./beta-check";
import { businessProfileAsOf, type BusinessProfile } from "./business-profile";
import {
  captureAsxBetaEvidence, emptyFinancialYear, getEquityFundamentals, getFinancialTimeSeries, isRecentMarketPrice, statementMetrics,
  type EquityFundamentals, type FinancialYear, type StatementMetric,
} from "../yahoo-finance";
import { resolveAssumptions, type AssumptionKey, type Tagged } from "./assumptions";
import { fillClosedYears, savedStatementHistories, type FilledYear } from "./statement-fallback";
import { fillFromFilingFacts, filingFacts, latestOf, type FilingFact } from "../filings/facts";
import { sectorFilingFacts } from "../filings/sector-checks";
import { availableFiling, isAnnualPeriod, filedConsolidatedCashFlow, filedEquityCashFlow, filingsAsOf, validateFilings, type IssuerFiling, type FilingPeriod } from "./filings";

export type EquityObservations = {
  ticker: string;
  asOf: string;
  fundamentals: Partial<EquityFundamentals> | null;
  history: FinancialYear[];
  fx: FxRate | null;
  filings: IssuerFiling[];
  source?: string;
  captureWarnings?: string[];
  betaEvidence?: BetaEvidence | null;
  businessProfile?: BusinessProfile | null;
  legacyEps?: { trailing: number | null; forward: number | null };
  /** Confirmed sector KPIs from the company's own reports, frozen with the snapshot. Notes and checks only. */
  filingFacts?: FilingFact[];
};

export type CashFlowYear = {
  date: string; currency: string; operatingCashFlow: number | null; capitalExpenditure: number | null;
  financingAdjustments: number | null; netBusinessInvestment: number | null; assetDisposalProceeds: number | null;
  cashFlow: number | null; basis: "filed equity cash flow" | "filed consolidated cash flow" | "operating cash less capex" | "earnings proxy" | "unavailable";
  sourceUrl?: string; nonCommonEquityAdjustment?: number | null;
  /** How lease payments were removed: all eight filed fields, a filed lease line, or a share of revenue. */
  leaseAdjustment?: "filed bridge" | "filed" | "estimated";
};
export type Provenanced = { value: number | string | null; source: string; asOf?: string };
export type ValuationInputs = {
  ticker: string; sector: string | null; industry: string | null; quoteType: string | null;
  priceCurrency: string; financialCurrency: string; fxFinToPrice: number;
  price: number; sharesOutstanding: number; beta: number; taxRate: number; costOfDebt: number;
  netDebt: number | null; baseOwnerEarnings: number; baseNetIncome: number | null; baseBasis: string; basePeriod: string | null;
  cashBaseDates: string[];
  revenueTTM: number | null; bookValuePerShare: number | null; epsTrailing: number | null; epsForward: number | null;
  analystTargetMean: number | null; returnOnEquityPct: number | null; profitMarginsPct: number | null; marketCap: number | null;
  history: FinancialYear[]; cashFlowBridge: CashFlowYear[]; eligibilityReasons: string[];
  /** Confidence notes that do not withhold a result. */
  advisoryNotes: string[];
  /** The eligibility reasons that concern only the equity cash-flow base (a subset of eligibilityReasons). */
  cashBasisReasons: string[];
  /** True when the cash base is net of lease payments, so cash above earnings may be credited. */
  cashLeaseAdjusted: boolean;
  betaBasis: { raw: number | null; adjusted: number | null; weight: number | null; basis: "regression" | "provider" | "fallback" };
  provenance: Record<string, Provenanced>; warnings: string[]; ok: boolean;
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const num = (value: unknown) => finite(value) ? value : null;
const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m-1] + sorted[m]) / 2;
};
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const DAY = 86400000;
/** Share issuance since a period above which its cash flow is set aside as incomparable. */
export const ISSUANCE_BREAK = 0.2;

export function reconcileEps(p: {
  eps: number | null; price: number | null; pe: number | null; fxFinToPrice: number;
}): { value: number | null; note: string } {
  if (!finite(p.eps)) return { value: null, note: "unavailable" };
  const implied = finite(p.price) && p.price > 0 && finite(p.pe) && p.pe > 0 ? p.price / p.pe : null;
  if (implied == null) return { value: p.eps, note: "unverified (no P/E to cross-check)" };
  const converted = p.eps * p.fxFinToPrice;
  const rawError = Math.abs(p.eps - implied) / implied;
  const fxError = Math.abs(converted - implied) / implied;
  if (fxError < rawError && fxError <= 0.05) return { value: converted, note: "FX-converted against same-provider P/E" };
  if (rawError <= 0.05) return { value: p.eps, note: "verified against same-provider P/E" };
  return { value: implied, note: "replaced by same-provider P/E-implied EPS" };
}

export async function captureEquityObservations(ticker: string, fundamentals?: EquityFundamentals | null): Promise<EquityObservations> {
  const captureWarnings: string[] = [];
  const [f, fetched] = await Promise.all([
    fundamentals === undefined ? getEquityFundamentals(ticker) : fundamentals,
    getFinancialTimeSeries(ticker).catch(error => {
      captureWarnings.push(`Annual statement fetch failed: ${error instanceof Error ? error.message : String(error)}`);
      return [] as FinancialYear[];
    }),
  ]);
  // Confirmed figures from the company's own reports fill provider gaps first; saved snapshots fill what is left.
  let confirmed: FilingFact[] = [];
  try { confirmed = filingFacts(ticker); } catch (error) {
    captureWarnings.push(`Filing figures unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const filed = fillFromFilingFacts(fetched, confirmed);
  captureWarnings.push(...filed.notes);
  const { history, notes } = fillClosedYears(filed.history, savedStatementHistories(ticker));
  captureWarnings.push(...notes);
  const sectorFacts = sectorFilingFacts(latestOf(confirmed));
  const asOf = new Date().toISOString();
  const [fx,betaEvidence] = await Promise.all([
    f?.financialCurrency && f.priceCurrency ? getReferenceRate(f.financialCurrency, f.priceCurrency, f.priceAsOf?.slice(0,10)) : null,
    captureAsxBetaEvidence(ticker,f?.priceCurrency,asOf),
  ]);
  return { ticker, asOf, fundamentals: f, history, fx, filings: filingsAsOf(ticker, asOf),
    source: "Yahoo Finance", captureWarnings, betaEvidence, businessProfile:businessProfileAsOf(ticker,asOf),
    ...(sectorFacts.length ? { filingFacts: sectorFacts } : {}) };
}

function reconcileProviderOperatingCash(reported:FinancialYear, row:FinancialYear, currency:string, warnings:string[]) {
  type CashComponent = "operatingCashFlowDirect"|"operatingCashFlowContinuing"|"operatingCashFlowDiscontinued";
  function component(key:CashComponent) {
    const value = num(reported[key]);
    if (value == null) return null;
    if (reported.fieldCurrencies?.[key] === currency) return value;
    warnings.push(`${row.date} ${key} excluded because the reported currency does not match ${currency}.`);
    return null;
  }
  const direct = component("operatingCashFlowDirect");
  const continuing = component("operatingCashFlowContinuing");
  const discontinued = component("operatingCashFlowDiscontinued");
  const candidates: {value:number; source:string}[] = [];
  if (row.operatingCashFlow != null) candidates.push({value:row.operatingCashFlow,source:"annualOperatingCashFlow"});
  if (direct != null) candidates.push({value:direct,source:"annualCashFlowsfromusedinOperatingActivitiesDirect"});
  if (continuing != null && discontinued != null) {
    candidates.push({value:continuing+discontinued,source:"annualCashFlowFromContinuingOperatingActivities + annualCashFromDiscontinuedOperatingActivities"});
  }
  const first = candidates[0];
  if (!first) return;
  // Different scopes and currencies are never summed. Tolerate provider rounding
  // up to one statement currency unit or 1% of the larger absolute total.
  const different = (a:number,b:number) => Math.abs(a-b)>Math.max(1,0.01*Math.max(Math.abs(a),Math.abs(b)));
  const conflict = candidates.find(c => different(first.value,c.value));
  if (conflict) {
    warnings.push(`${row.date}: conflicting provider OCF totals (${first.source} ${first.value}, ${conflict.source} ${conflict.value} ${currency}). Operating cash requires filing reconciliation.`);
    row.operatingCashFlow = null;
    return;
  }
  if (row.operatingCashFlow == null && row.capitalExpenditure != null && row.freeCashFlow != null &&
      different(first.value,row.freeCashFlow-row.capitalExpenditure)) {
    warnings.push(`${row.date}: candidate OCF ${first.source} ${first.value} ${currency} disagrees with vendor FCF less signed capex. Operating cash requires filing reconciliation.`);
    return;
  }
  row.operatingCashFlow = first.value;
  row.operatingCashFlowSource = "Yahoo Finance " + first.source;
  if (first.source !== "annualOperatingCashFlow") (row.fieldCurrencies ??= {}).operatingCashFlow = currency;
}

type ResolvedPeriod = { filing: IssuerFiling; period: FilingPeriod };
function resolveHistory(s: EquityObservations, currency: string, warnings: string[], reasons: Set<string>) {
  const raw = new Map<string, FinancialYear>();
  for (const reported of s.history) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(reported.date) || reported.date > s.asOf.slice(0,10)) continue;
    if (raw.has(reported.date)) reasons.add(`Duplicate annual statements at ${reported.date}.`);
    const row = emptyFinancialYear(reported.date);
    for (const key of statementMetrics) {
      const fieldCurrency = reported.fieldCurrencies?.[key];
      if (fieldCurrency && fieldCurrency !== currency) {
        warnings.push(`${row.date} ${key} excluded: reported in ${fieldCurrency}, expected ${currency}.`);
        continue;
      }
      row[key] = num(reported[key]);
      if (row[key] != null && fieldCurrency) (row.fieldCurrencies ??= {})[key] = fieldCurrency;
    }
    if (row.capitalExpenditure != null && row.capitalExpenditure > 0) {
      reasons.add(`Capex has an unresolved positive sign at ${row.date}.`);
      row.capitalExpenditure = null;
    }
    reconcileProviderOperatingCash(reported,row,currency,warnings);
    // Keep the origin of refilled fields so a saved snapshot never passes them off as fresh provider data.
    const origins = Object.entries((reported as FilledYear).filledFrom ?? {}).filter(([key]) => row[key as StatementMetric] != null);
    if (origins.length) (row as FilledYear).filledFrom = Object.fromEntries(origins);
    const filedFacts = Object.entries(reported.filingFacts ?? {}).filter(([key]) => row[key as StatementMetric] != null);
    if (filedFacts.length) row.filingFacts = Object.fromEntries(filedFacts);
    if (row.filingFacts?.operatingCashFlow && row.operatingCashFlow != null && reported.operatingCashFlowSource) row.operatingCashFlowSource = reported.operatingCashFlowSource;
    const cashOrigin = (row as FilledYear).filledFrom?.operatingCashFlow;
    if (cashOrigin && row.operatingCashFlow != null) row.operatingCashFlowSource = `Saved ${cashOrigin} valuation snapshot (the provider omitted the field on this run)`;
    if (statementMetrics.some(k => row[k] != null)) raw.set(row.date, row);
  }

  const periods = new Map<string, ResolvedPeriod>();
  const nonAnnualDates = new Set<string>();
  const materialUpdates: { date: string; detail: string }[] = [];
  for (const filing of [...validateFilings(s.filings)].sort((a,b) => a.publishedAt.localeCompare(b.publishedAt))) {
    if (filing.ticker !== s.ticker || !availableFiling(filing, s.asOf)) continue;
    for (const event of filing.materialEvents ?? []) {
      if ((event.publishedAt ?? filing.publishedAt)<s.asOf.slice(0,10) && event.effectiveDate <= s.asOf.slice(0,10))
        materialUpdates.push({date:event.effectiveDate,detail:event.description});
    }
    for (const period of filing.periods) {
      if (!isAnnualPeriod(period)) {
        nonAnnualDates.add(period.vendorEnd ?? period.end);
        materialUpdates.push({date:period.end,detail:`${period.periodType} filing ended ${period.end}`});
        continue;
      }
      if (periods.get(period.end)?.filing.publishedAt === filing.publishedAt) {
        throw new Error(`Ambiguous filing revision for ${s.ticker} ${period.end}.`);
      }
      periods.set(period.end, { filing, period });
    }
  }
  // Explicit interim/stub evidence takes precedence over a misclassified vendor FY.
  for (const date of nonAnnualDates) {
    if (!periods.has(date)) raw.delete(date);
  }
  for (const [end, {filing,period}] of periods) {
    if (filing.currency !== currency) {
      reasons.add(`Filed statement currency ${filing.currency} disagrees with ${currency} at ${end}.`);
      raw.delete(end);
      if (period.vendorEnd) raw.delete(period.vendorEnd);
      continue;
    }
    let row = raw.get(end) ?? (period.vendorEnd ? raw.get(period.vendorEnd) : undefined) ?? emptyFinancialYear(end);
    if (period.vendorEnd && period.vendorEnd !== end) raw.delete(period.vendorEnd);
    const filedRevenue = finite(period.facts.totalRevenue) ? period.facts.totalRevenue * filing.scale : null;
    if (filedRevenue != null && row.totalRevenue != null && Math.abs(row.totalRevenue - filedRevenue) > Math.max(1, Math.abs(filedRevenue) * 0.02)) {
      warnings.push(`${end} vendor revenue disagrees with the filing. Unverified monetary fields for that period were excluded.`);
      row = { ...emptyFinancialYear(end), ordinarySharesNumber: row.ordinarySharesNumber };
    }
    row.date = end;
    for (const key of statementMetrics) {
      const filed = period.facts[key as keyof FilingPeriod["facts"]];
      if (finite(filed)) {
        row[key] = filed * filing.scale;
        (row.fieldCurrencies ??= {})[key] = filing.currency;
        delete (row as FilledYear).filledFrom?.[key];
        delete row.filingFacts?.[key];
      }
    }
    if (finite(period.facts.operatingCashFlow)) row.operatingCashFlowSource = filing.issuer + " filed operating cash flow";
    row.filing = { issuer: filing.issuer, url: filing.url, reference: filing.reference,
      publishedAt: filing.publishedAt, start: period.start, fields: Object.keys(period.facts) };
    raw.set(end, row);
  }
  return { history: [...raw.values()].sort((a,b) => a.date.localeCompare(b.date)), periods, materialUpdates };
}

/** Lease principal plus financing-classified interest as filed, in statement currency (negative). */
function filedLeaseOutflow(filingPeriod: ResolvedPeriod | undefined): number | null {
  const facts = filingPeriod?.period.facts;
  if (!facts || !finite(facts.leasePrincipal)) return null;
  return (facts.leasePrincipal + (finite(facts.financingInterest) ? facts.financingInterest : 0)) * filingPeriod!.filing.scale;
}

function reconcileCash(row: FinancialYear, filingPeriod: ResolvedPeriod | undefined, currency: string, warnings: string[],
  leaseShare: number | null = null): CashFlowYear {
  const cfo = row.operatingCashFlow;
  const capex = row.capitalExpenditure;
  const bridge: CashFlowYear = { date: row.date, currency, operatingCashFlow: cfo, capitalExpenditure: capex,
    financingAdjustments: null, netBusinessInvestment: null, assetDisposalProceeds: null, cashFlow: null, basis: "unavailable" };
  if (cfo != null && capex != null) {
    const free = cfo + capex;
    if (row.freeCashFlow != null && Math.abs(row.freeCashFlow - free) > Math.max(1,Math.abs(cfo)*0.01)) {
      warnings.push(`${row.date}: vendor FCF ${row.freeCashFlow} disagrees with reconciled operating cash plus signed capex ${free} ${currency}.`);
    }
    row.freeCashFlow = free;
    bridge.cashFlow = free;
    bridge.basis = "operating cash less capex";
    if (filingPeriod) {
      const {filing,period} = filingPeriod;
      bridge.sourceUrl = filing.url;
      const f = period.facts;
      const equityFlow = filedEquityCashFlow(filing,period);
      const groupFlow = filedConsolidatedCashFlow(filing,period);
      if (groupFlow != null) {
        // Net borrowing is excluded: debt raised in one year is not recurring owner cash and would
        // otherwise inflate the base (and zero out projected reinvestment). Leases and interest stay.
        const netBorrowing = (f.borrowingProceeds! + f.borrowingsRepaid!) * filing.scale;
        bridge.financingAdjustments = (f.leasePrincipal! + f.financingInterest!) * filing.scale;
        bridge.netBusinessInvestment = f.netBusinessInvestment! * filing.scale;
        bridge.assetDisposalProceeds = f.assetDisposalProceeds! * filing.scale;
        bridge.nonCommonEquityAdjustment = equityFlow != null ? equityFlow - groupFlow : null;
        bridge.cashFlow = (equityFlow ?? groupFlow) - netBorrowing;
        bridge.basis = equityFlow != null ? "filed equity cash flow" : "filed consolidated cash flow";
        bridge.leaseAdjustment = "filed bridge";
      }
    }
    if (!bridge.leaseAdjustment) {
      // Operating cash under AASB 16 excludes lease principal, so it is deducted whenever one
      // filed year gives it. Years without the line carry the same share of revenue.
      const filed = filedLeaseOutflow(filingPeriod);
      const lease = filed ?? (leaseShare != null && row.totalRevenue != null && row.totalRevenue > 0 ? -leaseShare * row.totalRevenue : null);
      if (lease != null) {
        bridge.financingAdjustments = lease;
        bridge.cashFlow = free + lease;
        bridge.leaseAdjustment = filed != null ? "filed" : "estimated";
      }
    }
  } else {
    if (row.freeCashFlow != null) warnings.push(`${row.date}: vendor free cash flow excluded because OCF or capex is missing.`);
    row.freeCashFlow = null;
    if (row.netIncome != null && row.depreciationAndAmortization != null && capex != null) {
      bridge.basis = "earnings proxy";
      bridge.cashFlow = row.netIncome + row.depreciationAndAmortization + capex;
    }
  }
  return bridge;
}

export function normaliseEquityObservations(s: EquityObservations, assumptions: Record<AssumptionKey, Tagged>): ValuationInputs {
  const f = s.fundamentals;
  const priceCurrency = f?.priceCurrency;
  const financialCurrency = f?.financialCurrency;
  if (!priceCurrency || !financialCurrency || !/^[A-Z]{3}$/.test(priceCurrency) || !/^[A-Z]{3}$/.test(financialCurrency)) {
    throw new Error("Quote or financial statement currency unavailable");
  }
  if (!Number.isFinite(Date.parse(s.asOf))) throw new Error("Invalid valuation observation time");
  const fx = s.fx;
  const ageFx = fx ? Date.parse((f?.priceAsOf ?? s.asOf).slice(0,10)) - Date.parse(fx.date) : NaN;
  if (financialCurrency !== priceCurrency && (!fx || !finite(fx.rate) || fx.rate <= 0 || fx.base !== financialCurrency ||
      fx.quote !== priceCurrency || !(ageFx >= 0 && ageFx <= 7*DAY))) throw new Error("Missing or inconsistent valuation-date FX rate");
  const fxFinToPrice = financialCurrency === priceCurrency ? 1 : fx!.rate;
  const toPrice = (value: number | null | undefined) => finite(value) ? value * fxFinToPrice : null;
  const warnings = [...(s.captureWarnings ?? [])];
  const reasons = new Set<string>();
  if (f?.ticker && f.ticker !== s.ticker) throw new Error("Valuation snapshot contains a different instrument");
  if (s.source === "legacy-sidecar") reasons.add("Archived snapshot lacks original quote and filing observation vintages.");
  const {history,periods,materialUpdates} = resolveHistory(s, financialCurrency, warnings, reasons);
  const leaseShares = history.flatMap(y => {
    const lease = filedLeaseOutflow(periods.get(y.date));
    return lease != null && y.totalRevenue != null && y.totalRevenue > 0 ? [-lease / y.totalRevenue] : [];
  });
  const leaseShare = median(leaseShares);
  const cashFlowBridge = history.map(y => reconcileCash(y, periods.get(y.date), financialCurrency, warnings, leaseShare));
  const latest = history.at(-1);
  const recent = latest != null && Date.parse(s.asOf) - Date.parse(latest.date) <= 550*DAY;
  const quoteDay = (f?.priceAsOf ?? s.asOf).slice(0,10);
  const lastSplit = f?.lastSplitDate?.slice(0,10);
  const splitSinceFY = !!(latest && lastSplit && lastSplit > latest.date && lastSplit <= quoteDay);
  const shares = num(f?.sharesOutstanding) ?? (recent && !splitSinceFY ? latest?.ordinarySharesNumber : null) ?? null;
  if (splitSinceFY && !finite(f?.sharesOutstanding)) reasons.add("A share split after the annual period requires a post-split share count.");
  if (latest && f?.latestFinancialPeriodEnd && f.latestFinancialPeriodEnd > latest.date &&
      f.latestFinancialPeriodEnd <= quoteDay && Date.parse(f.latestFinancialPeriodEnd) - Date.parse(latest.date) > 7*DAY) {
    materialUpdates.push({date:f.latestFinancialPeriodEnd,detail:"more recent reported financial period"});
  }
  for (const update of materialUpdates) {
    if (!latest || update.date > latest.date) reasons.add(`Annual cash flows predate a material update: ${update.detail} (${update.date}).`);
  }
  const price = num(f?.price);
  const provenance: Record<string, Provenanced> = {};
  const record = (key:string,value: Provenanced["value"],source:string,asOf?:string) => {
    provenance[key] = {value,source,...(asOf ? {asOf}: {})};
  };
  record("price",price,"Yahoo Finance market quote",f?.priceAsOf ?? undefined);
  record("sharesOutstanding",shares,finite(f?.sharesOutstanding) ? "Quote shares outstanding" : "Annual statement ordinary shares",
    finite(f?.sharesOutstanding) ? s.asOf : latest?.date);
  record("fxFinToPrice",fxFinToPrice,financialCurrency === priceCurrency ? "Same reporting and listing currency" : FX_SOURCE,fx?.date);

  const rawBeta = num(f?.beta);
  const shrunk = adjustedBeta(checkBeta(s.betaEvidence,s.asOf),rawBeta);
  const beta = clamp(shrunk?.value ?? 1,assumptions.betaFloor.value,assumptions.betaCap.value);
  if (!shrunk) reasons.add("Beta is missing and uses an assumed value of 1.");
  if (shrunk && beta !== shrunk.value) warnings.push(`Adjusted beta ${shrunk.value.toFixed(3)} clamped to ${beta} by resolved policy.`);
  const betaSource = !shrunk ? "Fallback" : shrunk.basis === "regression"
    ? `60-month regression beta ${shrunk.raw.toFixed(3)} against ${s.betaEvidence?.benchmark ?? "the market"}, weighted ${(shrunk.weight*100).toFixed(0)}% by its precision and the rest toward 1`
    : `Yahoo Finance raw beta ${shrunk.raw}, Blume-adjusted two thirds toward itself and one third toward 1`;
  record("beta",beta,betaSource + (rawBeta != null && shrunk?.basis === "regression" ? ` (Yahoo Finance raw beta ${rawBeta})` : ""),s.asOf);
  const betaBasis = {raw:shrunk?.raw ?? null,adjusted:shrunk?.value ?? null,weight:shrunk?.weight ?? null,basis:shrunk?.basis ?? "fallback" as const};
  const taxes = history.flatMap(y => y.pretaxIncome && y.taxProvision != null ? [y.taxProvision/y.pretaxIncome] : []);
  const debts = history.flatMap(y => y.totalDebt && y.totalDebt>0 && y.interestExpense!=null ? [y.interestExpense/y.totalDebt] : []);
  const taxRate = taxes.length ? clamp(median(taxes)!,0.10,0.32) : assumptions.taxRate.value;
  const costOfDebt = debts.length ? clamp(median(debts)!,0.02,0.10) : assumptions.costOfDebtFallback.value;
  record("taxRate",taxRate,taxes.length ? "Median effective tax from annual statements" : "Resolved fallback");
  record("costOfDebt",costOfDebt,debts.length ? "Median annual interest/debt" : "Resolved fallback");
  const debt = latest?.totalDebt != null && latest.cashAndCashEquivalents != null
    ? latest.totalDebt - latest.cashAndCashEquivalents : finite(f?.totalDebt) && finite(f?.totalCash) ? f.totalDebt - f.totalCash : null;
  const netDebt = toPrice(debt);
  record("netDebt",netDebt,latest?.totalDebt != null && latest.cashAndCashEquivalents != null ? "Annual statements" : "Quote fundamentals",latest?.date);
  const revenueTTM = toPrice(f?.totalRevenue);
  const eps = (raw: number | null | undefined, pe: number | null | undefined, previous?: number|null) => {
    if (s.source === "legacy-sidecar") return { value:num(previous), note:"Previously reconciled archive figure" };
    const result = reconcileEps({eps:num(raw),pe:num(pe),price,fxFinToPrice});
    return result.note.startsWith("unverified") ? {...result,value:null} : result;
  };
  const trailing = eps(f?.epsTrailing,f?.trailingPE,s.legacyEps?.trailing);
  const forward = eps(f?.epsForward,f?.forwardPE,s.legacyEps?.forward);
  record("epsTrailing",trailing.value,trailing.note,s.asOf);
  record("epsForward",forward.value,forward.note,s.asOf);

  // Use a consistent basis across periods. Forecast earnings are independent
  // cross-checks, never a substitute for cash available to shareholders.
  const latestBridge = cashFlowBridge.at(-1);
  const basis = latestBridge?.cashFlow == null ? undefined : latestBridge.basis;
  const leaseBasis = latestBridge?.leaseAdjustment;
  // Lease-adjusted and unadjusted years are different measures and never share a median.
  const sameBasis = cashFlowBridge.filter(y => y.basis === basis && y.cashFlow != null && !y.leaseAdjustment === !leaseBasis).slice(-5);
  // A large share issuance since a period (an acquisition paid partly in shares, a big raising)
  // makes that period's cash flow incomparable with today's share count and net debt, which
  // already include the new business. Such periods are set aside. Years before a split are not
  // compared, since their share counts are on a different basis.
  const sharesAt = new Map(history.map(y => [y.date, y.ordinarySharesNumber]));
  const issuedSince = (date: string) => {
    const then = sharesAt.get(date);
    return shares && then && then > 0 && !(lastSplit && lastSplit > date) ? shares / then - 1 : 0;
  };
  const chosen = sameBasis.filter(y => issuedSince(y.date) <= ISSUANCE_BREAK);
  const setAside = sameBasis.filter(y => issuedSince(y.date) > ISSUANCE_BREAK);
  if (setAside.length) {
    const rise = Math.max(...setAside.map(y => issuedSince(y.date)));
    warnings.push(`Shares outstanding have risen ${(rise * 100).toFixed(0)}% since ${setAside.map(y => y.date).join(", ")}, so ` +
      `${setAside.length === 1 ? "that period's" : "those periods'"} cash flow is set aside as incomparable with today's share count and net debt.`);
  }
  const basePeriod = chosen.at(-1)?.date ?? null;
  const cashBaseDates = chosen.map(y => y.date);
  const baseOwnerEarnings = toPrice(median(chosen.map(y => y.cashFlow!))) ?? 0;
  const chosenDates = new Set(chosen.map(y => y.date));
  const baseNetIncome = toPrice(median(history.flatMap(y => chosenDates.has(y.date) && finite(y.netIncome) ? [y.netIncome] : [])));
  const estimatedYears = chosen.filter(y => y.leaseAdjustment === "estimated").length;
  const leaseText = basis !== "operating cash less capex" || !leaseBasis ? "" : estimatedYears
    ? ` and lease payments (filed where available, ${estimatedYears} earlier year${estimatedYears === 1 ? "" : "s"} estimated at ${((leaseShare ?? 0)*100).toFixed(1)}% of revenue)`
    : " and filed lease payments";
  const baseBasis = `Median signed ${basis ?? "unavailable cash flow"}${leaseText} across ${cashBaseDates.join(", ") || "no usable years"}`;
  const advisory = new Set<string>();
  const cashLeaseAdjusted = !!leaseBasis;
  // Blockers that concern only the equity cash-flow base. Sector models that value a bank on book
  // and earnings, or a trust on its own cash measure, set these aside; the operating DCF does not.
  const cashReasons = new Set<string>();
  const cashReason = (reason: string) => { reasons.add(reason); cashReasons.add(reason); };
  if (basis === "filed consolidated cash flow") cashReason("Consolidated cash flow includes other owners. Common-holder cash attribution requires reconciliation.");
  // Advisory: only issuers with a hand-entered eight-field bridge have one, so it cannot be a gate.
  if (basis != null && basis !== "filed equity cash flow" && basis !== "filed consolidated cash flow") advisory.add(cashLeaseAdjusted
    ? "No full filed equity cash-flow bridge for the latest annual period. The cash base is operating cash less capex and lease payments; acquisitions, disposals and financing-classified interest are not reconciled."
    : "No filed lease or equity cash-flow bridge for the latest annual period. Operating cash less capex excludes lease principal, so cash above reported earnings is not credited.");
  if (chosen.length < 2) cashReason(setAside.length
    ? "Fewer than two annual cash-flow observations since a share issuance of more than 20%. The operating value waits for post-transaction results."
    : "Fewer than two comparable annual cash-flow observations.");
  for (let i=1; i<chosen.length; i++) {
    const interval = (Date.parse(chosen[i].date)-Date.parse(chosen[i-1].date))/DAY;
    if (interval < 300 || interval > 430) cashReason("Historical cash-flow periods are nonconsecutive or have different lengths.");
  }
  if (chosen.some(y => (y.cashFlow ?? 0) < 0) && chosen.some(y => (y.cashFlow ?? 0) > 0)) {
    cashReason("Cash available to equity changes sign across the selected periods. A recovery or financing scenario requires review.");
  }
  if (!(baseOwnerEarnings>0)) cashReason("Signed historical cash-flow base is zero, negative or unavailable.");
  const freshPrice = isRecentMarketPrice(price,f?.priceAsOf,Date.parse(s.asOf));
  if (!freshPrice) reasons.add("Recent, timestamped market price unavailable.");
  const staleStatements = "Recent annual statements with a usable historical cash basis are unavailable.";
  if (!recent) reasons.add(staleStatements);
  else if (latestBridge?.cashFlow == null) cashReason(staleStatements);
  if (shares == null || shares<=0) reasons.add("Positive ordinary share count unavailable.");
  const conflictingShares = !!(price && shares && finite(f?.marketCap) && f.marketCap>0 && Math.abs(price*shares/f.marketCap-1)>0.05);
  if (conflictingShares) {
    reasons.add("Reported market capitalisation differs from price times outstanding shares by more than 5%.");
  }
  if (revenueTTM != null && baseOwnerEarnings>revenueTTM) cashReason("Normalised cash exceeds reported revenue.");
  if (netDebt != null && finite(f?.marketCap) && netDebt > 0.6*f.marketCap) warnings.push("High net debt relative to equity market capitalisation.");
  record("returnOnEquityPct",num(f?.returnOnEquityPct),"Yahoo Finance financial data",s.asOf);
  record("profitMarginsPct",num(f?.profitMarginsPct),"Yahoo Finance financial data",s.asOf);
  record("revenueTTM",revenueTTM,"Trailing revenue converted to quote currency",s.asOf);
  record("baseOwnerEarnings",baseOwnerEarnings,baseBasis,basePeriod ?? undefined);
  for (const [end,{filing}] of periods) {
    record(`filing_${end}`,filing.issuer,`${filing.reference} ${filing.url}`,filing.publishedAt);
  }
  const equity = toPrice(latest?.stockholdersEquity);
  return {
    ticker:s.ticker,sector:f?.sector ?? null,industry:f?.industry ?? null,quoteType:f?.quoteType ?? null,
    priceCurrency,financialCurrency,fxFinToPrice,price:price ?? 0,sharesOutstanding:shares ?? 0,beta,taxRate,costOfDebt,netDebt,
    baseOwnerEarnings,baseNetIncome,baseBasis,basePeriod,cashBaseDates,revenueTTM,bookValuePerShare:equity != null && shares && shares>0 ? equity/shares : null,
    epsTrailing:trailing.value,epsForward:forward.value,analystTargetMean:num(f?.targetMeanPrice),
    returnOnEquityPct:num(f?.returnOnEquityPct),profitMarginsPct:num(f?.profitMarginsPct),marketCap:num(f?.marketCap),
    history,cashFlowBridge,provenance,warnings:[...new Set([...warnings,...reasons,...advisory])], eligibilityReasons:[...reasons],
    advisoryNotes:[...advisory],cashBasisReasons:[...cashReasons],cashLeaseAdjusted,betaBasis,
    ok: !!(freshPrice && recent && shares && shares>0 && !conflictingShares && baseOwnerEarnings>0),
  };
}

export async function getValuationInputs(ticker: string, fundamentals?: EquityFundamentals | null) {
  const snapshot = await captureEquityObservations(ticker,fundamentals);
  return normaliseEquityObservations(snapshot,await resolveAssumptions(ticker,snapshot.fundamentals?.sector));
}
