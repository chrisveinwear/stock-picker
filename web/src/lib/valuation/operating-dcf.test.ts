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
    // Cash arrives through each year, so the growing perpetuity is worth half a year's return more
    // than the year-end closed form.
    expect(f.perShare).toBeCloseTo(dividend1 / (0.1 - 0.04) / 20 * Math.sqrt(1.1), 9);
    expect(f.terminalRetention).toBeCloseTo(0.2, 12);
    expect(f.schedule[0].reinvestment).toBeCloseTo(20.8, 10);
    expect(f.schedule[0].cashFlow).toBeCloseTo(dividend1, 10);
    expect(f.schedule[0].discountFactor).toBeCloseTo(1.1 ** -0.5, 12);
    expect(f.pvStub).toBe(0);
    expect(f.equityValue).toBeCloseTo(f.pvExplicit + f.pvTerminal, 10);
    expect(f.schedule.at(-1)?.periodEnd).toBe("2034-06-30");
  });

  it("applies historical reinvestment once and caps the charge for over-investment like a cash release", () => {
    // Observed retention of 20% equals what 4% growth at a 20% return requires: nothing is added.
    const funded = operatingDcf({ ...base, baseCashFlow: 80 })!;
    expect(funded.conversionGap).toBeCloseTo(0, 12);
    expect(funded.schedule[0].cashFlow).toBeCloseTo(83.2, 10);
    // Retention 30 points above the model is charged in full in year one and fades out.
    const heavy = operatingDcf({ ...base, baseCashFlow: 50 })!;
    expect(heavy.conversionGap).toBeCloseTo(0.3, 12);
    expect(heavy.schedule[0].cashFlow).toBeCloseTo(104 - 20.8 - 0.3 * 104, 10);
    expect(heavy.schedule.at(-1)?.cashFlow).toBeCloseTo(funded.schedule.at(-1)!.cashFlow, 8);
    // Beyond the cap the charge stops at half of income, the same limit as a release.
    const deficit = operatingDcf({ ...base, baseCashFlow: -25 })!;
    expect(deficit.conversionGap).toBe(0.5);
    expect(deficit.schedule[0].cashFlow).toBeCloseTo(104 - 20.8 - 52, 10);
  });

  it("credits a structural cash surplus up to the cap, fading to terminal retention", () => {
    const surplus = operatingDcf({ ...base, growth: 0, terminalGrowth: 0, baseCashFlow: 130, baseNetIncome: 100 })!;
    expect(surplus.schedule[0].cashFlow).toBeCloseTo(130, 10);
    expect(surplus.schedule.at(-1)?.cashFlow).toBeCloseTo(100, 10);
    const capped = operatingDcf({ ...base, growth: 0, terminalGrowth: 0, baseCashFlow: 400, baseNetIncome: 100 })!;
    expect(capped.schedule[0].cashFlow).toBeCloseTo(150, 10);
  });

  it("treats a release and over-investment of the same size as mirror images", () => {
    const flat = { ...base, growth: 0, terminalGrowth: 0, baseNetIncome: 100 };
    const release = operatingDcf({ ...flat, baseCashFlow: 130 })!;
    const charge = operatingDcf({ ...flat, baseCashFlow: 70 })!;
    const neutral = operatingDcf({ ...flat, baseCashFlow: 100 })!;
    expect(release.conversionGap).toBeCloseTo(-charge.conversionGap, 12);
    expect(release.equityValue - neutral.equityValue).toBeCloseTo(neutral.equityValue - charge.equityValue, 8);
  });

  it("does not credit cash above the model when the base is not net of lease payments", () => {
    const flat = { ...base, growth: 0, terminalGrowth: 0, baseCashFlow: 130, baseNetIncome: 100 };
    const unadjusted = operatingDcf({ ...flat, creditCashRelease: false })!;
    expect(unadjusted.conversionGap).toBe(0);
    expect(unadjusted.schedule[0].cashFlow).toBeCloseTo(100, 10);
    // A shortfall is still charged on an unadjusted base.
    expect(operatingDcf({ ...flat, baseCashFlow: 70, creditCashRelease: false })!.schedule[0].cashFlow).toBeCloseTo(70, 10);
  });

  it("moves the margin from start to target over the fade period, not the whole horizon", () => {
    const f = operatingDcf({ ...base, growth: 0, terminalGrowth: 0, netMargin: 0.04, terminalMargin: 0.1 })!;
    expect(f.schedule.slice(0, 5).map(y => +y.netMargin.toFixed(6))).toEqual([0.04, 0.06, 0.08, 0.1, 0.1]);
    const slow = operatingDcf({ ...base, growth: 0, terminalGrowth: 0, netMargin: 0.04, terminalMargin: 0.1, marginFadeYears: 9 })!;
    expect(slow.schedule[1].netMargin).toBeCloseTo(0.04 + 0.06 / 9, 12);
    expect(f.perShare).toBeGreaterThan(slow.perShare);
  });

  it("does not charge margin recovery on the existing sales base as reinvestment", () => {
    const f = operatingDcf({ ...base, growth: 0, terminalGrowth: 0, netMargin: 0.02, terminalMargin: 0.1 })!;
    expect(f.schedule.every(y => y.reinvestment === 0)).toBe(true);
    expect(f.schedule.every(y => y.cashFlow > 0)).toBe(true);
  });

  it("keeps the cash earned since the balance date and discounts the rest from the middle of each period", () => {
    const params = { ...base, growth: 0, terminalGrowth: 0, asOf: "2025-01-01T13:00:00Z" };
    const f = operatingDcf(params)!;
    const remaining = (Date.parse("2025-06-30") - Date.parse("2025-01-01")) / (365 * 86400000);
    expect(f.schedule[0].cashFlow).toBeCloseTo(100, 10);
    expect(f.schedule[0].remainingFraction).toBeCloseTo(remaining, 12);
    // The elapsed part of the year is kept at face value; the rest is discounted from its midpoint.
    expect(f.pvStub).toBeCloseTo(100 * (1 - remaining), 9);
    expect(f.schedule[0].presentValue).toBeCloseTo(100 * remaining / (1.1 ** (remaining / 2)), 9);
    expect(f.schedule[1].remainingFraction).toBe(1);
    expect(f.schedule[1].discountFactor).toBeCloseTo(1 / 1.1 ** (0.5 + remaining), 12);
    expect(f.pvTerminal).toBeCloseTo(f.terminalValue / 1.1 ** (9.5 - (1 - remaining)), 6);
    expect(f.pvExplicit).toBeCloseTo(f.pvStub + f.schedule.reduce((sum, y) => sum + y.presentValue, 0), 9);
    // A level cash stream is worth more with the stub and mid-period timing than under year-end timing.
    const yearEnd = f.schedule.reduce((sum, y) => sum + y.cashFlow * y.remainingFraction / 1.1 ** (y.year - (1 - remaining)), 0)
      + f.terminalValue / 1.1 ** (10 - (1 - remaining));
    expect(f.equityValue / yearEnd - 1).toBeGreaterThan(0.04);
    expect(f.equityValue / yearEnd - 1).toBeLessThan(0.12);
  });

  it("counts a fully elapsed year as earned cash and retains the original forecast period", () => {
    const f = operatingDcf({ ...base, asOf: "2025-06-30" })!;
    expect(f.schedule).toHaveLength(9);
    expect(f.schedule[0].year).toBe(2);
    expect(f.schedule[0].remainingFraction).toBe(1);
    expect(f.pvStub).toBeCloseTo(83.2, 10);
  });

  it("excludes economically undefined terminal cases without substituting a spread", () => {
    expect(operatingDcf({ ...base, discountRate: 0.04 })).toBeNull();
    expect(operatingDcf({ ...base, terminalRoe: 0.04 })).toBeNull();
    const s = operatingCases({ ...base, discountRate: 0.045 })!;
    expect(s.grid.some(cell => cell.perShare === null)).toBe(true);
    // The bull case runs at the base rate, so an undefined grid corner no longer removes it.
    expect(s.bull).not.toBeNull();
    expect(s.base.perShare).toBeGreaterThan(0);
    expect(s.ivHigh).toBeGreaterThanOrEqual(s.base.perShare);
    expect(operatingCases({ ...base, roeRange: { low: -0.1, high: 0.3 } })!.bear).toBeNull();
  });

  it("reports the rate grid and the operating scenarios as separate ranges", () => {
    const s = operatingCases({ ...base, growthRange: { low: 0.01, high: 0.07 }, marginRange: { low: 0.07, high: 0.12 },
      roeRange: { low: 0.15, high: 0.25 } })!;
    // Scenarios stress operations only: same discount factors as the base case.
    expect(s.bear!.schedule[0].discountFactor).toBe(s.base.schedule[0].discountFactor);
    expect(s.bull!.schedule.at(-1)!.discountFactor).toBe(s.base.schedule.at(-1)!.discountFactor);
    // Both the start and the target margin are stressed, so the bear case does not recover in three years.
    expect(s.bear!.schedule.at(-1)!.netMargin).toBeCloseTo(0.07, 12);
    expect(s.bull!.schedule.at(-1)!.netMargin).toBeCloseTo(0.12, 12);
    const cells = s.grid.map(cell => cell.perShare!);
    expect(s.gridRange).toEqual({ low: Math.min(...cells), high: Math.max(...cells) });
    expect(s.scenarioRange).toEqual({ low: s.bear!.perShare, high: s.bull!.perShare });
    expect(s.gridRange.low).toBeLessThan(s.base.perShare);
    expect(s.ivLow).toBe(Math.min(s.gridRange.low, s.scenarioRange.low));
    expect(s.ivHigh).toBe(Math.max(s.gridRange.high, s.scenarioRange.high));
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
