import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { getTableColumns } from "drizzle-orm";
import * as schema from "@/db/schema";
import { emptyFinancialYear, type EquityFundamentals, type FinancialYear } from "../yahoo-finance";
import type { ResearchAlert } from "../research-alerts";
import { buildEntryRows, entryRow, morningstarView } from "./entry";
import { entryThresholdFor } from "./report-thresholds";
import { readReport } from "../report-store";
import path from "node:path";

const reportsDir = path.join(__dirname, "..", "..", "..", "reports");
import { financialKind, screenCompany } from "./screen";
import { ensureScreenTables, getScreenState, parseMetrics, passesScreen, runPassingTickers, runScreen, type ScreenDeps } from "./store";
import { getUniverse, holdingsDate, parseHoldingsCsv, toUniverse, universeAgeDays, type Universe } from "./universe";

const fundamentals = (over: Partial<EquityFundamentals> = {}): EquityFundamentals => ({
  ticker: "AAA.AX", priceAsOf: "2026-12-08T04:00:00Z", companyName: "Triple A", sector: "Industrials", industry: "Conglomerates",
  priceCurrency: "AUD", financialCurrency: "AUD", price: 10, previousClose: 10, marketCap: 1e9, sharesOutstanding: 1e8,
  trailingPE: 12, forwardPE: 11, priceToBook: 2, epsTrailing: 0.83, epsForward: 0.9, dividendYieldPct: 4,
  fiftyTwoWeekHigh: 12, fiftyTwoWeekLow: 8, beta: 1, totalRevenue: 1000, ebitda: 300, grossMarginsPct: 40,
  operatingMarginsPct: 25, profitMarginsPct: 15, returnOnEquityPct: 20, totalDebt: 200, totalCash: 50,
  freeCashflow: 120, debtToEquity: 25, targetMeanPrice: null, targetLowPrice: null, targetHighPrice: null,
  numberOfAnalystOpinions: null, recommendationKey: null, ...over,
});

const year = (date: string, over: Partial<FinancialYear> = {}): FinancialYear => ({
  ...emptyFinancialYear(date), totalRevenue: 1000, ebit: 250, interestExpense: 20, netIncome: 150,
  operatingCashFlow: 200, capitalExpenditure: -60, freeCashFlow: 140, totalDebt: 200,
  cashAndCashEquivalents: 50, stockholdersEquity: 800, ordinarySharesNumber: 100, ...over,
});
const fourYears = (over: Partial<FinancialYear> = {}) =>
  ["2023-06-30", "2024-06-30", "2025-06-30", "2026-06-30"].map(d => year(d, over));

describe("universe", () => {
  it("ships a dated ASX 200 list with unique, well-formed tickers", () => {
    const u = getUniverse();
    expect(u.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(u.constituents.length).toBeGreaterThanOrEqual(190);
    expect(u.constituents.length).toBeLessThanOrEqual(210);
    expect(new Set(u.constituents.map(c => c.ticker)).size).toBe(u.constituents.length);
    expect(u.constituents.every(c => /^[A-Z0-9]{3,4}\.AX$/.test(c.ticker) && c.name && c.sector)).toBe(true);
    expect(u.constituents.find(c => c.code === "CBA")?.sector).toBe("Financials");
  });

  it("drops duplicate and malformed codes and reports the list's age", () => {
    const u = toUniverse({ index: "x", asOf: "2026-12-01", source: "s", constituents: [["CBA", "CBA", "Financials"], ["CBA", "dup", "x"], ["bad code", "n", "s"], ["WOW", "Woolworths", ""]] });
    expect(u.constituents.map(c => c.ticker)).toEqual(["CBA.AX", "WOW.AX"]);
    expect(u.constituents[1].sector).toBe("Unknown");
    expect(universeAgeDays(u, new Date("2026-12-09T00:00:00Z"))).toBe(8);
  });

  it("parses an iShares holdings file, keeping equities only", () => {
    const csv = [
      "﻿iShares Core S&P/ASX 200 ETF", 'Fund Holdings as of,"08/Dec/2026"', "Shares Outstanding,\"200,000,000\"", "",
      "Ticker,Name,Sector,Asset Class,Market Value,Weight (%),Notional Value,Shares,Price,Location,Exchange,Currency",
      'CBA,COMMONWEALTH BANK OF AUSTRALIA,Financials,Equity,"800,000,000.00",10.10,"800,000,000.00","5,000,000",160.00,Australia,Asx - All Markets,AUD',
      'BHP,"BHP GROUP LTD, ORD",Materials,Equity,"700,000,000.00",9.00,"700,000,000.00","15,000,000",46.00,Australia,Asx - All Markets,AUD',
      'AUD,AUD CASH,Cash and/or Derivatives,Cash,"1,000,000.00",0.01,"1,000,000.00","1,000,000",100.00,Australia,-,AUD',
      'XPZ6,SPI 200 DEC 26,Cash and/or Derivatives,Futures,0.00,0.00,"5,000,000.00",25,8900.00,Australia,Asx,AUD',
      "", '"The content contained herein is owned or licensed by BlackRock"',
    ].join("\n");
    const parsed = parseHoldingsCsv(csv);
    expect(parsed.asOf).toBe("2026-12-08");
    expect(parsed.constituents).toEqual([["BHP", "BHP GROUP LTD, ORD", "Materials"], ["CBA", "COMMONWEALTH BANK OF AUSTRALIA", "Financials"]]);
    expect(parsed.skipped).toBe(3);
    expect(() => parseHoldingsCsv("<html>blocked</html>")).toThrow(/header/);
    expect(holdingsDate("Dec 8, 2026")).toBe("2026-12-08");
    expect(holdingsDate("no date")).toBeNull();
  });
});

describe("screenCompany", () => {
  it("passes a sound business on all seven tests", () => {
    const out = screenCompany({ fundamentals: fundamentals(), history: fourYears() });
    expect(out).toMatchObject({ passes: 7, fails: 0, gaps: 0, notApplicable: 0, kind: null, peIdeal: true, roeYears: 4 });
    expect(out.metrics.roe.value).toBeCloseTo(0.1875);
    expect(out.metrics.roe.note).toMatch(/4 years/);
    expect(out.metrics.interestCover.value).toBe(12.5);
    expect(out.metrics.fcf).toMatchObject({ value: 3, status: "pass" });
  });

  it("applies each threshold", () => {
    const out = screenCompany({
      fundamentals: fundamentals({ trailingPE: 25, priceToBook: 3 }),
      history: fourYears({ netIncome: 50, totalDebt: 900, ebit: 60, interestExpense: 20 }).map((y, i) => i === 2 ? { ...y, freeCashFlow: -5 } : y),
    });
    for (const key of ["pe", "pb", "roe", "netMargin", "debtToEquity", "interestCover", "fcf"] as const) {
      expect(out.metrics[key].status, key).toBe("fail");
    }
    expect(out.metrics.fcf.note).toMatch(/2 of the last 3/);
    expect(screenCompany({ fundamentals: fundamentals({ trailingPE: 17 }), history: fourYears() }).peIdeal).toBe(false);
  });

  it("records missing data as a gap, never as a pass or a fail", () => {
    const out = screenCompany({ fundamentals: null, history: [] });
    expect(out).toMatchObject({ passes: 0, fails: 0, gaps: 7 });
    // Two years of statements cannot support a multi-year ROE or a three-year cash flow test.
    const thin = screenCompany({ fundamentals: fundamentals(), history: fourYears().slice(2) });
    expect(thin.metrics.roe.status).toBe("gap");
    expect(thin.metrics.fcf).toMatchObject({ status: "gap", value: 2 });
    expect(thin.metrics.pe.status).toBe("pass");
    // A year with no reported cash flow is a gap even when the other two are positive.
    const hole = screenCompany({ fundamentals: fundamentals(), history: fourYears().map((y, i) => i === 2 ? { ...y, freeCashFlow: null, operatingCashFlow: null } : y) });
    expect(hole.metrics.fcf.status).toBe("gap");
  });

  it("treats a loss-maker as failing P/E and a debt-free company as covering its interest", () => {
    const loss = screenCompany({ fundamentals: fundamentals({ trailingPE: null, epsTrailing: -0.2 }), history: fourYears() });
    expect(loss.metrics.pe).toMatchObject({ status: "fail", value: null });
    const noDebt = screenCompany({ fundamentals: fundamentals(), history: fourYears({ totalDebt: 0, interestExpense: null }) });
    expect(noDebt.metrics.interestCover).toMatchObject({ status: "pass", note: "No debt reported" });
    const unknown = screenCompany({ fundamentals: fundamentals(), history: fourYears({ interestExpense: null }) });
    expect(unknown.metrics.interestCover.status).toBe("gap");
  });

  it("falls back to Yahoo's summary ratios when statements are missing, and says so", () => {
    const out = screenCompany({ fundamentals: fundamentals({ debtToEquity: 140, profitMarginsPct: 12 }), history: [] });
    expect(out.metrics.debtToEquity).toMatchObject({ status: "fail", value: 1.4 });
    expect(out.metrics.netMargin).toMatchObject({ status: "pass", value: 0.12 });
    expect(out.metrics.netMargin.note).toMatch(/no annual statement/);
  });

  it("marks ratios that do not fit banks, insurers and property trusts as not applicable", () => {
    expect(financialKind("Financial Services", "Banks - Diversified")).toBe("bank");
    expect(financialKind("Financial Services", "Insurance - Property & Casualty")).toBe("insurer");
    expect(financialKind("Financial Services", "Insurance Brokers")).toBeNull();
    expect(financialKind("Real Estate", "REIT - Industrial")).toBe("reit");
    expect(financialKind("Real Estate", "Real Estate Services")).toBeNull();
    expect(financialKind("Real Estate", null, "Charter Hall Retail REIT")).toBe("reit");
    expect(financialKind("Financials", "Capital Markets")).toBeNull();

    // A bank's debt/equity of 9 and thin interest cover would fail outright if they were applied.
    const bank = screenCompany({
      fundamentals: fundamentals({ sector: "Financial Services", industry: "Banks - Diversified", trailingPE: 18, priceToBook: 2.2 }),
      history: fourYears({ totalDebt: 7200, ebit: 30, freeCashFlow: -400 }),
    });
    expect(bank.kind).toBe("bank");
    for (const key of ["netMargin", "debtToEquity", "interestCover", "fcf"] as const) expect(bank.metrics[key].status, key).toBe("na");
    expect(bank).toMatchObject({ passes: 3, fails: 0, notApplicable: 4 });
    expect(bank.metrics.debtToEquity.note).toMatch(/CET1/);

    const reit = screenCompany({ fundamentals: fundamentals({ industry: "REIT - Retail", trailingPE: 40 }), history: fourYears() });
    expect(reit.metrics.pe.status).toBe("na");
    expect(reit.metrics.debtToEquity.status).toBe("pass");
    const insurer = screenCompany({ fundamentals: fundamentals({ industry: "Insurance - Diversified" }), history: fourYears() });
    expect(insurer.notApplicable).toBe(2);
  });
});

function memoryDb() {
  const sqlite = new Database(":memory:");
  return drizzle(sqlite, { schema });
}
const universe: Universe = toUniverse({ index: "Test", asOf: "2026-12-01", source: "fixture",
  constituents: [["AAA", "Triple A", "Industrials"], ["BBB", "Bee Bank", "Financials"], ["CCC", "Sea Co", "Materials"], ["DDD", "Dee", "Energy"]] });

function deps(over: Partial<ScreenDeps> = {}) {
  const calls: string[] = [], sleeps: number[] = [];
  let tick = Date.parse("2026-12-09T00:00:00Z");
  const d: ScreenDeps = {
    fundamentals: async t => { calls.push(t); return fundamentals({ ticker: t, industry: t === "BBB.AX" ? "Banks - Regional" : "Conglomerates" }); },
    history: async () => fourYears(),
    sleep: async ms => { sleeps.push(ms); },
    now: () => new Date(tick += 1000),
    ...over,
  };
  return { d, calls, sleeps };
}

describe("runScreen", () => {
  it("creates tables that match the schema", () => {
    const db = memoryDb();
    ensureScreenTables(db.$client);
    for (const [name, table] of [["screen_results", schema.screenResults], ["screen_runs", schema.screenRuns]] as const) {
      const actual = (db.$client.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map(c => c.name).sort();
      expect(actual).toEqual(Object.values(getTableColumns(table)).map(c => c.name).sort());
    }
  });

  it("screens every constituent, throttled, and stores each metric's status", async () => {
    const db = memoryDb();
    const { d, sleeps } = deps();
    const result = await runScreen(db, universe, d);
    expect(result).toMatchObject({ screened: 4, errors: 0, remaining: 0, complete: true, resumed: false });
    expect(sleeps).toEqual([1000, 1000, 1000]);
    const state = await getScreenState(db);
    expect(state.rows).toHaveLength(4);
    expect(state.lastFinished?.universeAsOf).toBe("2026-12-01");
    expect(state.inProgress).toBeNull();
    const bank = state.rows.find(r => r.ticker === "BBB.AX")!;
    expect(bank).toMatchObject({ kind: "bank", sector: "Financials", industry: "Banks - Regional", notApplicable: 4, pe: 12, roeYears: 4 });
    expect(parseMetrics(bank).fcf.status).toBe("na");
    expect(parseMetrics(state.rows.find(r => r.ticker === "AAA.AX")!).roe).toMatchObject({ status: "pass" });
  });

  it("records which tickers passed when a run completes, for the weekly digest", async () => {
    const db = memoryDb();
    const paused = await runScreen(db, universe, deps().d, { limit: 2 });
    expect((await db.select().from(schema.screenRuns))[0].passingTickers).toBeNull();
    await runScreen(db, universe, deps().d);
    const run = (await db.select().from(schema.screenRuns)).find(r => r.id === paused.runId)!;
    const passing = runPassingTickers(run)!;
    expect(passing).toEqual((await getScreenState(db)).rows.filter(passesScreen).map(r => r.ticker).sort());
    expect(passing.length).toBeGreaterThan(0);
    expect(runPassingTickers({ passingTickers: "not json" })).toBeNull();
    expect(passesScreen({ status: "ok", passes: 7, fails: 0, gaps: 0 })).toBe(true);
    expect(passesScreen({ status: "ok", passes: 6, fails: 0, gaps: 1 })).toBe(false);
    expect(passesScreen({ status: "error", passes: 0, fails: 0, gaps: 7 })).toBe(false);
  });

  it("adds the pass-list column to a screen_runs table created before it", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE screen_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, finished_at TEXT, universe_as_of TEXT, universe_size INTEGER NOT NULL)");
    sqlite.exec("INSERT INTO screen_runs (started_at, finished_at, universe_size) VALUES ('2026-12-01', '2026-12-01', 200)");
    ensureScreenTables(sqlite);
    const db = drizzle(sqlite, { schema });
    expect(await db.select().from(schema.screenRuns)).toMatchObject([{ universeSize: 200, passingTickers: null }]);
  });

  it("resumes an interrupted run without refetching finished tickers", async () => {
    const db = memoryDb();
    const first = deps();
    const paused = await runScreen(db, universe, first.d, { limit: 2 });
    expect(paused).toMatchObject({ screened: 2, remaining: 2, complete: false });
    expect(await getScreenState(db)).toMatchObject({ lastFinished: null, inProgressDone: 2 });

    const second = deps();
    const finished = await runScreen(db, universe, second.d);
    expect(finished).toMatchObject({ runId: paused.runId, resumed: true, screened: 2, complete: true });
    expect(second.calls).toEqual(["CCC.AX", "DDD.AX"]);

    // A finished run is not resumed: the next invocation starts a new pass over everything.
    const third = deps();
    const next = await runScreen(db, universe, third.d);
    expect(next.runId).not.toBe(paused.runId);
    expect(third.calls).toHaveLength(4);
  });

  it("abandons a stale unfinished run and honours --fresh", async () => {
    const db = memoryDb();
    const a = await runScreen(db, universe, deps().d, { limit: 1 });
    const late = deps({ now: () => new Date("2026-12-20T00:00:00Z") });
    const b = await runScreen(db, universe, late.d, { limit: 1 });
    expect(b.resumed).toBe(false);
    expect(b.runId).not.toBe(a.runId);
    const c = await runScreen(db, universe, late.d, { fresh: true, limit: 1 });
    expect(c.runId).not.toBe(b.runId);
    expect((await db.select().from(schema.screenRuns)).filter(r => !r.finishedAt)).toHaveLength(1);
  });

  it("records a failed fetch as a data gap and retries it on resume", async () => {
    const db = memoryDb();
    const failing = deps({
      fundamentals: async t => t === "CCC.AX" ? null : fundamentals({ ticker: t }),
      history: async t => { if (t === "CCC.AX" || t === "DDD.AX") throw new Error("HTTP 429"); return fourYears(); },
    });
    const result = await runScreen(db, universe, failing.d, { limit: 4 });
    expect(result).toMatchObject({ screened: 4, errors: 1, complete: true });
    const state = await getScreenState(db);
    const none = state.rows.find(r => r.ticker === "CCC.AX")!;
    expect(none).toMatchObject({ status: "error", passes: 0, fails: 0, gaps: 7 });
    expect(none.error).toMatch(/No quote.*HTTP 429/);
    // Fundamentals alone still screen what they can; the statement tests are gaps, not fails.
    const partial = state.rows.find(r => r.ticker === "DDD.AX")!;
    expect(partial).toMatchObject({ status: "ok", fails: 0 });
    expect(partial.gaps).toBeGreaterThan(0);
    expect(state).toMatchObject({ noData: 1, withGaps: 2 });

    // Interrupted before finishing: the errored ticker is retried, the good ones are not.
    const db2 = memoryDb();
    await runScreen(db2, universe, failing.d, { limit: 3 });
    const retry = deps();
    await runScreen(db2, universe, retry.d);
    expect(retry.calls).toEqual(["CCC.AX", "DDD.AX"]);
    expect((await getScreenState(db2)).noData).toBe(0);
  });

  it("removes results for companies that have left the index", async () => {
    const db = memoryDb();
    await runScreen(db, universe, deps().d);
    const smaller = { ...universe, constituents: universe.constituents.slice(0, 3) };
    await runScreen(db, smaller, deps().d);
    expect((await getScreenState(db)).rows.map(r => r.ticker).sort()).toEqual(["AAA.AX", "BBB.AX", "CCC.AX"]);
  });
});

const today = new Date("2026-12-09T02:00:00Z");
const alert = (over: Partial<ResearchAlert>): ResearchAlert => ({
  watchlistId: 1, ticker: "AAA.AX", companyName: "Triple A", alertEnabled: true, origins: ["watchlist"], held: false, source: "research",
  thresholdConfidence: "verified", thresholdNote: null,
  reportDate: "2026-12-01", verdict: "watch", currentPrice: 100, asOf: null, fxDate: null, changePercent: null,
  isCommodity: false, currency: "A$", fairValue: 120, fairValueBasis: "model", thresholdWithheldReason: null,
  intrinsicValueLow: null, intrinsicValueHigh: null, buyBelow: 90, sellAbove: 150, consensusBuyBelow: 90,
  consensusSellAbove: 150, priceLenses: null, zone: "hold", ...over,
});

describe("distance to entry", () => {
  it("uses the returned buy threshold and measures the fall needed to reach it", () => {
    const row = entryRow({ ticker: "AAA.AX", price: 100, priceBasis: "live", fairValue: 120, buyBelow: 90, thresholdConfidence: "verified", reportDate: "2026-12-01", onWatchlist: true, today });
    expect(row).toMatchObject({ entryPrice: 90, entryBasis: "model threshold", confidence: "verified", reportAgeDays: 8, kind: "equity" });
    expect(row.fallToEntryPct).toBeCloseTo(10);
    expect(row.marginOfSafetyPct).toBeCloseTo(16.667, 2);
  });

  it("falls back to fair value less 30% when no threshold is returned", () => {
    const row = entryRow({ ticker: "CSL.AX", price: 200.48, priceBasis: "live", fairValue: 141.98, buyBelow: null,
      thresholdWithheldReason: "Scenario values span 101% of the base value.", onWatchlist: true, today });
    expect(row.entryPrice).toBeCloseTo(99.386);
    expect(row).toMatchObject({ entryBasis: "fair value less 30%", confidence: "withheld", confidenceNote: "Scenario values span 101% of the base value." });
    expect(row.fallToEntryPct).toBeCloseTo(50.43, 1);
    expect(row.marginOfSafetyPct).toBeCloseTo(-41.2, 1);
  });

  it("labels a provisional model threshold and a manual target from the alert's confidence", () => {
    const provisional = entryRow({ ticker: "AAA.AX", price: 100, priceBasis: "live", fairValue: 120, buyBelow: 84,
      thresholdConfidence: "provisional", thresholdNote: "Scenario values span 80% of the base value.", onWatchlist: true, today });
    expect(provisional).toMatchObject({ confidence: "provisional", entryBasis: "model threshold", confidenceNote: "Scenario values span 80% of the base value." });
    const manual = entryRow({ ticker: "AAA.AX", price: 100, priceBasis: "live", fairValue: 120, buyBelow: 80, thresholdConfidence: "manual", onWatchlist: true, today });
    expect(manual).toMatchObject({ confidence: "manual", entryBasis: "manual target" });
    // A threshold with no recorded confidence is never shown as verified.
    expect(entryRow({ ticker: "AAA.AX", price: 100, priceBasis: "live", fairValue: 120, buyBelow: 80, onWatchlist: true, today }).confidence).toBe("provisional");
  });

  it("shows a price already below entry as a negative distance and handles missing values", () => {
    expect(entryRow({ ticker: "A.AX", price: 60, priceBasis: "live", fairValue: 100, onWatchlist: false, today }).fallToEntryPct).toBeCloseTo(-16.667, 2);
    const none = entryRow({ ticker: "IOZ.AX", price: 30, priceBasis: "live", fairValue: null, onWatchlist: false, today });
    expect(none).toMatchObject({ entryPrice: null, fallToEntryPct: null, marginOfSafetyPct: null, confidence: "no fair value" });
    const noPrice = entryRow({ ticker: "B.AX", price: null, priceBasis: "live", fairValue: 10, fairValueBasis: "legacy range", onWatchlist: false, today });
    expect(noPrice).toMatchObject({ entryPrice: 7, fallToEntryPct: null, priceBasis: null, confidence: "legacy range" });
  });

  it("builds one row per current report, nearest to entry first", async () => {
    const quoted: string[] = [];
    const rows = await buildEntryRows({
      today,
      alerts: [alert({}), alert({ ticker: "BBB.AX", buyBelow: null, fairValue: 50, currentPrice: 40, thresholdWithheldReason: "Bridge unavailable." })],
      reports: [
        { ticker: "AAA.AX", date: "2026-12-01", frontmatter: { ticker: "AAA.AX", verdict: "watch", reportDate: "2026-12-01" } },
        { ticker: "BBB.AX", date: "2026-11-01", frontmatter: { ticker: "BBB.AX", verdict: "avoid" } },
        { ticker: "CCC.AX", date: "2026-10-01", frontmatter: { ticker: "CCC.AX", verdict: "buy", companyName: "Sea Co" } },
        { ticker: "DDD.AX", date: "2026-10-01", frontmatter: { ticker: "DDD.AX" } },
        { ticker: "CCC", date: "2026-05-01", frontmatter: { ticker: "CCC" } },          // legacy duplicate
        { ticker: "CXM.AX", date: "2026-05-01", frontmatter: { ticker: "CXM.AX" } },    // delisted
        { ticker: "GOLD", date: "2026-12-01", frontmatter: { ticker: "GOLD", commodity: "gold" } },
      ],
      amounts: async fm => fm.ticker === "CCC.AX" ? { fairValue: 20, fairValueBasis: "model", spot: 15 }
        : fm.ticker === "GOLD" ? { fairValue: 5000, fairValueBasis: "model", spot: 6000 }
        : { fairValue: null, fairValueBasis: null, spot: 9 },
      livePrice: async t => { quoted.push(t); return t === "CCC.AX" ? 13 : null; },
    });
    expect(rows.map(r => r.ticker)).toEqual(["CCC.AX", "AAA.AX", "BBB.AX", "GOLD", "DDD.AX"]);
    expect(rows[0]).toMatchObject({ price: 13, priceBasis: "live", entryPrice: 14, confidence: "unchecked", onWatchlist: false, companyName: "Sea Co" });
    expect(rows[1]).toMatchObject({ entryPrice: 90, confidence: "verified", onWatchlist: true });
    expect(rows[2]).toMatchObject({ entryPrice: 35, confidence: "withheld", verdict: "avoid", reportDate: "2026-11-01" });
    expect(rows[3]).toMatchObject({ price: 6000, priceBasis: "report", entryPrice: 3500 });
    expect(rows[4]).toMatchObject({ price: 9, priceBasis: "report", confidence: "no fair value" });
    // Watch-list rows reuse the alert's price; commodities are never sent to the equity quote.
    expect(quoted.sort()).toEqual(["CCC.AX", "DDD.AX"]);
  });

  it("keeps crude oil and Optiscan apart and uses a report's own threshold when the name is not tracked", async () => {
    const copper = readReport(path.join(reportsDir, "COPPER", "2026-12-12.md"))!.frontmatter;
    const rows = await buildEntryRows({
      today: new Date("2026-12-12T02:00:00Z"), alerts: [],
      reports: [
        { ticker: "OIL", date: "2026-12-12", frontmatter: { ticker: "OIL", commodity: "oil" } },
        { ticker: "OIL.AX", date: "2026-12-12", frontmatter: { ticker: "OIL.AX", companyName: "Optiscan Imaging Limited" } },
        { ticker: "COPPER", date: "2026-12-12", frontmatter: copper },
      ],
      amounts: async fm => fm.ticker === "COPPER" ? { fairValue: 7.65, fairValueBasis: "model", spot: 8.4007 } : { fairValue: 10, fairValueBasis: "model", spot: 9 },
      livePrice: async () => null,
      threshold: (ticker, fm) => entryThresholdFor(
        [{ ticker: "COPPER", reportDate: "2026-12-12", generatedBy: String(copper.generatedBy), buyBelow: 5.43, sellAbove: 9.95, fairValue: null }],
        ticker, fm, "2026-12-12"),
    });
    const byTicker = Object.fromEntries(rows.map(r => [r.ticker, r]));
    expect(byTicker.OIL).toMatchObject({ kind: "commodity", companyName: "Oil (physical commodity)" });
    expect(byTicker["OIL.AX"]).toMatchObject({ kind: "equity", companyName: "Optiscan Imaging Limited" });
    expect(byTicker.COPPER).toMatchObject({ entryPrice: 5.43, entryBasis: "model threshold", kind: "commodity" });
    expect(["verified", "provisional"]).toContain(byTicker.COPPER.confidence);
  });
});

describe("morningstarView", () => {
  const snap = (ticker: string, asOfDate: string, priceToFairValue: number | null, starRating: number | null) =>
    ({ ticker, asOfDate, priceToFairValue, starRating, economicMoat: "Wide" });

  it("keeps the newest snapshot per ticker and warns when the import is old", () => {
    const view = morningstarView([snap("CSL.AX", "2026-06-28", 0.8, 4), snap("CSL.AX", "2026-10-01", 0.9, 3), snap("WOW.AX", "2026-06-28", 1.1, null)], today);
    expect(view.byTicker["CSL.AX"]).toMatchObject({ priceToFairValue: 0.9, starRating: 3, asOfDate: "2026-10-01" });
    expect(view.byTicker["WOW.AX"].starRating).toBeNull();
    expect(view).toMatchObject({ latestAsOf: "2026-10-01", ageDays: 69, stale: true });
    expect(view.message).toBe("Morningstar import is 69 days old (as of 2026-10-01).");
  });

  it("is not stale when recent and says so when nothing has been imported", () => {
    expect(morningstarView([snap("CSL.AX", "2026-12-08", 0.8, 4)], today)).toMatchObject({ ageDays: 1, stale: false, message: "Morningstar import is 1 day old (as of 2026-12-08)." });
    expect(morningstarView([], today)).toMatchObject({ latestAsOf: null, ageDays: null, stale: false });
  });
});
