import { expect, it } from "vitest";
import { equitySensitivityText } from "./report-sensitivity";
import { MODEL_TEMPLATE } from "./model-template";

it("rounds converted DCF values and percentages for display, including trailing zeros", () => {
  const sensitivity = { central: 8, ivLow: 7, ivHigh: 10.2096, swingPct: 40.12, lowConfidence: true };
  const section = equitySensitivityText({ modelVersion: "dcf-v2", ok: true, sensitivity }, 1.25);
  expect(section).toContain("A$10.00 per share");
  expect(section).toContain("A$8.75 to A$12.76 per share");
  expect(section).toContain("**40.1%**");
  expect(section).toContain("**15.0%**");
  expect(sensitivity.ivHigh).toBe(10.2096);
});

it("reports the rate grid against the limit and the operating scenarios separately for the current model", () => {
  const sensitivity = { central: 10, ivLow: 8.5, ivHigh: 12.4, swingPct: 39, lowConfidence: false,
    gridLow: 8.5, gridHigh: 12.4, scenarioLow: 6, scenarioHigh: 15, scenarioSwingPct: 90 };
  const section = equitySensitivityText({ modelVersion: MODEL_TEMPLATE.version, ok: true, sensitivity }, 1);
  expect(section).toContain("nine discount-rate and terminal-growth combinations");
  expect(section).toContain("A$8.50 to A$12.40 per share");
  expect(section).toContain(`**${MODEL_TEMPLATE.sensitivity.lowConfidenceSwingPct.toFixed(1)}%**`);
  expect(section).toContain("A$6.00 to A$15.00 per share");
  expect(section).toContain("do not count toward the limit");
  // An archived dcf-v5 run keeps the stacked-range wording and its own limit.
  const archived = equitySensitivityText({ modelVersion: "dcf-v5", ok: true, sensitivity }, 1);
  expect(archived).toContain("stressed range");
  expect(archived).toContain("**50.0%**");
});
