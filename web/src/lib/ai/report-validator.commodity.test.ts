import { describe, expect, it } from "vitest";
import { validateReportIntegrity, SPOT_TOLERANCE } from "./report-validator";

const LIVE = 52.4; // AUD/oz

function report(frontmatter: string, verdict = "**VERDICT — WATCH.** Spot is below the incentive price.") {
  return `---\nticker: SILVER\ncommodity: SILVER\nunit: AUD/oz\nverdict: watch\nintrinsicValueLow: 55\nintrinsicValueHigh: 65\n${frontmatter}---\n\n${verdict}\n\n## PART A\n\nHistoric spot A$12.00 in 2003 is irrelevant to today.\n`;
}

const rules = (content: string, price: number | null = LIVE) =>
  validateReportIntegrity(content, { type: "commodity", price }).map((v) => `${v.severity}:${v.rule}`);

describe("validateReportIntegrity — commodity spot anchor", () => {
  it("accepts a spot that matches the live spot", () => {
    expect(rules(report(`spotPrice: ${LIVE}\nspotPriceAUD: ${LIVE}\n`))).toEqual([]);
  });

  it("accepts a spot within tolerance (rounding / stale tick)", () => {
    const near = Number((LIVE * (1 + SPOT_TOLERANCE * 0.8)).toFixed(2));
    expect(rules(report(`spotPrice: ${near}\n`))).toEqual([]);
  });

  it("rejects a frontmatter spotPrice that deviates materially", () => {
    const r = validateReportIntegrity(report(`spotPrice: 63.1\n`), { type: "commodity", price: LIVE });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ severity: "error", rule: "spot-anchor-mismatch" });
    expect(r[0].detail).toContain("spotPrice is 63.1");
    expect(r[0].detail).toContain("20.4% off");
  });

  it("rejects a deviating spotPriceAUD even when spotPrice is right", () => {
    expect(rules(report(`spotPrice: ${LIVE}\nspotPriceAUD: 31.2\n`))).toEqual(["error:spot-anchor-mismatch"]);
  });

  it("rejects a non-numeric spot", () => {
    expect(rules(report(`spotPrice: "about fifty"\n`))).toEqual(["error:spot-anchor-mismatch"]);
  });

  it("rejects an invented spot stated in the VERDICT block", () => {
    const content = report(`spotPrice: ${LIVE}\n`, "**VERDICT — BUY.** Spot A$41.00 sits well below the incentive price.");
    expect(rules(content)).toEqual(["error:spot-anchor-mismatch"]);
  });

  it("ignores spot figures after the VERDICT block (historic context)", () => {
    // The fixture body mentions "Historic spot A$12.00" under ## PART A.
    expect(rules(report(`spotPrice: ${LIVE}\n`))).toEqual([]);
  });

  it("does not check Brent/WTI keys (OIL's live feed is WTI)", () => {
    expect(rules(report(`spotPrice: ${LIVE}\nspotPriceBrent: 70\n`))).toEqual([]);
  });

  it("warns when a live spot was supplied but the report states none", () => {
    expect(rules(report(""))).toEqual(["warning:missing-spot"]);
  });

  it("skips spot checks when no live spot was fetched", () => {
    expect(rules(report(`spotPrice: 999\n`), null)).toEqual([]);
  });

  it("checks metals the same way", () => {
    const r = validateReportIntegrity(report(`spotPrice: 10\n`), { type: "metal", price: LIVE });
    expect(r.map((v) => v.rule)).toEqual(["spot-anchor-mismatch"]);
  });
});
