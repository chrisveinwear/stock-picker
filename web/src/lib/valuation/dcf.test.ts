import { describe, it, expect } from "vitest";
import { costOfEquity, ownerEarningsMultiple, grahamNumber, qualityTier } from "./dcf";

describe("costOfEquity", () => {
  it("is CAPM: rf + beta x ERP", () => {
    expect(costOfEquity({ beta: 1, riskFreeRate: 0.043, equityRiskPremium: 0.055 })).toBeCloseTo(0.098, 10);
    expect(costOfEquity({ beta: 0.6, riskFreeRate: 0.043, equityRiskPremium: 0.055 })).toBeCloseTo(0.076, 10);
  });
});

describe("ownerEarningsMultiple", () => {
  it("is OE per share x multiple", () => {
    expect(ownerEarningsMultiple(100, 10, 12.5)).toBeCloseTo(125, 10);
    expect(ownerEarningsMultiple(100, 0, 12.5)).toBe(0);
  });
});

describe("grahamNumber", () => {
  it("is sqrt(22.5 x EPS x BVPS)", () => {
    expect(grahamNumber(2, 10)).toBeCloseTo(Math.sqrt(450), 10);
  });
  it("rejects invalid inputs", () => {
    expect(grahamNumber(null, 10)).toBeNull();
    expect(grahamNumber(-1, 10)).toBeNull();
    expect(grahamNumber(2, 0)).toBeNull();
  });
});

describe("qualityTier", () => {
  it("maps ROE/margin to tiers", () => {
    expect(qualityTier(20, 15)).toBe("wide");
    expect(qualityTier(13, 9)).toBe("solid");
    expect(qualityTier(9, 5)).toBe("average");
    expect(qualityTier(5, 2)).toBe("narrow");
    expect(qualityTier(1, 1)).toBe("cyclical");
    expect(qualityTier(null, null)).toBe("cyclical");
  });
});
