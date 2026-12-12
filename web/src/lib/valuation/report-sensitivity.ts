import type { ValuationResult } from "./index";
import { MODEL_TEMPLATE } from "./model-template";
import { fmtPct } from "../report-format";
import { SECTOR_MODEL_VERSION_LIST } from "./sector-versions";

// The archived v2 policy belongs to that model version, even if the live policy changes.
export const ARCHIVED_V2_SWING_LIMIT = 15;
/** dcf-v5 judged the stacked scenario-and-grid range against this limit. */
export const ARCHIVED_V5_SWING_LIMIT = 50;
export const sensitivityNumber = new Intl.NumberFormat("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Sensitivity = Pick<ValuationResult["sensitivity"], "central" | "ivLow" | "ivHigh" | "swingPct" | "lowConfidence"> &
  Partial<Pick<ValuationResult["sensitivity"], "gridLow" | "gridHigh" | "scenarioLow" | "scenarioHigh" | "scenarioSwingPct">>;

/** Model versions whose saved runs carry a sensitivity block this module can describe. */
export const SENSITIVITY_VERSIONS: readonly string[] = ["dcf-v2", "dcf-v3", "dcf-v4", "dcf-v5", "dcf-v6", MODEL_TEMPLATE.version, ...SECTOR_MODEL_VERSION_LIST];

export function equitySensitivityText(model: Pick<ValuationResult, "ok" | "modelVersion"> & { sensitivity: Sensitivity; sectorModel?: ValuationResult["sectorModel"] }, rate: number) {
  const version: string = model.modelVersion;
  if (!SENSITIVITY_VERSIONS.includes(version)) return "";
  const s = model.sensitivity;
  const sector = SECTOR_MODEL_VERSION_LIST.includes(version);
  const heading = sector ? "### Valuation sensitivity" : "### DCF sensitivity";
  const label = sector ? "value" : "DCF";
  if (!model.ok || !Number.isFinite(rate) || rate <= 0 || !s || ![s.central, s.ivLow, s.ivHigh, s.swingPct].every(Number.isFinite) || s.central <= 0) {
    return heading + `\n\nA supported ${sector ? "valuation" : "DCF"} sensitivity range is unavailable for this run.`;
  }
  const price = (value: number) => `A$${sensitivityNumber.format(value * rate)}`;
  if (sector) {
    const method = model.sectorModel?.method ?? "sector model";
    const lines = [
      heading,
      `Base ${method.charAt(0).toLowerCase() + method.slice(1)} **${price(s.central)} per share**. Across nine cost-of-equity and long-run growth combinations (±1 point and ±0.5 point) the value runs from **${price(s.ivLow)} to ${price(s.ivHigh)} per share**.`,
      `That range is **${fmtPct(s.swingPct)}** of the base ${label}. The sensitivity limit for alerts is **${fmtPct(MODEL_TEMPLATE.sensitivity.lowConfidenceSwingPct)}**.`,
    ];
    if ([s.scenarioLow, s.scenarioHigh, s.scenarioSwingPct].every(Number.isFinite) && s.scenarioHigh! > 0) lines.push(
      `Separately, the bear and bull cases at the base cost of equity run from **${price(s.scenarioLow!)} to ${price(s.scenarioHigh!)} per share** (${fmtPct(s.scenarioSwingPct!)} of the base ${label}). ${model.sectorModel?.scenarios.basis ?? ""}. They do not count toward the limit.`);
    return lines.join("\n\n");
  }
  if (version === MODEL_TEMPLATE.version || version === "dcf-v6") {
    // From dcf-v6 the limit applies to the rate grid alone. Operating scenarios are a separate line.
    const lines = [
      heading,
      `Base DCF **${price(s.central)} per share**. Across nine discount-rate and terminal-growth combinations the value runs from **${price(s.ivLow)} to ${price(s.ivHigh)} per share**.`,
      `That rate range is **${fmtPct(s.swingPct)}** of the base DCF. The sensitivity limit for alerts is **${fmtPct(MODEL_TEMPLATE.sensitivity.lowConfidenceSwingPct)}**.`,
    ];
    if ([s.scenarioLow, s.scenarioHigh, s.scenarioSwingPct].every(Number.isFinite)) lines.push(
      `Separately, the operating bear and bull cases at the base discount rate run from **${price(s.scenarioLow!)} to ${price(s.scenarioHigh!)} per share** (${fmtPct(s.scenarioSwingPct!)} of the base DCF). They do not count toward the limit.`);
    return lines.join("\n\n");
  }
  const archived = version === "dcf-v2";
  const scope = archived ? "across nine discount-rate and terminal-growth combinations"
    : "across the available operating scenarios and discount-rate and terminal-growth combinations";
  // Archived runs are judged against the limit in force for their version.
  const limit = version === "dcf-v5" ? ARCHIVED_V5_SWING_LIMIT : ARCHIVED_V2_SWING_LIMIT;
  return [
    heading,
    `Base DCF **${price(s.central)} per share**. The stressed range ${scope} is **${price(s.ivLow)} to ${price(s.ivHigh)} per share**.`,
    `The full high-to-low range is **${fmtPct(s.swingPct)}** of the base DCF. The sensitivity limit for alerts is **${fmtPct(limit)}**.`,
  ].join("\n\n");
}
