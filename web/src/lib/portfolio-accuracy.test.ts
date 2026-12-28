import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@/db/schema";
import { createTableSql, ensurePortfolioSchema } from "./portfolio-schema";
import { costBase, calcAvgCost, parsePayouts, parseTrades, type SharesightHolding } from "./sharesight";
import { populateSectors, reconcileHoldings, recordActivity, SyncRefusedError } from "./sharesight-sync";
import { annualisedSimplePct, benchmarkValue, moneyWeightedReturn, priceOn } from "./returns";
import { buildPortfolioReport, type ReportInput } from "./portfolio-report";
import { deleteMetalTransaction, findMirror, getMetalPositions, MetalLedgerError, oversoldOn, assertMetalTransactionAllowed,
  recomputeMetalLedger, updateMetalTransaction } from "./metals";

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle<typeof schema>>;
beforeEach(() => {
  sqlite = new Database(":memory:");
  db = drizzle(sqlite, { schema });
  sqlite.exec(createTableSql(schema.portfolioHoldings, "ticker, account"));
  sqlite.exec(createTableSql(schema.fundTransactions));
  sqlite.exec(createTableSql(schema.metalTransactions));
});
afterEach(() => sqlite.close());

const holding = (over: Partial<SharesightHolding> = {}): SharesightHolding => ({
  id: 1, symbol: "A2M", market: "ASX", name: "The a2 Milk Company", quantity: 100, value: 1500,
  capital_gain: 500, capital_gain_percent: 8, payout_gain: 40, ...over,
});

describe("cost base", () => {
  it("uses the dollar gain, not a percentage that may be annualised", () => {
    // Bought for $1,000, now worth $1,500. Sharesight reports 8% a year, not 50%.
    const cost = costBase(holding());
    expect(cost).toMatchObject({ costBaseAud: 1000, avgCost: 10, method: "dollar_fields" });
    // The old formula would have stored $1,388.89.
    expect(cost.percentCostBaseAud).toBeCloseTo(1388.89, 2);
    expect(calcAvgCost(holding())).toBe(10);
  });
  it("removes the currency gain from a foreign holding's cost", () => {
    expect(costBase(holding({ value: 1500, capital_gain: 300, currency_gain: 200 })).costBaseAud).toBe(1000);
    expect(costBase(holding({ value: 1500, capital_gain: 700, currency_gain: -200 })).costBaseAud).toBe(1000);
  });
  it("falls back to the percentage only when the dollar fields are unusable, and says so", () => {
    const cost = costBase(holding({ capital_gain: NaN, capital_gain_percent: 50 }));
    expect(cost).toMatchObject({ costBaseAud: 1000, method: "percent_fallback" });
    expect(costBase(holding({ quantity: 0 })).avgCost).toBe(0);
  });
});

describe("Sharesight sync", () => {
  const stored = async () => await db.select().from(schema.portfolioHoldings);
  const seed = async (tickers: string[]) => {
    for (const t of tickers) await db.insert(schema.portfolioHoldings).values({ ticker: t, account: "personal", source: "sharesight", shares: 1, avgCost: 10 });
  };

  it("stores the cost method, gains and price date beside the holding", async () => {
    const results = reconcileHoldings(db, "personal", [holding()], { asOf: "2026-12-09" });
    expect(results[0]).toMatchObject({ ticker: "A2M.AX", avgCost: 10, costMethod: "dollar_fields" });
    expect((await stored())[0]).toMatchObject({ ticker: "A2M.AX", shares: 100, avgCost: 10 });
    expect((await db.select().from(schema.holdingFacts).limit(1))[0]).toMatchObject({
      ticker: "A2M.AX", account: "personal", costMethod: "dollar_fields", costBaseAud: 1000, payoutGainAud: 40,
      capitalGainAud: 500, unitPriceAud: 15, priceDate: "2026-12-09", priceSource: "sharesight",
    });
  });

  it("refuses to wipe holdings on an empty response", async () => {
    await seed(["A.AX", "B.AX"]);
    expect(() => reconcileHoldings(db, "personal", [])).toThrow(SyncRefusedError);
    expect(await stored()).toHaveLength(2);
    expect(await db.select().from(schema.closedPositions)).toEqual([]);
  });

  it("refuses a sharply shrunken response and rolls back what it had written", async () => {
    await seed(["A.AX", "B.AX", "C.AX", "D.AX", "E.AX"]);
    const one = holding({ symbol: "A", name: "A" });
    expect(() => reconcileHoldings(db, "personal", [one])).toThrow(/would remove 4 of 5/);
    expect((await stored()).map(h => [h.ticker, h.shares])).toEqual([["A.AX", 1], ["B.AX", 1], ["C.AX", 1], ["D.AX", 1], ["E.AX", 1]]);
    // A single genuine sale still goes through, and so does an explicit override.
    const most = ["A", "B", "C", "D"].map((symbol, i) => holding({ id: i + 1, symbol, name: symbol }));
    expect(reconcileHoldings(db, "personal", most).filter(r => r.action === "closed").map(r => r.ticker)).toEqual(["E.AX"]);
    expect(reconcileHoldings(db, "personal", [], { force: true }).filter(r => r.action === "closed")).toHaveLength(4);
    expect(await stored()).toEqual([]);
  });

  it("keeps a record of a closed position", async () => {
    reconcileHoldings(db, "personal", [holding(), holding({ id: 2, symbol: "BHP", name: "BHP" })], { asOf: "2026-11-01" });
    await db.update(schema.portfolioHoldings).set({ boughtDate: "2021-03-01", sector: "Consumer Defensive" });
    reconcileHoldings(db, "personal", [holding({ id: 2, symbol: "BHP", name: "BHP" })], { asOf: "2026-12-09" });
    expect((await stored()).map(h => h.ticker)).toEqual(["BHP.AX"]);
    expect(await db.select().from(schema.closedPositions)).toMatchObject([{
      ticker: "A2M.AX", account: "personal", shares: 100, avgCost: 10, costBaseAud: 1000, lastValueAud: 1500,
      capitalGainAud: 500, payoutGainAud: 40, firstBoughtDate: "2021-03-01", closedAt: "2026-12-09", sector: "Consumer Defensive",
    }]);
    expect((await db.select().from(schema.holdingFacts)).map(f => f.ticker)).toEqual(["BHP.AX"]);
  });

  it("takes the super fund's unit price and its date from the sync, leaving ledger units alone", async () => {
    await db.insert(schema.portfolioHoldings).values({ ticker: "FSF0581AU", account: "super", source: "super", shares: 180000,
      avgCost: 1.6, priceType: "manual", manualPrice: 1.9 });
    await db.insert(schema.fundTransactions).values({ ticker: "FSF0581AU", account: "super", date: "2025-07-01", type: "opening_balance", units: 180000, netAud: 288000 });
    const fund = holding({ id: 9, symbol: "FSF0581AU", market: "FundAU", name: "CFS fund", quantity: 170000, value: 357000 });
    const results = reconcileHoldings(db, "personal", [fund], { asOf: "2026-12-09" });
    expect(results[0].action).toBe("price updated (ledger-derived)");
    expect((await stored())[0]).toMatchObject({ shares: 180000, avgCost: 1.6, manualPrice: 2.1 });
    expect((await db.select().from(schema.holdingFacts).limit(1))[0]).toMatchObject({ ticker: "FSF0581AU", account: "super", priceDate: "2026-12-09", priceSource: "sharesight", unitPriceAud: 2.1 });
  });

  it("reads trades and payouts, skipping what it cannot read", () => {
    const trades = parseTrades([
      { id: 1, symbol: "A2M", market: "ASX", transaction_type: "BUY", transaction_date: "2021-03-01", quantity: 100, price: 9.9, value: 1000 },
      { id: 2, symbol: "A2M", market: "ASX", transaction_type: "SELL", transaction_date: "2024-03-01", quantity: -40, price: 12.5, brokerage: 10 },
      { id: 3, symbol: "A2M", market: "ASX", transaction_type: "SPLIT", transaction_date: "2022-01-01", quantity: 100 },
      { id: 4, symbol: "A2M", market: "ASX", transaction_type: "BUY", transaction_date: "2023-01-01", quantity: 5, price: 10, value: 50, state: "rejected" },
      { id: 5, symbol: "A2M", market: "ASX", transaction_type: "BUY", quantity: 5 },
    ]);
    expect(trades.skipped).toBe(1);
    expect(trades.flows).toMatchObject([
      { externalId: "trade:1", kind: "buy", amountAud: -1000, date: "2021-03-01" },
      { externalId: "trade:2", kind: "sell", amountAud: 490, date: "2024-03-01" },
    ]);
    const payouts = parsePayouts([{ id: 7, symbol: "A2M", market: "ASX", paid_on: "2025-04-01", amount: 70, franked_amount: 70 }, { id: 8 }]);
    expect(payouts.skipped).toBe(1);
    expect(payouts.flows[0]).toMatchObject({ externalId: "payout:7", kind: "payout", amountAud: 70 });
    expect(payouts.flows[0].frankingCreditAud).toBeCloseTo(30);
  });

  it("stores cash flows once and sets the first purchase date", async () => {
    reconcileHoldings(db, "personal", [holding()]);
    const activity = { skipped: 0, flows: [
      ...parseTrades([{ id: 1, symbol: "A2M", market: "ASX", transaction_type: "BUY", transaction_date: "2021-03-01", quantity: 100, value: 1000 },
        { id: 2, symbol: "XYZ", market: "MARS", transaction_type: "BUY", transaction_date: "2021-03-01", quantity: 1, value: 10 }]).flows,
      ...parsePayouts([{ id: 7, symbol: "A2M", market: "ASX", paid_on: "2025-04-01", amount: 40 }]).flows,
    ] };
    expect(recordActivity(db, "personal", activity)).toEqual({ stored: 2, skipped: 1 });
    expect(recordActivity(db, "personal", activity)).toEqual({ stored: 2, skipped: 1 });
    expect(await db.select().from(schema.portfolioCashFlows)).toHaveLength(2);
    expect((await stored())[0].boughtDate).toBe("2021-03-01");
    // An empty activity response is not trusted to erase the history.
    recordActivity(db, "personal", { flows: [], skipped: 0 });
    expect(await db.select().from(schema.portfolioCashFlows)).toHaveLength(2);
  });

  it("fills in missing sectors without overwriting known ones", async () => {
    reconcileHoldings(db, "personal", [holding(), holding({ id: 2, symbol: "BHP", name: "BHP" }), holding({ id: 3, symbol: "IOZ", name: "IOZ" })]);
    await db.update(schema.portfolioHoldings).set({ sector: "Mine" });
    sqlite.exec("UPDATE portfolio_holdings SET sector = NULL WHERE ticker <> 'BHP.AX'");
    const lookup = async (t: string) => t === "A2M.AX" ? "Consumer Defensive" : null;
    expect(await populateSectors(db, lookup)).toEqual({ filled: 1, stillMissing: 1 });
    expect((await stored()).map(h => h.sector)).toEqual(["Consumer Defensive", "Mine", null]);
  });

  it("creates its tables once and adds a column introduced later", () => {
    sqlite.exec("CREATE TABLE closed_positions (id integer PRIMARY KEY AUTOINCREMENT, ticker text NOT NULL, account text NOT NULL, closed_at text NOT NULL)");
    ensurePortfolioSchema(db);
    ensurePortfolioSchema(db);
    const columns = (sqlite.prepare("PRAGMA table_info(closed_positions)").all() as { name: string }[]).map(c => c.name);
    expect(columns).toContain("payout_gain_aud");
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'portfolio_cash_flows'").get()).toBeTruthy();
  });
});

describe("return arithmetic", () => {
  it("finds the yearly rate that explains the cash flows", () => {
    const r = moneyWeightedReturn([{ date: "2024-01-01", amount: -1000 }], 1210, "2026-01-01")!;
    expect(r.annualisedPct).toBeCloseTo(10, 1);
    expect(r.periodPct).toBeCloseTo(21, 4);
    // Money added late earns for less time, so the same end value is a higher rate.
    const late = moneyWeightedReturn([{ date: "2024-01-01", amount: -500 }, { date: "2025-07-01", amount: -500 }], 1210, "2026-01-01")!;
    expect(late.annualisedPct!).toBeGreaterThan(r.annualisedPct!);
  });
  it("does not annualise under a year and gives nothing without both a cost and a value", () => {
    const short = moneyWeightedReturn([{ date: "2026-06-01", amount: -1000 }], 1100, "2026-12-01")!;
    expect(short.annualisedPct).toBeNull();
    expect(short.periodPct).toBeCloseTo(10, 4);
    expect(moneyWeightedReturn([], 100, "2026-12-01")).toBeNull();
    expect(moneyWeightedReturn([{ date: "2024-01-01", amount: 500 }], 100, "2026-12-01")).toBeNull();
    expect(annualisedSimplePct(21, "2024-01-01", "2026-01-01")).toBeCloseTo(10, 1);
    expect(annualisedSimplePct(21, "2025-06-01", "2026-01-01")).toBeNull();
    expect(annualisedSimplePct(21, null, "2026-01-01")).toBeNull();
  });
  it("values the same cash flows in a benchmark, or declines when history is missing", () => {
    const history = [{ date: "2024-01-01", close: 100 }, { date: "2025-01-06", close: 110 }, { date: "2026-01-01", close: 121 }];
    expect(priceOn(history, "2025-01-10")).toBe(110);
    expect(priceOn(history, "2025-03-01")).toBeNull();
    expect(benchmarkValue([{ date: "2024-01-01", amount: -1000 }], history, "2026-01-01")).toBeCloseTo(1210);
    expect(benchmarkValue([{ date: "2024-01-01", amount: -1000 }, { date: "2025-01-06", amount: 550 }], history, "2026-01-01")).toBeCloseTo(605);
    expect(benchmarkValue([{ date: "2023-01-01", amount: -1000 }], history, "2026-01-01")).toBeNull();
  });
});

describe("portfolio report", () => {
  const now = "2026-12-09T03:00:00.000Z";
  const row = (over: Partial<typeof schema.portfolioHoldings.$inferSelect>) => ({
    id: 1, ticker: "AAA.AX", companyName: null, sector: null, shares: 100, avgCost: 10, boughtDate: null, account: "personal",
    source: "sharesight", manualPrice: null, priceType: "live", notes: null, updatedAt: null, ...over,
  });
  const fact = (over: Partial<typeof schema.holdingFacts.$inferSelect>) => ({
    id: 1, ticker: "AAA.AX", account: "personal", sharesightHoldingId: null, costMethod: "dollar_fields", costBaseAud: null,
    percentCostBaseAud: null, valueAud: null, unitPriceAud: null, capitalGainAud: null, payoutGainAud: null, currencyGainAud: null,
    priceDate: null, priceSource: "sharesight", syncedAt: null, ...over,
  });
  const flow = (ticker: string, date: string, kind: string, amountAud: number, account = "personal") =>
    ({ id: 0, externalId: `${ticker}${date}`, account, ticker, date, kind, amountAud, frankingCreditAud: kind === "payout" ? 21 : null, quantity: null });
  const input = (): ReportInput => ({
    now,
    holdings: [
      row({ id: 1, ticker: "AAA.AX", sector: "Financial Services", boughtDate: "2024-01-01" }),
      row({ id: 2, ticker: "BBB.AX", avgCost: 4, sector: "Healthcare" }),
      row({ id: 3, ticker: "CXM.AX", avgCost: 2 }),
      row({ id: 4, ticker: "DDD.AX", avgCost: 3 }),
      { ...row({ id: 5, ticker: "FSF0581AU", account: "super", source: "super", shares: 1000, avgCost: 1.5, priceType: "manual", manualPrice: 2 }), hasLedger: true },
      row({ id: 6, ticker: "MMM.AX", account: "maxwell", shares: 10, sector: "Technology" }),
    ],
    facts: [
      fact({ ticker: "AAA.AX", payoutGainAud: 50 }),
      fact({ ticker: "CXM.AX", unitPriceAud: 0.5, priceDate: "2026-12-01" }),
      fact({ ticker: "FSF0581AU", account: "super", priceDate: "2026-08-15", priceSource: "manual" }),
    ],
    quotes: [
      { ticker: "AAA.AX", lastPrice: 15, fetchedAt: now, marketTime: "2026-12-09T02:59:00.000Z", changePercent: 1.2 },
      { ticker: "BBB.AX", lastPrice: 5, fetchedAt: "2026-11-20T04:00:00.000Z", stale: true, staleSince: "2026-11-20T04:00:00.000Z", staleReason: "Yahoo Finance returned no current price. Showing the last price fetched." },
      { ticker: "MMM.AX", lastPrice: 20, fetchedAt: now },
    ],
    unpriced: [{ ticker: "CXM.AX", reason: "Quote not found" }, { ticker: "DDD.AX", reason: "Quote not found" }],
    metals: [{ id: "personal:gold", metal: "gold", account: "personal", label: "Perth Mint", location: "Perth Mint", storageType: "unallocated",
      ounces: 1, avgCostAud: 3000, purchaseDate: "2023-01-01", updatedAt: "2023-01-01" }],
    metalPrices: { goldAud: 5000, silverAud: 50, fetchedAt: now },
    metalTransactions: [{ id: 1, metal: "gold", type: "buy", date: "2023-01-01", ounces: 1, pricePerOzAud: 3000, feeAud: 0, totalAud: -3000,
      avgCostAudAfter: 3000, realizedGainAud: null, account: "personal", source: null, orderId: null, notes: null, createdAt: null }],
    fundTransactions: [{ id: 1, ticker: "FSF0581AU", type: "opening_balance", date: "2024-07-01", units: 1000, unitPrice: null, grossAud: null,
      taxAud: null, netAud: 1500, avgCostAudAfter: 1.5, realizedGainAud: null, account: "super", source: null, notes: null, createdAt: null }],
    cashFlows: [
      flow("AAA.AX", "2024-01-01", "buy", -1000), flow("AAA.AX", "2025-06-01", "payout", 50),
      flow("YYY.AX", "2023-02-01", "buy", -500), flow("YYY.AX", "2024-02-01", "sell", 700),
    ],
    closed: [{ id: 1, ticker: "ZZZ.AX", account: "personal", companyName: "Zed", sector: null, shares: 10, avgCost: 5, costBaseAud: 50,
      lastValueAud: 150, capitalGainAud: 100, payoutGainAud: 20, currencyGainAud: null, firstBoughtDate: null, closedAt: "2026-10-01", source: "sharesight" }],
    consensus: { "AAA.AX": { ticker: "AAA.AX", reportDate: "2026-11-30", verdict: "buy", thresholdWithheldReason: null, consensusBuyBelow: 14,
      consensusSellAbove: 24, lenses: [], fairValue: 20, intrinsicValueLow: 18, intrinsicValueHigh: 22 },
      "BBB.AX": { ticker: "BBB.AX", reportDate: "2026-10-01", verdict: null, thresholdWithheldReason: "Valuation withheld", consensusBuyBelow: null,
        consensusSellAbove: null, lenses: [], fairValue: null, intrinsicValueLow: null, intrinsicValueHigh: null } },
    benchmark: { symbol: "IOZ.AX", history: [{ date: "2023-01-30", close: 80 }, { date: "2023-12-29", close: 100 }, { date: "2024-01-29", close: 101 },
      { date: "2025-05-30", close: 110 }, { date: "2026-12-07", close: 120 }] },
  });
  const byTicker = (r: ReturnType<typeof buildPortfolioReport>) => Object.fromEntries(r.rows.map(x => [x.ticker, x]));

  it("keeps stale positions in the totals, flagged, and lists what has no price", () => {
    const report = buildPortfolioReport(input());
    const rows = byTicker(report);
    expect(rows["AAA.AX"]).toMatchObject({ priceStatus: "live", stale: false, value: 1500, priceAsOf: "2026-12-09T02:59:00.000Z" });
    expect(rows["BBB.AX"]).toMatchObject({ priceStatus: "stale", stale: true, value: 500, priceAsOf: "2026-11-20T04:00:00.000Z" });
    // Delisted on Yahoo: valued at the price Sharesight still supplies, and marked old.
    expect(rows["CXM.AX"]).toMatchObject({ priceStatus: "sharesight", stale: true, value: 50, priceAsOf: "2026-12-01" });
    expect(rows["CXM.AX"].priceNote).toMatch(/delisted/);
    expect(rows["DDD.AX"]).toMatchObject({ priceStatus: "unpriced", value: null });
    const owner = report.scopes.find(s => s.scope === "owner")!;
    expect(owner).toMatchObject({ value: 9050, staleValue: 2550, count: 6, priced: 5 });
    expect(owner.unpriced).toMatchObject([{ ticker: "DDD.AX", costBase: 300 }]);
    expect(report.pricesAsOf.oldest).toBe("2026-08-15");
  });

  it("flags a manual unit price older than 14 days and one with no date at all", () => {
    const rows = byTicker(buildPortfolioReport(input()));
    expect(rows.FSF0581AU).toMatchObject({ priceStatus: "manual", stale: true, priceAsOf: "2026-08-15", assetClass: "super" });
    expect(rows.FSF0581AU.priceNote).toMatch(/116 days old/);
    const fresh = input();
    fresh.facts[2] = fact({ ticker: "FSF0581AU", account: "super", priceDate: "2026-12-01", priceSource: "sharesight" });
    expect(byTicker(buildPortfolioReport(fresh)).FSF0581AU).toMatchObject({ stale: false, priceNote: null });
    const undated = input();
    undated.facts.pop();
    expect(byTicker(buildPortfolioReport(undated)).FSF0581AU).toMatchObject({ stale: true, priceAsOf: null });
  });

  it("shows price, fair value, margin of safety, verdict and report date for every holding", () => {
    const rows = byTicker(buildPortfolioReport(input()));
    expect(rows["AAA.AX"]).toMatchObject({ price: 15, fairValue: 20, marginOfSafetyPct: 25, verdict: "buy", reportDate: "2026-11-30", valuationNote: null });
    expect(rows["BBB.AX"]).toMatchObject({ fairValue: null, marginOfSafetyPct: null, reportDate: "2026-10-01", valuationNote: "Valuation withheld" });
    expect(rows["DDD.AX"]).toMatchObject({ fairValue: null, reportDate: null, valuationNote: "No research report" });
  });

  it("reports total return with dividends, and says which kind of return each figure is", () => {
    const report = buildPortfolioReport(input());
    const a = byTicker(report)["AAA.AX"];
    expect(a).toMatchObject({ unrealised: 500, income: 50, totalGain: 550, firstBought: "2024-01-01" });
    expect(a.totalReturnPct).toBeCloseTo(55, 8);
    expect(a.annualisedSimplePct).toBeCloseTo((Math.pow(1.55, 1 / ((Date.parse("2026-12-09") - Date.parse("2024-01-01")) / 86400000 / 365.25)) - 1) * 100, 6);
    expect(a.moneyWeighted!.annualisedPct!).toBeGreaterThan(15);
    // A holding whose stored trades do not add up to its cost gets no money-weighted figure.
    const broken = input();
    broken.cashFlows[0] = flow("AAA.AX", "2024-01-01", "buy", -400);
    const b = byTicker(buildPortfolioReport(broken))["AAA.AX"];
    expect(b.moneyWeighted).toBeNull();
    expect(b.moneyWeightedNote).toMatch(/incomplete/);

    const owner = report.scopes.find(s => s.scope === "owner")!;
    // Unrealised on priced positions with a cost, plus dividends, plus closed positions.
    expect(owner.unrealised).toBe(500 + 100 - 150 + 500 + 2000);
    expect(owner.income).toBe(50);
    expect(owner.realised).toBe(120 + 200);
    expect(owner.totalGain).toBe(owner.unrealised + 50 + 320);
    expect(owner.frankingCreditsEstimate).toBe(21);
    expect(owner.returns.excluded).toEqual(["BBB.AX", "CXM.AX", "DDD.AX"]);
    expect(owner.returns.moneyWeighted!.annualisedPct).not.toBeNull();
    expect(owner.hurdle).toMatchObject({ pct: 10, met: owner.returns.moneyWeighted!.annualisedPct! >= 10 });
    expect(owner.returnsByClass.super!.moneyWeighted!.from).toBe("2024-07-01");
  });

  it("keeps closed positions, exact where trades exist", () => {
    const { closed } = buildPortfolioReport(input());
    expect(closed).toMatchObject([
      { ticker: "ZZZ.AX", totalGain: 120, closedAt: "2026-10-01" },
      { ticker: "YYY.AX", totalGain: 200, costBase: 500, closedAt: "2024-02-01" },
    ]);
    expect(closed[0].basis).toMatch(/Approximate/);
    expect(closed[1].basis).toMatch(/Exact/);
  });

  it("splits allocation by asset class, sector and name, with Maxwell kept apart", () => {
    const report = buildPortfolioReport(input());
    const owner = report.scopes.find(s => s.scope === "owner")!, maxwell = report.scopes.find(s => s.scope === "maxwell")!;
    expect(owner.byAssetClass.map(s => [s.key, s.value])).toEqual([["metals", 5000], ["shares", 2050], ["super", 2000]]);
    expect(owner.byAssetClass[0].pct).toBeCloseTo(5000 / 9050 * 100);
    expect(owner.bySector.map(s => s.key)).toEqual(["Precious metals", "Superannuation fund", "Financial Services", "Healthcare", "Unclassified"]);
    expect(owner.byName[0]).toMatchObject({ key: "GOLD", label: "Gold" });
    expect(owner.warnings.some(w => /AAA\.AX is 16\.6% .*single-company/.test(w))).toBe(true);
    expect(owner.warnings.some(w => /FSF0581AU .*diversified fund/.test(w))).toBe(true);
    expect(owner.warnings.some(w => /no sector recorded/.test(w))).toBe(true);
    expect(maxwell).toMatchObject({ value: 200, cost: 100, count: 1 });
    expect(report.rows.find(r => r.ticker === "MMM.AX")!.weightPct).toBe(100);
    expect(report.household).toMatchObject({ value: 9250, staleValue: 2550 });
    // One company at 100% is a concentration warning; an index fund at 100% is not treated as one company.
    expect(maxwell.warnings.some(w => /MMM\.AX .*single-company/.test(w))).toBe(true);
    expect(maxwell.warnings.some(w => /Technology .*sector guide/.test(w))).toBe(true);
    const fund = input();
    fund.holdings[5] = row({ id: 6, ticker: "MMM.AX", account: "maxwell", shares: 10, sector: "ETF" });
    const fundWarnings = buildPortfolioReport(fund).scopes.find(s => s.scope === "maxwell")!.warnings;
    expect(fundWarnings.some(w => /diversified fund/.test(w))).toBe(true);
    expect(fundWarnings.some(w => /single-company|sector guide/.test(w))).toBe(false);
  });

  it("compares the share cash flows with the same money in IOZ", () => {
    const owner = buildPortfolioReport(input()).scopes.find(s => s.scope === "owner")!;
    expect(owner.benchmark).toMatchObject({ symbol: "IOZ.AX" });
    expect(owner.benchmark!.annualisedPct).not.toBeNull();
    expect(owner.benchmark!.sharesAnnualisedPct).toBe(owner.returnsByClass.shares!.moneyWeighted!.annualisedPct);
    const gap = input();
    gap.benchmark = { symbol: "IOZ.AX", history: [{ date: "2026-12-07", close: 120 }] };
    const none = buildPortfolioReport(gap).scopes.find(s => s.scope === "owner")!.benchmark!;
    expect(none.annualisedPct).toBeNull();
    expect(none.note).toMatch(/does not cover/);
  });

  it("degrades to unpriced metals with the reason when no spot price exists", () => {
    const offline = input();
    offline.metalPrices = null;
    offline.metalPriceError = "USD/AUD reference rate unavailable and no earlier rate is stored";
    const report = buildPortfolioReport(offline);
    expect(byTicker(report).GOLD).toMatchObject({ priceStatus: "unpriced", value: null });
    expect(report.scopes[0].unpriced.map(u => u.ticker)).toEqual(["DDD.AX", "GOLD"]);
    const stale = input();
    stale.metalPrices = { goldAud: 5000, silverAud: 50, fetchedAt: "2026-12-01T00:00:00.000Z", stale: true, staleSince: "2026-12-01T00:00:00.000Z", staleReason: "Metal spot prices unavailable." };
    expect(byTicker(buildPortfolioReport(stale)).GOLD).toMatchObject({ priceStatus: "stale", stale: true, value: 5000, priceAsOf: "2026-12-01T00:00:00.000Z" });
  });
});

describe("metals ledger", () => {
  const add = async (account: string, type: "buy" | "sell", date: string, oz: number, price: number, source?: string) => {
    const tx = (await db.insert(schema.metalTransactions).values({ metal: "gold", type, date, ounces: type === "sell" ? -oz : oz,
      pricePerOzAud: price, feeAud: 0, totalAud: type === "buy" ? -oz * price : oz * price, account, source }).returning())[0];
    recomputeMetalLedger(db, account, "gold");
    return tx;
  };
  const position = async (account: string) => (await getMetalPositions(db)).find(p => p.account === account);

  it("rejects a sale larger than the holding, including a backdated one", async () => {
    await add("personal", "buy", "2025-01-10", 2, 4000);
    await add("personal", "buy", "2026-01-10", 3, 5000);
    expect(() => assertMetalTransactionAllowed(db, "personal", "gold", "2026-06-01", -6)).toThrow(MetalLedgerError);
    expect(() => assertMetalTransactionAllowed(db, "personal", "gold", "2026-06-01", -5)).not.toThrow();
    // Only 2 oz were held in mid-2025, even though 5 oz are held today.
    expect(() => assertMetalTransactionAllowed(db, "personal", "gold", "2025-06-01", -3)).toThrow(/only 2 oz on that date/);
    expect(() => assertMetalTransactionAllowed(db, "personal", "silver", "2026-06-01", -1)).toThrow(MetalLedgerError);
    expect(oversoldOn(db, "personal", "gold")).toBeNull();
  });

  it("corrects a mistaken transaction and recomputes cost and gains", async () => {
    const buy = await add("personal", "buy", "2025-01-10", 2, 4000);
    const sell = await add("personal", "sell", "2026-01-10", 1, 5000);
    expect((await db.select().from(schema.metalTransactions))[1].realizedGainAud).toBe(1000);
    updateMetalTransaction(db, buy.id, { pricePerOzAud: 4500, feeAud: 0 });
    const rows = await db.select().from(schema.metalTransactions);
    expect(rows[0]).toMatchObject({ pricePerOzAud: 4500, totalAud: -9000, avgCostAudAfter: 4500 });
    expect(rows[1].realizedGainAud).toBe(500);
    expect(await position("personal")).toMatchObject({ ounces: 1, avgCostAud: 4500 });
    // The buy cannot be shrunk or removed while a later sale depends on it.
    expect(() => updateMetalTransaction(db, buy.id, { ounces: 0.5 })).toThrow(MetalLedgerError);
    expect(() => deleteMetalTransaction(db, buy.id)).toThrow(MetalLedgerError);
    expect(() => updateMetalTransaction(db, sell.id, { ounces: 3 })).toThrow(MetalLedgerError);
    expect(() => updateMetalTransaction(db, 999, {})).toThrow(/not found/);
    deleteMetalTransaction(db, sell.id);
    expect(await position("personal")).toMatchObject({ ounces: 2, avgCostAud: 4500 });
    expect(await db.select().from(schema.metalTransactions)).toHaveLength(1);
  });

  it("edits and deletes Maxwell's transaction together with its personal mirror", async () => {
    await add("personal", "buy", "2025-01-10", 5, 4000);
    const mine = await add("maxwell", "buy", "2025-03-01", 1, 4200);
    const mirror = await add("personal", "sell", "2025-03-01", 1, 4200, "Internal transfer to Maxwell");
    expect(findMirror(db, mine)?.id).toBe(mirror.id);
    expect(() => deleteMetalTransaction(db, mirror.id)).toThrow(/mirrors Maxwell/);
    expect(updateMetalTransaction(db, mine.id, { ounces: 2, date: "2025-03-02" })).toEqual({ id: mine.id, mirrorId: mirror.id });
    expect((await db.select().from(schema.metalTransactions)).find(t => t.id === mirror.id)).toMatchObject({ ounces: -2, date: "2025-03-02", type: "sell", totalAud: 8400 });
    expect((await position("personal"))!.ounces).toBe(3);
    expect((await position("maxwell"))!.ounces).toBe(2);
    // Maxwell cannot be given more than the personal balance holds.
    expect(() => updateMetalTransaction(db, mine.id, { ounces: 6 })).toThrow(/personal holding/);
    deleteMetalTransaction(db, mine.id);
    expect((await position("personal"))!.ounces).toBe(5);
    expect(await position("maxwell")).toBeUndefined();
  });
});
