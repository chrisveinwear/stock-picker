import { describe, expect, it } from "vitest";
import { applyMarketBenchmark, readRbaBenchmark } from "./macro";
import type { Tagged } from "./assumptions";

const csv = [
  "Publication date,27-Nov-2026,27-Nov-2026",
  "Series ID,FCMYGBAGID,FCMYGBAG10D",
  "25-Nov-2026,2.605,4.823",
  "26-Nov-2026,2.512,",
  "24-Nov-2026,2.635,4.847",
].join("\n");

describe("dated market benchmark", () => {
  it("uses the nominal ten-year series, its release date and whole-percent units", () => {
    expect(readRbaBenchmark(csv, "2026-11-30")).toMatchObject({rate:0.04823, observed:"2026-11-25", released:"2026-11-27", currency:"AUD"});
    expect(readRbaBenchmark(csv, "2026-11-27")).toBeNull();
    expect(readRbaBenchmark(csv, "2026-12-15")).toBeNull();
    expect(readRbaBenchmark(csv.replace("FCMYGBAG10D","UNKNOWN"), "2026-11-30")).toBeNull();
  });
  it("preserves explicit overrides and labels an unsupported currency fallback", async () => {
    const override = {riskFreeRate:{value:.06,source:"default" as const,note:"db override (global)"}, equityRiskPremium:{value:.055,source:"default" as const}};
    expect(await applyMarketBenchmark(override, "AUD", "2026-11-30")).toBe(override);
    const policy = {...override,riskFreeRate:{value:.04,source:"default"} as Tagged};
    expect((await applyMarketBenchmark(policy, "EUR", "2026-11-30")).riskFreeRate.note).toContain("EUR");
  });
});
