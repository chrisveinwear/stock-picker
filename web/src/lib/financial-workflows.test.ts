import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { getTableColumns, getTableName, type Table } from "drizzle-orm";
import * as schema from "@/db/schema";
import { positionTotals } from "./portfolio-totals";
import { changeReportFiles, filesForTicker, getLatestReport, getReportPath } from "./report-store";
import { reportAmounts, thresholdCurrency } from "./report-currency";
import * as reports from "./report-store";
import { reportThresholdDecision, VERIFIED_REPORT_SOURCE } from "./verified-report";
import { detectMaterialChange, getFairValueSeries } from "./report-history";
import { addReportToWatchlist } from "./watchlist";
import { marginOfSafetyPct } from "./mos";
import { getReferenceRate, historyInAud } from "./fx";
import { validateSnapshot, type SharesightHolding } from "./sharesight";
import { reconcileHoldings } from "./sharesight-sync";
import { getResearchAlerts } from "./research-alerts";
import { checkAlerts } from "./alerts";
import { PUT as putAssumption, DELETE as deleteAssumption } from "@/app/api/valuation/assumptions/route";
import type { NextRequest } from "next/server";
import { GET as getPortfolioValuations } from "@/app/api/portfolio/consensus/route";

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle<typeof schema>>;
vi.mock("@/db", () => ({ getDb: () => db }));
vi.mock("./yahoo-finance", () => ({
  getObservedQuote: async () => null,
  getCommodityQuote: async () => ({ price: 4, currency: "USD", asOf: "2026-07-09T04:00:00Z" }),
}));

// Exercise the actual ORM transactions against disposable tables.
function createTable(table: Table, unique?: string) {
  const columns = Object.values(getTableColumns(table)).map(c =>
    `${c.name} ${c.getSQLType()}${c.primary ? " PRIMARY KEY" : ""}`);
  if (unique) columns.push(`UNIQUE (${unique})`);
  sqlite.exec(`CREATE TABLE ${getTableName(table)} (${columns.join(", ")})`);
}
beforeEach(() => {
  sqlite = new Database(":memory:");
  db = drizzle(sqlite, { schema });
  createTable(schema.portfolioHoldings, "ticker,account");
  createTable(schema.fundTransactions);
  createTable(schema.watchlist, "ticker");
  createTable(schema.researchReports);
  createTable(schema.alertLog);
  createTable(schema.metalTransactions);
  createTable(schema.valuationAssumptions, "scope,key");
});
afterEach(() => {
  sqlite.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("valuation settings",() => {
  const request = (body:unknown) => new Request("http://localhost/api/valuation/assumptions",{
    method:"PUT",headers:{"Content-Type":"application/json"}, body:JSON.stringify(body),
  }) as NextRequest;
  it("rejects incompatible changes without replacing the last saved assumption",async () => {
    expect((await putAssumption(request({scope:"global",key:"riskFreeRate",value:0.045,note:"as reviewed"}))).status).toBe(200);
    expect((await putAssumption(request({scope:"global",key:"riskFreeRate",value:45}))).status).toBe(400);
    expect((await putAssumption(request({scope:"global",key:"discountRateCeiling",value:0.05}))).status).toBe(400);
    expect((await putAssumption(request({scope:"global",key:"unknown",value:1}))).status).toBe(400);
    expect((await putAssumption(request({scope:"GOLD",key:"aisc50",value:100000}))).status).toBe(400);
    expect(await db.select().from(schema.valuationAssumptions)).toMatchObject([{scope:"global",key:"riskFreeRate",value:0.045,note:"as reviewed"}]);
    expect((await deleteAssumption(request({scope:"global",key:"riskFreeRate"}))).status).toBe(200);
    expect(await db.select().from(schema.valuationAssumptions)).toEqual([]);
  });
});

describe("AUD reporting", () => {
  it("converts both sides of the archived copper valuation with the report-date rate", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ date: "2026-07-08", base: "USD", quote: "AUD", rate: 1.4443 })));
    const a = await reportAmounts({ ticker: "COPPER", commodity: "Copper (Physical Metal)", unit: "USD/lb",
      reportDate: "2026-07-08", spotPrice: 6.17, spotPriceAUD: 9.25, intrinsicValueLow: 4.5, intrinsicValueHigh: 5.5 });
    expect(a.unit).toBe("AUD/lb");
    expect(a.spot).toBeCloseTo(8.911331);
    expect(marginOfSafetyPct(a.fairValue, a.spot)).toBeCloseTo(-23.4);
  });
  it.each([
    {ticker:"EDV.AX",price:3.25, fairValue:2.0732344602789254, low:1.1614984103165147, high:8.339843468339748, archived:31.59, margin:-56.76},
    {ticker:"EBO.AX",price:17.45, fairValue:20.341941716839653, low:18.201193755556442, high:45.181680428621526, archived:44.94, margin:14.22},
    {ticker:"SPK.AX",price:1.71, fairValue:1.9756825651369392, low:1.698480231618395, high:3.416905732814248, archived:33.14, margin:13.45},
  ])("uses the same $ticker fair value in history, watchlist and the report margin", async ({ticker,price,fairValue,low,high,archived,margin}) => {
    const date = "2026-11-30";
    // Original dcf-v2 archives stored the midpoint-based margin in frontmatter.
    const fm = { ticker, reportDate: date, generatedBy: VERIFIED_REPORT_SOURCE,
      currency: "AUD", modelCurrency: "AUD", modelFairValue: fairValue, observedPriceAUD: price,
      intrinsicValueLow: low, intrinsicValueHigh: high, marginOfSafety: archived };
    vi.spyOn(reports, "getReportsByTicker").mockReturnValue([{ frontmatter: fm, content: "", filePath: "" }]);
    vi.spyOn(reports, "getLatestReport").mockReturnValue({ frontmatter: fm, content: "", filePath: "" });
    await db.insert(schema.researchReports).values({ ...fm, fairValue });
    addReportToWatchlist({ ticker: fm.ticker, fairValue });
    const amounts = await reportAmounts(fm);
    expect(amounts.fairValueBasis).toBe("model");
    expect(marginOfSafetyPct(amounts.fairValue, amounts.spot)).toBeCloseTo(margin, 2);
    const [history] = await getFairValueSeries(fm.ticker);
    expect(history.fairValue).toBe(fairValue);
    expect(history.marginOfSafety).toBeCloseTo(margin, 2);
    expect((await db.select().from(schema.watchlist).limit(1))[0]?.intrinsicValue).toBe(fairValue);
    expect((await getResearchAlerts())[0].fairValue).toBe(fairValue);
    const old = { ...history, verdict: "watch", reportDate: date };
    expect(detectMaterialChange(old, { modelFairValue: fairValue, verdict: "watch" })).toEqual([]);
    expect(detectMaterialChange({...old, fairValueBasis:"legacy range"}, { modelFairValue: fairValue * 2 })).toEqual([]);
    expect(detectMaterialChange(old, { modelFairValue: fairValue * 2 })).toMatchObject([{ kind: "fv_change", changePct: 100 }]);
  });

  it("retains historical thresholds at publication and expires live decisions at month end", () => {
    const row = { ticker: "EDV.AX", reportDate: "2025-11-30", buyBelow: 1.4, sellAbove: 2.6,
      generatedBy: VERIFIED_REPORT_SOURCE };
    const fm = { ...row, modelBuyBelow: 1.4, modelSellAbove: 2.6, currency: "AUD",
      modelCurrency: "AUD", modelFairValue: 2 };
    expect(reportThresholdDecision(row, fm, "2025-11-29").thresholds).toBeNull();
    expect(reportThresholdDecision({ ...row, valuationRunId: "revised" }, fm, row.reportDate).thresholds).toBeNull();
    expect(reportThresholdDecision({ ...row, fairValue: 999 }, fm, row.reportDate).thresholds).toBeNull();
    expect(reportThresholdDecision(row, fm, "2026-02-28")).toEqual({ thresholds: { buyBelow: 1.4, sellAbove: 2.6 }, confidence: "verified", reason: null });
    expect(reportThresholdDecision(row, fm, "2026-03-01").reason).toContain("validity");
    // A failed model check no longer withholds thresholds. It marks them provisional.
    expect(reportThresholdDecision(row, { ...fm, thresholdWithheldReason: "Unresolved filing." }, row.reportDate))
      .toEqual({ thresholds: { buyBelow: 1.4, sellAbove: 2.6 }, confidence: "provisional", reason: "Unresolved filing." });
  });

  it("expires the same prior signal in the watchlist, portfolio and alert log", async () => {
    const fm = {ticker:"OLD.AX",reportDate:"2020-03-31",currency:"AUD",modelCurrency:"AUD",modelFairValue:10,
      generatedBy:VERIFIED_REPORT_SOURCE,modelBuyBelow:7,modelSellAbove:13};
    vi.spyOn(reports,"getLatestReport").mockReturnValue({content:"",filePath:"",frontmatter:fm});
    await db.insert(schema.researchReports).values({ticker:fm.ticker,reportDate:fm.reportDate,generatedBy:fm.generatedBy,
      fairValue:10,buyBelow:7,sellAbove:13});
    await db.insert(schema.watchlist).values({ticker:fm.ticker,alertEnabled:true});
    const [watch] = await getResearchAlerts();
    expect(watch).toMatchObject({zone:"unknown",buyBelow:null,sellAbove:null,fairValue:10});
    const portfolio = await (await getPortfolioValuations()).json();
    expect(portfolio[fm.ticker]).toMatchObject({consensusBuyBelow:null,consensusSellAbove:null,fairValue:10,
      thresholdWithheldReason:watch.thresholdWithheldReason});
    await checkAlerts([{...watch,currentPrice:1}]);
    expect(await db.select().from(schema.alertLog)).toEqual([]);
  });

  it("does not use a stale reference rate or a future rate for a history point", async () => {
    const fx = { date: "2026-03-10", base: "NZD", quote: "AUD", rate: 0.9 };
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json(fx))
      .mockResolvedValueOnce(Response.json([fx])));
    expect(await getReferenceRate("NZD", "AUD", "2026-03-25")).toBeNull();
    expect(await historyInAud([{ date: "2026-03-09", close: 20 }, { date: "2026-03-11", close: 10 }], "NZD"))
      .toEqual([{ date: "2026-03-11", close: 9 }]);
  });
  it("keeps missing-price cost out of P&L and includes it in full cost", () => {
    const rows = [{ units: 2, unitCost: 10, price: 12 }, { units: 1, unitCost: 10000, price: null }];
    expect(positionTotals(rows)).toMatchObject({ fullCost: 10020, value: 24, cost: 20, pnl: 4, pnlPct: 20, priced: 1, count: 2 });
    expect(positionTotals(rows.slice(1)).pnlPct).toBeNull();
  });
  it("resolves historical USD model thresholds independently of AUD report values", () => {
    const fm = { ticker: "GOLD", commodity: "gold", unit: "AUD/oz", modelBuyBelow: 2550, modelSellAbove: 3315 };
    expect(thresholdCurrency(fm, 2550, 3315)).toBe("USD");
    expect(thresholdCurrency({ ...fm, modelCurrency: "AUD/oz" }, 2550, 3315)).toBe("AUD");
  });
  it("logs the live AUD observation and threshold that the display evaluates", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ date: new Date().toISOString().slice(0,10), base: "USD", quote: "AUD", rate: 1.5 })));
    const date = new Date().toISOString().slice(0, 10);
    vi.spyOn(reports, "getLatestReport").mockReturnValue({ content: "", filePath: "", frontmatter: {
      ticker: "COPPER", commodity: "Copper", unit: "AUD/lb", currency: "AUD", reportDate: date, costCurveAsOf: date.slice(0,7),
      modelBuyBelow: 7.5, modelSellAbove: 9.75, modelCurrency: "AUD", modelFairValue: 8.75, generatedBy: VERIFIED_REPORT_SOURCE,
    } });
    await db.insert(schema.watchlist).values({ ticker: "COPPER", alertEnabled: true });
    await db.insert(schema.researchReports).values({ ticker: "COPPER", reportDate: date, buyBelow: 7.5, sellAbove: 9.75, generatedBy: VERIFIED_REPORT_SOURCE });
    const rows = await getResearchAlerts();
    expect(rows[0]).toMatchObject({ currentPrice: 6, buyBelow: 7.5, zone: "buy", currency: "A$" });
    await checkAlerts(rows);
    expect((await db.select().from(schema.alertLog).limit(1))[0]).toMatchObject({ triggerPrice: 6, targetPrice: 7.5,
      marginOfSafety: marginOfSafetyPct(8.75, 6) });
  });
});

describe("report history and publication", () => {
  it("isolates physical oil from OIL.AX on read, write and deletion lists", () => {
    expect(getLatestReport("OIL")?.frontmatter.ticker).toBe("OIL");
    expect(getLatestReport("OIL.AX")?.frontmatter.ticker).toBe("OIL.AX");
    expect(filesForTicker("OIL").map(f => f.filePath)).not.toContain(getLatestReport("OIL.AX")?.filePath);
    expect(getReportPath("OIL", "2026-07-27")).not.toBe(getReportPath("OIL.AX", "2026-07-27"));
  });
  it("restores the last report, sidecar and database row if publication fails", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-publish-"));
    const file = path.join(dir, "report.md"), sidecar = path.join(dir, "value.json");
    fs.writeFileSync(file, "previous");
    try {
      expect(() => changeReportFiles([{ path: file, content: "new" }, { path: sidecar, content: "{}" }], publish =>
        db.transaction(tx => {
          tx.insert(schema.researchReports).values({ ticker: "A.AX", reportDate: "2026-07-08" }).run();
          publish();
          throw new Error("commit failed");
        }))).toThrow("commit failed");
      expect(fs.readFileSync(file, "utf8")).toBe("previous");
      expect(fs.existsSync(sidecar)).toBe(false);
      expect(await db.select().from(schema.researchReports)).toEqual([]);
    } finally { fs.rmSync(dir, { recursive: true }); }
  });
});

const holding: SharesightHolding = { id: 1, symbol: "ABC", market: "ASX", name: "ABC", value: 12,
  quantity: 1, capital_gain: 2, capital_gain_percent: 20, payout_gain: 0 };
describe("Sharesight reconciliation", () => {
  it("rejects a partial snapshot before pruning holdings", async () => {
    expect(() => validateSnapshot("1", { portfolio_id: 1, holdings: [] }, { portfolio_id: 1, holdings: [holding] })).toThrow();
    // An empty snapshot is internally consistent, so it validates; the wipe is refused at reconciliation.
    expect(() => validateSnapshot("1", { portfolio_id: 1, holdings: [] }, { portfolio_id: 1, holdings: [] })).not.toThrow();
    await db.insert(schema.portfolioHoldings).values({ ticker: "KEEP.AX", account: "personal", source: "sharesight", shares: 1, avgCost: 10 });
    expect(() => reconcileHoldings(db, "personal", [])).toThrow(/no open holdings/);
    expect(await db.select().from(schema.portfolioHoldings)).toHaveLength(1);
  });
  it("closes only synced positions owned by this account and is safe to retry", async () => {
    for (const [ticker, account, source] of [["SOLD.AX","personal","sharesight"],["SOLD.AX","maxwell","sharesight"],
      ["LEDGER","super","super"],["MANUAL.AX","personal","manual"]]) {
      await db.insert(schema.portfolioHoldings).values({ ticker, account, source, shares: 1, avgCost: 10 });
    }
    await db.insert(schema.fundTransactions).values({ ticker: "LEDGER", account: "super", date: "2026-01-01", type: "buy", units: 1 });
    reconcileHoldings(db, "personal", [holding]);
    reconcileHoldings(db, "personal", [holding]);
    expect((await db.select().from(schema.portfolioHoldings)).map(h => [h.ticker,h.account])).toEqual([
      ["SOLD.AX","maxwell"], ["LEDGER","super"], ["MANUAL.AX","personal"], ["ABC.AX","personal"],
    ]);
    expect(() => reconcileHoldings(db, "personal", [{ ...holding, quantity: 2 }, holding])).toThrow();
    expect((await db.select().from(schema.portfolioHoldings)).at(-1)?.shares).toBe(1);
  });
});
