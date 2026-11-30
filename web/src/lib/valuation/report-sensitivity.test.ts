import { expect, it } from "vitest";
import { equitySensitivityText } from "./report-sensitivity";

it("rounds converted DCF values and percentages for display, including trailing zeros", () => {
  const sensitivity = { central: 8, ivLow: 7, ivHigh: 10.2096, swingPct: 40.12, lowConfidence: true };
  const section = equitySensitivityText({ modelVersion: "dcf-v2", ok: true, sensitivity }, 1.25);
  expect(section).toContain("A$10.00 per share");
  expect(section).toContain("A$8.75 to A$12.76 per share");
  expect(section).toContain("**40.12%**");
  expect(section).toContain("**15.00%**");
  expect(sensitivity.ivHigh).toBe(10.2096);
});
