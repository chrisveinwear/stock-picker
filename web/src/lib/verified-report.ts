import matter from "gray-matter";
import { converted, FX_SOURCE, type FxRate } from "./fx";
import { marginOfSafetyPct } from "./mos";
import { VERIFIED_REPORT_SOURCE } from "./report-currency";
import type { ReportFrontmatter } from "./report-store";
import type { MorningstarSnapshot } from "./morningstar";
import { formatTechnicalsTableMarkdown, type TechnicalReading } from "./technicals";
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
type Decision<T> = { thresholds: T; reason: null } | { thresholds: null; reason: string };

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

/** Pair a published snapshot with its DB row, evaluated on the decision date. */
export function reportThresholdDecision(row: ThresholdRow, fm: ReportFrontmatter | undefined,
  asOf = brisbaneDate()): Decision<ReportThresholds> {
  if (!fm || row.generatedBy !== VERIFIED_REPORT_SOURCE || fm.generatedBy !== VERIFIED_REPORT_SOURCE ||
      fm.ticker !== row.ticker || fm.reportDate !== row.reportDate || fm.archiveIdentityWarning ||
      (row.valuationRunId ?? null) !== (fm.valuationRunId ?? null)) {
    return { thresholds: null, reason: "No matching sourced valuation for this instrument and date." };
  }
  const expires = expiryDate(row.reportDate);
  if (!expires || asOf < row.reportDate || asOf > expires) {
    return { thresholds: null, reason: "The report is outside its three-month validity period." };
  }
  if (typeof fm.thresholdWithheldReason === "string" && fm.thresholdWithheldReason) {
    return { thresholds: null, reason: fm.thresholdWithheldReason };
  }
  if (fm.currency !== "AUD" || fm.modelCurrency !== "AUD" ||
      typeof fm.modelFairValue !== "number" || !Number.isFinite(fm.modelFairValue) || fm.modelFairValue <= 0 ||
      ((row.valuationRunId || row.fairValue != null) && row.fairValue !== fm.modelFairValue) || row.buyBelow == null || row.sellAbove == null ||
      !Number.isFinite(row.buyBelow) || !Number.isFinite(row.sellAbove) ||
      row.buyBelow <= 0 || row.sellAbove <= row.buyBelow ||
      row.buyBelow !== fm.modelBuyBelow || row.sellAbove !== fm.modelSellAbove) {
    return { thresholds: null, reason: "No verified AUD thresholds for this report." };
  }
  if (fm.commodity) {
    const age = typeof fm.costCurveAsOf === "string"
      ? costCurveAgeMonths(fm.costCurveAsOf, new Date(asOf + "T12:00:00Z")) : Infinity;
    if (age < 0 || age > COST_CURVE_STALE_MONTHS) {
      return { thresholds: null, reason: "The commodity cost curve is outside its validity period." };
    }
  }
  return { thresholds: { buyBelow: row.buyBelow, sellAbove: row.sellAbove }, reason: null };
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

export function modelThresholdDecision(model: ValuationModel, asOf = brisbaneDate()): Decision<AlertThresholds> {
  if (!model.ok) {
    const reasons = model.kind === "equity" ? [...(model.eligibility?.reasons ?? []), ...model.warnings] : model.warnings;
    return { thresholds: null, reason: [...new Set(reasons)].join(" ") || "Insufficient valuation inputs." };
  }
  if (model.kind === "commodity") {
    const age = costCurveAgeMonths(model.costCurve.asOf, new Date(asOf + "T12:00:00Z"));
    if (age < 0 || age > COST_CURVE_STALE_MONTHS || !model.costCurve.source ||
        Object.values(model.assumptions).some(a => a.source === "ticker")) {
      return { thresholds: null, reason: "The cost curve needs a current, verified source." };
    }
  } else if (model.eligibility) {
    if (!model.eligibility.eligible) return {
      thresholds: null, reason: model.eligibility.reasons.join(" ") || "This run is ineligible for alerts.",
    };
  } else if (!["dcf-v1", "dcf-v2"].includes(model.modelVersion)) {
    return { thresholds: null, reason: "Alert eligibility was not recorded for this model." };
  } else if (model.sensitivity.lowConfidence) {
    return { thresholds: null, reason: model.modelVersion === "dcf-v2"
      ? `The DCF range exceeds the ${sensitivityNumber.format(ARCHIVED_V2_SWING_LIMIT)}% sensitivity limit.`
      : "The archived DCF exceeded its sensitivity limit." };
  }

  const mos = model.assumptions.marginOfSafety?.value;
  const buy = model.kind === "commodity" ? model.buyBelow : model.codeFairValue * (1 - (mos ?? NaN));
  const sell = model.kind === "commodity" ? model.sellAbove : model.codeFairValue * (1 + (mos ?? NaN));
  return Number.isFinite(buy) && Number.isFinite(sell) && buy > 0 && sell > buy
    ? { thresholds: { buyBelow: buy, sellAbove: sell, source: model.modelVersion }, reason: null }
    : { thresholds: null, reason: "The model did not produce a valid threshold pair." };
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

const format = (value: number | null | undefined) => value != null && Number.isFinite(value)
  ? value.toLocaleString("en-AU", { maximumFractionDigits: 4 })
  : "Data unavailable";

const literal = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/[&<>]/g, c =>
  c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;").replace(/[[\]*_`|\\]/g, "\\$&");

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
}) {
  const { ticker, date, model, market, fx, technicals, morningstar } = args;
  const commodity = model.kind === "commodity";
  const unit = commodity ? model.currency.replace(/^[A-Z]{3}/, "AUD") : "AUD/share";
  const { thresholds, reason } = modelThresholdDecision(model, date);
  const verdict = !thresholds ? "watch" : model.kind === "commodity" ? model.verdictZone :
    model.price <= thresholds.buyBelow ? "buy" : model.price >= thresholds.sellAbove ? "avoid" : "hold";
  const price = market.price * fx.rate;
  const low = model.codeIvLow * fx.rate;
  const high = model.codeIvHigh * fx.rate;
  const fair = model.codeFairValue * fx.rate;
  const buyBelow = thresholds ? thresholds.buyBelow * fx.rate : null;
  const sellAbove = thresholds ? thresholds.sellAbove * fx.rate : null;
  const marginOfSafety = marginOfSafetyPct(fair, price);
  const sidecar: ValuationSidecar = {
    model, market, fx, statementRates: args.statementRates, dbThresholds: thresholds && buyBelow != null && sellAbove != null
      ? { ...thresholds, buyBelow, sellAbove } : null,
    divergencePct: null, savedAt: new Date().toISOString(),
  };
  const meta = {
    ticker, ...(args.companyName ? { companyName: args.companyName } : {}), reportDate: date, generatedBy: VERIFIED_REPORT_SOURCE, currency: "AUD", verdict,
    intrinsicValueLow: low, intrinsicValueHigh: high, marginOfSafety,
    modelVersion: model.modelVersion, modelCurrency: "AUD", modelFairValue: fair,
    modelIntrinsicValueLow: low, modelIntrinsicValueHigh: high,
    modelBuyBelow: buyBelow, modelSellAbove: sellAbove, thresholdWithheldReason: reason,
    observedPriceAUD: price, priceSymbol: market.symbol, priceAsOf: market.asOf,
    priceInstrument: market.instrument, priceProvider: "Yahoo Finance",
    ...(model.kind === "commodity" ? { commodity: ticker, unit, costCurveAsOf: model.costCurve.asOf, fxUsdToAud: fx.rate, fxSource: FX_SOURCE, fxDate: fx.date } : {}),
  };

  const source = `[Yahoo Finance quote](https://finance.yahoo.com/quote/${encodeURIComponent(market.symbol)}/)`;
  // Keep each recorded input, sensitivity and calibration failure visible in its own bullet.
  const blockers = model.kind === "equity" && model.ok && model.eligibility?.eligible === false
    ? model.eligibility.reasons : undefined;
  const assessment = blockers?.length
    ? "Alert thresholds withheld.\n\n" + blockers.map(r => "- " + literal(r)).join("\n")
    : thresholds ? "Based on the observed quote and the valuation assumptions below." : "Alert thresholds withheld. " + literal(reason ?? "");
  const lines = [
    `**Model assessment** — ${verdict}. ${assessment}`,
    "## Observed market price",
    `${source} reported **${market.currency} ${format(market.price)}** for **${literal(market.symbol)}** at ${market.asOf}.`,
    commodity ? "This is a futures quote used as a proxy for the physical commodity." : "",
    fx.base !== "AUD" ? `AUD equivalent **${format(price)} ${unit}** using ${FX_SOURCE}, ${fx.date}, at ${format(fx.rate)} AUD per ${fx.base}.` : "",
    "## Valuation estimates",
    `The ${model.modelVersion} model estimates fair value at **${format(fair)} ${unit}** with a range of **${format(low)}–${format(high)} ${unit}**. This range depends on the assumptions below.`,
    thresholds ? `Model alert thresholds are ${format(buyBelow)} ${unit} to buy and ${format(sellAbove)} ${unit} to sell.` : "",
  ];

  if (model.kind === "commodity") {
    lines.push(
      "### Cost curve assumptions",
      `Maintained estimates dated ${literal(model.costCurve.asOf)}. Median AISC ${format(model.costCurve.aisc50 * fx.rate)}, high-cost AISC ${format(model.costCurve.aisc90 * fx.rate)}, incentive price ${format(model.costCurve.incentivePrice * fx.rate)} ${unit}.`,
      `Basis for the maintained defaults: ${literal(model.costCurve.source)}.`,
      ticker === "GOLD" ? "The cost model uses maintained mining-cost assumptions. Quarterly mine production and demand observations are reported separately when available." : "Physical spot, production, inventory, and third-party forecasts are unavailable in the report inputs.",
    );
  } else {
    const filings = (args.filings ?? []).filter(f => f.ticker === ticker && f.publishedAt <= date);
    lines.push(
      equitySensitivityText(model, fx.rate),
      equityDriverReport(model),
      model.requiredReturnCheck?.maximumEntryPrice != null
        ? `At the investor’s ${format(model.requiredReturnCheck.rate*100)}% required return, the same base cash flows support a maximum entry price of A$${format(model.requiredReturnCheck.maximumEntryPrice*fx.rate)} per share.` : "",
      `Estimated discount rate ${format(model.discountRate * 100)}% and initial growth ${format(model.stage1Growth * 100)}%. Cash flow base: ${literal(model.baseBasis)}.`,
      `Net debt: ${format(converted(model.netDebt, fx.rate))} AUD. Yahoo Finance analyst mean target (external estimate): ${format(converted(model.analystTargetMean, fx.rate))} AUD.`,
      "### Valuation input provenance",
      ...Object.entries(model.inputsProvenance).map(([key, input]) =>
        `- ${literal(key)} — ${typeof input.value === "string" ? literal(input.value) : format(input.value)} · ${literal(input.source)}${input.asOf ? ` · ${literal(input.asOf)}` : ""}`),
      "## Annual financial statements",
      model.history.length
        ? `[Yahoo Finance financial statements](https://finance.yahoo.com/quote/${encodeURIComponent(market.symbol)}/financials/) and any issuer filings listed below supply the annual observations. Figures are in AUD. Foreign statements use the fiscal year-end ${FX_SOURCE} reference rate.`
        : "Data unavailable.",
    );
    if (filings.length) {
      lines.push(...filings.map(filing => {
        const periods = filing.periods.map(p => p.end).join(", ");
        const url = new URL(filing.url);
        return `Filed observations for ${periods} in ${filing.currency}, published ${filing.publishedAt}. [${literal(filing.reference)}](<${url.href.replace(/>/g, "%3E")}>)`;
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
          return `| ${y.date} | ${basis} | ${values.map(v => format(converted(v, factor))).join(" | ")} |`;
        }),
      ].join("\n"));
    }
    const forecast = model.forecast;
    if (forecast?.schedule.length) {
      const millions = (value: number) => format(value * fx.rate / 1e6);
      lines.push(
        "## Discounted cash flow",
        "Operating projection in AUD millions. Cash flow covers each full fiscal year. Present value discounts the share of cash flow remaining after the valuation date.",
        [
          "| Period end | Growth | Revenue | Net income | Reinvestment | Equity cash flow | Remaining year | Discount factor | Present value |",
          "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
          ...forecast.schedule.map(y => `| ${y.periodEnd} | ${format(y.growth * 100)}% | ${millions(y.revenue)} | ${millions(y.netIncome)} | ${millions(y.reinvestment)} | ${millions(y.cashFlow)} | ${format(y.remainingFraction * 100)}% | ${format(y.discountFactor)} | ${millions(y.presentValue)} |`),
        ].join("\n"),
        `Explicit cash flows contribute A$${millions(forecast.pvExplicit)}m in present value. Terminal value contributes A$${millions(forecast.pvTerminal)}m (${format(forecast.terminalShare * 100)}% of the equity value).`,
        `The terminal forecast assumes ${format(forecast.terminalReturnOnEquity * 100)}% return on equity and ${format(forecast.terminalRetention * 100)}% earnings retention. It implies an exit earnings multiple of ${format(forecast.exitMultipleImplied)}×.`,
      );
    }
    if (model.scenarios) {
      const rows = (["bear","base","bull"] as const).map(name => {
        const scenario = model.scenarios![name];
        const first = scenario?.schedule[0];
        return `| ${name} | ${format(first && first.growth * 100)} | ${format(first && first.netMargin * 100)} | ${format(first && first.returnOnEquity * 100)} | ${format(scenario && scenario.perShare * fx.rate)} |`;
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
        ...model.cashFlowBridge.map(y => `| ${y.date} | ${y.currency} | ${format(y.operatingCashFlow)} | ${format(y.capitalExpenditure)} | ${format(y.financingAdjustments)} | ${format(y.netBusinessInvestment)} | ${format(y.assetDisposalProceeds)} | ${format(y.nonCommonEquityAdjustment)} | ${literal(y.basis)} | ${format(y.cashFlow)} |`),
      ].join("\n"));
    }
    if (model.reverseGrowth) {
      const r = model.reverseGrowth;
      const range = `${format(r.lower * 100)}% to ${format(r.upper * 100)}%`;
      const explanation = r.status === "solved" && r.growth != null
        ? `Market-implied initial growth is ${format(r.growth * 100)}%.`
        : r.status === "outside-range" ? `The market price is outside the valuations produced by the tested growth range (${range}).`
        : r.status === "ambiguous" ? `Multiple growth paths in the tested range (${range}) are consistent with the market price.`
        : "Market-implied growth is unavailable for this run.";
      lines.push("### Reverse DCF", explanation);
    }
    lines.push(
      "## Technical indicators",
      technicals ? `${source} daily price history. Indicators are computed from the reported series.\n\n${formatTechnicalsTableMarkdown(technicals, market.currency)}` : "Data unavailable.",
    );
    if (morningstar && morningstar.asOfDate <= date && /^(None|Narrow|Wide)$/.test(morningstar.economicMoat ?? "")) lines.push(
      "## Morningstar snapshot",
      `Manual import dated ${literal(morningstar.asOfDate)}. Imported economic moat rating: ${morningstar.economicMoat}.`,
    );
  }
  lines.push(
    "## Model assumptions",
    ...Object.entries(model.assumptions).map(([key, value]) =>
      `- ${literal(key)} — ${format(commodity && ["aisc50", "aisc90", "incentivePrice"].includes(key) ? value.value * fx.rate : value.value)}${commodity && ["aisc50", "aisc90", "incentivePrice"].includes(key) ? ` ${unit}` : ""} [${value.source}]${value.note ? ` · ${literal(value.note)}` : ""}`),
  );
  if (model.warnings.length) lines.push("## Model limitations", ...model.warnings.map(w => `- ${literal(w)}`));
  return { content: matter.stringify(lines.filter(Boolean).join("\n\n"), meta), meta, sidecar };
}
