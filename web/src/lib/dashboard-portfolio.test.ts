import { describe, expect, it } from "vitest";
import type * as schema from "@/db/schema";
import { buildPortfolioReport, type ReportInput } from "./portfolio-report";
import { dashboardPortfolio, pricedNote } from "./dashboard-portfolio";

const now = "2026-12-09T03:00:00.000Z";
const holding = (over: Partial<typeof schema.portfolioHoldings.$inferSelect>) => ({
  id: 1, ticker: "AAA.AX", companyName: null, sector: null, shares: 100, avgCost: 10, boughtDate: null, account: "personal",
  source: "sharesight", manualPrice: null, priceType: "live", notes: null, updatedAt: null, ...over,
});
const fact = (over: Partial<typeof schema.holdingFacts.$inferSelect>) => ({
  id: 1, ticker: "AAA.AX", account: "personal", sharesightHoldingId: null, costMethod: "dollar_fields", costBaseAud: null,
  percentCostBaseAud: null, valueAud: null, unitPriceAud: null, capitalGainAud: null, payoutGainAud: null, currencyGainAud: null,
  priceDate: null, priceSource: "sharesight", syncedAt: null, ...over,
});

const input = (): ReportInput => ({
  now,
  holdings: [
    holding({ id: 1, ticker: "AAA.AX" }),
    holding({ id: 2, ticker: "BBB.AX", avgCost: 4 }),
    holding({ id: 4, ticker: "DDD.AX", avgCost: 3 }),
    { ...holding({ id: 5, ticker: "FSF0581AU", account: "super", source: "super", shares: 1000, avgCost: 1.5, priceType: "manual", manualPrice: 2 }), hasLedger: false },
    holding({ id: 6, ticker: "MMM.AX", account: "maxwell", shares: 10 }),
  ],
  facts: [fact({ ticker: "FSF0581AU", account: "super", priceDate: "2026-08-15", priceSource: "manual" })],
  quotes: [
    { ticker: "AAA.AX", lastPrice: 15, fetchedAt: now, marketTime: "2026-12-09T02:59:00.000Z" },
    { ticker: "BBB.AX", lastPrice: 5, fetchedAt: "2026-11-20T04:00:00.000Z", stale: true, staleSince: "2026-11-20T04:00:00.000Z", staleReason: "old" },
    { ticker: "MMM.AX", lastPrice: 20, fetchedAt: now },
  ],
  unpriced: [{ ticker: "DDD.AX", reason: "Quote not found" }],
  metals: [{ id: "personal:gold", metal: "gold", account: "personal", label: "Perth Mint", location: "Perth Mint", storageType: "unallocated",
    ounces: 1, avgCostAud: 3000, purchaseDate: "2023-01-01", updatedAt: "2023-01-01" }],
  metalPrices: { goldAud: 5000, silverAud: 50, fetchedAt: now },
  metalTransactions: [], fundTransactions: [], cashFlows: [], closed: [], consensus: {}, benchmark: null,
});

describe("dashboard portfolio tiles", () => {
  it("never counts a missing price as zero, and lists it with its cost", () => {
    const d = dashboardPortfolio(buildPortfolioReport(input()));
    const shares = d.owner.byClass.shares;
    expect(shares).toMatchObject({ count: 3, priced: 2, value: 1500 + 500 });
    expect(shares.unpriced).toEqual([{ ticker: "DDD.AX", costBase: 300 }]);
    // P&L compares only priced positions with their own cost: (1500 − 1000) + (500 − 400).
    expect(shares.cost).toBe(1400);
    expect(shares.pnl).toBe(600);
    expect(pricedNote(shares)).toBe("2 of 3 priced");
  });

  it("keeps old prices in the total, flagged, and reports the super unit price age", () => {
    const d = dashboardPortfolio(buildPortfolioReport(input()));
    expect(d.owner.byClass.shares.stale).toEqual([{ ticker: "BBB.AX", since: "2026-11-20T04:00:00.000Z" }]);
    expect(d.owner.byClass.super).toMatchObject({ value: 2000, staleValue: 2000 });
    expect(d.superPrice).toEqual([{ ticker: "FSF0581AU", asOf: "2026-08-15", stale: true }]);
    expect(d.owner.byClass.metals).toMatchObject({ value: 5000, units: 1 });
  });

  it("keeps Maxwell out of the owner's totals and matches the report's scope totals", () => {
    const report = buildPortfolioReport(input());
    const d = dashboardPortfolio(report);
    expect(d.maxwell.total).toMatchObject({ count: 1, priced: 1, value: 200 });
    const owner = report.scopes.find(s => s.scope === "owner")!;
    expect(d.owner.total).toMatchObject({ value: owner.value, priced: owner.priced, count: owner.count, staleValue: owner.staleValue });
    expect(d.household).toMatchObject({ value: report.household.value, priced: 5, count: 6 });
  });
});
