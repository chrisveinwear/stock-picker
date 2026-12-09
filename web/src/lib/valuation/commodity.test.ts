import { describe, it, expect } from "vitest";
import {
  COMMODITY_DEFAULTS,
  COMMODITY_MIN_MOS,
  COMMODITY_REQUIRE_HOUSE_MOS,
  MONETARY_SELL_NOTE,
  commodityZones,
  costCurveAgeMonths,
  normaliseCommodity,
  COST_CURVE_STALE_MONTHS,
} from "./commodity";

describe("costCurveAgeMonths", () => {
  const now = new Date("2026-07-02");
  it("computes whole-month age from a YYYY-MM stamp", () => {
    expect(costCurveAgeMonths("2026-07", now)).toBe(0);
    expect(costCurveAgeMonths("2026-01", now)).toBe(6);
    expect(costCurveAgeMonths("2025-07", now)).toBe(12);
    expect(costCurveAgeMonths("2024-06-15", now)).toBe(25);
  });
  it("treats an unparseable stamp as infinitely stale", () => {
    expect(costCurveAgeMonths("", now)).toBe(Infinity);
    expect(costCurveAgeMonths("unknown", now)).toBe(Infinity);
  });
  it("stale threshold is a year", () => {
    expect(COST_CURVE_STALE_MONTHS).toBe(12);
  });
});

describe("COMMODITY_DEFAULTS integrity", () => {
  const entries = Object.entries(COMMODITY_DEFAULTS);

  it("every entry has a dated vintage and a source", () => {
    for (const [key, d] of entries) {
      expect(/^\d{4}-\d{2}/.test(d.asOf), `${key} asOf "${d.asOf}"`).toBe(true);
      expect(d.source.length, `${key} source`).toBeGreaterThan(3);
    }
  });

  it("cost curve is ordered: AISC50 < AISC90 < incentive price", () => {
    for (const [key, d] of entries) {
      expect(d.aisc50, `${key} aisc50 < aisc90`).toBeLessThan(d.aisc90);
      expect(d.aisc90, `${key} aisc90 < incentive`).toBeLessThan(d.incentivePrice);
    }
  });

  it("bands are sane fractions", () => {
    for (const [key, d] of entries) {
      expect(d.mos, `${key} mos`).toBeGreaterThan(0);
      expect(d.mos, `${key} mos`).toBeLessThan(0.5);
      expect(d.overvaluedBand, `${key} band`).toBeGreaterThan(0);
      expect(d.overvaluedBand, `${key} band`).toBeLessThanOrEqual(0.5);
    }
  });
});

describe("commodityZones", () => {
  const entries = Object.entries(COMMODITY_DEFAULTS);
  const copper = { aisc90: 3.5, incentivePrice: 4.5, overvaluedBand: 0.2, mos: 0.2, thesis: "industrial" };

  it("uses one rule for the buy price and the buy zone, for every commodity", () => {
    for (const [key, d] of entries) {
      const at = commodityZones(d, commodityZones(d, 1).buyBelow);
      expect(at.verdictZone, `${key} at its buy price`).toBe("buy");
      expect(commodityZones(d, at.buyBelow * 1.001).verdictZone, `${key} just above its buy price`).not.toBe("buy");
      expect(commodityZones(d, at.buyBelow * 0.5).verdictZone, `${key} well below`).toBe("buy");
      expect(at.buyBelow, `${key} buy price below fair value`).toBeLessThan(d.incentivePrice);
      expect(at.buyBelow, `${key} buy price below sell level`).toBeLessThan(at.sellAbove);
    }
  });

  it("follows the playbook zones: curtailment floor, incentive price, oversupply band", () => {
    expect(commodityZones(copper, 3.5)).toMatchObject({ buyBelow: 3.5, verdictZone: "buy", sellSignalWithheld: false });
    expect(commodityZones(copper, 4.0).verdictZone).toBe("watch");
    expect(commodityZones(copper, 4.5).verdictZone).toBe("hold");
    expect(commodityZones(copper, 5.39).verdictZone).toBe("hold");
    expect(commodityZones(copper, 5.4)).toMatchObject({ sellAbove: 4.5 * 1.2, verdictZone: "avoid" });
  });

  it("reports the stricter house margin-of-safety price beside the buy price", () => {
    const z = commodityZones(copper, 3.4);
    expect(COMMODITY_REQUIRE_HOUSE_MOS).toBe(false);
    // The per-commodity discount can only raise the 30% house minimum, never lower it.
    expect(z.houseMosPrice).toBeCloseTo(4.5 * (1 - COMMODITY_MIN_MOS), 12);
    expect(commodityZones({ ...copper, mos: 0.4 }, 3.4).houseMosPrice).toBeCloseTo(2.7, 12);
    expect(z.verdictZone).toBe("buy");
    expect(z.notes).toEqual([expect.stringContaining("22% discount to the incentive price. The 30% house margin of safety would require 3.15")]);
    // No note when the cost floor is already at or below the house price.
    expect(commodityZones({ ...copper, aisc90: 3 }, 3).notes).toEqual([]);
  });

  it("never issues a cost-curve sell verdict on a monetary metal, and says why", () => {
    for (const [key, d] of entries.filter(([, d]) => d.thesis === "monetary")) {
      const z = commodityZones(d, d.incentivePrice * (1 + d.overvaluedBand) * 3);
      expect(z.verdictZone, key).toBe("hold");
      expect(z.sellSignalWithheld, key).toBe(true);
      expect(z.notes, key).toContain(MONETARY_SELL_NOTE);
      expect(Number.isFinite(z.sellAbove), key).toBe(true);
      // The floor still works: cheap metal is a buy, and no note is needed below the incentive price.
      const cheap = commodityZones(d, d.aisc90);
      expect(cheap.verdictZone, key).toBe("buy");
      expect(cheap.notes, key).not.toContain(MONETARY_SELL_NOTE);
    }
    expect(entries.filter(([, d]) => d.thesis === "monetary").map(([key]) => key).sort()).toEqual(["GOLD", "SILVER"]);
    for (const [key, d] of entries.filter(([, d]) => d.thesis !== "monetary")) {
      expect(commodityZones(d, d.incentivePrice * (1 + d.overvaluedBand)).verdictZone, key).toBe("avoid");
    }
  });

  it("gives no buy or avoid verdict without a spot price", () => {
    expect(commodityZones(copper, 0).verdictZone).toBe("hold");
  });
});

describe("normaliseCommodity", () => {
  it("maps aliases onto maintained keys", () => {
    expect(normaliseCommodity("XAU")).toBe("GOLD");
    expect(normaliseCommodity("wti")).toBe("OIL");
    expect(normaliseCommodity("Iron Ore")).toBe("IRON_ORE");
  });
});
