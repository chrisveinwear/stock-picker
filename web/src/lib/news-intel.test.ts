import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { getTableColumns, getTableName, type Table } from "drizzle-orm";
import * as schema from "@/db/schema";
import { buildNewsDigest, getMaterialAnnouncements, getNewsHealth, trackedEquityTickers } from "./news-intel";
import { fetchRecentNews } from "./news-fetcher";
import { classifierAvailable, classifyNews } from "./ai/classifier";

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle<typeof schema>>;
vi.mock("@/db", () => ({ getDb: () => db }));
vi.mock("./news-fetcher", () => ({ fetchRecentNews: vi.fn() }));
vi.mock("./ai/classifier", () => ({ classifyNews: vi.fn(), classifierAvailable: vi.fn() }));

function createTable(table: Table, extra = "") {
  const columns = Object.values(getTableColumns(table)).map((c) =>
    `${c.name} ${c.getSQLType()}${c.primary ? " PRIMARY KEY" : ""}${c.name === "seen" || c.name === "thesis_flag" ? " DEFAULT 0" : ""}`);
  sqlite.exec(`CREATE TABLE ${getTableName(table)} (${columns.join(", ")}${extra})`);
}

const hold = async (ticker: string, companyName: string | null = null) =>
  await db.insert(schema.portfolioHoldings).values({ ticker, companyName, shares: 1, avgCost: 1 });
const watch = async (ticker: string, companyName: string | null = null) => await db.insert(schema.watchlist).values({ ticker, companyName });
const pick = async (ticker: string, status = "watching") => await db.insert(schema.stockPicks).values({ ticker, status });
const headline = (ticker: string, n: number) => ({
  title: `${ticker} headline ${n}`, url: `https://news.example/${ticker}/${n}`, publishedAt: new Date().toISOString(),
});
const rated = { sentiment: "negative" as const, impact: "high" as const, thesisFlag: false, thesisNote: null, aiSummary: "Matters." };

beforeEach(() => {
  sqlite = new Database(":memory:");
  db = drizzle(sqlite, { schema });
  for (const table of [schema.portfolioHoldings, schema.watchlist, schema.stockPicks, schema.researchReports, schema.newsFetchState]) {
    createTable(table);
  }
  createTable(schema.newsItems, ", UNIQUE (ticker, url)");
  vi.mocked(classifierAvailable).mockReturnValue(true);
  vi.mocked(fetchRecentNews).mockImplementation(async (ticker: string) =>
    ({ source: "yahoo", items: [headline(ticker, 1)] }) as Awaited<ReturnType<typeof fetchRecentNews>>);
});
afterEach(() => {
  sqlite.close();
  vi.resetAllMocks();
});

describe("trackedEquityTickers", () => {
  it("covers holdings, the watchlist and open picks, once each", async () => {
    await hold("CBA.AX", "Commonwealth Bank");
    await hold("CBA.AX");
    await watch("WOW.AX", "Woolworths");
    await watch("cba.ax", "Duplicate of a holding");
    await pick("CSL.AX");
    await pick("TLS.AX", "sold");
    expect(await trackedEquityTickers()).toEqual([
      { ticker: "CBA.AX", companyName: "Commonwealth Bank" },
      { ticker: "WOW.AX", companyName: "Woolworths" },
      { ticker: "CSL.AX", companyName: null },
    ]);
  });

  it("skips funds, metals, commodities and delisted codes, and follows renames", async () => {
    await hold("FSF0581AU");
    await watch("GOLD");
    await watch("COPPER");
    await watch("URW.AX");
    await watch("NIB.AX");
    expect((await trackedEquityTickers()).map((t) => t.ticker)).toEqual(["NHF.AX"]);
  });
});

describe("buildNewsDigest", () => {
  it("fetches and rates news for watched names as well as holdings", async () => {
    await hold("CBA.AX");
    await watch("WOW.AX");
    vi.mocked(classifyNews).mockResolvedValue([rated, rated]);
    const run = await buildNewsDigest();
    expect(vi.mocked(fetchRecentNews).mock.calls.map(([ticker]) => ticker)).toEqual(["CBA.AX", "WOW.AX"]);
    expect(run).toMatchObject({ refreshed: 2, added: 2, classified: true, classifyError: null, unclassified: 0 });
    expect((await getMaterialAnnouncements()).map((a) => a.ticker).sort()).toEqual(["CBA.AX", "WOW.AX"]);
    expect(await getNewsHealth()).toMatchObject({ unclassified: 0, classifierError: null, items: [] });
  });

  it("says so when the classifier fails, instead of storing unrated news silently", async () => {
    await hold("CBA.AX");
    await watch("WOW.AX");
    vi.mocked(classifyNews).mockRejectedValue(new Error("Claude CLI is not signed in."));
    const run = await buildNewsDigest();
    expect(run).toMatchObject({ added: 2, classified: false, classifyError: "Claude CLI is not signed in.", unclassified: 2 });
    expect(run.results.every((r) => r.error?.includes("not signed in") && !r.retryNeeded)).toBe(true);
    // Nothing reaches the announcement list…
    expect(await getMaterialAnnouncements()).toEqual([]);
    // …so the health check has to carry the news.
    const health = await getNewsHealth();
    expect(health).toMatchObject({ unclassified: 2, classifierError: "Claude CLI is not signed in." });
    expect(health.items.map((i) => i.title).sort()).toEqual(["CBA.AX headline 1", "WOW.AX headline 1"]);
    expect(health.checkedAt).not.toBeNull();
  });

  it("says so when no classifier is installed at all", async () => {
    await hold("CBA.AX");
    vi.mocked(classifierAvailable).mockReturnValue(false);
    const run = await buildNewsDigest();
    expect(classifyNews).not.toHaveBeenCalled();
    expect(run.classifyError).toMatch(/No news classifier is available/);
    expect((await getNewsHealth()).classifierError).toMatch(/No news classifier is available/);
  });

  it("rates the backlog and clears the warning once the classifier works again", async () => {
    await hold("CBA.AX");
    vi.mocked(classifyNews).mockRejectedValueOnce(new Error("Claude CLI is not signed in."));
    await buildNewsDigest();
    expect((await getNewsHealth()).unclassified).toBe(1);

    vi.mocked(fetchRecentNews).mockResolvedValue({ source: "yahoo", items: [] } as Awaited<ReturnType<typeof fetchRecentNews>>);
    vi.mocked(classifyNews).mockResolvedValue([rated]);
    const run = await buildNewsDigest();
    expect(run).toMatchObject({ added: 0, classified: true, classifyError: null, unclassified: 0 });
    expect(await getNewsHealth()).toMatchObject({ unclassified: 0, classifierError: null });
    expect(await getMaterialAnnouncements()).toHaveLength(1);
  });

  it("keeps a recorded failure when a later run had nothing to rate for its tickers", async () => {
    await hold("CBA.AX");
    await watch("WOW.AX");
    vi.mocked(classifyNews).mockRejectedValue(new Error("Claude CLI is not signed in."));
    await buildNewsDigest();
    // A retry limited to a ticker with no news of its own and no backlog.
    await db.delete(schema.newsItems).where(sqlEq("WOW.AX"));
    vi.mocked(fetchRecentNews).mockResolvedValue({ source: "yahoo", items: [] } as Awaited<ReturnType<typeof fetchRecentNews>>);
    const retry = await buildNewsDigest({ tickers: new Set(["WOW.AX"]) });
    expect(retry).toMatchObject({ classified: false, classifyError: null, unclassified: 1 });
    expect((await getNewsHealth()).classifierError).toBe("Claude CLI is not signed in.");
  });

  it("does not treat the classifier's bookkeeping row as a ticker", async () => {
    await hold("CBA.AX");
    vi.mocked(classifyNews).mockResolvedValue([rated]);
    await buildNewsDigest();
    await buildNewsDigest();
    expect(vi.mocked(fetchRecentNews).mock.calls.every(([ticker]) => ticker === "CBA.AX")).toBe(true);
  });
});

import { eq } from "drizzle-orm";
function sqlEq(ticker: string) {
  return eq(schema.newsItems.ticker, ticker);
}
