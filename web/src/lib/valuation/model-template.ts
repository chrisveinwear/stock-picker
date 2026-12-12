/** Change the version whenever the forecast, cash-flow definition, or decision policy changes. */
// dcf-v5: cost-of-equity discounting (hurdle sets entry price only), normalised starting margin,
// credited cash surplus, no reinvestment charge for margin recovery, terminal ROE from history.
// dcf-v6 (2026-12-09 review):
//  - Gates: the confidence test measures the rate and terminal-growth grid only; operating bear/bull
//    cases run at the base rate and are reported separately. A missing eight-field filing bridge is an
//    advisory note, not a blocker.
//  - Cash base: lease principal (and financing-classified interest) is deducted whenever a filing
//    gives it, with earlier years estimated at the same share of revenue. Cash above the model's own
//    estimate is credited only on a lease-adjusted base.
//  - Margin: the cliff at half the median is replaced by a continuous blend; the target is the median
//    of the last three years' margins after adjusting impairment years to tax-implied earnings; the
//    margin reaches target in three years instead of ten.
//  - Discount rate: 60-month regression beta shrunk toward 1 by its precision (provider beta with the
//    Blume adjustment as fallback). The hurdle entry price is never above fair value.
//  - Timing: mid-period discounting, and cash generated since the balance date is kept at face value.
//  - Reinvestment: the gap between observed and modelled retention is capped and faded identically
//    whether it is a cash release or historical over-investment.
//  - Cross-checks: quality tier from median historical ROE and target margin; multiple ceiling raised
//    so "wide" and "solid" differ; stage-1 growth shrinks to the default with fewer than three observations.
// dcf-v7 (2026-12-12): cash-flow years before a share issuance of more than 20% (ISSUANCE_BREAK)
//  are set aside, since today's share count and net debt already include the acquired business.
//  With fewer than two comparable years left, the operating value abstains. Otherwise as dcf-v6.
export const MODEL_VERSION = "dcf-v7";

export const MODEL_TEMPLATE = {
  version: MODEL_VERSION,
  horizonYears: 10,
  /** Years for the net margin to move from its starting value to the target. */
  marginFadeYears: 3,
  /** Recent years whose median sets the target margin. */
  targetMarginYears: 3,
  /** Growth observations needed before the historical median replaces the default outright. */
  minGrowthObservations: 3,
  /** Cross-sectional prior for beta: regression estimates are pulled toward the mean by their precision. */
  betaPrior: { mean: 1, standardDeviation: 0.3 },
  terminalMethods: ["sustainable-equity-cash-flow"] as const,
  methods: ["operating-equity-dcf", "cash-multiple-cross-check", "graham-cross-check", "reverse-operating-growth"] as const,
  sensitivity: {
    discountRateDeltas: [-0.01, 0, 0.01] as const,
    terminalGrowthDeltas: [-0.005, 0, 0.005] as const,
    // High-to-low range of the rate and terminal-growth grid alone, as a share of the base value.
    // On the 2026-12 cohort this ran 27–47%. It passes 50% only when the rate is within about
    // five points of terminal growth, where the perpetuity dominates and one rate step moves the
    // value by a quarter. Operating bear/bull cases are reported separately and do not gate.
    lowConfidenceSwingPct: 50,
  },
  steps: [
    "Identify the listed claim, reporting currency, dated ordinary shares and latest comparable annual period.",
    "Reconcile cash available to equity from operating cash, capital expenditure, lease payments, acquisitions, disposals, interest, repayments and borrowing.",
    "Project revenue, profit margin, incremental return on equity and required reinvestment. Fade the drivers to sustainable terminal assumptions.",
    "Discount the remaining explicit cash flows and sustainable terminal cash at the listing-currency cost of equity, mid-period.",
    "Use the base operating DCF as central fair value. Report rate sensitivity and operating scenarios separately, with terminal contribution and diagnostic comparisons.",
    "Record forecast coverage, sector suitability and calibration evidence before issuing automated thresholds.",
  ],
  outputSchema: ["codeFairValue","codeIvLow","codeIvHigh","discountRate","forecast","scenarios","reverseGrowth","eligibility"] as const,
} as const;

export type ModelTemplate = typeof MODEL_TEMPLATE;
export function describeModelTemplate() {
  return [`Canonical operating equity model ${MODEL_VERSION}`, ...MODEL_TEMPLATE.steps].join("\n");
}
