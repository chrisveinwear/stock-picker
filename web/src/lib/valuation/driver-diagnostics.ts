import { isExplicit, type ResolvedAssumptions } from "./assumptions";
import { costOfEquity } from "./dcf";
import type { CashFlowYear, EquityObservations, ValuationInputs } from "./inputs";
import type { FinancialYear } from "../yahoo-finance";

type DriverInputs = {
  snapshot: EquityObservations;
  inputs: ValuationInputs;
  policy: ResolvedAssumptions;
  applied: ResolvedAssumptions;
  historicalGrowth: number | null;
  /** Number of annual revenue growth observations behind historicalGrowth. */
  growthObservations?: number;
  capm: number;
  discountRate: number;
};

const observed = (n: number | null | undefined): number | null =>
  typeof n === "number" && Number.isFinite(n) ? n : null;

function cashPeriods(snapshot: EquityObservations, inputs: ValuationInputs) {
  const raw = new Map(snapshot.history.map(y => [y.date, y]));
  const selectedDates = new Set(inputs.cashBaseDates);
  const used = new Set<string>();
  const actualYears = new Map(inputs.history.map(y => [y.date, y]));

  function row(date: string, vendor: FinancialYear | undefined, usedYear?: FinancialYear, bridge?: CashFlowYear) {
    const selected = selectedDates.has(date);
    let reason: string;
    if (selected) reason = "Included in the signed cash-flow median.";
    else if (!usedYear) reason = "The reported period was excluded during financial input reconciliation.";
    else if (bridge?.cashFlow == null) reason = "No usable cash-flow bridge or earnings proxy for this period.";
    else reason = "Outside the selected comparable cash-flow basis or history window.";

    return {
      date, providerPeriodEnd: vendor?.date ?? null, basis: bridge?.basis ?? "unavailable", selected, reason,
      // Raw per-field currency can vary across vendor time series on the same date.
      statementCurrency: inputs.financialCurrency,
      providerFieldCurrencies: vendor?.fieldCurrencies ?? {},
      providerOperatingCashFlow: observed(vendor?.operatingCashFlow),
      providerOperatingCashFlowDirect: observed(vendor?.operatingCashFlowDirect),
      providerOperatingCashFlowContinuing: observed(vendor?.operatingCashFlowContinuing),
      providerOperatingCashFlowDiscontinued: observed(vendor?.operatingCashFlowDiscontinued),
      operatingCashFlowSource: usedYear?.operatingCashFlowSource ?? null,
      providerCapex: observed(vendor?.capitalExpenditure),
      providerFreeCashFlow: observed(vendor?.freeCashFlow),
      providerNetIncome: observed(vendor?.netIncome),
      providerRevenue: observed(vendor?.totalRevenue),
      providerDepreciationAndAmortization: observed(vendor?.depreciationAndAmortization),
      revenue: observed(usedYear?.totalRevenue),
      netIncome: observed(usedYear?.netIncome),
      depreciationAndAmortization: observed(usedYear?.depreciationAndAmortization),
      operatingCashFlow: bridge?.operatingCashFlow ?? null, capex: bridge?.capitalExpenditure ?? null,
      financingAdjustments: bridge?.financingAdjustments ?? null,
      netBusinessInvestment: bridge?.netBusinessInvestment ?? null,
      assetDisposalProceeds: bridge?.assetDisposalProceeds ?? null,
      nonCommonEquityAdjustment: bridge?.nonCommonEquityAdjustment ?? null,
      signedCashFlow: observed(bridge?.cashFlow),
      sourceUrl: bridge?.sourceUrl ?? usedYear?.filing?.url ?? null,
    };
  }

  const periods = inputs.cashFlowBridge.map(bridge => {
    const normalized = actualYears.get(bridge.date);
    // A 52/53-week issuer may have an ASX filing at a different date to Yahoo's June 30.
    const filed = normalized?.filing;
    const alias = filed && snapshot.filings.find(f => f.ticker === snapshot.ticker &&
      f.url === filed.url && f.publishedAt === filed.publishedAt)?.periods.find(p => p.end === bridge.date)?.vendorEnd;
    const vendor = raw.get(bridge.date) ?? (alias ? raw.get(alias) : undefined);
    if (vendor) used.add(vendor.date);
    return row(bridge.date, vendor, normalized, bridge);
  });
  for (const vendor of raw.values()) {
    if (!used.has(vendor.date)) periods.push(row(vendor.date, vendor));
  }
  return periods.sort((a, b) => a.date.localeCompare(b.date));
}

/** Explanations use the exact values passed to the model, including the stage at
 * which a clamp or fallback was applied. The analytical EPS cross-check never
 * participates in the revenue forecast. All rate values are decimal fractions. */
export function equityDriverDiagnostics({ snapshot, inputs, policy, applied, historicalGrowth, growthObservations, capm, discountRate }: DriverInputs) {
  const rawBeta = observed(snapshot.fundamentals?.beta);
  const basis = inputs.betaBasis;
  const preClampBeta = basis.adjusted ?? 1;
  const betaWasClamped = preClampBeta !== inputs.beta;
  const betaReason = basis.basis === "regression"
    ? `Uses the 60-month regression beta of ${basis.raw!.toFixed(2)}, weighted ${Math.round(basis.weight!*100)}% by its precision and the rest toward 1.`
    : basis.basis === "provider" ? "The market regression is unavailable. Uses the provider’s beta, Blume-adjusted toward 1."
    : "No beta is available. The model assumes 1.";
  const riskFreeRate = policy.riskFreeRate.value;
  const equityRiskPremium = policy.equityRiskPremium.value;
  const [trailing, forward] = [observed(inputs.epsTrailing), observed(inputs.epsForward)];
  const positiveEpsPair = trailing != null && trailing > 0 && forward != null && forward > 0;
  const impliedGrowth = positiveEpsPair ? observed(forward / trailing - 1) : null;
  const stage = applied.stage1Growth;
  const fallback = !isExplicit(stage) && historicalGrowth == null;
  let growthReason: string;
  if (isExplicit(stage)) growthReason = `Uses the explicit ${stage.source} growth assumption.`;
  else if (fallback) growthReason = "Comparable annual revenue growth is unavailable. The model uses its growth assumption.";
  else if (stage.note?.includes("weighted")) growthReason = `Only ${growthObservations ?? "a few"} annual growth observation(s) exist, so the median is averaged with the configured rate.`;
  else if (stage.value !== historicalGrowth) growthReason = "Median annual revenue growth was constrained to the policy bounds.";
  else growthReason = "Uses the median observed growth between comparable consecutive annual revenue periods.";
  const periods = cashPeriods(snapshot, inputs);
  const selected = periods.filter(y => y.selected);
  return {
    beta: { raw: rawBeta, beforeBounds: preClampBeta, lower: policy.betaFloor.value, upper: policy.betaCap.value,
      applied: inputs.beta, isFallback: basis.basis === "fallback", clamped: betaWasClamped,
      regression: basis.basis === "regression" ? basis.raw : null, basis: basis.basis,
      reason: [betaReason, betaWasClamped ? "The resolved beta bounds constrain the applied value." : ""].filter(Boolean).join(" ") },
    discountRate: { riskFreeRate, equityRiskPremium, riskFreeSource: policy.riskFreeRate.note ?? policy.riskFreeRate.source,
      premiumSource: policy.equityRiskPremium.note ?? policy.equityRiskPremium.source,
      rawCapm: rawBeta == null ? null : costOfEquity({ beta: rawBeta, riskFreeRate, equityRiskPremium }),
      capmAfterBetaPolicy: capm, lower: policy.discountRateFloor.value, upper: policy.discountRateCeiling.value,
      applied: discountRate, clamped: discountRate !== capm,
      reason: discountRate !== capm ? "The CAPM rate using applied beta was constrained to the discount-rate policy bounds."
        : "Uses CAPM with the applied beta, risk-free rate and equity risk premium." },
    growth: { rawRevenueGrowth: historicalGrowth, lower: policy.stage1GrowthMin.value, upper: policy.stage1GrowthMax.value,
      configured: policy.stage1Growth.value, applied: stage.value, source: stage.source, reason: growthReason },
    analystEps: { rawTrailing: observed(snapshot.fundamentals?.epsTrailing), rawForward: observed(snapshot.fundamentals?.epsForward),
      reconciledTrailing: trailing, reconciledForward: forward, reconciledCurrency: inputs.priceCurrency,
      trailingSource: inputs.provenance.epsTrailing?.source ?? "Unavailable",
      forwardSource: inputs.provenance.epsForward?.source ?? "Unavailable",
      impliedGrowth, usedForForecast: false,
      reason: positiveEpsPair ? "Forward versus trailing EPS growth is a diagnostic. The operating DCF projects revenue growth."
        : "A comparable positive EPS pair is unavailable. The operating DCF projects revenue growth." },
    cashBase: { currency: inputs.priceCurrency, amount: selected.length ? inputs.baseOwnerEarnings : null,
      statementCurrency: inputs.financialCurrency, fxFinToPrice: inputs.fxFinToPrice, period: inputs.basePeriod,
      basis: inputs.baseBasis, periods,
      reason: selected.length ? `The model takes the median of ${selected.length} signed observations on the latest comparable basis and converts at valuation-date FX.`
        : "No comparable signed cash flow for the latest observation." },
  };
}
