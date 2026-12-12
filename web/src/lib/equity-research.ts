/**
 * The qualitative report structure required by the repo-root CLAUDE.md (VERDICT,
 * Part A 1–8, Part B 9–17), filled ONLY from data the equity pipeline already
 * fetched or computed. Anything that needs judgement or data the pipeline does not
 * fetch is labelled as such: nothing here estimates, recalls or invents a figure.
 * Pure functions, no I/O.
 */
import type { MorningstarSnapshot } from "./morningstar";
import { fmtMillions, fmtPct, fmtPrice, fmtRate, fmtRatio, fmtSignedPct } from "./report-format";
import { formatTechnicalsTableMarkdown, type TechnicalReading } from "./technicals";
import type { ValuationResult } from "./valuation";
import type { EquityFundamentals } from "./yahoo-finance";

type Year = ValuationResult["history"][number];

export type EquityResearchInput = {
  ticker: string;
  companyName?: string | null;
  verdict: string;
  /** Why alert thresholds were withheld, if they were. */
  withheldReason: string | null;
  /** Thresholds were issued, but the model failed an eligibility check. The reason is in withheldReason. */
  provisional?: boolean;
  priceAUD: number;
  fairAUD: number | null;
  lowAUD: number | null;
  highAUD: number | null;
  mosPct: number | null;
  model: ValuationResult;
  /** Listing (model) currency → AUD. */
  fxRate: number;
  listingCurrency: string;
  fundamentals?: Partial<EquityFundamentals> | null;
  technicals?: TechnicalReading | null;
  morningstar?: MorningstarSnapshot | null;
  reportDate: string;
};

export const NOT_ASSESSED = "_Not assessed — requires analyst input._";
const notAvailable = (what: string) => `_Data not available — ${what}._`;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const positive = (v: unknown): v is number => finite(v) && v > 0;
const esc = (s: string) => s.replace(/[\r\n]+/g, " ").replace(/[&<>]/g, c =>
  c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;").replace(/[[\]*_`|\\]/g, "\\$&");
const aud = (v: number | null | undefined) => finite(v) ? `A$${fmtPrice(v)}` : "Data unavailable";
const table = (head: string[], rows: string[][], align?: string[]) => [
  `| ${head.join(" | ")} |`, `|${(align ?? head.map(() => "---")).join("|")}|`, ...rows.map(r => `| ${r.join(" | ")} |`),
].join("\n");
const mean = (xs: number[]) => xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null;
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), i = Math.floor(s.length / 2);
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
};
const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ── Circle of competence ────────────────────────────────────────────────────

export type CompetenceStatus = "Inside" | "Boundary" | "Outside" | "Unknown";

/** Map the provider's sector/industry onto the circle of competence in CLAUDE.md. */
/** `established`: positive free cash flow in at least three of the reported years. */
export function circleOfCompetence(sector: string | null | undefined, industry: string | null | undefined, established = false):
  { status: CompetenceStatus; basis: string } {
  const s = (sector ?? "").toLowerCase(), i = (industry ?? "").toLowerCase();
  if (!s && !i) return { status: "Unknown", basis: "The provider reported no sector or industry classification." };
  if (/biotech/.test(i)) return established
    ? { status: "Inside", basis: "An established, profitable biotech with free cash flow belongs with healthcare and pharmaceuticals, inside the circle of competence. Only early-stage biotech is excluded." }
    : { status: "Outside", basis: "Early-stage biotech is listed as outside the circle of competence." };
  if (/shell companies|speculative/.test(i)) return { status: "Outside", basis: "Speculative listings are outside the circle of competence." };
  if (s === "consumer defensive") return { status: "Inside", basis: "Consumer staples are inside the circle of competence." };
  if (s === "healthcare") return { status: "Inside", basis: "Healthcare (hospitals, pathology, pharmaceuticals) is inside the circle of competence." };
  if (s === "utilities") return { status: "Inside", basis: "Utilities are listed as infrastructure, inside the circle of competence." };
  if (s === "financial services") {
    return /banks|insurance/.test(i)
      ? { status: "Inside", basis: "Major banks and insurers are inside the circle of competence." }
      : { status: "Boundary", basis: "Other financials sit at the boundary: complex financials are listed to avoid." };
  }
  if (s === "technology") {
    return /software/.test(i)
      ? { status: "Inside", basis: "Software with recurring revenue is inside the circle of competence. Confirm the revenue is recurring." }
      : { status: "Boundary", basis: "Technology outside software sits at the boundary of the circle of competence." };
  }
  if (s === "industrials" && /infrastructure|airport|toll|marine shipping|railroads/.test(i))
    return { status: "Inside", basis: "Infrastructure (toll roads, airports, utilities) is inside the circle of competence." };
  if (s === "basic materials" || s === "energy") {
    return /gold|silver|exploration|uranium|other precious/.test(i)
      ? { status: "Outside", basis: "Speculative and single-commodity miners are outside the circle of competence." }
      : { status: "Boundary", basis: "Resources are selective: only wide-moat or lowest-cost producers qualify." };
  }
  return { status: "Boundary", basis: "The sector is not on the circle-of-competence list. Decide whether the business model is simple enough to understand." };
}

// ── Statement-derived metrics ───────────────────────────────────────────────

export type YearMetrics = {
  date: string;
  revenue: number | null;
  revenueGrowth: number | null;
  netMargin: number | null;
  roe: number | null;
  debtToEquity: number | null;
  interestCoverage: number | null;
  freeCashFlow: number | null;
  cashConversion: number | null;
  roic: number | null;
  shares: number | null;
};

/** Per-year ratios computed from the reconciled annual statements. Ratios are
 *  currency-free; amounts stay in the statement currency. */
export function yearMetrics(history: Year[], taxRate = 0.3): YearMetrics[] {
  const years = [...history].sort((a, b) => a.date.localeCompare(b.date));
  return years.map((y, i) => {
    const prior = years[i - 1];
    const avgEquity = prior && positive(prior.stockholdersEquity) && positive(y.stockholdersEquity)
      ? (prior.stockholdersEquity + y.stockholdersEquity) / 2 : positive(y.stockholdersEquity) ? y.stockholdersEquity : null;
    const fcf = finite(y.freeCashFlow) ? y.freeCashFlow
      : finite(y.operatingCashFlow) && finite(y.capitalExpenditure) ? y.operatingCashFlow + y.capitalExpenditure : null;
    const invested = positive(y.stockholdersEquity) ? y.stockholdersEquity + (y.totalDebt ?? 0) - (y.cashAndCashEquivalents ?? 0) : null;
    const interest = finite(y.interestExpense) ? Math.abs(y.interestExpense) : null;
    return {
      date: y.date,
      revenue: finite(y.totalRevenue) ? y.totalRevenue : null,
      revenueGrowth: prior && positive(prior.totalRevenue) && positive(y.totalRevenue) ? y.totalRevenue / prior.totalRevenue - 1 : null,
      netMargin: positive(y.totalRevenue) && finite(y.netIncome) ? y.netIncome / y.totalRevenue : null,
      roe: avgEquity && finite(y.netIncome) ? y.netIncome / avgEquity : null,
      debtToEquity: positive(y.stockholdersEquity) && finite(y.totalDebt) ? y.totalDebt / y.stockholdersEquity : null,
      interestCoverage: finite(y.ebit) && interest ? y.ebit / interest : null,
      freeCashFlow: fcf,
      cashConversion: positive(y.netIncome) && finite(y.operatingCashFlow) ? y.operatingCashFlow / y.netIncome : null,
      roic: positive(invested) && finite(y.ebit) ? y.ebit * (1 - taxRate) / invested : null,
      shares: positive(y.ordinarySharesNumber) ? y.ordinarySharesNumber : null,
    };
  });
}

/** Compound annual growth between the first and last positive revenue years. */
export function revenueCagr(history: Year[]): { cagr: number; years: number; from: string; to: string } | null {
  const ys = [...history].filter(y => positive(y.totalRevenue)).sort((a, b) => a.date.localeCompare(b.date));
  const first = ys[0], last = ys.at(-1);
  if (!first || !last || first === last) return null;
  const years = (Date.parse(last.date) - Date.parse(first.date)) / (365.25 * 86_400_000);
  if (!(years >= 0.9)) return null;
  return { cagr: (last.totalRevenue! / first.totalRevenue!) ** (1 / years) - 1, years, from: first.date, to: last.date };
}

// ── Technical interpretation (computed readings only) ──────────────────────

export type TechnicalSignal = "Strong Buy" | "Buy" | "Neutral" | "Sell" | "Strong Sell";

/** A mechanical tally of the computed readings: trend vs the 200-day average,
 *  the 50/200 regime, MACD state and RSI extremes. Not a forecast. */
export function technicalSignal(t: TechnicalReading): { signal: TechnicalSignal; score: number; counted: number } {
  let score = 0, counted = 0;
  if (t.pctVsSma200 != null) { counted++; score += t.pctVsSma200 > 0 ? 1 : -1; }
  if (t.goldenCross != null) { counted++; score += t.goldenCross ? 1 : -1; }
  if (t.macd) { counted++; score += t.macd.state === "bullish" ? 1 : -1; }
  if (t.rsi14 != null) { counted++; score += t.rsi14 < 30 ? 1 : t.rsi14 > 70 ? -1 : 0; }
  const signal: TechnicalSignal = score >= 3 ? "Strong Buy" : score >= 1 ? "Buy" : score === 0 ? "Neutral" : score >= -2 ? "Sell" : "Strong Sell";
  return { signal, score, counted };
}

/** Entry, stop and target from the computed levels, with the rule stated. */
export function technicalLevels(t: TechnicalReading) {
  const entry = t.sma50 != null && t.close > t.sma50 ? { value: t.sma50, rule: "pullback to the 50-day SMA" }
    : { value: t.close, rule: "last close (price is at or below its 50-day SMA)" };
  const supports = [t.support3m, t.support6m, t.low52w].filter((v): v is number => v != null && v < entry.value);
  const stop = supports.length ? { value: Math.max(...supports), rule: "nearest computed support below the entry" } : null;
  const overhead = [t.resistance3m, t.resistance6m, t.high52w].filter((v): v is number => v != null && v > t.close);
  const target = overhead.length ? { value: Math.min(...overhead), rule: "nearest computed resistance or 52-week closing high above the price" } : null;
  const rr = stop && target && entry.value > stop.value ? (target.value - entry.value) / (entry.value - stop.value) : null;
  return { entry, stop, target, riskReward: rr };
}

function technicalNarrative(t: TechnicalReading, ccy: string) {
  const lines: string[] = [];
  if (t.pctVsSma200 != null) lines.push(`Trend: price is ${fmtSignedPct(t.pctVsSma200)} versus the 200-day SMA, so the long-term trend is ${t.pctVsSma200 >= 0 ? "up" : "down"}.`);
  if (t.goldenCross != null) lines.push(`Moving averages: the 50-day SMA is ${t.goldenCross ? "above" : "below"} the 200-day SMA (${t.goldenCross ? "golden-cross" : "death-cross"} regime).`);
  if (t.rsi14 != null) lines.push(`Momentum: RSI(14) is ${t.rsi14.toFixed(1)}, which is ${t.rsi14 > 70 ? "overbought" : t.rsi14 < 30 ? "oversold" : "neutral"}. MACD is ${t.macd ? t.macd.state + ` (histogram ${t.macd.histogram.toFixed(3)})` : "unavailable"}.`);
  const res = [t.resistance3m, t.resistance6m].some(v => v != null);
  lines.push(res
    ? `Key levels: nearest support ${t.support3m != null ? `${ccy} ${t.support3m.toFixed(2)}` : "none in the 3-month window"}, nearest resistance ${t.resistance3m != null ? `${ccy} ${t.resistance3m.toFixed(2)}` : `${ccy} ${t.resistance6m!.toFixed(2)} (6-month)`}.`
    : `Key levels: the last close is the highest close of the past six months, so there is no overhead resistance in that window. The next overhead reference is the 52-week closing high of ${ccy} ${t.high52w.toFixed(2)}${t.high52w > t.close ? "" : " (the price is at it)"}.`);
  return lines;
}

// ── Section builders ────────────────────────────────────────────────────────

function sharesChange(metrics: YearMetrics[]) {
  const ys = metrics.filter(m => m.shares != null);
  const first = ys[0], last = ys.at(-1);
  return first && last && first !== last ? { pct: (last.shares! / first.shares! - 1) * 100, from: first.date, to: last.date } : null;
}

const marginOfSafetyPolicy = (model: ValuationResult) => model.assumptions.marginOfSafety?.value ?? 0.3;

// ── Sector models (banks, insurers, property trusts, infrastructure) ─────────

type SectorDetail = NonNullable<ValuationResult["sectorModel"]>;
const working = (s: SectorDetail, label: string) => s.workings.find(w => w.label === label)?.value ?? null;
const perShareAud = (v: number | null, fx: number) => aud(positive(v) ? v * fx : null);

/** Section 2: the assumptions the sector value rests on, in the order they matter. */
export function sectorAssumptions(model: ValuationResult, s: SectorDetail, fx: number): string[] {
  const ke = `${fmtRate(s.costOfEquity)}, the CAPM cost of equity within policy bounds (beta shrunk toward 1). The ${fmtRate(model.assumptions.requiredReturn?.value)} return hurdle can lower the entry price but never raises it above fair value.`;
  const g = `Long-run growth is ${fmtRate(s.growth)} a year in perpetuity. ${esc(model.assumptions.terminalGrowth?.note ?? "Policy terminal growth.")}`;
  if (s.kind === "bank" || s.kind === "insurer") return [
    `Book value of ${perShareAud(s.bookValuePerShare, fx)} per share (latest annual common equity) is a fair starting point: loans and investments are carried near their worth, and goodwill is not written off.`,
    `Return on equity settles at ${fmtRate(s.driver.value)}, the median of the annual returns observed${working(s, "Return on equity, median") !== s.driver.value ? `, capped from ${fmtRate(working(s, "Return on equity, median"))}` : ""}.${s.kind === "insurer" ? " Insurance earnings swing with catastrophes, reserve releases and investment marks, so this level is indicative." : ""}`,
    `Shareholders require ${ke}`,
    `${g} The ${fmtRate(s.payoutRatio)} payout${positive(working(s, "Payout that sustains g")) ? ` against ${fmtRate(working(s, "Payout that sustains g"))} needed to sustain that growth` : ""} is checked in the workings. Franking credits are not valued.`,
  ];
  if (s.kind === "reit") return [
    `Operating cash flow plus signed capex, ${perShareAud(s.driver.value, fx)} per security (median), stands in for AFFO. Yahoo reports no FFO, and leasing incentives and maintenance capex are not deducted, so this proxy can run high.`,
    `The trust is valued at ${ke}`,
    g,
    `Book value per security of ${perShareAud(s.bookValuePerShare, fx)} (an NTA proxy) is a cross-check, not the value.`,
  ];
  return [
    `The distribution of ${perShareAud(s.distributionPerShare, fx)} per security is sustainable: operating cash covers it ${working(s, "Distribution cover") != null ? fmtRatio(working(s, "Distribution cover")) + "×" : "(cover unavailable)"}, and the base is capped at operating cash where it does not.`,
    `Growth capex earns at least its cost of capital, so it is not deducted from the distribution base.`,
    `Securityholders require ${ke}`,
    `${g} Regulated tariffs and tolls are mostly CPI-linked. Concession expiry and the regulated asset base are not captured.`,
  ];
}

function sectorSnapshotLines(model: ValuationResult, s: SectorDetail, fx: number, priceAUD: number, financial: boolean): string[] {
  const lines: string[] = [];
  if (financial) lines.push(
    "- ROIC, owner earnings, cash conversion and net debt: not meaningful for a bank or insurer, whose cash flow and debt are driven by deposits, lending and policy liabilities.",
    `- Normalised return on equity: ${fmtRate(s.driver.value)} (sustainable level used in the value). Book value per share ${perShareAud(s.bookValuePerShare, fx)}.`,
    `- Price-to-book: ${positive(s.bookValuePerShare) ? fmtRatio(priceAUD / (s.bookValuePerShare * fx)) + "×" : "n/a"} observed against ${working(s, "Justified price-to-book") != null ? fmtRatio(working(s, "Justified price-to-book")) + "×" : "n/a"} justified by the normalised return.`,
    s.kind === "bank" ? "- Capital adequacy (CET1), risk-weighted assets and credit-loss charges are not supplied by Yahoo Finance." :
      "- Combined ratio, reserve releases, catastrophe costs and solvency coverage are not supplied by Yahoo Finance.",
  );
  else lines.push(
    s.kind === "reit" ? `- ${esc(s.driver.label)}: ${perShareAud(s.driver.value, fx)} (operating cash plus signed capex, the AFFO proxy).`
      : `- Operating cash per security (median, after interest): ${perShareAud(working(s, "Operating cash per security, median"), fx)}. Capex has run at ${fmtRate(working(s, "Capex ÷ operating cash, median"))} of it.`,
    `- Distribution per security: ${perShareAud(s.distributionPerShare, fx)}.${working(s, "Distribution cover") != null ? ` Operating cash covers it ${fmtRatio(working(s, "Distribution cover"))}×.` : ""}`,
    `- Book value per security: ${perShareAud(s.bookValuePerShare, fx)}${s.kind === "reit" ? ", an NTA proxy" : ""}.`,
    finite(model.netDebt) ? `- Net debt: ${fmtMillions(model.netDebt * fx)}m AUD.` : "- Net debt: Data unavailable.",
  );
  return lines;
}

function sectorMonitoring(s: SectorDetail, fx: number): string[] {
  if (s.kind === "bank" || s.kind === "insurer") return [
    `Return on equity at each result against the ${fmtRate(s.driver.value)} sustainable level. A lasting move of a point changes fair value by roughly ${positive(s.bookValuePerShare) ? aud(s.bookValuePerShare * fx / (s.costOfEquity - s.growth) * 0.01) : "n/a"} per share.`,
    "Book value per share growth and the payout ratio: payout above the sustainable level means slower growth or a capital raising.",
  ];
  if (s.kind === "reit") return [
    `Reported FFO and AFFO per security against the ${perShareAud(s.driver.value, fx)} cash proxy.`,
    "Property valuations, gearing and occupancy at each result: book value per security moves with the valuations.",
  ];
  return [
    `Distribution per security against the ${perShareAud(s.distributionPerShare, fx)} base, and operating cash cover of it.`,
    "Regulatory resets, tariff decisions and (for toll roads) traffic and concession terms.",
  ];
}

function sectorDcfNote(s: SectorDetail) {
  const why = s.kind === "bank" || s.kind === "insurer"
    ? "A bank's or insurer's cash flows are deposits, loans and claims, so an equity cash-flow DCF does not apply. The value is residual income on book value"
    : s.kind === "reit" ? "A property trust distributes most of its cash, so its value is the capitalised cash per security"
    : "Regulated networks and concessions distribute most of their cash, so their value is the discounted distribution";
  return `${why}: ${esc(s.formula)}. There is no five-year revenue projection. The sensitivity table varies the cost of equity and long-run growth.`;
}

export function renderEquityResearch(input: EquityResearchInput) {
  const { model, fxRate, priceAUD, fairAUD, mosPct, technicals: t } = input;
  const f = input.fundamentals ?? {};
  const ok = model.ok && positive(fairAUD);
  const mos = marginOfSafetyPolicy(model);
  const entryAUD = ok ? fairAUD! * (1 - mos) : null;
  const overvaluedAUD = ok ? fairAUD! * (1 + mos) : null;
  const tax = finite(model.inputsProvenance.taxRate?.value) ? model.inputsProvenance.taxRate.value as number : 0.3;
  const metrics = yearMetrics(model.history, tax);
  const latest = metrics.at(-1);
  const roes = metrics.flatMap(m => m.roe != null ? [m.roe] : []);
  const avgRoe = mean(roes);
  const roics = metrics.flatMap(m => m.roic != null ? [m.roic] : []);
  const conversions = metrics.flatMap(m => m.cashConversion != null ? [m.cashConversion] : []);
  const last3Fcf = metrics.slice(-3).map(m => m.freeCashFlow);
  const cagr = revenueCagr(model.history);
  const scen = model.scenarios;
  const sm = model.sectorModel;
  const bearAUD = sm ? (positive(sm.scenarios.bear) ? sm.scenarios.bear * fxRate : null) : scen?.bear ? scen.bear.perShare * fxRate : null;
  const bullAUD = sm ? (positive(sm.scenarios.bull) ? sm.scenarios.bull * fxRate : null) : scen?.bull ? scen.bull.perShare * fxRate : null;
  const pe = positive(f.trailingPE) ? f.trailingPE : null;
  const pb = positive(f.priceToBook) ? f.priceToBook : null;
  const eps = finite(f.epsTrailing) ? f.epsTrailing : null;
  const listingPrice = positive(f.price) ? f.price : model.price;
  const earningsYield = eps != null && positive(listingPrice) ? eps / listingPrice : null;
  const rf = model.assumptions.riskFreeRate;
  const dy = finite(f.dividendYieldPct) ? f.dividendYieldPct : null;
  const payout = dy != null && dy > 0 && eps != null && eps > 0 && positive(listingPrice) ? (dy / 100) * listingPrice / eps : null;
  // Deposits and policy liabilities are a bank's or insurer's raw material, so industrial
  // leverage, free-cash-flow and invested-capital screens do not describe them.
  const financial = (f.sector ?? "").toLowerCase() === "financial services" || sm?.kind === "bank" || sm?.kind === "insurer";
  const NOT_MEANINGFUL = "Not meaningful for a financial institution";
  const netDebtToCap = !financial && finite(model.netDebt) && positive(f.marketCap) ? model.netDebt / f.marketCap : null;
  const blockers = model.eligibility.reasons;

  // Rate sensitivity: ±1 percentage point on the discount rate at the base terminal growth.
  const g = model.assumptions.terminalGrowth?.value;
  const cell = (r: number) => model.grid.find(c => Math.abs(c.discountRate - r) < 1e-6 && g != null && Math.abs(c.terminalGrowth - g) < 1e-6)?.perShare ?? null;
  const upRate = ok ? cell(model.discountRate + 0.01) : null;
  const downRate = ok ? cell(model.discountRate - 0.01) : null;
  const pctVsFair = (v: number | null) => v != null && ok ? (v * fxRate / fairAUD! - 1) * 100 : null;

  // ── VERDICT
  const support = !sm ? "the cash flows support" : financial ? "the earnings on its book value support" : "the distributable cash supports";
  const buffett = !ok
    ? "We never buy what we cannot value: until the numbers support an estimate we can stand behind, we wait."
    : mosPct! >= mos * 100
      ? `The price sits well below what ${support}, the kind of gap that lets us be wrong and still do fine.`
      : mosPct! >= 0
        ? "A fair price for this business is not enough. We want a wider cushion before committing capital."
        : `The price is above what ${support} today, and overpaying turns a decent business into a poor investment.`;
  const verdict = [
    "## VERDICT",
    `**${capitalise(input.verdict)}${input.provisional ? " (provisional)" : ""}** — ${buffett}`,
    table(["Measure", "Value"], [
      ["Current price", aud(priceAUD)],
      ["Model fair value", ok ? aud(fairAUD) : "Withheld"],
      ["Intrinsic value range", ok ? `${aud(input.lowAUD)} – ${aud(input.highAUD)}` : "Withheld"],
      ["Margin of safety", ok ? fmtPct(mosPct) : "Withheld"],
      [`Entry price at the ${fmtRate(mos)} house margin of safety`, ok ? aud(entryAUD) : "Withheld"],
    ], ["---", "---:"]),
    input.withheldReason ? (ok
      ? (input.provisional
        ? "The alert thresholds and this verdict are provisional until these model checks clear:\n\n"
        : "Alert thresholds are withheld, so this verdict is provisional and cannot become buy until these clear:\n\n")
      : "The valuation is withheld, so the verdict stays at watch:\n\n") +
      (blockers.length ? blockers.map(r => `- ${esc(r)}`).join("\n") : `- ${esc(input.withheldReason)}`) : "",
  ];

  // ── PART A
  const coc = circleOfCompetence(f.sector, f.industry, metrics.filter(m => (m.freeCashFlow ?? 0) > 0).length >= 3);
  const a1 = [
    "### 1. Circle of competence",
    `**${coc.status}.** Sector: ${esc(f.sector ?? "unavailable")}. Industry: ${esc(f.industry ?? "unavailable")} (Yahoo Finance classification). ${coc.basis}`,
    coc.status === "Outside" ? "This business is outside the circle of competence, so analysis should stop here. The remaining sections are shown for reference only." : "",
    "This placement uses the sector label only. Whether the business can be explained simply is a judgement for the analyst.",
  ];

  const assumptions: string[] = [];
  if (ok && sm) assumptions.push(...sectorAssumptions(model, sm, fxRate));
  else if (ok) {
    const sched = model.forecast?.schedule ?? [];
    assumptions.push(
      `Revenue grows ${fmtRate(model.stage1Growth)} in the first forecast year and fades to ${fmtRate(g)} terminal growth over ${sched.length || "the"} years. ${esc(model.assumptions.stage1Growth?.note ?? "")}`,
      `Net margin starts at ${fmtRate(model.startingNetMargin ?? latest?.netMargin)} (latest statutory year ${fmtRate(latest?.netMargin)}) and reaches the ${fmtRate(model.assumptions.targetNetMargin?.value)} target within three years. ${esc(model.assumptions.targetNetMargin?.note ?? "")}`,
      `Equity cash flows are discounted from the middle of each year at ${fmtRate(model.discountRate)}, the CAPM cost of equity within policy bounds, using a beta shrunk toward 1. The ${fmtRate(model.assumptions.requiredReturn?.value)} return hurdle can lower the entry price but never raises it above fair value. Franking credits are not valued.`,
      `Long-run return on equity reverts to ${fmtRate(model.assumptions.terminalRoe?.value)}, which sets terminal reinvestment.`,
      `The starting cash flow is ${fmtMillions(model.baseOwnerEarnings * fxRate)}m AUD: ${esc(model.baseBasis)}.`,
    );
  }
  const a2 = ["### 2. Key assumptions", ok
    ? "Check these against each result:\n\n" + assumptions.map((a, i) => `${i + 1}. ${a}`).join("\n")
    : "The model did not produce a supported valuation, so there are no forecast assumptions to verify. The blocking issues are listed under Valuation withheld."];

  const moat = input.morningstar && input.morningstar.asOfDate <= input.reportDate && /^(None|Narrow|Wide)$/.test(input.morningstar.economicMoat ?? "")
    ? `Morningstar economic moat (manual import dated ${esc(input.morningstar.asOfDate)}): **${input.morningstar.economicMoat}**.` : null;
  const a3 = [
    "### 3. Business quality and moat",
    moat ?? "No imported Morningstar moat rating is available.",
    "Moat type, strength, trend and the five-year durability test: " + NOT_ASSESSED,
    roes.length || metrics.some(m => m.netMargin != null) ? "Quantitative quality evidence from the annual statements (a sustained high return on equity is consistent with, but does not prove, a moat):" : "",
    metrics.length ? table(["Fiscal year end", "Revenue growth", "Net margin", "Return on equity"],
      metrics.map(m => [m.date, fmtRate(m.revenueGrowth, "—"), fmtRate(m.netMargin, "—"), fmtRate(m.roe, "—")]), ["---", "---:", "---:", "---:"]) : "",
  ];

  const dilution = sharesChange(metrics);
  const a4 = [
    "### 4. Management assessment",
    "Integrity, capital allocation record, owner mentality and institutional-imperative warnings: " + NOT_ASSESSED,
    dilution ? `One capital-allocation data point: the reported share count changed ${fmtSignedPct(dilution.pct)} between ${dilution.from} and ${dilution.to}${dilution.pct > 2 ? ", which is dilution" : dilution.pct < -2 ? ", which reflects buybacks" : ""}.` : "",
  ];

  const pass = (cond: boolean | null) => cond == null ? "n/a" : cond ? "Pass" : "Fail";
  const latestCoverage = financial ? null : latest?.interestCoverage ?? null;
  const latestDe = financial ? null : latest?.debtToEquity ?? null;
  const fcfKnown = !financial && last3Fcf.length === 3 && last3Fcf.every(v => v != null);
  const unavailable = financial ? NOT_MEANINGFUL : "Data unavailable";
  const snapshotRows = [
    ["P/E (trailing)", pe != null ? `${fmtRatio(pe)}×` : "Data unavailable", "< 20×", pass(pe != null ? pe < 20 : null)],
    ["P/B", pb != null ? `${fmtRatio(pb)}×` : "Data unavailable", "< 2.5×", pass(pb != null ? pb < 2.5 : null)],
    [`ROE (${roes.length}-year average)`, fmtRate(avgRoe), "> 15%", pass(avgRoe != null ? avgRoe > 0.15 : null)],
    ["Net margin (latest year)", fmtRate(latest?.netMargin), "> 10%", pass(latest?.netMargin != null ? latest.netMargin > 0.1 : null)],
    ["Debt/equity (latest year)", latestDe != null ? `${fmtRatio(latestDe)}×` : unavailable, "< 1.0×", pass(latestDe != null ? latestDe < 1 : null)],
    ["Interest coverage (EBIT ÷ interest)", latestCoverage != null ? `${fmtRatio(latestCoverage)}×` : unavailable, "> 5×", pass(latestCoverage != null ? latestCoverage > 5 : null)],
    ["Free cash flow positive (last 3 years)", fcfKnown ? last3Fcf.map(v => v! > 0 ? "+" : "−").join(" ") : unavailable, "Yes", pass(fcfKnown ? last3Fcf.every(v => v! > 0) : null)],
    ["Margin of safety", ok ? fmtPct(mosPct) : "Withheld", "≥ 30%", pass(ok ? mosPct! >= 30 : null)],
  ];
  const a5 = [
    "### 5. Financial snapshot",
    `Screening thresholds from CLAUDE.md. Ratios use the reconciled annual statements (${metrics.length} years available, not 10) and Yahoo Finance quote data.`,
    table(["Metric", "Value", "Threshold", "Result"], snapshotRows, ["---", "---:", "---:", "---"]),
    sm ? sectorSnapshotLines(model, sm, fxRate, priceAUD, financial).join("\n")
    : financial
      ? "- ROIC, owner earnings, cash conversion and net debt: not meaningful for a financial institution, whose operating cash flow and debt are driven by deposits and lending. Capital adequacy (CET1) and credit-loss data are not fetched by this pipeline."
      : [
        `- ROIC (approximation: EBIT × (1 − ${fmtRate(tax)} tax) ÷ (equity + debt − cash)): ${roics.length ? `latest ${fmtRate(latest?.roic)}, ${roics.length}-year average ${fmtRate(mean(roics))}` : "Data unavailable"}.`,
        `- Owner earnings (model cash base): ${fmtMillions(model.baseOwnerEarnings * fxRate)}m AUD, ${aud(positive(model.inputsProvenance.sharesOutstanding?.value) ? model.baseOwnerEarnings * fxRate / (model.inputsProvenance.sharesOutstanding.value as number) : null)} per share.`,
        `- Cash conversion (operating cash ÷ net income): ${conversions.length ? `median ${fmtRatio(median(conversions))}× across ${conversions.length} years` : "Data unavailable"}.`,
        finite(model.netDebt) ? `- Net debt: ${fmtMillions(model.netDebt * fxRate)}m AUD${netDebtToCap != null ? `, ${fmtRatio(netDebtToCap)}× market capitalisation` : ""}.` : "- Net debt: Data unavailable.",
      ].join("\n"),
    "- Debt safety under a 30% revenue fall: not modelled. The pipeline has no cost-structure split to stress.",
  ];

  const valuationRows = sm ? [
    [sm.method, ok ? aud(fairAUD) : "Withheld", "Primary method"],
    ["Sensitivity range", ok ? `${aud(input.lowAUD)} – ${aud(input.highAUD)}` : "Withheld", "Cost of equity ±1 point and long-run growth ±0.5 point. Bear and bull cases are reported separately"],
    ...sm.crossChecks.map(c => [c.method, aud(positive(c.perShare) ? c.perShare * fxRate : null), `${esc(c.note)}. Cross-check only`]),
    ...(sm.crossChecks.some(c => c.method === "Graham number") ? [] :
      [["Graham number", aud(finite(model.methods.graham) ? model.methods.graham * fxRate : null), "√(22.5 × EPS × book value per share). Cross-check only"]]),
    ["Earnings yield vs 10-year bond", earningsYield != null ? `${fmtRate(earningsYield)} vs ${fmtRate(rf?.value)}` : "Data unavailable",
      earningsYield != null && finite(rf?.value) ? `Spread ${fmtSignedPct((earningsYield - rf.value) * 100)}` : ""],
  ] : [
    ["DCF of equity cash flows (base)", ok ? aud(fairAUD) : "Withheld", "Primary method"],
    ["DCF stressed range", ok ? `${aud(input.lowAUD)} – ${aud(input.highAUD)}` : "Withheld", "Discount-rate and terminal-growth grid. Operating bear and bull scenarios are reported separately"],
    ["Graham number", aud(finite(model.methods.graham) ? model.methods.graham * fxRate : null), "√(22.5 × EPS × book value per share). Cross-check only"],
    ["Owner-earnings multiple", aud(positive(model.methods.ownerEarningsMultiple) ? model.methods.ownerEarningsMultiple * fxRate : null), `Cash base per share × ${fmtRatio(model.ownerEarningsMultiple)} (${esc(model.qualityTier)} quality tier). Diagnostic`],
    ["Earnings yield vs 10-year bond", earningsYield != null ? `${fmtRate(earningsYield)} vs ${fmtRate(rf?.value)}` : "Data unavailable",
      earningsYield != null && finite(rf?.value) ? `Spread ${fmtSignedPct((earningsYield - rf.value) * 100)}` : ""],
  ];
  const a6 = [
    "### 6. Valuation and margin of safety",
    table(["Method", "Value (AUD/share)", "Note"], valuationRows, ["---", "---:", "---"]),
    ok
      ? `At ${aud(priceAUD)} the margin of safety to the base fair value is **${fmtPct(mosPct)}**. The recommended entry price is **${aud(entryAUD)}** (fair value less the ${fmtRate(mos)} house margin of safety)${model.requiredReturnCheck?.maximumEntryPrice != null ? `. At the ${fmtRate(model.requiredReturnCheck.rate)} required return the same ${sm ? "inputs" : "cash flows"} support at most ${aud(model.requiredReturnCheck.maximumEntryPrice * fxRate)}` : ""}.`
      : "No intrinsic value range or entry price is published because the valuation was withheld.",
    sm ? `Method: ${esc(sm.method)}. ${esc(sm.formula)}.` : "",
    "The model workings appendix has the full derivation.",
  ];

  const a7 = [
    "### 7. Sell criteria check",
    [
      `1. **Severely overvalued?** ${!ok ? "Cannot judge: the valuation was withheld."
        : priceAUD >= overvaluedAUD! ? `Yes. The price is ${fmtSignedPct((priceAUD / fairAUD! - 1) * 100)} versus fair value, above the ${aud(overvaluedAUD)} overvaluation line (fair value + ${fmtRate(mos)}).`
        : `No. The price is below the ${aud(overvaluedAUD)} overvaluation line (fair value + ${fmtRate(mos)}).`}`,
      `2. **Moat destroyed?** ${NOT_ASSESSED}`,
      `3. **Management integrity issue?** ${NOT_ASSESSED}`,
      `4. **Better opportunity available?** ${NOT_ASSESSED} This needs a comparison across the portfolio and watchlist.`,
    ].join("\n"),
  ];

  const monitor: string[] = [];
  if (ok) monitor.push(
    `Price: a margin of safety of ${fmtRate(mos)} or more is reached at ${aud(entryAUD)} or below. Above ${aud(overvaluedAUD)} the stock screens as overvalued.`,
    ...(sm ? sectorMonitoring(sm, fxRate) : [
      `Revenue growth at the next result against the ${fmtRate(model.stage1Growth)} first-year assumption.`,
      `Net margin against the ${fmtRate(model.assumptions.targetNetMargin?.value)} target margin (latest ${fmtRate(latest?.netMargin)}).`,
    ]),
  );
  if (sm && !financial) monitor.push(`Leverage: debt/equity ${latestDe != null ? fmtRatio(latestDe) + "×" : "n/a"} and interest coverage ${latestCoverage != null ? fmtRatio(latestCoverage) + "×" : "n/a"}. Trusts and networks carry more debt than the CLAUDE.md screen allows, so track the trend and refinancing dates rather than the screen.`);
  else if (sm && financial) monitor.push("Capital adequacy and bad-debt charges (banks) or the combined ratio and reserve releases (insurers) need the result announcement.");
  else if (financial) monitor.push("Return on equity, net margin and the dividend payout at each result. Capital adequacy and bad-debt charges need the result announcement.");
  else monitor.push(
    "Free cash flow stays positive and cash conversion holds near its median.",
    `Leverage against the CLAUDE.md limits: debt/equity ${latestDe != null ? fmtRatio(latestDe) + "×" : "n/a"} (limit 1.0×) and interest coverage ${latestCoverage != null ? fmtRatio(latestCoverage) + "×" : "n/a"} (minimum 5×).`,
  );
  if (blockers.length) monitor.push(`Whether the ${blockers.length} model ${blockers.length === 1 ? "blocker" : "blockers"} ${ok ? "listed in the verdict" : "listed under Valuation withheld"} ${blockers.length === 1 ? "has" : "have"} cleared, so alerts can fire.`);
  if (t?.sma200 != null) monitor.push(`Technical: a close ${t.close >= t.sma200 ? "below" : "above"} the 200-day SMA (${input.listingCurrency} ${t.sma200.toFixed(2)}) would change the trend reading.`);
  monitor.push("ASX companies report half-yearly. Review this report after each half-year (H1) and full-year (FY) result.");
  const a8 = ["### 8. Monitoring indicators", monitor.map(m => `- ${m}`).join("\n")];

  const partA = ["## Part A — Buffett value framework", ...a1, ...a2, ...a3, ...a4, ...a5, ...a6, ...a7, ...a8];

  // ── PART B
  const targets = positive(f.targetLowPrice) && positive(f.targetHighPrice)
    ? `${aud(f.targetLowPrice * fxRate)} (low) / ${aud(f.targetHighPrice * fxRate)} (high), Yahoo Finance analyst targets${positive(f.numberOfAnalystOpinions) ? ` from ${f.numberOfAnalystOpinions} analysts` : ""} (external estimates)`
    : "Data unavailable";
  const b9 = [
    "### 9. Goldman Sachs screener",
    table(["Screen", "Reading"], [
      ["P/E vs sector average", `${pe != null ? fmtRatio(pe) + "×" : "Data unavailable"}. Sector average: data not available`],
      ["Revenue CAGR", cagr ? `${fmtRate(cagr.cagr)} over ${cagr.years.toFixed(1)} years (${cagr.from} to ${cagr.to})` : "Data unavailable"],
      ["Debt/equity health", latestDe != null ? `${fmtRatio(latestDe)}× (${latestDe < 1 ? "within" : "above"} the 1.0× threshold)` : unavailable],
      ["Dividend yield and payout", dy != null && dy > 0 ? `${fmtPct(dy)} yield${payout != null ? `, ${fmtRate(payout)} payout of trailing EPS` : ""}` : "No dividend reported"],
      ["Moat rating", moat ? `Morningstar ${input.morningstar!.economicMoat} (imported)` : "Not assessed — requires analyst input"],
      ["Risk rating (1–10)", "Not assessed — requires analyst input"],
      ["12-month bull / bear targets", targets],
      ["Entry zone", ok ? `At or below ${aud(entryAUD)}` : "Withheld"],
    ], ["---", "---"]),
  ];

  const sched = model.forecast?.schedule ?? [];
  const gridRates = [...new Set(model.grid.map(c => c.discountRate))].sort((a, b) => a - b);
  const gridGrowths = [...new Set(model.grid.map(c => c.terminalGrowth))].sort((a, b) => a - b);
  const dcfVerdict = !ok ? "none, because the valuation was withheld" : mosPct! > 10 ? "Undervalued" : mosPct! < -10 ? "Overvalued" : "Fairly valued";
  const b10 = [
    "### 10. Morgan Stanley DCF",
    sm ? sectorDcfNote(sm) : "",
    sm ? (ok ? [
      `- Discount rate: ${fmtRate(model.discountRate)}, the CAPM cost of equity. The model values the equity claim directly, so no WACC is used.`,
      `- Terminal value: the whole value is a perpetuity at ${fmtRate(g)} long-run growth${positive(model.exitMultiple) ? `, an implied ${fmtRatio(model.exitMultiple)}× trailing earnings` : ""}.`,
    ].join("\n") : "No value is available because the valuation was withheld.")
    : ok && sched.length ? table(["Year", "Revenue growth", "Revenue (A$m)", "Net margin", "Equity cash flow (A$m)"],
      sched.slice(0, 5).map(y => [y.periodEnd, fmtRate(y.growth), fmtMillions(y.revenue * fxRate), fmtRate(y.netMargin), fmtMillions(y.cashFlow * fxRate)]),
      ["---", "---:", "---:", "---:", "---:"]) : "No projection is available because the valuation was withheld.",
    ok && !sm ? [
      `- Discount rate: ${fmtRate(model.discountRate)}. The model discounts equity cash flows, so it uses the cost of equity rather than a WACC.`,
      "- Operating margin: not projected. The model projects net margin.",
      model.forecast ? `- Terminal value: perpetuity growth of ${fmtRate(g)}, an implied exit multiple of ${fmtRatio(model.forecast.exitMultipleImplied)}× earnings, and ${fmtRate(model.forecast.terminalShare)} of equity value.` : "",
    ].filter(Boolean).join("\n") : "",
    ok && gridRates.length && gridGrowths.length ? "Fair value sensitivity (AUD/share):" : "",
    ok && gridRates.length && gridGrowths.length ? table([sm ? "Cost of equity" : "Discount rate", ...gridGrowths.map(v => `g = ${fmtRate(v)}`)],
      gridRates.map(r => [fmtRate(r), ...gridGrowths.map(gr => {
        const v = model.grid.find(c => c.discountRate === r && c.terminalGrowth === gr)?.perShare;
        return v != null ? fmtPrice(v * fxRate) : "n/a";
      })]), ["---", ...gridGrowths.map(() => "---:")]) : "",
    `**Verdict: ${dcfVerdict}.**${ok ? ` Price ${aud(priceAUD)} against fair value ${aud(fairAUD)}.` : ""}`,
  ];

  const b11 = [
    "### 11. Bain competitive landscape",
    `Peer table, competitor moats, market-share trend, SWOT and catalysts: ${notAvailable("the pipeline does not fetch peer data")} ${NOT_ASSESSED}`,
  ];

  const recent = metrics.slice(-3);
  const fwdGrowth = positive(f.epsForward) && positive(eps) ? f.epsForward / eps - 1 : null;
  const b12 = [
    "### 12. JPMorgan earnings analysis",
    "ASX companies report half-yearly. This pipeline fetches annual statements only, so half-year (H1) results are not analysed here.",
    recent.length ? table(["Fiscal year end", "Revenue (m)", "Growth", "Net margin", financial ? "Return on equity" : "Free cash flow (m)"],
      recent.map(m => [m.date, fmtMillions(m.revenue), fmtRate(m.revenueGrowth, "—"), fmtRate(m.netMargin, "—"), financial ? fmtRate(m.roe, "—") : fmtMillions(m.freeCashFlow)]),
      ["---", "---:", "---:", "---:", "---:"]) + `\n\nAmounts are in the statement currency (${esc(model.history.at(-1)?.fieldCurrencies?.totalRevenue ?? input.listingCurrency)}).` : notAvailable("no annual statements"),
    `Consensus estimates and post-result price reactions: ${notAvailable("no consensus history is supplied")} No EPS-versus-consensus table is shown.`,
    fwdGrowth != null ? `Yahoo Finance forward EPS (${fmtPrice(f.epsForward!)}) is ${fmtSignedPct(fwdGrowth * 100)} versus trailing EPS (${fmtPrice(eps!)}). This is an external estimate.` : "",
    "Segment trends and management guidance: " + NOT_ASSESSED,
    ok && bearAUD != null && bullAUD != null ? `Scenario price impact: bear case ${aud(bearAUD)} (${fmtSignedPct((bearAUD / priceAUD - 1) * 100)} vs price), bull case ${aud(bullAUD)} (${fmtSignedPct((bullAUD / priceAUD - 1) * 100)} vs price).` : "",
  ];

  const b13 = [
    "### 13. Bridgewater risk assessment",
    [
      `- **Interest rates:** ${upRate != null && downRate != null ? `a 1-point higher ${sm ? "cost of equity" : "discount rate"} moves fair value ${fmtSignedPct(pctVsFair(upRate))}, and a 1-point lower rate moves it ${fmtSignedPct(pctVsFair(downRate))}.` : "Data unavailable."}`,
      `- **Leverage:** ${financial ? "industrial leverage ratios are not meaningful for a financial institution. Capital adequacy data is not fetched" : [latestDe != null ? `debt/equity ${fmtRatio(latestDe)}×` : null, latestCoverage != null ? `interest coverage ${fmtRatio(latestCoverage)}×` : null, netDebtToCap != null ? `net debt ${fmtRatio(netDebtToCap)}× market capitalisation` : null].filter(Boolean).join(", ") || "Data unavailable"}.`,
      `- **Recession stress:** ${ok && bearAUD != null ? `the bear ${sm ? "case" : "operating scenario"} values the shares at ${aud(bearAUD)}, ${fmtSignedPct((bearAUD / fairAUD! - 1) * 100)} versus base fair value.` : "Data unavailable."} No market drawdown estimate is made.`,
      `- **Liquidity:** ${t?.volumeRatio1mVs3m != null ? `last-month volume is ${fmtRatio(t.volumeRatio1mVs3m)}× the prior three-month average. ` : ""}Free float and bid-ask spread: data not available.`,
      "- **Inflation sensitivity, tail-risk scenarios and hedging:** " + NOT_ASSESSED,
    ].join("\n"),
    model.warnings.length ? "Model warnings are listed in the model workings." : "",
  ];

  const b14 = ["### 14. Harvard endowment dividend analysis"];
  if (dy != null && dy > 0) {
    const drip = 10_000 * (1 + dy / 100) ** 10;
    b14.push(table(["Measure", "Reading"], [
      ["Current yield", `${fmtPct(dy)} (Yahoo Finance)`],
      ["Payout ratio", payout != null ? `${fmtRate(payout)} of trailing EPS (yield × price ÷ EPS)` : "Data unavailable"],
      ["Consecutive years of growth", "Data unavailable (dividend history not fetched)"],
      ["5-year dividend CAGR", "Data unavailable (dividend history not fetched)"],
      ["Dividend safety score (1–10)", "Not assessed — requires analyst input"],
      ["DRIP, 10 years at the current yield", `A$10,000 → A$${Math.round(drip).toLocaleString("en-AU")}, assuming a flat price, a flat dividend and no tax or franking`],
    ], ["---", "---"]),
    `Sustainability: ${payout == null ? NOT_ASSESSED : payout > 1 ? "the dividend exceeds trailing earnings, which cannot last without earnings growth." : payout > 0.8 ? "a high payout leaves little room for reinvestment or a weaker year." : "the payout is covered by trailing earnings."}`);
  } else {
    b14.push("Skipped: no dividend is reported for this stock.");
  }

  const b15 = ["### 15. Citadel technical analysis"];
  if (t) {
    const sig = technicalSignal(t);
    const lv = technicalLevels(t);
    const c = input.listingCurrency;
    b15.push(
      formatTechnicalsTableMarkdown(t, c),
      technicalNarrative(t, c).map(l => `- ${l}`).join("\n"),
      table(["Level", "Price", "Rule"], [
        ["Ideal entry", `${c} ${lv.entry.value.toFixed(2)}`, lv.entry.rule],
        ["Stop-loss", lv.stop ? `${c} ${lv.stop.value.toFixed(2)}` : "n/a", lv.stop?.rule ?? "No computed support below the entry"],
        ["12-month technical target", lv.target ? `${c} ${lv.target.value.toFixed(2)}` : "n/a", lv.target?.rule ?? "No overhead level within the 52-week range"],
        ["Risk-to-reward", lv.riskReward != null ? `${fmtRatio(lv.riskReward)} : 1` : "n/a", "(target − entry) ÷ (entry − stop)"],
      ], ["---", "---:", "---"]),
      `**Confidence: ${sig.signal}** (mechanical tally ${sig.score > 0 ? "+" : ""}${sig.score} across ${sig.counted} computed signals: trend vs the 200-day SMA, the 50/200 regime, MACD state and RSI extremes). Technical levels ignore valuation${ok ? `. The valuation entry price is ${aud(entryAUD)}` : ""}.`,
    );
  } else {
    b15.push("No computed technical readings were available for this run, so no indicator values are reported.");
  }

  const b16 = [
    "### 16. Renaissance quant patterns",
    [
      "- Insider buying and selling: data not available.",
      "- Institutional ownership trend: data not available.",
      "- Short interest: data not available.",
      t ? `- Price behaviour from the computed series: ${fmtSignedPct(t.return3mPct, "n/a")} over 3 months and ${fmtSignedPct(t.return1yPct, "n/a")} over 1 year. Last-month volume is ${t.volumeRatio1mVs3m != null ? fmtRatio(t.volumeRatio1mVs3m) + "×" : "n/a"} the prior three-month average.` : "- Price behaviour: no computed series for this run.",
      "- General pattern, not a measurement: ASX results cluster in February and August, and RBA decisions and quarterly CPI releases can move rate-sensitive stocks.",
    ].join("\n"),
  ];

  const b17 = [
    "### 17. McKinsey macro context (Australia)",
    [
      finite(rf?.value) ? `- Australian 10-year government bond yield in the model: ${fmtRate(rf.value)}${rf.note ? ` (${esc(rf.note)})` : ""}.` : "- Risk-free rate: data unavailable.",
      upRate != null && downRate != null ? `- Rate sensitivity: each 1-point change in the ${sm ? "cost of equity" : "discount rate"} moves fair value by roughly ${fmtPct(Math.max(Math.abs(pctVsFair(upRate)!), Math.abs(pctVsFair(downRate)!)))}. A higher-for-longer RBA path is a headwind through this channel.` : "",
      `- Currency: listed in ${esc(input.listingCurrency)}, statements in ${esc(model.history.at(-1)?.fieldCurrencies?.totalRevenue ?? "the reporting currency")}. Offshore revenue mix and AUD sensitivity: data not available.`,
      "- RBA rate outlook, inflation and GDP trends, sector rotation and company-specific tailwinds and headwinds: " + NOT_ASSESSED,
    ].filter(Boolean).join("\n"),
  ];

  const partB = ["## Part B — Institutional analysis lenses", ...b9, ...b10, ...b11, ...b12, ...b13, ...b14, ...b15, ...b16, ...b17];
  const join = (xs: string[]) => xs.filter(Boolean).join("\n\n");
  return { verdict: join(verdict), partA: join(partA), partB: join(partB) };
}
