import type { ValuationResult } from "./index";
import { MODEL_TEMPLATE } from "./model-template";
import { fmtPct } from "../report-format";

// The archived v2 policy belongs to that model version, even if the live policy changes.
export const ARCHIVED_V2_SWING_LIMIT = 15;
export const sensitivityNumber = new Intl.NumberFormat("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function equitySensitivityText(model: Pick<ValuationResult, "ok" | "modelVersion" | "sensitivity">, rate: number) {
  const version: string = model.modelVersion;
  if (version !== "dcf-v2" && version !== "dcf-v3" && version !== MODEL_TEMPLATE.version) return "";
  const s = model.sensitivity;
  const heading = "### DCF sensitivity";
  if (!model.ok || !Number.isFinite(rate) || rate <= 0 || !s || ![s.central, s.ivLow, s.ivHigh, s.swingPct].every(Number.isFinite) || s.central <= 0) {
    return heading + "\n\nA supported DCF sensitivity range is unavailable for this run.";
  }
  const archived = version === "dcf-v2";
  const scope = archived ? "across nine discount-rate and terminal-growth combinations"
    : "across the available operating scenarios and discount-rate and terminal-growth combinations";
  // Archived v2/v3 runs were judged against the 15% limit in force at the time.
  const limit = version === MODEL_TEMPLATE.version ? MODEL_TEMPLATE.sensitivity.lowConfidenceSwingPct : ARCHIVED_V2_SWING_LIMIT;
  return [
    heading,
    `Base DCF **A$${sensitivityNumber.format(s.central * rate)} per share**. The stressed range ${scope} is **A$${sensitivityNumber.format(s.ivLow * rate)} to A$${sensitivityNumber.format(s.ivHigh * rate)} per share**.`,
    `The full high-to-low range is **${fmtPct(s.swingPct)}** of the base DCF. The sensitivity limit for alerts is **${fmtPct(limit)}**.`,
  ].join("\n\n");
}
