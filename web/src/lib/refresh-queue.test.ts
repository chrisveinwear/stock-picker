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

const report = (ticker: string, reportDate: string) => db.insert(schema.researchReports).values({ ticker, reportDate }).run();
const watch = (ticker: string, companyName: string | null = null) => db.insert(schema.watchlist).values({ ticker, companyName }).run();
const hold = (ticker: string, account = "personal", companyName: string | null = null) =>
  db.insert(schema.portfolioHoldings).values({ ticker, account, companyName, shares: 10, avgCost: 1 }).run();
const pick = (ticker: string, status = "watching") => db.insert(schema.stockPicks).values({ ticker, status }).run();
const metal = (name: string, ounces: number) => db.insert(schema.metalTransactions).values({
  metal: name, account: "personal", date: "2026-01-05", type: "buy", ounces,
  ouncesAfter: ounces, avgCostAudAfter: 3000, costBaseAudAfter: 3000 * ounces,
} as typeof schema.metalTransactions.$inferInsert).run();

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
  it("merges the watchlist and every portfolio account into one entry per ticker", () => {
    watch("CBA.AX", "Commonwealth Bank");
    hold("CBA.AX", "personal");
    hold("CBA.AX", "maxwell");
    hold("WOW", "personal", "Woolworths");
    const targets = buildRefreshTargets();
    expect(tickers(targets).sort()).toEqual(["CBA.AX", "WOW.AX"]);
    const cba = targets.find((t) => t.ticker === "CBA.AX")!;
    expect(cba).toMatchObject({ type: "stock", name: "Commonwealth Bank", source: ["watchlist", "portfolio"] });
  });

  it("leaves out what cannot be researched as an ASX company", () => {
    hold("FSF0581AU");      // managed fund code
    hold("CMX.AX");         // suspended
    watch("URW.AX");        // delisted
    hold("TLS.AX");
    expect(tickers(buildRefreshTargets())).toEqual(["TLS.AX"]);
  });

  it("follows a renamed listing under its current code", () => {
    hold("NIB");
    report("NHF.AX", "2026-12-01");
    expect(buildRefreshTargets()).toMatchObject([{ ticker: "NHF.AX", lastReportDate: "2026-12-01" }]);
  });

  it("treats metals and commodities as such, never as the look-alike ASX code", () => {
    watch("GOLD");
    watch("Copper");
    metal("silver", 5);
    metal("platinum", 2);
    metal("platinum", -2); // fully sold — no position left
    const targets = buildRefreshTargets();
    expect(targets.find((t) => t.ticker === "GOLD")).toMatchObject({ type: "metal", source: ["watchlist"] });
    expect(targets.find((t) => t.ticker === "COPPER")).toMatchObject({ type: "commodity" });
    expect(targets.find((t) => t.ticker === "SILVER")).toMatchObject({ type: "metal", source: ["metals"] });
    expect(tickers(targets)).not.toContain("PLATINUM");
    expect(tickers(targets)).not.toContain("GOLD.AX");
  });

  it("orders never-researched first, then oldest report first, and ages from the latest report", () => {
    hold("AAA.AX"); hold("BBB.AX"); hold("CCC.AX"); hold("DDD.AX");
    report("BBB.AX", "2026-11-01");
    report("BBB.AX", "2026-12-08"); // the newer one counts
    report("CCC.AX", "2026-11-20");
    const targets = buildRefreshTargets();
    expect(tickers(targets)).toEqual(["AAA.AX", "DDD.AX", "CCC.AX", "BBB.AX"]);
    expect(targets[0]).toMatchObject({ lastReportDate: null, ageDays: null });
    expect(targets[2]).toMatchObject({ lastReportDate: "2026-11-20", ageDays: 19 });
    expect(targets[3]).toMatchObject({ lastReportDate: "2026-12-08", ageDays: 1 });
  });

  it("counts age by the Brisbane calendar day, not UTC", () => {
    hold("AAA.AX");
    report("AAA.AX", "2026-12-09");
    // 00:30 on the 10th in Brisbane is still the 9th in UTC.
    vi.setSystemTime(new Date("2026-12-09T14:30:00Z"));
    expect(buildRefreshTargets()[0].ageDays).toBe(1);
  });

  it("adds saved reports and open picks only when asked", () => {
    hold("AAA.AX");
    report("ZZZ.AX", "2026-10-01"); // a report for something no longer held or watched
    report("OIL", "2026-10-01");
    pick("PPP");
    pick("SSS.AX", "sold");
    expect(tickers(buildRefreshTargets())).toEqual(["AAA.AX"]);
    const all = buildRefreshTargets(true);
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
  beforeEach(() => {
    hold("NEW.AX");                                  // never researched
    hold("OLD.AX"); report("OLD.AX", "2026-10-01");  // 69 days
    hold("EDGE.AX"); report("EDGE.AX", "2026-11-14"); // exactly 25 days
    hold("FRESH.AX"); report("FRESH.AX", "2026-12-01"); // 8 days
  });

  it("selects what is past the minimum age, stalest first, up to the quota", () => {
    expect(DEFAULT_MIN_AGE_DAYS).toBe(25);
    const selection = selectDueTargets();
    expect(selection).toMatchObject({ total: 4, quota: 1, dueCount: 3 });
    expect(tickers(selection.targets)).toEqual(["NEW.AX"]);
  });

  it("honours overrides for the quota and the minimum age", () => {
    expect(tickers(selectDueTargets({ perDay: 10 }).targets)).toEqual(["NEW.AX", "OLD.AX", "EDGE.AX"]);
    expect(tickers(selectDueTargets({ perDay: 10, minAgeDays: 7 }).targets)).toEqual(["NEW.AX", "OLD.AX", "EDGE.AX", "FRESH.AX"]);
    expect(selectDueTargets({ perDay: 10, minAgeDays: 100 })).toMatchObject({ dueCount: 1 });
  });

  it("reports nothing due for an empty list", () => {
    sqlite.exec("DELETE FROM portfolio_holdings");
    expect(selectDueTargets()).toEqual({ targets: [], total: 0, quota: 0, dueCount: 0 });
  });
});
