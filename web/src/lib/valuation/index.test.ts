import { describe, expect, it } from "vitest";
import { emptyFinancialYear, type FinancialYear } from "../yahoo-finance";
import { DEFAULTS, type AssumptionKey, type ResolvedAssumptions, type Tagged } from "./assumptions";
import type { BetaEvidence } from "./beta-check";
import type { IssuerFiling } from "./filings";
import type { EquityObservations } from "./inputs";
import { MODEL_TEMPLATE, MODEL_VERSION } from "./model-template";
import { startingMargin, underlyingMargins, valueEquitySnapshot } from "./index";

const asOf = "2026-11-30T05:30:00.000Z";
const policy = (overrides: Partial<Record<AssumptionKey, number>> = {}) => Object.fromEntries(Object.entries(DEFAULTS).map(([k, value]) =>
  [k, k in overrides ? { value: overrides[k as AssumptionKey]!, source: "ticker" } : { value, source: "default" }])) as Record<AssumptionKey, Tagged> as ResolvedAssumptions;

type YearSpec = { revenue: number; margin: number; cash?: number; tax?: number; pretax?: number };
/** A steady business: 20% return on equity, cash conversion of 80% of profit unless stated. */
function years(specs: YearSpec[], lastYear = 2026): FinancialYear[] {
  return specs.map((s, i) => {
    const netIncome = s.revenue * s.margin, normal = s.revenue * 0.1;
    const pretaxIncome = s.pretax ?? netIncome / 0.7;
    const operatingCashFlow = (s.cash ?? 0.8) * normal + 0.4 * normal;
    const fields = { totalRevenue: s.revenue, netIncome, pretaxIncome, taxProvision: s.tax ?? pretaxIncome * 0.3,
      operatingCashFlow, capitalExpenditure: -0.4 * normal, stockholdersEquity: normal * 5, totalDebt: 0, cashAndCashEquivalents: 0 };
    return { ...emptyFinancialYear(`${lastYear - specs.length + 1 + i}-06-30`), ...fields,
      fieldCurrencies: Object.fromEntries(Object.keys(fields).map(k => [k, "AUD"])) };
  });
}
const steady = (n = 5, growth = 0.05, margin = 0.1) => years(Array.from({ length: n }, (_, i) => ({ revenue: 1000 * (1 + growth) ** i, margin })));

function snapshot(history: FinancialYear[], extra: Partial<EquityObservations> = {}, beta: number | null = 1): EquityObservations {
  return { ticker: "TEST.AX", asOf, history, filings: [], fx: null,
    fundamentals: { ticker: "TEST.AX", priceCurrency: "AUD", financialCurrency: "AUD", price: 8, priceAsOf: asOf, sharesOutstanding: 100,
      beta, quoteType: "EQUITY", sector: "Industrials", industry: "Specialty Business Services" },
    ...extra } as EquityObservations;
}
const value = (history: FinancialYear[], extra: Partial<EquityObservations> = {}, overrides: Partial<Record<AssumptionKey, number>> = {}, beta: number | null = 1) =>
  valueEquitySnapshot(snapshot(history, extra, beta), policy(overrides));

/** Sixty monthly returns whose regression on the market has the given slope and standard error. */
function regression(beta: number, se: number): BetaEvidence {
  const stock = [], market = [];
  let s = 100, k = 100;
  const n = 60, c = se * Math.sqrt((n - 2) * 0.025 ** 2);
  for (let i = n; i >= 0; i--) {
    const o = 2026 * 12 + 10 - 1 - i;
    const month = `${Math.floor(o / 12)}-${String(o % 12 + 1).padStart(2, "0")}`;
    if (i < n) { const j = n - i - 1, x = j % 2 ? 0.03 : -0.02; k *= 1 + x; s *= 1 + beta * x + c * (j % 4 < 2 ? 1 : -1); }
    stock.push({ month, adjusted: s }); market.push({ month, adjusted: k });
  }
  return { benchmark: "STW.AX", currency: "AUD", stock, market };
}

describe("underlyingMargins", () => {
  const row = (date: string, totalRevenue: number, netIncome: number, pretaxIncome: number, taxProvision: number) =>
    ({ date, totalRevenue, netIncome, pretaxIncome, taxProvision });
  const normal = [row("2023", 1000, 70, 100, 30), row("2024", 1000, 77, 110, 33)];

  it("leaves ordinary years on statutory earnings", () => {
    expect(underlyingMargins(normal, 0.3)).toEqual([
      { date: "2023", statutory: 0.07, margin: 0.07, adjusted: false }, { date: "2024", statutory: 0.077, margin: 0.077, adjusted: false }]);
  });

  it("rebuilds an impairment year from the tax paid, capped at the median of the other years", () => {
    // Pre-tax profit 40 after a 70 non-deductible write-down, tax still 33: effective rate 82.5%.
    const [, , hit] = underlyingMargins([...normal, row("2025", 1000, 7, 40, 33)], 0.3);
    expect(hit).toMatchObject({ statutory: 0.007, adjusted: true });
    // Tax of 33 at 30% implies 77 of earnings; the cap is the median of the other years, 7.35%.
    expect(hit.margin).toBeCloseTo(0.0735, 12);
    const uncapped = underlyingMargins([row("2023", 1000, 90, 128, 38), row("2024", 1000, 90, 128, 38), row("2025", 1000, 7, 40, 33)], 0.3)[2];
    expect(uncapped.margin).toBeCloseTo(0.077, 12);
  });

  it("phases the adjustment in, so no single tax ratio switches it on", () => {
    const at = (effective: number) => underlyingMargins([...normal, row("2025", 1000, 100 * (1 - effective), 100, 100 * effective)], 0.3)[2];
    expect(at(0.3).adjusted).toBe(false);
    expect(at(0.375).adjusted).toBe(false); // 1.25 x the usual rate: weight zero
    const low = at(0.39), mid = at(0.45), high = at(0.52);
    expect(low.margin - low.statutory).toBeGreaterThan(0);
    expect(low.margin - low.statutory).toBeLessThan(0.003);
    expect(mid.margin).toBeGreaterThan(low.margin);
    expect(high.margin).toBeGreaterThanOrEqual(mid.margin);
    // Never above the statutory margin of a profitable normal year, never below statutory.
    for (const y of [low, mid, high]) { expect(y.margin).toBeLessThanOrEqual(0.0735 + 1e-12); expect(y.margin).toBeGreaterThanOrEqual(y.statutory); }
  });

  it("does not adjust a loss with a tax credit, a missing tax line or an unusable tax rate", () => {
    expect(underlyingMargins([...normal, row("2025", 1000, -50, -70, -20)], 0.3)[2].adjusted).toBe(false);
    expect(underlyingMargins([...normal, { ...row("2025", 1000, 7, 40, 33), taxProvision: null as never }], 0.3)[2].adjusted).toBe(false);
    expect(underlyingMargins([...normal, row("2025", 1000, 7, 40, 33)], 0)[2].adjusted).toBe(false);
    // With no other year there is no ceiling, so nothing is rebuilt.
    expect(underlyingMargins([row("2025", 1000, 7, 40, 33)], 0.3)[0].adjusted).toBe(false);
  });
});

describe("startingMargin", () => {
  it("uses the latest margin at or above the target", () => {
    expect(startingMargin(0.12, 0.1)).toBe(0.12);
    expect(startingMargin(0.1, 0.1)).toBe(0.1);
    expect(startingMargin(0.05, null)).toBe(0.05);
  });

  it("is continuous below the target: halfway back, and half the target for a loss", () => {
    expect(startingMargin(0.06, 0.1)).toBeCloseTo(0.08, 12);
    expect(startingMargin(0, 0.1)).toBeCloseTo(0.05, 12);
    expect(startingMargin(-0.2, 0.1)).toBeCloseTo(0.05, 12);
    // No cliff anywhere: a small move in the latest margin is a smaller move in the start.
    for (let m = -0.02; m < 0.12; m += 0.001) {
      const step = startingMargin(m + 0.001, 0.1) - startingMargin(m, 0.1);
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThanOrEqual(0.001 + 1e-12);
    }
  });
});

describe("share issuance break (dcf-v7)", () => {
  // Today's 100 shares against earlier share counts.
  const withShares = (counts: number[]) => steady(counts.length).map((y, i) => ({ ...y, ordinarySharesNumber: counts[i] }));

  it("sets aside cash-flow years from before a share issuance of more than 20%", () => {
    const model = value(withShares([70, 70, 72, 100, 100]));
    expect(model.ok).toBe(true);
    expect(model.baseBasis).toContain("across 2025-06-30, 2026-06-30");
    expect(model.baseBasis).not.toContain("2024-06-30");
    expect(model.warnings.join(" ")).toMatch(/risen 43% since 2022-06-30, 2023-06-30, 2024-06-30/);
  });

  it("abstains when fewer than two comparable years remain", () => {
    const model = value(withShares([70, 70, 70, 70, 100]));
    expect(model.eligibility.eligible).toBe(false);
    expect(model.eligibility.reasons.join(" ")).toMatch(/since a share issuance of more than 20%/);
  });

  it("keeps every year when issuance is 20% or less", () => {
    const model = value(withShares([84, 90, 95, 98, 100]));
    expect(model.baseBasis).toContain("2022-06-30");
    expect(model.warnings.join(" ")).not.toMatch(/set aside as incomparable/);
  });
});

describe("valueEquitySnapshot", () => {
  const base = value(steady());

  it("values a steady business and keeps the eligibility shape the alerts read", () => {
    expect(base.modelVersion).toBe(MODEL_VERSION);
    expect(MODEL_VERSION).toBe("dcf-v7");
    expect(base.ok).toBe(true);
    expect(base.eligibility).toEqual({ eligible: true, reasons: [], notes: expect.any(Array) });
    expect(base.codeFairValue).toBeGreaterThan(0);
    expect(base.startingNetMargin).toBeCloseTo(0.1, 12);
    expect(base.assumptions.targetNetMargin.value).toBeCloseTo(0.1, 12);
    expect(base.stage1Growth).toBeCloseTo(0.05, 12);
    expect(base.forecast!.equityValue).toBeCloseTo(base.forecast!.pvExplicit + base.forecast!.pvTerminal + base.forecast!.excessCash, 8);
    // Every advisory note is also shown as a warning.
    for (const note of base.eligibility.notes) expect(base.warnings).toContain(note);
  });

  it("keeps the cash earned since the balance date and says dividends are not deducted", () => {
    expect(base.forecast!.pvStub).toBeGreaterThan(0);
    expect(base.forecast!.schedule[0].remainingFraction).toBeLessThan(1);
    expect(base.eligibility.notes).toContain("Cash generated since the balance date is counted at face value. Dividends paid since that date are not deducted.");
  });

  it("sets the target margin from the last three years, so an older year cannot move it", () => {
    const recent = [{ revenue: 1100, margin: 0.1 }, { revenue: 1150, margin: 0.1 }, { revenue: 1200, margin: 0.1 }];
    const rich = value(years([{ revenue: 1000, margin: 0.3 }, { revenue: 1050, margin: 0.3 }, ...recent]));
    const poor = value(years([{ revenue: 1000, margin: 0.02 }, { revenue: 1050, margin: 0.02 }, ...recent]));
    expect(rich.assumptions.targetNetMargin.value).toBeCloseTo(0.1, 12);
    expect(poor.assumptions.targetNetMargin.value).toBeCloseTo(0.1, 12);
    expect(rich.startingNetMargin).toBeCloseTo(poor.startingNetMargin, 12);
  });

  it("does not let a dropped prior-year revenue figure change the target margin", () => {
    const full = steady().map((y, i, all) => i === all.length - 1 ? { ...y, netIncome: y.totalRevenue! * 0.15 } : y);
    const dropped = full.map((y, i) => i === 1 ? { ...y, totalRevenue: null } : y);
    expect(value(dropped).assumptions.targetNetMargin.value).toBeCloseTo(value(full).assumptions.targetNetMargin.value, 12);
  });

  it("starts a depressed year partway back and fades to the target, with no cliff", () => {
    const dip = (margin: number) => value(years([{ revenue: 1000, margin: 0.1 }, { revenue: 1050, margin: 0.1 }, { revenue: 1100, margin: 0.1 },
      { revenue: 1150, margin: 0.1 }, { revenue: 1200, margin }]));
    const hit = dip(0.04);
    expect(hit.assumptions.targetNetMargin.value).toBeCloseTo(0.1, 12);
    expect(hit.startingNetMargin).toBeCloseTo(0.07, 12);
    expect(hit.forecast!.schedule.find(y => y.year === MODEL_TEMPLATE.marginFadeYears + 1)!.netMargin).toBeCloseTo(0.1, 12);
    expect(hit.warnings.join(" ")).toContain("reaches the target in 3 years");
    // Fair value moves smoothly with the latest margin across the whole range.
    const margins = [0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.09, 0.1];
    const fairs = margins.map(m => dip(m).codeFairValue);
    for (let i = 1; i < fairs.length; i++) {
      expect(fairs[i]).toBeGreaterThanOrEqual(fairs[i - 1]);
      expect(fairs[i] / fairs[i - 1] - 1).toBeLessThan(0.06);
    }
  });

  it("uses tax-implied earnings for an impairment year in the margin, return and quality tier", () => {
    const normalYear = (revenue: number) => ({ revenue, margin: 0.1 });
    const impaired = value(years([normalYear(1000), normalYear(1050), normalYear(1100), normalYear(1150),
      // A non-deductible write-down: the tax charge stays at the level of a normal year.
      { revenue: 1200, margin: 0.01, pretax: 60, tax: 1200 * 0.1 / 0.7 * 0.3 }]));
    const clean = value(years([normalYear(1000), normalYear(1050), normalYear(1100), normalYear(1150), normalYear(1200)]));
    expect(impaired.marginHistory.at(-1)).toMatchObject({ adjusted: true, statutory: expect.closeTo(0.01, 10), margin: expect.closeTo(0.1, 10) });
    expect(impaired.startingNetMargin).toBeCloseTo(clean.startingNetMargin, 10);
    expect(impaired.qualityTier).toBe(clean.qualityTier);
    expect(impaired.codeFairValue).toBeCloseTo(clean.codeFairValue, 6);
    expect(impaired.warnings.join(" ")).toContain("tax-implied earnings");
  });

  it("judges quality on the multi-year record, not the trailing figures", () => {
    const withTrailing = value(steady(), { fundamentals: { ...snapshot(steady()).fundamentals!, returnOnEquityPct: 1, profitMarginsPct: 0.5 } });
    expect(withTrailing.qualityTier).toBe(base.qualityTier);
  });

  it("weights growth from one or two observations toward the default", () => {
    const fast = (n: number) => value(steady(n, 0.12));
    const needed = MODEL_TEMPLATE.minGrowthObservations;
    expect(fast(2).stage1Growth).toBeCloseTo((1 * 0.12 + (needed - 1) * DEFAULTS.stage1Growth) / needed, 10);
    expect(fast(3).stage1Growth).toBeCloseTo((2 * 0.12 + (needed - 2) * DEFAULTS.stage1Growth) / needed, 10);
    expect(fast(4).stage1Growth).toBeCloseTo(Math.min(0.12, DEFAULTS.stage1GrowthMax), 10);
    expect(fast(2).eligibility.notes).toContain("Stage-1 growth rests on 1 annual observation and is weighted toward the default.");
    expect(fast(4).eligibility.notes.join(" ")).not.toContain("Stage-1 growth rests on");
    expect(fast(2).driverDiagnostics.growth.reason).toContain("Only 1 annual growth observation(s) exist");
  });

  it("clamps growth and beta to policy bounds and honours explicit overrides", () => {
    expect(value(steady(5, 0.4)).stage1Growth).toBe(DEFAULTS.stage1GrowthMax);
    expect(value(steady(5, -0.2)).stage1Growth).toBe(DEFAULTS.stage1GrowthMin);
    expect(value(steady(5, 0.4), {}, { stage1Growth: 0.02 }).stage1Growth).toBe(0.02);
    const low = value(steady(), {}, {}, 0.1);
    expect(low.inputsProvenance.beta.value).toBe(DEFAULTS.betaFloor);
    expect(low.discountRate).toBeGreaterThanOrEqual(DEFAULTS.discountRateFloor);
    expect(value(steady(), {}, {}, 9).inputsProvenance.beta.value).toBe(DEFAULTS.betaCap);
  });

  it("shrinks a regression beta toward 1 by its precision and falls back to the provider beta", () => {
    const precise = value(steady(), { betaEvidence: regression(1.6, 0.05) }, {}, 0.3);
    const noisy = value(steady(), { betaEvidence: regression(1.6, 0.6) }, {}, 0.3);
    const prior = MODEL_TEMPLATE.betaPrior.standardDeviation ** 2;
    expect(precise.driverDiagnostics.beta).toMatchObject({ basis: "regression" });
    expect(precise.inputsProvenance.beta.value).toBeCloseTo(1 + 0.6 * prior / (prior + 0.05 ** 2), 3);
    expect(noisy.inputsProvenance.beta.value).toBeCloseTo(1 + 0.6 * prior / (prior + 0.6 ** 2), 3);
    expect(noisy.discountRate).toBeLessThan(precise.discountRate);
    // Without regression evidence the provider beta is Blume-adjusted and the reader is told.
    const provider = value(steady(), {}, {}, 1.6);
    expect(provider.inputsProvenance.beta.value).toBeCloseTo(1.4, 10);
    expect(provider.eligibility.notes).toContain("The 60-month market regression is unavailable, so the provider beta is used with the Blume adjustment.");
    expect(provider.eligibility.eligible).toBe(true);
    // No beta at all remains a blocker.
    const missing = value(steady(), {}, {}, null);
    expect(missing.eligibility.reasons).toContain("Beta is missing and uses an assumed value of 1.");
    expect(missing.eligibility.eligible).toBe(false);
  });

  it("gates on the rate and terminal-growth grid only and reports operating scenarios separately", () => {
    const s = base.sensitivity;
    const cells = base.grid.map(cell => cell.perShare!);
    expect(s.gridLow).toBe(Math.min(...cells));
    expect(s.gridHigh).toBe(Math.max(...cells));
    expect([base.codeIvLow, base.codeIvHigh, s.ivLow, s.ivHigh]).toEqual([s.gridLow, s.gridHigh, s.gridLow, s.gridHigh]);
    expect(s.swingPct).toBeCloseTo(100 * (s.gridHigh - s.gridLow) / base.codeFairValue, 10);
    expect(s.scenarioLow).toBe(base.scenarios!.bear!.perShare);
    expect(s.scenarioHigh).toBe(base.scenarios!.bull!.perShare);
    expect(s.scenarioSwingPct).toBeCloseTo(100 * (s.scenarioHigh - s.scenarioLow) / base.codeFairValue, 10);
    expect(s.swingPct).toBeLessThanOrEqual(MODEL_TEMPLATE.sensitivity.lowConfidenceSwingPct);
    expect(s.lowConfidence).toBe(false);

    // Volatile operations widen the scenarios but do not trip the gate.
    const volatile = value(years([{ revenue: 1000, margin: 0.04 }, { revenue: 1300, margin: 0.16 }, { revenue: 1250, margin: 0.05 },
      { revenue: 1500, margin: 0.15 }, { revenue: 1550, margin: 0.1 }]));
    expect(volatile.sensitivity.scenarioSwingPct).toBeGreaterThan(base.sensitivity.scenarioSwingPct);
    expect(volatile.eligibility.reasons.join(" ")).not.toContain("sensitivity spans");

    // A terminal growth rate close to the discount rate does.
    const fragile = value(steady(), {}, { terminalGrowth: 0.055 });
    expect(fragile.sensitivity.swingPct).toBeGreaterThan(MODEL_TEMPLATE.sensitivity.lowConfidenceSwingPct);
    expect(fragile.sensitivity.lowConfidence).toBe(true);
    expect(fragile.eligibility.eligible).toBe(false);
    expect(fragile.eligibility.reasons).toContain(
      `Discount-rate and terminal-growth sensitivity spans ${fragile.sensitivity.swingPct.toFixed(0)}% of the base value, above the 50% limit.`);
  });

  it("never publishes an entry price above fair value", () => {
    // Cost of equity below the 10% hurdle: the hurdle lowers the entry price.
    expect(base.discountRate).toBeLessThan(base.requiredReturnCheck.rate);
    expect(base.requiredReturnCheck.maximumEntryPrice!).toBeLessThan(base.codeFairValue);
    expect(base.requiredReturnCheck.cappedAtFairValue).toBe(false);
    expect(base.requiredReturnCheck.maximumEntryPrice).toBe(base.requiredReturnCheck.valueAtRequiredReturn);
    // Cost of equity above the hurdle: the entry price stops at fair value.
    const risky = value(steady(), {}, {}, 2.2);
    expect(risky.discountRate).toBeGreaterThan(risky.requiredReturnCheck.rate);
    expect(risky.requiredReturnCheck.valueAtRequiredReturn!).toBeGreaterThan(risky.codeFairValue);
    expect(risky.requiredReturnCheck.maximumEntryPrice).toBe(risky.codeFairValue);
    expect(risky.requiredReturnCheck.cappedAtFairValue).toBe(true);
  });

  it("treats a missing filing bridge as a confidence note, not a blocker", () => {
    expect(base.eligibility.eligible).toBe(true);
    expect(base.eligibility.notes.join(" ")).toMatch(/filing|filed/i);
    expect(base.eligibility.reasons.join(" ")).not.toMatch(/filing|filed/i);
  });

  it("does not credit cash above earnings when the base is not net of lease payments", () => {
    const generous = value(years(Array.from({ length: 5 }, (_, i) => ({ revenue: 1000 * 1.05 ** i, margin: 0.1, cash: 1.4 }))));
    expect(generous.forecast!.conversionGap).toBe(0);
    expect(generous.codeFairValue).toBeCloseTo(value(years(Array.from({ length: 5 }, (_, i) => ({ revenue: 1000 * 1.05 ** i, margin: 0.1, cash: 1 - generousRetention(generous) })))).codeFairValue, 6);
    // Weak conversion is still charged.
    const weak = value(years(Array.from({ length: 5 }, (_, i) => ({ revenue: 1000 * 1.05 ** i, margin: 0.1, cash: 0.5 }))));
    expect(weak.forecast!.conversionGap).toBeGreaterThan(0);
    expect(weak.codeFairValue).toBeLessThan(generous.codeFairValue);
  });

  it("deducts filed lease payments, estimates them for earlier years and then credits a release", () => {
    const history = years(Array.from({ length: 5 }, (_, i) => ({ revenue: 1000 * 1.05 ** i, margin: 0.1, cash: 1.6 })));
    const last = history.at(-1)!;
    const filing = { ticker: "TEST.AX", issuer: "Test Limited", publishedAt: "2026-08-20", currency: "AUD", scale: 1,
      url: "https://example.com/annual-report", reference: "Consolidated cash flow statement.",
      periods: [{ start: "2025-07-01", end: "2026-06-30", facts: { leasePrincipal: -last.totalRevenue! * 0.03, financingInterest: -last.totalRevenue! * 0.01 } }] } as unknown as IssuerFiling;
    const plain = value(history);
    const leased = value(history, { filings: [filing] });
    const bridge = leased.cashFlowBridge;
    expect(bridge.at(-1)).toMatchObject({ leaseAdjustment: "filed", financingAdjustments: expect.closeTo(-last.totalRevenue! * 0.04, 6) });
    expect(bridge[0]).toMatchObject({ leaseAdjustment: "estimated", financingAdjustments: expect.closeTo(-history[0].totalRevenue! * 0.04, 6) });
    expect(bridge[0].cashFlow).toBeCloseTo(history[0].operatingCashFlow! + history[0].capitalExpenditure! - history[0].totalRevenue! * 0.04, 6);
    expect(leased.baseOwnerEarnings).toBeLessThan(plain.baseOwnerEarnings);
    expect(leased.baseBasis).toMatch(/lease/i);
    // On the lease-adjusted base the remaining surplus over earnings is credited; on the raw base it is not.
    expect(plain.forecast!.conversionGap).toBe(0);
    expect(leased.forecast!.conversionGap).toBeLessThan(0);
  });

  it("fails closed on a loss-making record, an excluded sector and a missing sector", () => {
    const losses = value(years(Array.from({ length: 5 }, (_, i) => ({ revenue: 1000 + 50 * i, margin: -0.05 }))));
    expect(losses.ok).toBe(false);
    expect(losses.codeFairValue).toBe(0);
    expect(losses.eligibility.eligible).toBe(false);
    // Banks and insurers now have a sector model; other financials still abstain.
    const broker = value(steady(), { fundamentals: { ...snapshot(steady()).fundamentals!, sector: "Financial Services", industry: "Capital Markets" } });
    expect(broker.eligibility.reasons).toContain("Financial institutions require distributable-capital or residual-income valuation.");
    expect(broker.ok).toBe(false);
    const miner = value(steady(), { fundamentals: { ...snapshot(steady()).fundamentals!, sector: "Basic Materials", industry: "Gold" } });
    expect(miner.ok).toBe(false);
    expect(miner.eligibility.notes.join(" ")).toMatch(/incentive price/);
    const unknown = value(steady(), { fundamentals: { ...snapshot(steady()).fundamentals!, sector: null, industry: null } });
    expect(unknown.eligibility.reasons).toContain("Sector classification unavailable for this snapshot.");
  });
});

/** Retention the model requires for the valued growth and return: cash at this rate adds nothing. */
function generousRetention(model: ReturnType<typeof valueEquitySnapshot>) {
  const first = model.forecast!.schedule[0];
  return first.reinvestment / (first.cashFlow + first.reinvestment);
}
