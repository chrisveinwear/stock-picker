/** Change the version whenever the forecast, cash-flow definition, or decision policy changes. */
// dcf-v5: cost-of-equity discounting (hurdle sets entry price only), normalised starting margin,
// credited cash surplus, no reinvestment charge for margin recovery, terminal ROE from history.
export const MODEL_VERSION = "dcf-v5";

export const MODEL_TEMPLATE = {
  version: MODEL_VERSION,
  horizonYears: 10,
  terminalMethods: ["sustainable-equity-cash-flow"] as const,
  methods: ["operating-equity-dcf", "cash-multiple-cross-check", "graham-cross-check", "reverse-operating-growth"] as const,
  sensitivity: {
    discountRateDeltas: [-0.01, 0, 0.01] as const,
    terminalGrowthDeltas: [-0.005, 0, 0.005] as const,
    // ±1pt on the rate alone moves a 10-year + terminal DCF ~±15-20%; a 15% limit tripped on every name.
    lowConfidenceSwingPct: 50,
  },
  steps: [
    "Identify the listed claim, reporting currency, dated ordinary shares and latest comparable annual period.",
    "Reconcile cash available to equity from operating cash, capital expenditure, acquisitions, disposals, interest, repayments and borrowing.",
    "Project revenue, profit margin, incremental return on equity and required reinvestment. Fade the drivers to sustainable terminal assumptions.",
    "Discount the remaining explicit cash flows and sustainable terminal cash at the listing-currency cost of equity.",
    "Use the base operating DCF as central fair value. Report scenario and rate sensitivity, terminal contribution and diagnostic comparisons.",
    "Record forecast coverage, sector suitability and calibration evidence before issuing automated thresholds.",
  ],
  outputSchema: ["codeFairValue","codeIvLow","codeIvHigh","discountRate","forecast","scenarios","reverseGrowth","eligibility"] as const,
} as const;

export type ModelTemplate = typeof MODEL_TEMPLATE;
export function describeModelTemplate() {
  return [`Canonical operating equity model ${MODEL_VERSION}`, ...MODEL_TEMPLATE.steps].join("\n");
}
