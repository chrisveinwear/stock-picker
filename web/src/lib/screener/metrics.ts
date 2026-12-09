/** Metric names and result shapes. No imports, so client components can use it. */
export const METRICS = ["pe", "pb", "roe", "netMargin", "debtToEquity", "interestCover", "fcf"] as const;
export type MetricKey = typeof METRICS[number];
export type MetricStatus = "pass" | "fail" | "gap" | "na";
export type MetricResult = { value: number | null; status: MetricStatus; note?: string };

export const METRIC_LABELS: Record<MetricKey, string> = {
  pe: "P/E < 20", pb: "P/B < 2.5", roe: "ROE > 15%", netMargin: "Net margin > 10%",
  debtToEquity: "Debt/equity < 1", interestCover: "Interest cover > 5", fcf: "FCF positive 3 yrs",
};
