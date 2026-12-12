/**
 * Sector valuation models for listings the operating DCF cannot value: banks and insurers
 * (residual income on book value), property trusts (capitalised operating cash, cross-checked
 * against book value per security) and regulated or concession infrastructure (distribution
 * discount, capped at operating cash, with a return-on-book lens).
 *
 * Each returns the same ValuationResult shape as dcf-v6, so thresholds, alerts, verdicts and the
 * report pipeline treat it like any other equity run. Pure functions, no I/O: every input comes
 * from the captured snapshot and the resolved policy, so a saved run replays exactly.
 *
 * All four are single-stage perpetuities, deliberately: the inputs Yahoo supplies for these
 * sectors (four or five annual statements, a dividend yield, no segment data) support a
 * normalised level and a long-run growth rate, not a ten-year operating forecast.
 */
import { isExplicit, type ResolvedAssumptions, type Tagged } from "./assumptions";
import { checkBeta } from "./beta-check";
import { costOfEquity, grahamNumber, qualityTier } from "./dcf";
import { equityDriverDiagnostics } from "./driver-diagnostics";
import { normaliseEquityObservations, type EquityObservations, type ValuationInputs } from "./inputs";
import { MODEL_TEMPLATE } from "./model-template";
import type { OperatingGridCell } from "./operating-dcf";
import type { SectorModelKind } from "./sector-route";
import type { ValuationResult } from "./index";

import { SECTOR_MODEL_VERSIONS } from "./sector-versions";
import { sectorFilingChecks } from "../filings/sector-checks";
export { SECTOR_MODEL_VERSIONS, SECTOR_MODEL_VERSION_LIST } from "./sector-versions";

/** Sustainable return on equity is capped here: few banks or insurers hold more than this through a cycle. */
export const SUSTAINABLE_ROE_CAP = 0.20;
/**
 * Banks' CAPM beta is capped here. A bank's regression beta mixes in balance-sheet leverage that
 * the residual-income model already handles through return on equity, so an uncapped beta
 * double-counts it (owner decision, docs/cost-of-equity-review-2026-12-12.md).
 */
export const BANK_BETA_CAP = 1.0;
/** Book value per security this far from the cash value (either way) is flagged for review. */
export const NTA_GAP_FLAG = 0.4;
/** Years of history behind a normalised level: the most recent ones, so an old regime drops out. */
const NORMALISE_YEARS = 5;
const CASH_YEARS = 3;

const DAY = 86_400_000;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const positive = (v: unknown): v is number => finite(v) && v > 0;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const pct = (v: number, digits = 1) => (v * 100).toFixed(digits) + "%";
const money = (v: number) => v.toFixed(2);
function median(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), i = Math.floor(s.length / 2);
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
}
const derived = (value: number, note: string): Tagged => ({ value, source: "derived", note });

export type SectorWorking = { label: string; value: number | null; unit: "rate" | "perShare" | "ratio" | "amount"; note: string };
export type SectorYear = { date: string; netIncome: number | null; equity: number | null; returnOnEquity: number | null;
  operatingCashFlow: number | null; capex: number | null; cashPerShare: number | null };
export type SectorModelDetail = {
  kind: SectorModelKind;
  /** Short method name, e.g. "Residual income (justified price-to-book)". */
  method: string;
  formula: string;
  routeBasis: string;
  costOfEquity: number;
  growth: number;
  /** The normalised driver: return on equity for banks and insurers, cash or distribution per share otherwise. */
  driver: { label: string; value: number | null; unit: "rate" | "perShare" };
  bookValuePerShare: number | null;
  distributionPerShare: number | null;
  payoutRatio: number | null;
  years: SectorYear[];
  workings: SectorWorking[];
  scenarios: { bear: number | null; base: number; bull: number | null; basis: string };
  crossChecks: { method: string; perShare: number | null; note: string }[];
  /** What Yahoo supplied, and what had to be approximated. */
  dataNotes: string[];
};

type Built = { fair: number | null; low?: number; high?: number; detail: SectorModelDetail; baseEarnings: number; baseBasis: string;
  valueAt: (ke: number, g: number, driver?: number) => number | null; driverValue: number; reasons: string[]; notes: string[] };

/** Gordon growth on a per-share driver. Residual income on book: B × (ROE − g)/(k − g). Distributions: D × (1 + g)/(k − g). */
export function residualIncomeValue(book: number, roe: number, ke: number, g: number) {
  if (!(ke > g) || !(book > 0)) return null;
  const v = book * (roe - g) / (ke - g);
  return v > 0 ? v : null;
}
export function distributionValue(distribution: number, ke: number, g: number) {
  if (!(ke > g) || !(distribution > 0)) return null;
  return distribution * (1 + g) / (ke - g);
}

/** Annual years in order, with return on average equity between consecutive fiscal years. */
function sectorYears(inputs: ValuationInputs, shares: number): SectorYear[] {
  const ys = [...inputs.history].sort((a, b) => a.date.localeCompare(b.date));
  return ys.map((y, i) => {
    const prior = ys[i - 1];
    const days = prior ? (Date.parse(y.date) - Date.parse(prior.date)) / DAY : 0;
    const consecutive = days >= 350 && days <= 378;
    const roe = consecutive && positive(prior.stockholdersEquity) && positive(y.stockholdersEquity) && finite(y.netIncome)
      ? y.netIncome / ((prior.stockholdersEquity + y.stockholdersEquity) / 2) : null;
    const ocf = finite(y.operatingCashFlow) ? y.operatingCashFlow : null;
    const capex = finite(y.capitalExpenditure) ? y.capitalExpenditure : null;
    const count = positive(y.ordinarySharesNumber) ? y.ordinarySharesNumber : shares;
    return { date: y.date, netIncome: finite(y.netIncome) ? y.netIncome : null, equity: finite(y.stockholdersEquity) ? y.stockholdersEquity : null,
      returnOnEquity: roe, operatingCashFlow: ocf, capex, cashPerShare: ocf != null && count > 0 ? ocf / count : null };
  });
}

type Context = {
  kind: SectorModelKind; basis: string; industry: string; inputs: ValuationInputs; a: ResolvedAssumptions;
  ke: number; g: number; shares: number; price: number; fx: number; book: number | null; dps: number | null; eps: number | null;
};

const FRANKING_NOTE = "Franking credits are not valued. A fully franked dividend is worth more to a resident who can use the credit " +
  "(a fully franked yield grosses up by 1 / (1 − 30%)), but the cost of equity is a market rate before franking, so the fair value is not raised for it.";

function residualIncome(c: Context): Built {
  const bank = c.kind === "bank";
  const reasons: string[] = [], notes: string[] = [];
  const years = sectorYears(c.inputs, c.shares);
  const observed = years.flatMap(y => y.returnOnEquity != null ? [y.returnOnEquity] : []).slice(-NORMALISE_YEARS);
  const medianRoe = median(observed);
  if (medianRoe == null) reasons.push("Return on equity needs net income and common equity for at least two consecutive fiscal years.");
  else if (observed.length < 3) reasons.push(`The normalised return on equity rests on ${observed.length} year${observed.length === 1 ? "" : "s"}, fewer than three.`);
  const roe = medianRoe == null ? 0 : Math.min(medianRoe, SUSTAINABLE_ROE_CAP);
  if (medianRoe != null && medianRoe > SUSTAINABLE_ROE_CAP)
    notes.push(`The median return on equity of ${pct(medianRoe)} is capped at ${pct(SUSTAINABLE_ROE_CAP)} as the sustainable rate.`);
  if (!positive(c.book)) reasons.push("Positive common equity per share is unavailable for the latest annual period.");

  // Payout sanity: in the Gordon framework the payout that sustains growth g at return ROE is 1 − g/ROE.
  const payout = positive(c.dps) && positive(c.eps) ? c.dps / c.eps : null;
  let g = c.g;
  const retentionGrowth = payout != null && roe > 0 ? roe * (1 - payout) : null;
  if (payout == null) notes.push("Dividend or earnings per share is unavailable, so the payout is not checked and growth is the policy rate.");
  else {
    if (payout > 1) notes.push(`The dividend is ${pct(payout, 0)} of trailing earnings per share. Paying out more than earnings depletes capital and cannot last.`);
    if (retentionGrowth != null && retentionGrowth < g && !isExplicit(c.a.terminalGrowth)) {
      g = Math.max(0, retentionGrowth);
      notes.push(`Retained earnings (${pct(1 - payout, 0)} of earnings at a ${pct(roe)} return) only fund ${pct(retentionGrowth)} growth, so long-run growth is set to ${pct(g)} rather than the ${pct(c.g)} policy rate.`);
    }
    const sustains = roe > 0 ? 1 - g / roe : null;
    if (sustains != null && payout <= 1 && payout > sustains + 0.1)
      notes.push(`The ${pct(payout, 0)} payout is above the ${pct(sustains, 0)} that sustains ${pct(g)} growth at a ${pct(roe)} return. Expect lower dividend growth or new capital.`);
  }

  const valueAt = (ke: number, gr: number, r = roe) => c.book != null ? residualIncomeValue(c.book, r, ke, gr) : null;
  const fair = valueAt(c.ke, g);
  if (medianRoe != null && roe <= g) reasons.push(`The normalised return on equity (${pct(roe)}) does not exceed long-run growth (${pct(g)}), so residual income gives no positive value.`);
  const lowRoe = observed.length ? Math.min(...observed) : null, highRoe = observed.length ? Math.min(Math.max(...observed), SUSTAINABLE_ROE_CAP) : null;
  const bear = lowRoe != null ? valueAt(c.ke, g, lowRoe) : null, bull = highRoe != null ? valueAt(c.ke, g, highRoe) : null;
  const priceToBook = positive(c.book) ? c.price / c.book : null;
  const justified = fair != null && positive(c.book) ? fair / c.book : null;
  const dividendCheck = positive(c.dps) ? distributionValue(c.dps, c.ke, g) : null;
  const sustainablePayout = roe > g && roe > 0 ? 1 - g / roe : null;

  const dataNotes = bank ? [
    "Yahoo Finance supplies net income to common shareholders, common equity, the share count, trailing EPS and the dividend yield for banks. It reports no total revenue, and its operating cash flow and capex lines are deposit, lending and treasury flows, so no margin or cash-flow base is used.",
    "Book value is the latest annual common equity. It includes goodwill and other intangibles: tangible book, CET1 capital, risk-weighted assets and credit-loss charges are not supplied, so capital strength is not tested.",
    "Book value is not rolled forward for earnings retained since the balance date.",
  ] : [
    "Yahoo Finance supplies net income, common equity, revenue (premiums plus investment income), the share count, trailing EPS and the dividend yield. Gross written premium, the combined ratio, reserve releases, catastrophe costs and solvency (PCA) coverage are not supplied.",
    "Insurance earnings are volatile: catastrophe claims, reserve releases, reinsurance costs and marked-to-market investment returns swing annual profit, and the years observed are shorter than an underwriting cycle. The median return on equity is the normalised level and the lowest year sets the bear case. Treat the value as indicative.",
    "Book value is the latest annual common equity, including goodwill. It is not rolled forward for earnings retained since the balance date.",
  ];
  if (!bank) notes.push(`Insurance earnings are volatile, and ${observed.length} annual return${observed.length === 1 ? "" : "s"} on equity cover less than an underwriting cycle. Treat this value as indicative.`);
  const detail: SectorModelDetail = {
    kind: c.kind, method: "Residual income (justified price-to-book)",
    formula: "Value per share = book value per share × (sustainable ROE − g) ÷ (cost of equity − g)",
    routeBasis: c.basis, costOfEquity: c.ke, growth: g,
    driver: { label: "Sustainable return on equity", value: medianRoe == null ? null : roe, unit: "rate" },
    bookValuePerShare: c.book, distributionPerShare: c.dps, payoutRatio: payout, years,
    workings: [
      { label: "Book value per share", value: c.book, unit: "perShare", note: "Latest annual common equity ÷ quote shares outstanding" },
      { label: "Return on equity, median", value: medianRoe, unit: "rate", note: `Net income ÷ average common equity, median of ${observed.length} year${observed.length === 1 ? "" : "s"}` },
      { label: "Sustainable return on equity", value: medianRoe == null ? null : roe, unit: "rate", note: `Median, capped at ${pct(SUSTAINABLE_ROE_CAP, 0)}` },
      { label: "Cost of equity", value: c.ke, unit: "rate", note: "CAPM with the applied beta, within policy bounds" },
      { label: "Long-run growth (g)", value: g, unit: "rate", note: g === c.g ? "Policy terminal growth" : "Limited to growth retained earnings can fund" },
      { label: "Dividend per share", value: c.dps, unit: "perShare", note: "Yahoo Finance dividend yield × price" },
      { label: "Payout ratio", value: payout, unit: "rate", note: "Dividend per share ÷ trailing EPS" },
      { label: "Payout that sustains g", value: sustainablePayout, unit: "rate", note: "1 − g ÷ sustainable ROE" },
      { label: "Justified price-to-book", value: justified, unit: "ratio", note: "(ROE − g) ÷ (cost of equity − g)" },
      { label: "Observed price-to-book", value: priceToBook, unit: "ratio", note: "Price ÷ book value per share" },
    ],
    scenarios: { bear, base: fair ?? 0, bull, basis: "Lowest and highest annual return on equity observed (the high capped), at the base cost of equity and growth" },
    crossChecks: [
      { method: "Dividend discount", perShare: dividendCheck, note: "Dividend per share × (1 + g) ÷ (cost of equity − g)" },
      { method: "Graham number", perShare: grahamNumber(c.eps, c.book), note: "√(22.5 × EPS × book value per share)" },
    ],
    dataNotes: [...dataNotes, FRANKING_NOTE],
  };
  const earnings = c.book != null ? roe * c.book * c.shares : 0;
  return { fair, detail, baseEarnings: earnings, valueAt, driverValue: roe, reasons, notes,
    baseBasis: `Normalised earnings: sustainable return on equity ${pct(roe)} × latest common equity` };
}

/** Per-share annual values in the price currency, most recent last. */
function perShareSeries(years: SectorYear[], pick: (y: SectorYear) => number | null, fx: number) {
  return years.flatMap(y => { const v = pick(y); return v != null ? [{ date: y.date, value: v * fx }] : []; });
}

function propertyTrust(c: Context): Built {
  const reasons: string[] = [], notes: string[] = [];
  const years = sectorYears(c.inputs, c.shares).map(y => {
    const count = c.inputs.history.find(h => h.date === y.date)?.ordinarySharesNumber;
    const shares = positive(count) ? count : c.shares;
    const proxy = y.operatingCashFlow != null ? y.operatingCashFlow + (y.capex ?? 0) : null;
    return { ...y, cashPerShare: proxy != null && shares > 0 ? proxy / shares : null };
  });
  const series = perShareSeries(years, y => y.cashPerShare, c.fx).slice(-CASH_YEARS);
  const values = series.map(s => s.value);
  const base = median(values);
  if (values.length < 2) reasons.push("Operating cash flow per security is needed for at least two annual periods.");
  if (values.some(v => v <= 0)) reasons.push("Operating cash less capex is zero or negative in a selected year.");
  if (years.some(y => y.operatingCashFlow != null && y.capex == null)) notes.push("Yahoo reported no capex in some years; those years use operating cash flow alone.");
  const valueAt = (ke: number, g: number, d = base ?? 0) => distributionValue(d, ke, g);
  const fair = valueAt(c.ke, c.g);
  const nta = c.book;
  const gap = fair != null && positive(nta) ? fair / nta - 1 : null;
  if (gap != null && Math.abs(gap) > NTA_GAP_FLAG)
    notes.push(`The cash value is ${pct(Math.abs(gap), 0)} ${gap > 0 ? "above" : "below"} book value per security (an NTA proxy). Check the cash proxy against reported FFO and the property valuations before acting.`);
  const payout = positive(c.dps) && positive(base) ? c.dps / base : null;
  if (payout != null && payout > 1) notes.push(`Distributions are ${pct(payout, 0)} of the operating-cash proxy, so part is funded from capital or asset sales.`);
  const distributionCheck = positive(c.dps) ? distributionValue(c.dps, c.ke, c.g) : null;
  const detail: SectorModelDetail = {
    kind: c.kind, method: "Capitalised operating cash per security (AFFO proxy)",
    formula: "Value per security = AFFO proxy per security × (1 + g) ÷ (cost of equity − g), AFFO proxy = operating cash flow + capex (signed)",
    routeBasis: c.basis, costOfEquity: c.ke, growth: c.g,
    driver: { label: "AFFO proxy per security", value: base, unit: "perShare" },
    bookValuePerShare: nta, distributionPerShare: c.dps, payoutRatio: payout, years,
    workings: [
      { label: "AFFO proxy per security, median", value: base, unit: "perShare", note: `Operating cash flow plus signed capex ÷ securities, median of the last ${values.length} year${values.length === 1 ? "" : "s"}` },
      { label: "Cost of equity", value: c.ke, unit: "rate", note: "CAPM with the applied beta, within policy bounds" },
      { label: "Long-run growth (g)", value: c.g, unit: "rate", note: "Policy terminal growth (rents broadly track inflation)" },
      { label: "Distribution per security", value: c.dps, unit: "perShare", note: "Yahoo Finance yield × price" },
      { label: "Distribution ÷ AFFO proxy", value: payout, unit: "rate", note: "Above 100% means distributions exceed the cash proxy" },
      { label: "Book value per security (NTA proxy)", value: nta, unit: "perShare", note: "Latest annual equity ÷ securities. Intangibles are not deducted" },
      { label: "Value ÷ book value", value: fair != null && positive(nta) ? fair / nta : null, unit: "ratio", note: `Flagged beyond ±${pct(NTA_GAP_FLAG, 0)}` },
    ],
    scenarios: { bear: values.length ? valueAt(c.ke, c.g, Math.min(...values)) : null, base: fair ?? 0,
      bull: values.length ? valueAt(c.ke, c.g, Math.max(...values)) : null, basis: "Lowest and highest annual AFFO proxy per security in the selected years, at the base cost of equity and growth" },
    crossChecks: [
      { method: "Book value per security (NTA proxy)", perShare: nta, note: "Property at the directors' and valuers' carrying values, less debt" },
      { method: "Distribution discount", perShare: distributionCheck, note: "Distribution per security × (1 + g) ÷ (cost of equity − g)" },
    ],
    dataNotes: [
      "Yahoo Finance does not report funds from operations (FFO) or adjusted FFO, so operating cash flow plus signed capex stands in for AFFO. Australian trusts usually report interest paid within operating cash, so the proxy is after interest.",
      "Maintenance capex, leasing incentives and tenant fit-outs booked as payments for investment property are not deducted, so the proxy can overstate AFFO. Development profits and performance fees make it lumpy for developers and fund managers.",
      "Statutory profit is not used: it includes property revaluations, which swing by more than the rent.",
      "Book value per security stands in for NTA. Yahoo gives no intangibles split, so it is above reported NTA where the group carries goodwill or management rights.",
    ],
  };
  return { fair, detail, baseEarnings: (base ?? 0) * c.shares, valueAt, driverValue: base ?? 0, reasons, notes,
    baseBasis: `Median operating cash flow plus signed capex (AFFO proxy) across ${series.map(s => s.date).join(", ") || "no usable years"}` };
}

const CONCESSION = /infrastructure operations|toll road|airport/;

function infrastructure(c: Context): Built {
  const reasons: string[] = [], notes: string[] = [];
  const years = sectorYears(c.inputs, c.shares);
  const series = perShareSeries(years, y => y.cashPerShare, c.fx).slice(-CASH_YEARS);
  const values = series.map(s => s.value);
  const ocf = median(values);
  if (!positive(c.dps)) reasons.push("A distribution per security is required: the Yahoo Finance dividend yield is unavailable.");
  if (values.length < 2) reasons.push("Operating cash flow per security is needed for at least two annual periods.");
  if (values.some(v => v <= 0)) reasons.push("Operating cash flow is zero or negative in a selected year.");
  const cover = positive(c.dps) && ocf != null ? ocf / c.dps : null;
  // The distribution is the base unless operating cash cannot cover it.
  const base = positive(c.dps) ? (ocf != null && ocf < c.dps ? ocf : c.dps) : 0;
  if (cover != null && cover < 1) {
    reasons.push(`Operating cash covers only ${cover.toFixed(2)}× the distribution, so the distribution base is capped at operating cash per security.`);
  }
  const capexShare = median(years.slice(-CASH_YEARS).flatMap(y => y.operatingCashFlow && y.operatingCashFlow > 0 && y.capex != null ? [-y.capex / y.operatingCashFlow] : []));
  if (capexShare != null && capexShare > 0.5)
    notes.push(`Capex has run at ${pct(capexShare, 0)} of operating cash. The model assumes growth capex earns its cost of capital and that the distribution is not funded by borrowing that must later be repaid.`);
  if (CONCESSION.test(c.industry))
    reasons.push("Concession expiry dates are not captured. The perpetuity treats toll-road and airport concessions as perpetual, which overstates value where concessions end within a few decades.");
  const valueAt = (ke: number, g: number, d = base) => distributionValue(d, ke, g);
  const fair = valueAt(c.ke, c.g);
  // Regulated-return lens: a network earning its allowed return is worth about its asset base.
  const observed = years.flatMap(y => y.returnOnEquity != null ? [y.returnOnEquity] : []).slice(-NORMALISE_YEARS);
  const roe = median(observed);
  const bookCheck = roe != null && positive(c.book) ? residualIncomeValue(c.book, Math.min(roe, SUSTAINABLE_ROE_CAP), c.ke, c.g) : null;
  const payoutOfEarnings = positive(c.dps) && positive(c.eps) ? c.dps / c.eps : null;
  if (payoutOfEarnings != null && payoutOfEarnings > 1)
    notes.push(`Distributions are ${pct(payoutOfEarnings, 0)} of statutory earnings. That is usual where depreciation is large, but it means book equity shrinks and the return on book overstates the return on the asset base.`);
  const ocfValue = ocf != null ? distributionValue(ocf, c.ke, c.g) : null;
  const detail: SectorModelDetail = {
    kind: c.kind, method: "Distribution discount, capped at operating cash",
    formula: "Value per security = min(distribution, operating cash per security) × (1 + g) ÷ (cost of equity − g)",
    routeBasis: c.basis, costOfEquity: c.ke, growth: c.g,
    driver: { label: "Distribution base per security", value: positive(base) ? base : null, unit: "perShare" },
    bookValuePerShare: c.book, distributionPerShare: c.dps, payoutRatio: payoutOfEarnings, years,
    workings: [
      { label: "Distribution per security", value: c.dps, unit: "perShare", note: "Yahoo Finance yield × price" },
      { label: "Operating cash per security, median", value: ocf, unit: "perShare", note: `Median of the last ${values.length} year${values.length === 1 ? "" : "s"}, after interest` },
      { label: "Distribution cover", value: cover, unit: "ratio", note: "Operating cash ÷ distribution. Below 1.0× caps the base" },
      { label: "Capex ÷ operating cash, median", value: capexShare, unit: "rate", note: "Includes growth capex, part funded by debt" },
      { label: "Cost of equity", value: c.ke, unit: "rate", note: "CAPM with the applied beta, within policy bounds" },
      { label: "Long-run growth (g)", value: c.g, unit: "rate", note: "Policy terminal growth (regulated tariffs and tolls are CPI-linked)" },
      { label: "Return on book equity, median", value: roe, unit: "rate", note: "Regulated-return lens: compare with the cost of equity" },
      { label: "Implied price-to-book at fair value", value: fair != null && positive(c.book) ? fair / c.book : null, unit: "ratio", note: "Book is after accumulated depreciation and distributions above earnings" },
    ],
    // The distribution moves in proportion to operating cash, never above the year's cash itself.
    scenarios: { bear: values.length && positive(ocf) ? valueAt(c.ke, c.g, Math.min(base * Math.min(...values) / ocf, Math.min(...values))) : null, base: fair ?? 0,
      bull: values.length && positive(ocf) ? valueAt(c.ke, c.g, Math.min(base * Math.max(...values) / ocf, Math.max(...values))) : null,
      basis: "The distribution base scaled by the weakest and strongest year's operating cash relative to the median, at the base cost of equity and growth" },
    crossChecks: [
      { method: "Operating cash discount (ceiling)", perShare: ocfValue, note: "All operating cash distributed, no maintenance capex. An upper bound" },
      { method: "Return on book (regulated-return lens)", perShare: bookCheck, note: "Book × (ROE − g) ÷ (cost of equity − g). Book understates a regulated asset base after years of depreciation" },
    ],
    dataNotes: [
      "Yahoo Finance supplies revenue, statutory profit, operating cash flow, capex, debt, equity and the dividend yield. It does not supply the regulated asset base, allowed returns, contracted revenue, traffic or concession end dates, so the valuation rests on the distribution and operating cash.",
      "Capex is not split into maintenance and growth. Operating cash is after interest, so it is cash available to securityholders before capex.",
    ],
  };
  return { fair, detail, baseEarnings: base * c.shares, valueAt, driverValue: base, reasons, notes,
    baseBasis: `Distribution per security ${money(c.dps ?? 0)}${cover != null && cover < 1 ? ", capped at median operating cash per security" : ""}` };
}

const MODELS: Record<SectorModelKind, (c: Context) => Built> = {
  bank: residualIncome, insurer: residualIncome, reit: propertyTrust, infrastructure,
};
/** Policy keys that only the operating DCF uses. They stay in the record but are labelled. */
const DCF_ONLY = ["roeFallback", "targetNetMargin", "stage1Growth", "stage1GrowthMin", "stage1GrowthMax", "exitMultiple",
  "exitMultipleMin", "exitMultipleMax", "taxRate", "costOfDebtFallback"] as const;

/** Value a snapshot with the sector model the route names. Same output shape as dcf-v6. */
export function valueSectorSnapshot(route: { model: SectorModelKind; basis: string }, snapshot: EquityObservations,
  policy: ResolvedAssumptions): ValuationResult {
  const version = SECTOR_MODEL_VERSIONS[route.model];
  const inputs = normaliseEquityObservations(snapshot, policy);
  const cashOnly = new Set(inputs.cashBasisReasons);
  const financial = route.model === "bank" || route.model === "insurer";
  const reasons = new Set(inputs.eligibilityReasons.filter(r => !cashOnly.has(r)));
  const warnings = new Set(inputs.warnings.filter(w => !cashOnly.has(w) && !inputs.advisoryNotes.includes(w) &&
    !(financial && /net debt/i.test(w))));
  const notes = new Set<string>();
  const a: ResolvedAssumptions = { ...policy };
  for (const key of DCF_ONLY) a[key] = { ...a[key], note: [a[key].note, `Not used by ${version}`].filter(Boolean).join(". ") };

  const calendarChange = snapshot.filings.find(f => (f.forecastCalendarChange?.publishedAt ?? f.publishedAt) < snapshot.asOf.slice(0,10) &&
    f.forecastCalendarChange && (inputs.basePeriod ?? inputs.history.at(-1)?.date ?? "") < f.forecastCalendarChange.firstComparableAnnualEnd)?.forecastCalendarChange;
  if (calendarChange) reasons.add(calendarChange.reason);
  if (a.riskFreeRate.note?.includes("yield unavailable")) reasons.add(a.riskFreeRate.note);
  const currencyMatched = inputs.priceCurrency === "AUD" || isExplicit(a.riskFreeRate);
  if (!currencyMatched) reasons.add("A listing-currency discount-rate benchmark or explicit currency-specific override is required.");
  if (inputs.betaBasis.basis === "provider") notes.add("The 60-month market regression is unavailable, so the provider beta is used with the Blume adjustment.");
  const latest = inputs.history.at(-1);
  if (!latest || Date.parse(snapshot.asOf) - Date.parse(latest.date) > 550 * DAY) reasons.add("Recent annual statements are unavailable.");

  const beta = route.model === "bank" ? Math.min(inputs.beta, BANK_BETA_CAP) : inputs.beta;
  if (beta !== inputs.beta)
    notes.add(`Beta ${inputs.beta.toFixed(2)} is capped at ${BANK_BETA_CAP.toFixed(1)} for banks: leverage is already reflected in the return on equity.`);
  const capm = costOfEquity({ beta, riskFreeRate: a.riskFreeRate.value, equityRiskPremium: a.equityRiskPremium.value });
  const ke = clamp(capm, a.discountRateFloor.value, a.discountRateCeiling.value);
  if (capm !== ke) warnings.add("CAPM discount rate adjusted to the effective policy bounds.");
  const shares = inputs.sharesOutstanding, fx = inputs.fxFinToPrice;
  const equity = latest?.stockholdersEquity;
  const book = positive(equity) && shares > 0 ? equity * fx / shares : null;
  const f = snapshot.fundamentals;
  const dps = finite(f?.dividendYieldPct) && f.dividendYieldPct > 0 && inputs.price > 0 ? f.dividendYieldPct / 100 * inputs.price : null;
  const latestEps = finite(latest?.netIncome) && shares > 0 ? latest.netIncome * fx / shares : null;
  const eps = inputs.epsTrailing ?? latestEps;
  const ctx: Context = { kind: route.model, basis: route.basis, industry: (f?.industry ?? snapshot.businessProfile?.industry ?? "").toLowerCase(),
    inputs, a, ke, g: a.terminalGrowth.value, shares, price: inputs.price, fx, book, dps, eps };
  const built = MODELS[route.model](ctx);
  for (const r of built.reasons) reasons.add(r);
  for (const n of built.notes) notes.add(n);
  // Confirmed figures from the company's own reports: notes and cross-checks only, never inputs.
  const filed = sectorFilingChecks(route.model, snapshot.filingFacts, { priceCurrency: inputs.priceCurrency, asOf: snapshot.asOf,
    book, cashDriver: route.model === "reit" ? built.detail.driver.value : null, fair: built.fair });
  for (const n of filed.notes) notes.add(n);
  built.detail.crossChecks.push(...filed.crossChecks);
  const g = built.detail.growth;
  if (g !== a.terminalGrowth.value) a.terminalGrowth = derived(g, "Growth limited to what retained earnings can fund at the sustainable return on equity");
  if (route.model === "bank" || route.model === "insurer") {
    const roe = built.detail.driver.value;
    if (roe != null) a.terminalRoe = derived(roe, `Median return on average common equity, capped at ${pct(SUSTAINABLE_ROE_CAP, 0)}`);
  } else a.terminalRoe = { ...a.terminalRoe, note: [a.terminalRoe.note, `Not used by ${version}`].filter(Boolean).join(". ") };

  const usable = inputs.price > 0 && shares > 0 && currencyMatched && !calendarChange;
  const fair = usable && built.fair != null ? built.fair : 0;
  const ok = positive(fair);
  if (!ok && usable && built.fair == null && !built.reasons.length) reasons.add("The sector model cannot support a positive value under the effective assumptions.");

  const grid: OperatingGridCell[] = [];
  if (ok) for (const dr of MODEL_TEMPLATE.sensitivity.discountRateDeltas) for (const dg of MODEL_TEMPLATE.sensitivity.terminalGrowthDeltas) {
    grid.push({ discountRate: ke + dr, terminalGrowth: g + dg, perShare: built.valueAt(ke + dr, g + dg) });
  }
  const gridValues = [fair, ...grid.flatMap(c => c.perShare != null ? [c.perShare] : [])];
  const low = ok ? Math.min(...gridValues) : 0, high = ok ? Math.max(...gridValues) : 0;
  if (ok && grid.some(c => c.perShare == null)) reasons.add("One or more sensitivity cells have no positive value. The displayed range spans only the valid cells.");
  const scen = built.detail.scenarios;
  const scenarioValues = ok ? [fair, scen.bear, scen.bull].filter(positive) : [];
  const scenarioLow = scenarioValues.length ? Math.min(...scenarioValues) : 0, scenarioHigh = scenarioValues.length ? Math.max(...scenarioValues) : 0;
  const swingPct = ok ? 100 * (high - low) / fair : 0;
  const scenarioSwingPct = ok ? 100 * (scenarioHigh - scenarioLow) / fair : 0;
  const swingLimit = MODEL_TEMPLATE.sensitivity.lowConfidenceSwingPct;
  const lowConfidence = !ok || swingPct > swingLimit;
  if (ok && lowConfidence) reasons.add(`Cost-of-equity and growth sensitivity spans ${swingPct.toFixed(0)}% of the base value, above the ${swingLimit}% limit.`);

  const valueAtRequiredReturn = ok ? built.valueAt(a.requiredReturn.value, g) : null;
  const entryValue = valueAtRequiredReturn == null ? null : Math.min(valueAtRequiredReturn, fair);
  const roeForTier = financial ? built.detail.driver.value : median(built.detail.years.flatMap(y => y.returnOnEquity != null ? [y.returnOnEquity] : []));
  const tier = qualityTier(roeForTier != null ? roeForTier * 100 : inputs.returnOnEquityPct, inputs.profitMarginsPct);
  const driverDiagnostics = equityDriverDiagnostics({ snapshot, inputs, policy, applied: a, historicalGrowth: null, growthObservations: 0, capm, discountRate: ke });
  warnings.add(`Thresholds are advisory: ${version} has no approved out-of-sample calibration.`);
  for (const n of notes) warnings.add(n);
  const detail: SectorModelDetail = { ...built.detail, scenarios: { ...scen, base: fair } };
  const impliedMultiple = ok && positive(eps) ? fair / eps : 0;

  return {
    kind: "equity", modelVersion: version, ticker: snapshot.ticker, runAt: snapshot.asOf, ok,
    currency: inputs.priceCurrency, price: inputs.price, codeIvLow: low, codeIvHigh: high, codeFairValue: fair,
    discountRate: ke, qualityTier: tier, ownerEarningsMultiple: 0, exitMultiple: impliedMultiple, stage1Growth: g,
    startingNetMargin: 0, marginHistory: [],
    netDebt: financial ? null : inputs.netDebt,
    methods: { dcf: fair, ownerEarningsMultiple: 0, graham: grahamNumber(inputs.epsTrailing, inputs.bookValuePerShare), impliedGrowth: null },
    analystTargetMean: inputs.analystTargetMean, baseOwnerEarnings: built.baseEarnings, baseBasis: built.baseBasis,
    assumptions: a, history: inputs.history,
    // The DCF cash base does not apply: provenance records the sector model's own base instead.
    inputsProvenance: { ...inputs.provenance, baseOwnerEarnings: { value: built.baseEarnings, source: built.baseBasis, ...(latest ? { asOf: latest.date } : {}) } },
    cashFlowBridge: financial ? [] : inputs.cashFlowBridge,
    sensitivity: { ivLow: low, ivHigh: high, central: fair, swingPct, lowConfidence, gridLow: low, gridHigh: high, scenarioLow, scenarioHigh, scenarioSwingPct },
    grid, forecast: null, scenarios: null, reverseGrowth: null,
    eligibility: { eligible: ok && reasons.size === 0, reasons: [...reasons], notes: [...notes] },
    warnings: [...warnings], driverDiagnostics, marketBetaCheck: checkBeta(snapshot.betaEvidence, snapshot.asOf),
    requiredReturnCheck: { rate: a.requiredReturn.value, maximumEntryPrice: entryValue, valueAtRequiredReturn,
      cappedAtFairValue: valueAtRequiredReturn != null && valueAtRequiredReturn > fair },
    sectorModel: detail,
  };
}
