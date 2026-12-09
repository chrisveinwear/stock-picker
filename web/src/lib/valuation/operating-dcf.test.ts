import { describe, expect, it } from "vitest";
import { operatingCases, operatingDcf, reverseOperatingGrowth, type OperatingDcfParams } from "./operating-dcf";

const base: OperatingDcfParams = {
  basePeriod: "2024-06-30", revenue: 1000, shares: 20,
  netMargin: 0.1, terminalMargin: 0.1,
  growth: 0.04, terminalGrowth: 0.04,
  roe: 0.2, terminalRoe: 0.2, discountRate: 0.1, years: 10,
};

describe("operating company equity DCF", () => {
  it("adds net cash to equity value once and measures opening retention on matched net income", () => {
    const plain = operatingDcf(base)!;
    const cash = operatingDcf({ ...base, excessCash: 200 })!;
    expect(cash.equityValue - plain.equityValue).toBeCloseTo(200, 9);
    expect(cash.perShare - plain.perShare).toBeCloseTo(10, 9);
    // Median cash 80 vs median income 80 means no historical retention, regardless of a spike in latest income.
    const matched = operatingDcf({ ...base, netMargin: 0.2, terminalMargin: 0.2, baseCashFlow: 80, baseNetIncome: 80 })!;
    const latestOnly = operatingDcf({ ...base, netMargin: 0.2, terminalMargin: 0.2, baseCashFlow: 80 })!;
    expect(matched.perShare).toBeGreaterThan(latestOnly.perShare);
  });

  it("reconciles a sustainable-growth perpetuity to its closed form", () => {
    const f = operatingDcf(base)!;
    const dividend1 = 100 * 1.04 * (1 - 0.04 / 0.2);
    expect(f.perShare).toBeCloseTo(dividend1 / (0.1 - 0.04) / 20, 9);
    expect(f.terminalRetention).toBeCloseTo(0.2, 12);
    expect(f.schedule[0].reinvestment).toBeCloseTo(20.8, 10);
    expect(f.schedule[0].cashFlow).toBeCloseTo(dividend1, 10);
    expect(f.equityValue).toBeCloseTo(f.pvExplicit + f.pvTerminal, 10);
    expect(f.schedule.at(-1)?.periodEnd).toBe("2034-06-30");
  });

  it("applies historical reinvestment and growth financing once and retains cash deficits", () => {
    const funded = operatingDcf({ ...base, baseCashFlow: 80 })!;
    expect(funded.schedule[0].cashFlow).toBeCloseTo(83.2, 10);
    const deficit = operatingDcf({ ...base, baseCashFlow: -25 })!;
    expect(deficit.schedule[0].cashFlow).toBeCloseTo(-26, 10);
    expect(deficit.schedule.at(-1)?.cashFlow).toBeCloseTo(funded.schedule.at(-1)!.cashFlow, 8);
  });

  it("credits a structural cash surplus up to the cap, fading to terminal retention", () => {
    const surplus = operatingDcf({ ...base, growth: 0, terminalGrowth: 0, baseCashFlow: 130, baseNetIncome: 100 })!;
    expect(surplus.schedule[0].cashFlow).toBeCloseTo(130, 10);
    expect(surplus.schedule.at(-1)?.cashFlow).toBeCloseTo(100, 10);
    const capped = operatingDcf({ ...base, growth: 0, terminalGrowth: 0, baseCashFlow: 400, baseNetIncome: 100 })!;
    expect(capped.schedule[0].cashFlow).toBeCloseTo(150, 10);
  });

  it("does not charge margin recovery on the existing sales base as reinvestment", () => {
    const f = operatingDcf({ ...base, growth: 0, terminalGrowth: 0, netMargin: 0.02, terminalMargin: 0.1 })!;
    expect(f.schedule.every(y => y.reinvestment === 0)).toBe(true);
    expect(f.schedule.every(y => y.cashFlow > 0)).toBe(true);
  });

  it("prorates cash once for an in-progress year, then discounts each future payment from the valuation date", () => {
    const params = { ...base, growth: 0, terminalGrowth: 0, asOf: "2025-01-01T13:00:00Z" };
    const f = operatingDcf(params)!;
    const remaining = (Date.parse("2025-06-30") - Date.parse("2025-01-01")) / (365 * 86400000);
    expect(f.schedule[0].cashFlow).toBeCloseTo(100, 10);
    expect(f.schedule[0].remainingFraction).toBeCloseTo(remaining, 12);
    expect(f.schedule[0].presentValue).toBeCloseTo(100 * remaining / (1.1 ** remaining), 9);
    expect(f.schedule[1].remainingFraction).toBe(1);
    expect(f.schedule[1].discountFactor).toBeCloseTo(1 / 1.1 ** (1 + remaining), 12);
  });

  it("omits fully elapsed cash and retains the original forecast period", () => {
    const f = operatingDcf({ ...base, asOf: "2025-06-30" })!;
    expect(f.schedule).toHaveLength(9);
    expect(f.schedule[0].year).toBe(2);
    expect(f.schedule[0].remainingFraction).toBe(1);
  });

  it("excludes economically undefined terminal cases without substituting a spread", () => {
    expect(operatingDcf({ ...base, discountRate: 0.04 })).toBeNull();
    expect(operatingDcf({ ...base, terminalRoe: 0.04 })).toBeNull();
    const s = operatingCases({ ...base, discountRate: 0.045 })!;
    expect(s.grid.some(cell => cell.perShare === null)).toBe(true);
    expect(s.bull).toBeNull();
    expect(s.base.perShare).toBeGreaterThan(0);
    expect(s.ivHigh).toBeGreaterThanOrEqual(s.base.perShare);
  });

  it("uses supplied operating stresses and reports limited liability for a negative downside", () => {
    // A persistent cash deficit with thin terminal returns drives part of the stress grid below zero.
    const s = operatingCases({ ...base, terminalRoe: 0.06, baseCashFlow: -100, marginRange: { low: 0.02, high: 0.18 },
      roeRange: { low: 0.005, high: 0.4 }, growthRange: { low: 0.03, high: 0.12 } })!;
    expect(s.bear?.schedule[0].netMargin).toBe(0.02);
    expect(s.bull?.schedule[0].netMargin).toBe(0.18);
    expect(s.ivLow).toBe(0);
    expect(s.grid.every(cell => cell.perShare == null || cell.perShare >= 0)).toBe(true);
    const losses = operatingCases({ ...base, baseCashFlow: 80, marginRange: {low:-0.1,high:0.15} })!;
    expect(losses.bear?.schedule[0].cashFlow).toBeLessThan(0);
    expect(losses.bear?.schedule[0].netMargin).toBe(-0.1);
  });

  it("reprices a reverse solution and reports boundary or ambiguous cases honestly", () => {
    const params = { ...base, roe: 0.35, terminalRoe: 0.2 };
    const price = operatingDcf({ ...params, growth: 0.0737 })!.perShare;
    const r = reverseOperatingGrowth(price, params);
    expect(r.status).toBe("solved");
    expect(r.growth).toBeCloseTo(0.0737, 9);
    expect(operatingDcf({ ...params, growth: r.growth! })?.perShare).toBeCloseTo(price, 9);
    expect(reverseOperatingGrowth(1e12, params)).toMatchObject({ status: "outside-range", growth: null });
    // At a low initial ROE, incremental funding eventually outweighs earnings growth.
    // Both a declining business and an aggressively expanding one can reprice to 30.
    expect(reverseOperatingGrowth(30, { ...base, roe: 0.02 }).status).toBe("ambiguous");
  });

  it("rejects missing shares, invalid dates, future base periods and unsupported signed profits", () => {
    for (const invalid of [{ shares: 0 }, { roe: NaN }, { basePeriod: "2024-02-30" },
      { asOf: "2024-05-31" }, { baseCashFlow: Infinity }, { terminalMargin: 0 }]) {
      expect(operatingDcf({ ...base, ...invalid })).toBeNull();
    }
  });
});
