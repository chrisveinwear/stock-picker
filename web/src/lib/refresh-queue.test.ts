import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { getTableColumns, getTableName, type Table } from "drizzle-orm";
import * as schema from "@/db/schema";
import { buildRefreshTargets, dailyQuota, selectDueTargets, DEFAULT_MIN_AGE_DAYS } from "./refresh-queue";

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle<typeof schema>>;
vi.mock("@/db", () => ({ getDb: () => db }));
// The saved-report check reads markdown from disk; none of these tickers has an archive warning.
vi.mock("./report-store", () => ({ getLatestReport: () => null }));

function createTable(table: Table) {
  const columns = Object.values(getTableColumns(table)).map((c) =>
    `${c.name} ${c.getSQLType()}${c.primary ? " PRIMARY KEY" : ""}`);
  sqlite.exec(`CREATE TABLE ${getTableName(table)} (${columns.join(", ")})`);
}

const report = async (ticker: string, reportDate: string) => await db.insert(schema.researchReports).values({ ticker, reportDate });
const watch = async (ticker: string, companyName: string | null = null) => await db.insert(schema.watchlist).values({ ticker, companyName });
const hold = async (ticker: string, account = "personal", companyName: string | null = null) =>
  await db.insert(schema.portfolioHoldings).values({ ticker, account, companyName, shares: 10, avgCost: 1 });
const pick = async (ticker: string, status = "watching") => await db.insert(schema.stockPicks).values({ ticker, status });
const metal = async (name: string, ounces: number) => await db.insert(schema.metalTransactions).values({
  metal: name, account: "personal", date: "2026-01-05", type: "buy", ounces,
  ouncesAfter: ounces, avgCostAudAfter: 3000, costBaseAudAfter: 3000 * ounces,
} as typeof schema.metalTransactions.$inferInsert);

beforeEach(() => {
  sqlite = new Database(":memory:");
  db = drizzle(sqlite, { schema });
  for (const table of [schema.watchlist, schema.portfolioHoldings, schema.researchReports, schema.stockPicks, schema.metalTransactions]) {
    createTable(table);
  }
  // Midday in Brisbane on 9 December 2026.
  vi.useFakeTimers({ now: new Date("2026-12-09T02:00:00Z"), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  sqlite.close();
});

const tickers = (targets: { ticker: string }[]) => targets.map((t) => t.ticker);

describe("buildRefreshTargets", () => {
  it("merges the watchlist and every portfolio account into one entry per ticker", async () => {
    await watch("CBA.AX", "Commonwealth Bank");
    await hold("CBA.AX", "personal");
    await hold("CBA.AX", "maxwell");
    await hold("WOW", "personal", "Woolworths");
    const targets = await buildRefreshTargets();
    expect(tickers(targets).sort()).toEqual(["CBA.AX", "WOW.AX"]);
    const cba = targets.find((t) => t.ticker === "CBA.AX")!;
    expect(cba).toMatchObject({ type: "stock", name: "Commonwealth Bank", source: ["watchlist", "portfolio"] });
  });

  it("leaves out what cannot be researched as an ASX company", async () => {
    await hold("FSF0581AU");      // managed fund code
    await hold("CMX.AX");         // suspended
    await watch("URW.AX");        // delisted
    await hold("TLS.AX");
    expect(tickers(await buildRefreshTargets())).toEqual(["TLS.AX"]);
  });

  it("follows a renamed listing under its current code", async () => {
    await hold("NIB");
    await report("NHF.AX", "2026-12-01");
    expect(await buildRefreshTargets()).toMatchObject([{ ticker: "NHF.AX", lastReportDate: "2026-12-01" }]);
  });

  it("treats metals and commodities as such, never as the look-alike ASX code", async () => {
    await watch("GOLD");
    await watch("Copper");
    await metal("silver", 5);
    await metal("platinum", 2);
    await metal("platinum", -2); // fully sold — no position left
    const targets = await buildRefreshTargets();
    expect(targets.find((t) => t.ticker === "GOLD")).toMatchObject({ type: "metal", source: ["watchlist"] });
    expect(targets.find((t) => t.ticker === "COPPER")).toMatchObject({ type: "commodity" });
    expect(targets.find((t) => t.ticker === "SILVER")).toMatchObject({ type: "metal", source: ["metals"] });
    expect(tickers(targets)).not.toContain("PLATINUM");
    expect(tickers(targets)).not.toContain("GOLD.AX");
  });

  it("orders never-researched first, then oldest report first, and ages from the latest report", async () => {
    await hold("AAA.AX"); await hold("BBB.AX"); await hold("CCC.AX"); await hold("DDD.AX");
    await report("BBB.AX", "2026-11-01");
    await report("BBB.AX", "2026-12-08"); // the newer one counts
    await report("CCC.AX", "2026-11-20");
    const targets = await buildRefreshTargets();
    expect(tickers(targets)).toEqual(["AAA.AX", "DDD.AX", "CCC.AX", "BBB.AX"]);
    expect(targets[0]).toMatchObject({ lastReportDate: null, ageDays: null });
    expect(targets[2]).toMatchObject({ lastReportDate: "2026-11-20", ageDays: 19 });
    expect(targets[3]).toMatchObject({ lastReportDate: "2026-12-08", ageDays: 1 });
  });

  it("counts age by the Brisbane calendar day, not UTC", async () => {
    await hold("AAA.AX");
    await report("AAA.AX", "2026-12-09");
    // 00:30 on the 10th in Brisbane is still the 9th in UTC.
    vi.setSystemTime(new Date("2026-12-09T14:30:00Z"));
    expect((await buildRefreshTargets())[0].ageDays).toBe(1);
  });

  it("adds saved reports and open picks only when asked", async () => {
    await hold("AAA.AX");
    await report("ZZZ.AX", "2026-10-01"); // a report for something no longer held or watched
    await report("OIL", "2026-10-01");
    await pick("PPP");
    await pick("SSS.AX", "sold");
    expect(tickers(await buildRefreshTargets())).toEqual(["AAA.AX"]);
    const all = await buildRefreshTargets(true);
    expect(tickers(all).sort()).toEqual(["AAA.AX", "OIL", "PPP.AX", "ZZZ.AX"]);
    expect(all.find((t) => t.ticker === "OIL")).toMatchObject({ type: "commodity", source: ["report"] });
    expect(all.find((t) => t.ticker === "PPP.AX")).toMatchObject({ source: ["pick"] });
  });
});

describe("dailyQuota", () => {
  it("spreads the list over 28 days, with at least one a day", () => {
    expect(dailyQuota(0)).toBe(0);
    expect(dailyQuota(-3)).toBe(0);
    expect(dailyQuota(1)).toBe(1);
    expect(dailyQuota(28)).toBe(1);
    expect(dailyQuota(29)).toBe(2);
    expect(dailyQuota(60)).toBe(3);
  });
});

describe("selectDueTargets", () => {
  beforeEach(async () => {
    await hold("NEW.AX");                                  // never researched
    await hold("OLD.AX"); await report("OLD.AX", "2026-10-01");  // 69 days
    await hold("EDGE.AX"); await report("EDGE.AX", "2026-11-14"); // exactly 25 days
    await hold("FRESH.AX"); await report("FRESH.AX", "2026-12-01"); // 8 days
  });

  it("selects what is past the minimum age, stalest first, up to the quota", async () => {
    expect(DEFAULT_MIN_AGE_DAYS).toBe(25);
    const selection = await selectDueTargets();
    expect(selection).toMatchObject({ total: 4, quota: 1, dueCount: 3 });
    expect(tickers(selection.targets)).toEqual(["NEW.AX"]);
  });

  it("honours overrides for the quota and the minimum age", async () => {
    expect(tickers((await selectDueTargets({ perDay: 10 })).targets)).toEqual(["NEW.AX", "OLD.AX", "EDGE.AX"]);
    expect(tickers((await selectDueTargets({ perDay: 10, minAgeDays: 7 })).targets)).toEqual(["NEW.AX", "OLD.AX", "EDGE.AX", "FRESH.AX"]);
    expect(await selectDueTargets({ perDay: 10, minAgeDays: 100 })).toMatchObject({ dueCount: 1 });
  });

  it("reports nothing due for an empty list", async () => {
    sqlite.exec("DELETE FROM portfolio_holdings");
    expect(await selectDueTargets()).toEqual({ targets: [], total: 0, quota: 0, dueCount: 0 });
  });
});
