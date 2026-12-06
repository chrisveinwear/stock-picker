import matter from "gray-matter";
import { equityDriverReport } from "./driver-report";
import type { ValuationResult } from "./index";
import type { ValuationSidecar } from "./store";
import type { FxRate } from "../fx";
import { VERIFIED_REPORT_SOURCE } from "../report-currency";
import { roundPrice } from "../report-format";

/** Publishing an explicit abstention retires earlier signals for the same instrument. */
export function equityAbstention(model: ValuationResult, reportDate: string,
  market: NonNullable<ValuationSidecar["market"]>, fx: FxRate, companyName: string | null,
  /** Optional rendered [VERDICT, Part A, Part B] sections from equity-research. */
  research?: [string, string, string]) {
  const reasons = [...new Set([...model.eligibility.reasons, ...model.warnings])];
  if (!reasons.length) reasons.push("The model could not establish an eligible equity value.");
  const meta = {
    ticker: model.ticker, companyName, reportDate, generatedBy: VERIFIED_REPORT_SOURCE,
    reportType: "equity valuation withheld", currency: "AUD", modelCurrency: "AUD",
    modelVersion: model.modelVersion, observedPriceAUD: roundPrice(market.price * fx.rate), priceSymbol: market.symbol,
    priceAsOf: market.asOf, priceProvider: "Yahoo Finance", priceInstrument: market.instrument,
    verdict: "watch", modelFairValue: null, intrinsicValueLow: null, intrinsicValueHigh: null,
    modelBuyBelow: null, modelSellAbove: null, marginOfSafety: null, thresholdWithheldReason: reasons.join(" "),
  };
  const safe = (reason: string) => reason.replace(/[\r\n]+/g," ").replace(/[&<>]/g, c =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;").replace(/[[\]*_`|\\]/g,"\\$&");
  const blockers = model.eligibility.reasons.length ? model.eligibility.reasons : reasons;
  const warnings = reasons.filter(r => !blockers.includes(r));
  const content = matter.stringify([
    ...(research ? [research[0]] : []),
    "## Valuation withheld",
    "A supported base DCF and stressed range are unavailable. Buy and sell alerts are withheld.",
    blockers.map(r => "- " + safe(r)).join("\n"),
    `Observed price: A$${meta.observedPriceAUD.toFixed(2)} as of ${market.asOf}.`,
    ...(research ? [research[1], research[2], "## Model workings"] : []),
    equityDriverReport(model),
    ...(warnings.length ? ["### Additional model warnings", warnings.map(r => "- " + safe(r)).join("\n")] : []),
  ].join("\n\n"), meta);
  return {meta, content, sidecar: null};
}
