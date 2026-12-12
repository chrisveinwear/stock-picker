import matter from "gray-matter";
import { converted, FX_SOURCE, type FxRate } from "./fx";
import { marginOfSafetyPct } from "./mos";
import { VERIFIED_REPORT_SOURCE } from "./report-currency";
import type { ReportFrontmatter } from "./report-store";
import type { MorningstarSnapshot } from "./morningstar";
import type { TechnicalReading } from "./technicals";
import { renderEquityResearch } from "./equity-research";
import { fmtAmount, fmtMillions, fmtNumber, fmtPct, fmtPrice, fmtRate, fmtRatio, roundPct, roundPrice } from "./report-format";
import type { EquityFundamentals } from "./yahoo-finance";
import { COST_CURVE_STALE_MONTHS, costCurveAgeMonths } from "./valuation/commodity";
import { equityDriverReport } from "./valuation/driver-report";
import type { IssuerFiling } from "./valuation/filings";
import { ARCHIVED_V2_SWING_LIMIT, equitySensitivityText, sensitivityNumber } from "./valuation/report-sensitivity";
import type { ValuationModel, ValuationSidecar } from "./valuation/store";

export { VERIFIED_REPORT_SOURCE } from "./report-currency";

type ThresholdRow = {
  ticker: string; reportDate: string; generatedBy: string | null; buyBelow: number | null; sellAbove: number | null;
  valuationRunId?: string | null; fairValue?: number | null;
};
type ReportThresholds = { buyBelow: number; sellAbove: number };
/** "verified": the model passed every eligibility check. "provisional": a fair value exists but some check failed. */
export type ThresholdConfidence = "verified" | "provisional";
/**
 * Thresholds are issued whenever a usable fair value exists. `reason` explains a withheld
 * decision, or lists the failed checks behind a provisional one; it is null when verified.
 */
export type Decision<T> =
  | { thresholds: T; confidence: ThresholdConfidence; reason: string | null }
  | { thresholds: null; confidence: null; reason: string };

const withheld = (reason: string) => ({ thresholds: null, confidence: null, reason });
/** House margin of safety, used when a model or an archived report does not record its own. */
export const DEFAULT_MARGIN_OF_SAFETY = 0.3;
const AUD_MODEL = /^AUD(\/|$)/;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const text = (value: unknown) => typeof value === "string" && value ? value : null;

function brisbaneDate() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Australia/Brisbane" }).format(new Date());
}

const REPORT_VALID_MONTHS = 3;
function expiryDate(reportDate: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reportDate)) return null;
  const date = new Date(reportDate + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== reportDate) return null;
  const expiry = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + REPORT_VALID_MONTHS + 1, 0));
  expiry.setUTCDate(Math.min(date.getUTCDate(), expiry.getUTCDate()));
  return expiry.toISOString().slice(0, 10);
}

/**
 * Pair a published snapshot with its DB row, evaluated on the decision date.
 *
 * Accepted sources: a sourced-model report, or an AI-written commodity report whose
 * thresholds were stamped by the code model at generation (the numbers never come from
 * the LLM). Identity, the three-month validity period and the AUD checks always gate.
 * Model eligibility does not: it only sets the confidence.
 */
export function reportThresholdDecision(row: ThresholdRow, fm: ReportFrontmatter | undefined,
  asOf = brisbaneDate()): Decision<ReportThresholds> {
  const sourced = row.generatedBy === VERIFIED_REPORT_SOURCE;
  const codeStamped = !!fm && !sourced && !!fm.commodity && !!text(fm.modelVersion) && !!row.generatedBy;
  if (!fm || (!sourced && !codeStamped) || sourced !== (fm.generatedBy === VERIFIED_REPORT_SOURCE) ||
      (codeStamped && fm.generatedBy !== row.generatedBy) ||
      fm.ticker !== row.ticker || fm.reportDate !== row.reportDate || fm.archiveIdentityWarning ||
      (row.valuationRunId ?? null) !== (fm.valuationRunId ?? null)) {
    return withheld("No matching sourced valuation for this instrument and date.");
  }
  const expires = expiryDate(row.reportDate);
  if (!expires || asOf < row.reportDate || asOf > expires) {
    return withheld("The report is outside its three-month validity period.");
  }
  const noted = text(fm.thresholdWithheldReason);
  const fair = fm.modelFairValue;
  // A sourced report is in AUD. A code-stamped commodity report is in AUD per physical unit.
  if (fm.currency !== "AUD" || !AUD_MODEL.test(String(fm.modelCurrency ?? "")) || (sourced && fm.modelCurrency !== "AUD") ||
      !positive(fair) || ((row.valuationRunId || row.fairValue != null) && row.fairValue !== fair)) {
    return withheld(noted ?? "No verified AUD thresholds for this report.");
  }
  let buyBelow = row.buyBelow, sellAbove = row.sellAbove;
  let provisional = text(fm.thresholdProvisionalReason) ?? noted ??
    (fm.thresholdConfidence === "provisional" ? "The model did not pass every eligibility check." : null);
  if (buyBelow == null && sellAbove == null && fm.modelBuyBelow == null && fm.modelSellAbove == null) {
    // Equity reports published before eligibility became a badge carry a fair value and a
    // withholding reason but no thresholds. Derive them at the house margin of safety.
    // Commodity zones come from the cost curve, so they are never derived here.
    if (fm.commodity || !noted) return withheld(noted ?? "No verified AUD thresholds for this report.");
    buyBelow = roundPrice(fair * (1 - DEFAULT_MARGIN_OF_SAFETY));
    sellAbove = roundPrice(fair * (1 + DEFAULT_MARGIN_OF_SAFETY));
  } else if (buyBelow !== fm.modelBuyBelow || sellAbove !== fm.modelSellAbove) {
    return withheld("No verified AUD thresholds for this report.");
  }
  if (!positive(buyBelow) || !positive(sellAbove) || sellAbove <= buyBelow) {
    return withheld("No verified AUD thresholds for this report.");
  }
  if (fm.commodity) {
    const recorded = typeof fm.costCurveAsOf === "string";
    const age = recorded ? costCurveAgeMonths(fm.costCurveAsOf as string, new Date(asOf + "T12:00:00Z")) : Infinity;
    if (recorded || sourced) {
      if (age < 0 || age > COST_CURVE_STALE_MONTHS) return withheld("The commodity cost curve is outside its validity period.");
    } else provisional ??= "The cost-curve date was not recorded for this report.";
  }
  return { thresholds: { buyBelow, sellAbove }, confidence: provisional ? "provisional" : "verified", reason: provisional };
}

export function trustedReportThresholds(row: ThresholdRow, fm: ReportFrontmatter | undefined, asOf?: string) {
  return reportThresholdDecision(row, fm, asOf).thresholds;
}

type Observation = {
  symbol: string;
  price: number;
  currency: string;
  asOf: string;
  instrument: "equity" | "futures proxy";
};

type AlertThresholds = NonNullable<ValuationSidecar["dbThresholds"]>;

export type ReportVerdict = "buy" | "watch" | "hold" | "avoid";

/**
 * Verdict for a published report. It follows the alert thresholds in both directions:
 * at or below the buy threshold is buy, at or above the sell threshold is avoid, and
 * between them is hold. Provisional thresholds give the same verdicts, which callers
 * label with verdictLabel. Without thresholds there is no usable fair value, so it stays watch.
 */
export function reportVerdict(model: ValuationModel, thresholds: AlertThresholds | null): ReportVerdict {
  if (!thresholds) return "watch";
  if (model.kind === "commodity") return model.verdictZone;
  return model.price <= thresholds.buyBelow ? "buy" : model.price >= thresholds.sellAbove ? "avoid" : "hold";
}

/** A provisional verdict is always shown as provisional, whichever way it points. */
export function verdictLabel(verdict: string, confidence: ThresholdConfidence | null | undefined) {
  return confidence === "provisional" ? `${verdict} (provisional)` : verdict;
}

export function modelThresholdDecision(model: ValuationModel, asOf = brisbaneDate()): Decision<AlertThresholds> {
  if (!model.ok) {
    const reasons = model.kind === "equity" ? [...(model.eligibility?.reasons ?? []), ...model.warnings] : model.warnings;
    return withheld([...new Set(reasons)].join(" ") || "Insufficient valuation inputs.");
  }
  // Failed eligibility checks make the thresholds provisional. They do not withhold them.
  let provisional: string | null = null;
  if (model.kind === "commodity") {
    const age = costCurveAgeMonths(model.costCurve.asOf, new Date(asOf + "T12:00:00Z"));
    if (age < 0 || age > COST_CURVE_STALE_MONTHS || !model.costCurve.source ||
        Object.values(model.assumptions).some(a => a.source === "ticker")) {
      return withheld("The cost curve needs a current, verified source.");
    }
  } else if (model.eligibility) {
    if (!model.eligibility.eligible) provisional = model.eligibility.reasons.join(" ") || "This run did not pass the alert eligibility checks.";
  } else if (!["dcf-v1", "dcf-v2"].includes(model.modelVersion)) {
    provisional = "Alert eligibility was not recorded for this model.";
  } else if (model.sensitivity.lowConfidence) {
    provisional = model.modelVersion === "dcf-v2"
      ? `The DCF range exceeds the ${sensitivityNumber.format(ARCHIVED_V2_SWING_LIMIT)}% sensitivity limit.`
      : "The archived DCF exceeded its sensitivity limit.";
  }

  const mos = model.assumptions.marginOfSafety?.value ?? DEFAULT_MARGIN_OF_SAFETY;
  const buy = model.kind === "commodity" ? model.buyBelow : model.codeFairValue * (1 - mos);
  const sell = model.kind === "commodity" ? model.sellAbove : model.codeFairValue * (1 + mos);
  return Number.isFinite(buy) && Number.isFinite(sell) && buy > 0 && sell > buy
    ? { thresholds: { buyBelow: buy, sellAbove: sell, source: model.modelVersion },
        confidence: provisional ? "provisional" : "verified", reason: provisional }
    : withheld("The model did not produce a valid threshold pair.");
}

export function modelThresholds(model: ValuationModel) {
  return modelThresholdDecision(model).thresholds;
}

export function validReportModel(model: ValuationModel): boolean {
  const curveAge = model.kind === "commodity" ? costCurveAgeMonths(model.costCurve.asOf) : 0;
  const curveValid = model.kind !== "commodity" || (Number.isFinite(model.costCurve.aisc90) &&
    model.costCurve.aisc90 >= model.codeIvLow && model.costCurve.aisc90 <= model.codeFairValue &&
    !!model.costCurve.source && Number.isFinite(curveAge) && curveAge >= 0);
  return model.ok && curveValid &&
    [model.price, model.codeFairValue, model.codeIvHigh].every(n => Number.isFinite(n) && n > 0) &&
    Number.isFinite(model.codeIvLow) && (model.kind === "equity" ? model.codeIvLow >= 0 : model.codeIvLow > 0) &&
    model.codeIvLow <= model.codeFairValue && model.codeFairValue <= model.codeIvHigh;
}

const format = (value: number | null | undefined) => fmtNumber(value);

// Assumption and provenance keys stored as decimal fractions or percent units.
const RATE_KEYS = new Set(["riskFreeRate", "equityRiskPremium", "requiredReturn", "terminalRoe", "roeFallback", "targetNetMargin",
  "terminalGrowth", "taxRate", "costOfDebt", "costOfDebtFallback", "stage1Growth", "marginOfSafety", "discountRateFloor",
  "discountRateCeiling", "stage1GrowthMin", "stage1GrowthMax", "mos"]);
const formatKeyed = (key: string, value: number) =>
  RATE_KEYS.has(key) ? fmtRate(value) : /Pct$/.test(key) ? fmtPct(value) : Math.abs(value) >= 1000 ? fmtAmount(value) : format(value);

const literal = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/[&<>]/g, c =>
  c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;").replace(/[[\]*_`|\\]/g, "\\$&");

type Provenance = Record<string, { value: number | string | null; source: string; asOf?: string }>;

/** One bullet per input. Issuer filings (one provenance entry per period, each with
 *  the same long reference) collapse to a single bullet that points to the statements. */
export function provenanceLines(provenance: Provenance): string[] {
  const lines: string[] = [];
  const filings = new Map<string, { issuer: string; periods: string[] }>();
  for (const [key, input] of Object.entries(provenance)) {
    const period = key.match(/^filing_(.+)$/)?.[1];
    if (period) {
      const entry = filings.get(input.source) ?? { issuer: String(input.value), periods: [] };
      entry.periods.push(period);
      filings.set(input.source, entry);
      continue;
    }
    const value = typeof input.value === "string" ? literal(input.value) : input.value == null ? format(null) : formatKeyed(key, input.value);
    lines.push(`- ${literal(key)} — ${value} · ${literal(input.source)}${input.asOf ? ` · ${literal(input.asOf)}` : ""}`);
  }
  for (const { issuer, periods } of filings.values()) {
    lines.push(`- issuer filing — ${literal(issuer)} for ${periods.join(", ")} · details under Annual financial statements`);
  }
  return lines;
}

export function renderVerifiedReport(args: {
  ticker: string;
  date: string;
  model: ValuationModel;
  market: Observation;
  fx: FxRate;
  companyName?: string | null;
  financialCurrency?: string | null;
  statementRates?: Record<string, FxRate | null>;
  filings?: IssuerFiling[];
  technicals?: TechnicalReading | null;
  morningstar?: MorningstarSnapshot | null;
  fundamentals?: Partial<EquityFundamentals> | null;
}) {
  const { ticker, date, model, market, fx, technicals, morningstar } = args;
  const commodity = model.kind === "commodity";
  const unit = commodity ? model.currency.replace(/^[A-Z]{3}/, "AUD") : "AUD/share";
  const { thresholds, confidence, reason } = modelThresholdDecision(model, date);
  const verdict = reportVerdict(model, thresholds);
  const price = market.price * fx.rate;
  const low = model.codeIvLow * fx.rate;
  const high = model.codeIvHigh * fx.rate;
  const fair = model.codeFairValue * fx.rate;
  const buyBelow = thresholds ? thresholds.buyBelow * fx.rate : null;
  const sellAbove = thresholds ? thresholds.sellAbove * fx.rate : null;
  // Frontmatter and DB rows carry display-rounded values; the sidecar keeps full precision.
  // MOS is computed from the rounded fair value and price so the published numbers agree.
  const marginOfSafety = roundPct(marginOfSafetyPct(roundPrice(fair), roundPrice(price)));
  const sidecar: ValuationSidecar = {
    model, market, fx, statementRates: args.statementRates, dbThresholds: thresholds && buyBelow != null && sellAbove != null
      ? { ...thresholds, buyBelow, sellAbove } : null,
    divergencePct: null, savedAt: new Date().toISOString(),
  };
  const meta = {
    ticker, ...(args.companyName ? { companyName: args.companyName } : {}), reportDate: date, generatedBy: VERIFIED_REPORT_SOURCE, currency: "AUD", verdict,
    intrinsicValueLow: roundPrice(low), intrinsicValueHigh: roundPrice(high), marginOfSafety,
    modelVersion: model.modelVersion, modelCurrency: "AUD", modelFairValue: roundPrice(fair),
    modelIntrinsicValueLow: roundPrice(low), modelIntrinsicValueHigh: roundPrice(high),
    modelBuyBelow: roundPrice(buyBelow), modelSellAbove: roundPrice(sellAbove),
    // Provisional thresholds are published with the checks they failed. Withheld means no thresholds at all.
    thresholdConfidence: confidence, thresholdProvisionalReason: thresholds ? reason : null,
    thresholdWithheldReason: thresholds ? null : reason,
    observedPriceAUD: roundPrice(price), priceSymbol: market.symbol, priceAsOf: market.asOf,
    priceInstrument: market.instrument, priceProvider: "Yahoo Finance",
    ...(model.kind === "commodity" ? { commodity: ticker, unit, costCurveAsOf: model.costCurve.asOf, fxUsdToAud: fx.rate, fxSource: FX_SOURCE, fxDate: fx.date } : {}),
  };

  const source = `[Yahoo Finance quote](https://finance.yahoo.com/quote/${encodeURIComponent(market.symbol)}/)`;
  // Keep each recorded input, sensitivity and calibration failure visible in its own bullet.
  const blockers = model.kind === "equity" && model.ok && model.eligibility?.eligible === false
    ? model.eligibility.reasons : undefined;
  const failed = blockers?.length ? "\n\n" + blockers.map(r => "- " + literal(r)).join("\n") : " " + literal(reason ?? "");
  const assessment = !thresholds ? "Alert thresholds withheld." + failed
    : confidence === "provisional" ? "Alert thresholds are provisional because the model did not pass every eligibility check." + failed
    : "Based on the observed quote and the valuation assumptions below.";
  const research = model.kind === "equity" ? renderEquityResearch({
    // The narrative quotes the published (rounded) figures so every number agrees with the frontmatter.
    ticker, companyName: args.companyName, verdict, withheldReason: reason, provisional: confidence === "provisional", priceAUD: roundPrice(price), fairAUD: roundPrice(fair),
    lowAUD: roundPrice(low), highAUD: roundPrice(high),
    mosPct: marginOfSafety, model, fxRate: fx.rate, listingCurrency: market.currency, fundamentals: args.fundamentals,
    technicals, morningstar, reportDate: date,
  }) : null;
  const lines = [
    ...(research
      ? [research.verdict, research.partA, research.partB, "## Model workings",
        "The sections below show the sourced inputs and calculations behind the figures above."]
      : [`**Model assessment** — ${verdictLabel(verdict, confidence)}. ${assessment}`]),
    "## Observed market price",
    `${source} reported **${market.currency} ${fmtPrice(market.price)}** for **${literal(market.symbol)}** at ${market.asOf}.`,
    commodity ? "This is a futures quote used as a proxy for the physical commodity." : "",
    fx.base !== "AUD" ? `AUD equivalent **${fmtPrice(price)} ${unit}** using ${FX_SOURCE}, ${fx.date}, at ${fx.rate.toLocaleString("en-AU", { maximumFractionDigits: 4 })} AUD per ${fx.base}.` : "",
    "## Valuation estimates",
    `The ${model.modelVersion} model estimates fair value at **${fmtPrice(fair)} ${unit}** with a range of **${fmtPrice(low)}–${fmtPrice(high)} ${unit}**. This range depends on the assumptions below.`,
    thresholds ? `${confidence === "provisional" ? "Provisional model" : "Model"} alert thresholds are ${fmtPrice(buyBelow)} ${unit} to buy and ${fmtPrice(sellAbove)} ${unit} to sell.` : "",
  ];

  if (model.kind === "commodity") {
    lines.push(
      "### Cost curve assumptions",
      `Maintained estimates dated ${literal(model.costCurve.asOf)}. Median AISC ${fmtPrice(model.costCurve.aisc50 * fx.rate)}, high-cost AISC ${fmtPrice(model.costCurve.aisc90 * fx.rate)}, incentive price ${fmtPrice(model.costCurve.incentivePrice * fx.rate)} ${unit}.`,
      `Basis for the maintained defaults: ${literal(model.costCurve.source)}.`,
      ticker === "GOLD" ? "The cost model uses maintained mining-cost assumptions. Quarterly mine production and demand observations are reported separately when available." : "Physical spot, production, inventory, and third-party forecasts are unavailable in the report inputs.",
    );
  } else {
    const filings = (args.filings ?? []).filter(f => f.ticker === ticker && f.publishedAt <= date);
    lines.push(
      equitySensitivityText(model, fx.rate),
      equityDriverReport(model),
      model.requiredReturnCheck?.maximumEntryPrice != null
        ? `At the investor’s ${fmtRate(model.requiredReturnCheck.rate)} required return, the same ${model.sectorModel ? "inputs" : "base cash flows"} support a maximum entry price of A$${fmtPrice(model.requiredReturnCheck.maximumEntryPrice*fx.rate)} per share.` : "",
      `Net debt: ${fmtAmount(converted(model.netDebt, fx.rate))} AUD. Yahoo Finance analyst mean target (external estimate): ${fmtPrice(converted(model.analystTargetMean, fx.rate))} AUD.`,
      "### Valuation input provenance",
      provenanceLines(model.inputsProvenance).join("\n"),
      "## Annual financial statements",
      model.history.length
        ? `[Yahoo Finance financial statements](https://finance.yahoo.com/quote/${encodeURIComponent(market.symbol)}/financials/) and any issuer filings listed below supply the annual observations. Figures are in AUD. Foreign statements use the fiscal year-end ${FX_SOURCE} reference rate.`
        : "Data unavailable.",
    );
    if (filings.length) {
      lines.push(...filings.map(filing => {
        const periods = filing.periods.map(p => p.end).join(", ");
        const url = new URL(filing.url);
        // The filing reference is long; it is shown once here and only linked elsewhere.
        return `Filed observations for ${periods} in ${filing.currency}, published ${filing.publishedAt}: [${literal(filing.issuer)} filing](<${url.href.replace(/>/g, "%3E")}>).\n\n> ${literal(filing.reference)}`;
      }));
    }
    if (model.history.length) {
      lines.push([
        "| Fiscal year end | FX to AUD (date) | Revenue | Net income | Operating cash flow | Free cash flow | Capex |",
        "|---|---|---:|---:|---:|---:|---:|",
        ...model.history.map(y => {
          const rate = args.statementRates?.[y.date];
          const factor = args.financialCurrency === "AUD" ? 1 : rate?.rate ?? null;
          const values = [y.totalRevenue, y.netIncome, y.operatingCashFlow, y.freeCashFlow, y.capitalExpenditure];
          const basis = args.financialCurrency === "AUD" ? "AUD" : rate ? `${rate.base} × ${rate.rate} (${rate.date})` : "Unavailable";
          return `| ${y.date} | ${basis} | ${values.map(v => fmtAmount(converted(v, factor))).join(" | ")} |`;
        }),
      ].join("\n"));
    }
    const forecast = model.forecast;
    if (forecast?.schedule.length) {
      const millions = (value: number) => fmtMillions(value * fx.rate);
      lines.push(
        "## Discounted cash flow",
        "Operating projection in AUD millions. Cash flow covers each full fiscal year. Present value discounts the share of cash flow remaining after the valuation date.",
        [
          "| Period end | Growth | Revenue | Net income | Reinvestment | Equity cash flow | Remaining year | Discount factor | Present value |",
          "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
          ...forecast.schedule.map(y => `| ${y.periodEnd} | ${fmtRate(y.growth)} | ${millions(y.revenue)} | ${millions(y.netIncome)} | ${millions(y.reinvestment)} | ${millions(y.cashFlow)} | ${fmtRate(y.remainingFraction)} | ${fmtRatio(y.discountFactor)} | ${millions(y.presentValue)} |`),
        ].join("\n"),
        `Explicit cash flows contribute A$${millions(forecast.pvExplicit)}m in present value. Terminal value contributes A$${millions(forecast.pvTerminal)}m (${fmtRate(forecast.terminalShare)} of the equity value).`,
        `The terminal forecast assumes ${fmtRate(forecast.terminalReturnOnEquity)} return on equity and ${fmtRate(forecast.terminalRetention)} earnings retention. It implies an exit earnings multiple of ${fmtRatio(forecast.exitMultipleImplied)}×.`,
      );
    }
    if (model.scenarios) {
      const rows = (["bear","base","bull"] as const).map(name => {
        const scenario = model.scenarios![name];
        const first = scenario?.schedule[0];
        return `| ${name} | ${fmtPct(first && first.growth * 100)} | ${fmtPct(first && first.netMargin * 100)} | ${fmtPct(first && first.returnOnEquity * 100)} | ${fmtPrice(scenario && scenario.perShare * fx.rate)} |`;
      });
      lines.push("### Operating scenarios",[
        "| Case | Initial revenue growth (%) | Initial net margin (%) | Initial return on equity (%) | Equity value (AUD/share) |",
        "|---|---:|---:|---:|---:|", ...rows,
      ].join("\n"));
    }
    if (model.cashFlowBridge?.length) {
      lines.push("### Historical cash flow reconciliation",[
        "| Period end | Currency | Operating cash | Capex | Financing adjustments | Net business investment | Asset disposals | Non-common equity adjustment | Cash basis | Cash flow |",
        "|---|---|---:|---:|---:|---:|---:|---:|---|---:|",
        ...model.cashFlowBridge.map(y => `| ${y.date} | ${y.currency} | ${fmtAmount(y.operatingCashFlow)} | ${fmtAmount(y.capitalExpenditure)} | ${fmtAmount(y.financingAdjustments)} | ${fmtAmount(y.netBusinessInvestment)} | ${fmtAmount(y.assetDisposalProceeds)} | ${fmtAmount(y.nonCommonEquityAdjustment)} | ${literal(y.basis)} | ${fmtAmount(y.cashFlow)} |`),
      ].join("\n"));
    }
    if (model.reverseGrowth) {
      const r = model.reverseGrowth;
      const range = `${fmtRate(r.lower)} to ${fmtRate(r.upper)}`;
      const explanation = r.status === "solved" && r.growth != null
        ? `Market-implied initial growth is ${fmtRate(r.growth)}.`
        : r.status === "outside-range" ? `The market price is outside the valuations produced by the tested growth range (${range}).`
        : r.status === "ambiguous" ? `Multiple growth paths in the tested range (${range}) are consistent with the market price.`
        : "Market-implied growth is unavailable for this run.";
      lines.push("### Reverse DCF", explanation);
    }
    // Technical readings and the Morningstar moat appear in sections 15 and 3 above.
    if (technicals) lines.push("### Technical data source", `${source} daily price history. The section 15 indicators are computed in code from this series.`);
  }
  const costKey = (key: string) => commodity && ["aisc50", "aisc90", "incentivePrice"].includes(key);
  lines.push(
    "## Model assumptions",
    Object.entries(model.assumptions).map(([key, value]) =>
      `- ${literal(key)} — ${costKey(key) ? `${fmtPrice(value.value * fx.rate)} ${unit}` : formatKeyed(key, value.value)} [${value.source}]${value.note ? ` · ${literal(value.note)}` : ""}`).join("\n"),
  );
  if (model.warnings.length) lines.push("## Model limitations", model.warnings.map(w => `- ${literal(w)}`).join("\n"));
  return { content: matter.stringify(lines.filter(Boolean).join("\n\n"), meta), meta, sidecar };
}
