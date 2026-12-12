import { describe, expect, it } from "vitest";
import { modelThresholdDecision, reportVerdict, validReportModel } from "../verified-report";
import { valueEquitySnapshot } from "./index";
import { equitySensitivityText } from "./report-sensitivity";
import { BANK_BETA_CAP, distributionValue, residualIncomeValue, SECTOR_MODEL_VERSIONS, SUSTAINABLE_ROE_CAP } from "./sector-models";
import { ABSTAIN, routeEquityModel } from "./sector-route";
import { apa, cba, dxs, nhf, policy, tollRoad } from "./sector-fixtures";

const RF = 0.043, ERP = 0.055;
/** The provider beta with the Blume adjustment, as the input pipeline applies it without a regression. */
const ke = (beta: number) => Math.max(0.08, RF + (2 / 3 * beta + 1 / 3) * ERP);
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), i = Math.floor(s.length / 2); return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };

describe("routeEquityModel", () => {
  const route = (industry: string, sector = "Financial Services", ticker = "X.AX") => routeEquityModel({ ticker, sector, industry, quoteType: "EQUITY" });
  it("sends banks, insurers, trusts and infrastructure to their sector model", () => {
    expect(route("Banks - Diversified")).toMatchObject({ kind: "sector", model: "bank" });
    expect(route("Banks - Regional")).toMatchObject({ kind: "sector", model: "bank" });
    expect(route("Capital Markets", "Financial Services", "MQG.AX")).toMatchObject({ kind: "sector", model: "bank" });
    for (const i of ["Insurance - Property & Casualty", "Insurance - Diversified", "Insurance - Specialty"])
      expect(route(i)).toMatchObject({ kind: "sector", model: "insurer" });
    expect(route("Healthcare Plans", "Healthcare")).toMatchObject({ kind: "sector", model: "insurer" });
    for (const i of ["REIT - Office", "REIT - Retail", "REIT - Industrial", "REIT - Diversified"])
      expect(route(i, "Real Estate")).toMatchObject({ kind: "sector", model: "reit" });
    expect(route("Infrastructure Operations", "Industrials")).toMatchObject({ kind: "sector", model: "infrastructure" });
    expect(route("Utilities - Regulated Gas", "Utilities")).toMatchObject({ kind: "sector", model: "infrastructure" });
    expect(route("Utilities - Regulated Electric", "Utilities")).toMatchObject({ kind: "sector", model: "infrastructure" });
  });
  it("routes a reviewed profile before the provider label", () => {
    expect(routeEquityModel({ ticker: "APA.AX", sector: "Utilities", industry: "Utilities - Regulated Gas", quoteType: "EQUITY",
      reviewed: { model: "regulated-infrastructure", reason: "Stapled infrastructure." } })).toMatchObject({ kind: "sector", model: "infrastructure" });
    expect(routeEquityModel({ ticker: "GNG.AX", sector: "Industrials", industry: "Engineering & Construction", quoteType: "EQUITY",
      reviewed: { model: "contracting", reason: "Contracts need a backlog forecast." } })).toEqual({ kind: "abstain", reason: "Contracts need a backlog forecast." });
  });
  it("keeps abstaining where no sound model exists, with the dcf-v6 wording", () => {
    expect(route("Capital Markets")).toEqual({ kind: "abstain", reason: ABSTAIN.financial });
    expect(route("Insurance Brokers")).toEqual({ kind: "abstain", reason: ABSTAIN.financial });
    expect(route("Real Estate - Development", "Real Estate")).toEqual({ kind: "abstain", reason: ABSTAIN.property });
    expect(route("Other Industrial Metals & Mining", "Basic Materials")).toEqual({ kind: "abstain", reason: ABSTAIN.resources });
    expect(route("Gold", "Basic Materials")).toEqual({ kind: "abstain", reason: ABSTAIN.resources });
    expect(route("Oil & Gas E&P", "Energy")).toEqual({ kind: "abstain", reason: ABSTAIN.resources });
    expect(routeEquityModel({ ticker: "X.AX", sector: "Financial Services", industry: "Banks - Diversified", quoteType: "ETF" }))
      .toEqual({ kind: "abstain", reason: ABSTAIN.instrument });
  });
  it("leaves every other listing on the operating DCF", () => {
    expect(route("Utilities - Diversified", "Utilities")).toEqual({ kind: "operating-equity" });
    expect(route("Grocery Stores", "Consumer Defensive")).toEqual({ kind: "operating-equity" });
    expect(route("Telecom Services", "Communication Services")).toEqual({ kind: "operating-equity" });
  });
});

describe("formulas", () => {
  it("residual income equals book plus discounted excess return", () => {
    // B × (ROE − g)/(k − g) = B + B × (ROE − k)/(k − g)
    expect(residualIncomeValue(40, 0.14, 0.09, 0.025)).toBeCloseTo(40 + 40 * 0.05 / 0.065, 10);
    expect(residualIncomeValue(40, 0.09, 0.09, 0.025)).toBeCloseTo(40, 10); // earning the cost of equity: worth book
    expect(residualIncomeValue(40, 0.02, 0.09, 0.025)).toBeNull();
    expect(residualIncomeValue(40, 0.14, 0.025, 0.025)).toBeNull();
  });
  it("discounts a growing distribution", () => {
    expect(distributionValue(0.6, 0.085, 0.025)).toBeCloseTo(0.6 * 1.025 / 0.06, 10);
    expect(distributionValue(0, 0.085, 0.025)).toBeNull();
  });
});

describe("bank-ri-v2 on Commonwealth Bank", () => {
  it("caps a bank's beta at BANK_BETA_CAP and says so", () => {
    // Provider beta 2.0 → Blume 1.67, above the cap.
    const high = valueEquitySnapshot(cba({ beta: 2.0 }), policy());
    expect(high.sectorModel!.costOfEquity).toBeCloseTo(Math.max(0.08, RF + BANK_BETA_CAP * ERP), 10);
    expect(high.eligibility.notes.join(" ")).toMatch(/capped at 1\.0 for banks/);
    // Below the cap the beta is used as is.
    expect(valueEquitySnapshot(cba(), policy()).sectorModel!.costOfEquity).toBeCloseTo(ke(0.8), 10);
  });

  const model = valueEquitySnapshot(cba(), policy());
  const s = model.sectorModel!;
  it("values book at the normalised return, with growth the policy rate", () => {
    expect(model.modelVersion).toBe(SECTOR_MODEL_VERSIONS.bank);
    const roes = [9.998 / ((70.5 + 72.3) / 2), 9.394 / ((72.3 + 72.3) / 2), 10.116 / ((72.3 + 79.9) / 2), 10.866 / ((79.9 + 77.5) / 2)];
    expect(s.driver.value).toBeCloseTo(median(roes), 10);
    expect(s.costOfEquity).toBeCloseTo(ke(0.8), 10);
    // Payout 2.9% × 167.19 / 6.33 = 77%: retained earnings fund 3.2% growth, above the 2.5% policy rate.
    expect(s.payoutRatio).toBeCloseTo(0.029 * 167.19 / 6.33, 10);
    expect(s.growth).toBe(0.025);
    const book = 77.5e9 / 1.672e9;
    expect(s.bookValuePerShare).toBeCloseTo(book, 10);
    expect(model.codeFairValue).toBeCloseTo(book * (median(roes) - 0.025) / (ke(0.8) - 0.025), 8);
    expect(model.codeFairValue).toBeGreaterThan(70);
    expect(model.codeFairValue).toBeLessThan(85);
  });
  it("publishes through the shared threshold path", () => {
    expect(model.ok).toBe(true);
    expect(validReportModel(model)).toBe(true);
    expect(model.codeIvLow).toBeLessThan(model.codeFairValue);
    expect(model.codeIvHigh).toBeGreaterThan(model.codeFairValue);
    expect(model.grid).toHaveLength(9);
    expect(model.sensitivity.swingPct).toBeLessThan(50);
    expect(model.eligibility.reasons).toEqual([]);
    expect(model.eligibility.eligible).toBe(true);
    const decision = modelThresholdDecision(model, "2026-12-12");
    expect(decision).toMatchObject({ confidence: "verified", thresholds: { source: "bank-ri-v2" } });
    expect(decision.thresholds!.buyBelow).toBeCloseTo(model.codeFairValue * 0.7, 8);
    // At A$167 against a value near A$78 the price is above fair value + 30%.
    expect(reportVerdict(model, decision.thresholds)).toBe("avoid");
  });
  it("ignores the deposit-driven cash flows that blocked the DCF", () => {
    expect(model.warnings.join(" ")).not.toMatch(/cash-flow base|net debt/i);
    expect(model.netDebt).toBeNull();
    expect(model.cashFlowBridge).toEqual([]);
    expect(s.dataNotes.join(" ")).toMatch(/no total revenue/);
    expect(s.dataNotes.join(" ")).toMatch(/Franking credits are not valued/);
  });
  it("sets bear and bull cases from the lowest and highest return", () => {
    expect(s.scenarios.bear!).toBeLessThan(model.codeFairValue);
    expect(s.scenarios.bull!).toBeGreaterThan(model.codeFairValue);
  });
  it("limits growth to what retained earnings fund, and flags an unsustainable payout", () => {
    // A 3.6% yield at this price is 95% of EPS: retention funds 0.7% growth.
    const high = valueEquitySnapshot(cba({ dividendYieldPct: 3.6 }), policy());
    expect(high.sectorModel!.growth).toBeCloseTo(high.sectorModel!.driver.value! * (1 - 0.036 * 167.19 / 6.33), 10);
    expect(high.assumptions.terminalGrowth.source).toBe("derived");
    expect(high.codeFairValue).toBeLessThan(model.codeFairValue);
    const over = valueEquitySnapshot(cba({ dividendYieldPct: 4.5 }), policy());
    expect(over.sectorModel!.growth).toBe(0);
    expect(over.warnings.join(" ")).toMatch(/more than earnings depletes capital/);
  });
  it("caps an exceptional return and fails closed without a return history", () => {
    const rich = valueEquitySnapshot(cba({}, {
      "2025-06-30": { netIncome: 20e9, stockholdersEquity: 70e9 },
      "2026-06-30": { netIncome: 22e9, stockholdersEquity: 74e9 },
    }), policy());
    expect(rich.sectorModel!.driver.value).toBe(SUSTAINABLE_ROE_CAP);
    expect(rich.eligibility.reasons.join(" ")).toMatch(/rests on 1 year/);
    const bare = valueEquitySnapshot(cba({}, { "2026-06-30": { netIncome: 10e9, stockholdersEquity: 77e9 } }), policy());
    expect(bare.ok).toBe(false);
    expect(bare.eligibility.reasons.join(" ")).toMatch(/two consecutive fiscal years/);
  });
});

describe("insurer-ri-v1 on nib holdings", () => {
  const model = valueEquitySnapshot(nhf(), policy());
  it("uses the same residual-income framework and labels the volatility", () => {
    expect(model.modelVersion).toBe("insurer-ri-v1");
    const roes = [185.6 / ((980.9 + 1042.8) / 2), 199.8 / ((1042.8 + 1111.1) / 2), 187.5 / ((1111.1 + 1152.3) / 2)];
    expect(model.sectorModel!.driver.value).toBeCloseTo(median(roes), 10);
    const book = 1152.3 / 490.69;
    expect(model.codeFairValue).toBeCloseTo(book * (median(roes) - 0.025) / (ke(0.6) - 0.025), 8);
    expect(model.ok).toBe(true);
    expect(model.warnings.join(" ")).toMatch(/Insurance earnings are volatile/);
    expect(model.sectorModel!.scenarios.bear).toBeCloseTo(book * (Math.min(...roes) - 0.025) / (ke(0.6) - 0.025), 8);
  });
  it("is reached for a health insurer Yahoo files under Healthcare Plans", () => {
    const mpl = valueEquitySnapshot(nhf({ sector: "Healthcare", industry: "Healthcare Plans" }), policy());
    expect(mpl.modelVersion).toBe("insurer-ri-v1");
  });
});

describe("reit-cash-v1 on Dexus", () => {
  const model = valueEquitySnapshot(dxs(), policy());
  const s = model.sectorModel!;
  it("capitalises the median operating-cash proxy and ignores revaluation losses", () => {
    expect(model.modelVersion).toBe("reit-cash-v1");
    const proxies = [(613.5 - 2.4) / 1075.565, (811.3 - 13.2) / 1075.565, (545.5 - 33.5) / 1072.59];
    expect(s.driver.value).toBeCloseTo(median(proxies), 10);
    expect(model.codeFairValue).toBeCloseTo(median(proxies) * 1.025 / (ke(0.784) - 0.025), 8);
    expect(model.ok).toBe(true);
    // Statutory losses in 2023–24 do not reach the value.
    expect(model.eligibility.reasons.join(" ")).not.toMatch(/negative|loss/i);
  });
  it("cross-checks against book value per security", () => {
    const nta = 9947.2 / 1063.67;
    expect(s.bookValuePerShare).toBeCloseTo(nta, 10);
    expect(s.crossChecks[0]).toMatchObject({ method: "Book value per security (NTA proxy)" });
    expect(Math.abs(model.codeFairValue / nta - 1)).toBeLessThan(0.4);
    expect(s.dataNotes.join(" ")).toMatch(/does not report funds from operations/);
    // Sensitivity gating is consistent with the reported swing, whichever side of the limit it falls.
    expect(model.sensitivity.lowConfidence).toBe(model.sensitivity.swingPct > 50);
  });
  it("flags a value far from book value per security", () => {
    expect(model.warnings.join(" ")).not.toMatch(/an NTA proxy\)\. Check/);
    // Halve book equity, as for a fund manager and developer whose value sits in fees rather than property.
    const snap = dxs();
    const light = valueEquitySnapshot({ ...snap, history: snap.history.map(y => ({ ...y, stockholdersEquity: y.stockholdersEquity! / 2 })) }, policy());
    expect(light.codeFairValue).toBeCloseTo(model.codeFairValue, 10);
    expect(light.warnings.join(" ")).toMatch(/above book value per security \(an NTA proxy\)\. Check/);
  });
});

describe("infra-dist-v1", () => {
  it("values APA Group on its distribution, covered by operating cash", () => {
    const model = valueEquitySnapshot(apa(), policy());
    const s = model.sectorModel!;
    expect(model.modelVersion).toBe("infra-dist-v1");
    expect(s.routeBasis).toMatch(/Reviewed business profile/);
    const dps = 0.051 * 11.5;
    expect(s.distributionPerShare).toBeCloseTo(dps, 10);
    const ocf = median([1156 / 1283.35, 1284 / 1304.49, 1252 / 1323.75]);
    expect(s.workings.find(w => w.label === "Distribution cover")!.value).toBeCloseTo(ocf / dps, 10);
    expect(model.codeFairValue).toBeCloseTo(dps * 1.025 / (ke(0.6) - 0.025), 8);
    expect(model.ok).toBe(true);
    expect(model.warnings.join(" ")).toMatch(/Capex has run at 75%/);
    expect(model.warnings.join(" ")).toMatch(/of statutory earnings/);
    expect(model.eligibility.reasons.join(" ")).not.toMatch(/Concession/);
    // Bear and bull scale the distribution with the weakest and strongest year's cash, well inside the all-cash ceiling.
    expect(s.scenarios.bear!).toBeCloseTo(model.codeFairValue * (1156 / 1283.35) / ocf, 8);
    expect(s.scenarios.bull!).toBeCloseTo(model.codeFairValue * (1284 / 1304.49) / ocf, 8);
    expect(s.scenarios.bull!).toBeLessThan(s.crossChecks[0].perShare!);
    // A perpetuity at a 5.8-point spread moves more than half its value across the grid: provisional, not withheld.
    expect(model.sensitivity.swingPct).toBeGreaterThan(50);
    expect(modelThresholdDecision(model, "2026-12-12").confidence).toBe("provisional");
  });
  it("caps the distribution at operating cash when cover falls below one", () => {
    const model = valueEquitySnapshot(apa({ dividendYieldPct: 10 }), policy());
    const ocf = median([1156 / 1283.35, 1284 / 1304.49, 1252 / 1323.75]);
    expect(model.sectorModel!.driver.value).toBeCloseTo(ocf, 10);
    expect(model.eligibility.reasons.join(" ")).toMatch(/caps? .*operating cash|capped at operating cash/);
    expect(modelThresholdDecision(model, "2026-12-12").confidence).toBe("provisional");
  });
  it("fails closed without a distribution", () => {
    const model = valueEquitySnapshot(apa({ dividendYieldPct: null }), policy());
    expect(model.ok).toBe(false);
    expect(model.eligibility.reasons.join(" ")).toMatch(/distribution per security is required/);
  });
  it("routes a toll road labelled Infrastructure Operations and keeps it provisional on concession life", () => {
    const model = valueEquitySnapshot(tollRoad(), policy());
    expect(model.modelVersion).toBe("infra-dist-v1");
    expect(model.ok).toBe(true);
    expect(model.eligibility.reasons.join(" ")).toMatch(/Concession expiry dates are not captured/);
    expect(modelThresholdDecision(model, "2026-12-12").confidence).toBe("provisional");
  });
});

describe("report sensitivity text", () => {
  it("describes the sector sensitivity, not a DCF", () => {
    const model = valueEquitySnapshot(cba(), policy());
    const text = equitySensitivityText(model, 1);
    expect(text).toContain("### Valuation sensitivity");
    expect(text).toContain("residual income");
    expect(text).toContain("cost-of-equity and long-run growth");
    expect(text).not.toContain("DCF");
  });
});
