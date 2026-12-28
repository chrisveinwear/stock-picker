import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@/db/schema";
import { createTableSql } from "./portfolio-schema";

const yahoo = vi.hoisted(() => ({ quote: vi.fn(), chart: vi.fn() }));
vi.mock("yahoo-finance2", () => ({
  default: class {
    quote = (...args: unknown[]) => yahoo.quote(...args);
    chart = (...args: unknown[]) => yahoo.chart(...args);
    quoteSummary = async () => null;
  },
}));

// The exchange-rate lookup keeps its own 15-minute memory cache, so it is
// replaced here to switch between "up" and "down" within one test.
const fx = vi.hoisted(() => ({ rate: vi.fn() }));
vi.mock("./fx", async importOriginal => ({
  ...(await importOriginal<typeof import("./fx")>()),
  getReferenceRate: (...args: unknown[]) => fx.rate(...args),
}));

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle<typeof schema>>;
vi.mock("@/db", () => ({ getDb: () => db }));

import { getAdjustedHistory, getMetalPrices, getObservedQuote, getQuotes, getQuotesDetailed } from "./yahoo-finance";

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const cache = async (ticker: string, lastPrice: number, fetchedAt: string) =>
  await db.insert(schema.priceCache).values({ ticker, lastPrice, previousClose: lastPrice, currency: ticker.startsWith("METAL") ? "USD" : "AUD", fetchedAt });

beforeEach(() => {
  sqlite = new Database(":memory:");
  db = drizzle(sqlite, { schema });
  sqlite.exec(createTableSql(schema.priceCache));
  yahoo.quote.mockReset();
  yahoo.chart.mockReset();
});
afterEach(() => sqlite.close());

describe("share quotes", () => {
  it("keeps the last known price, flagged stale, when Yahoo fails, and lists what has no price at all", async () => {
    await cache("AAA.AX", 10, hoursAgo(3));
    yahoo.quote.mockRejectedValue(new Error("Quote not found"));
    const { quotes, unpriced } = await getQuotesDetailed(["AAA.AX", "BBB.AX"], true);
    expect(quotes).toHaveLength(1);
    expect(quotes[0]).toMatchObject({ ticker: "AAA.AX", lastPrice: 10, stale: true, fromCache: true });
    expect(quotes[0].staleSince).toBe((await db.select().from(schema.priceCache).limit(1))[0]!.fetchedAt);
    expect(quotes[0].staleReason).toMatch(/last price fetched/);
    expect(unpriced).toEqual([{ ticker: "BBB.AX", reason: "Quote not found" }]);
    // Existing callers still receive the position instead of losing it.
    expect((await getQuotes(["AAA.AX"], true)).map(q => q.lastPrice)).toEqual([10]);
  });

  it("stores the exchange trade time and flags a stock that has not traded for days", async () => {
    const lastTrade = new Date(Date.now() - 30 * 86400000);
    yahoo.quote.mockResolvedValue({ regularMarketPrice: 3, regularMarketPreviousClose: 3, currency: "AUD", regularMarketTime: lastTrade });
    const first = (await getQuotesDetailed(["HALT.AX"], true)).quotes[0];
    expect(first).toMatchObject({ lastPrice: 3, stale: true, staleSince: lastTrade.toISOString(), marketTime: lastTrade.toISOString() });
    expect(first.staleReason).toMatch(/suspended or delisted/);
    // Served from the 15-minute cache, it is still flagged.
    const second = (await getQuotesDetailed(["HALT.AX"], true)).quotes[0];
    expect(yahoo.quote).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ fromCache: true, stale: true, marketTime: lastTrade.toISOString() });
  });

  it("reports a current trade as current", async () => {
    const traded = new Date(Date.now() - 60_000);
    yahoo.quote.mockResolvedValue({ regularMarketPrice: 12, regularMarketPreviousClose: 10, currency: "AUD", regularMarketTime: traded });
    const { quotes, unpriced } = await getQuotesDetailed(["LIVE.AX"], true);
    expect(quotes[0]).toMatchObject({ lastPrice: 12, stale: false, marketTime: traded.toISOString(), changePercent: 20 });
    expect(unpriced).toEqual([]);
  });

  it("asks Yahoo once for repeated observed quotes within a minute", async () => {
    yahoo.quote.mockResolvedValue({ symbol: "OBS.AX", regularMarketPrice: 5, currency: "AUD", regularMarketTime: new Date() });
    const [a, b] = await Promise.all([getObservedQuote("OBS.AX"), getObservedQuote("OBS.AX")]);
    expect(a?.price).toBe(5);
    expect(b).toBe(a);
    await getObservedQuote("OBS.AX");
    expect(yahoo.quote).toHaveBeenCalledTimes(1);
  });

  it("returns dividend-adjusted benchmark closes", async () => {
    yahoo.chart.mockResolvedValue({ meta: { symbol: "IOZ.AX" }, quotes: [
      { date: new Date("2024-01-01T00:00:00Z"), adjclose: 25 }, { date: new Date("2024-01-08T00:00:00Z"), adjclose: null },
    ] });
    expect(await getAdjustedHistory("IOZ.AX", "2024-01-01")).toEqual([{ date: "2024-01-01", close: 25 }]);
  });
});

describe("metal prices", () => {
  const today = new Date().toISOString().slice(0, 10);
  const fxUp = () => fx.rate.mockResolvedValue({ base: "USD", quote: "AUD", date: today, rate: 1.5 });
  const fxDown = () => fx.rate.mockResolvedValue(null);

  it("uses the last stored exchange rate, flagged, when the rate fetch fails", async () => {
    fxUp();
    yahoo.quote.mockImplementation(async (symbol: string) => ({ regularMarketPrice: symbol === "GC=F" ? 4000 : 50, regularMarketPreviousClose: null }));
    const live = await getMetalPrices();
    expect(live).toMatchObject({ goldAud: 6000, silverAud: 75, stale: false });

    fxDown();
    sqlite.exec(`UPDATE price_cache SET fetched_at = '${hoursAgo(26)}'`);
    const fallback = await getMetalPrices();
    expect(fallback).toMatchObject({ goldAud: 6000, stale: true, fromCache: false, staleSince: today, fxDate: today });
    expect(fallback.staleReason).toMatch(/USD\/AUD rate unavailable/);
  });

  it("uses the last stored metal prices, flagged, when the spot fetch fails", async () => {
    fxUp();
    const since = hoursAgo(30);
    await cache("METAL_GOLD", 4000, since);
    await cache("METAL_SILVER", 50, since);
    yahoo.quote.mockRejectedValue(new Error("Yahoo down"));
    const prices = await getMetalPrices();
    expect(prices).toMatchObject({ goldAud: 6000, silverAud: 75, stale: true, staleSince: since, fromCache: true });
    expect(prices.staleReason).toMatch(/Metal spot prices unavailable/);
  });

  it("fails only when there is nothing to fall back to", async () => {
    fxDown();
    await expect(getMetalPrices()).rejects.toThrow(/no earlier rate is stored/);
  });
});
