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
import { marginOfSafetyPct } from "./mos";
import { getReferenceRate, historyInAud } from "./fx";
import { validateSnapshot, type SharesightHolding } from "./sharesight";
import { reconcileHoldings } from "./sharesight-sync";
import { getResearchAlerts } from "./research-alerts";
import { checkAlerts } from "./alerts";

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
  createTable(schema.watchlist);
  createTable(schema.researchReports);
  createTable(schema.alertLog);
});
afterEach(() => {
  sqlite.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AUD reporting", () => {
  it("converts both sides of the archived copper valuation with the report-date rate", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ date: "2026-07-08", base: "USD", quote: "AUD", rate: 1.4443 })));
    const a = await reportAmounts(reports.getReportsByTicker("COPPER").find(f => f.frontmatter.reportDate === "2026-07-08")!.frontmatter);
    expect(a.unit).toBe("AUD/lb");
    expect(a.spot).toBeCloseTo(8.911331);
    expect(marginOfSafetyPct(a.low, a.high, a.spot)).toBeCloseTo(-23.4);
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
      ticker: "COPPER", commodity: "Copper", unit: "AUD/lb", currency: "AUD", reportDate: date, modelCurrency: "AUD/lb",
      modelBuyBelow: 7.5, modelSellAbove: 9.75, generatedBy: "claude-code",
    } });
    db.insert(schema.watchlist).values({ ticker: "COPPER", alertEnabled: true }).run();
    db.insert(schema.researchReports).values({ ticker: "COPPER", reportDate: date, buyBelow: 7.5, sellAbove: 9.75, generatedBy: "claude-code" }).run();
    const rows = await getResearchAlerts();
    expect(rows[0]).toMatchObject({ currentPrice: 6, buyBelow: 7.5, zone: "buy", currency: "A$" });
    await checkAlerts(rows);
    expect(db.select().from(schema.alertLog).get()).toMatchObject({ triggerPrice: 6, targetPrice: 7.5 });
  });
});

describe("report history and publication", () => {
  it("isolates physical oil from OIL.AX on read, write and deletion lists", () => {
    expect(getLatestReport("OIL")?.frontmatter.ticker).toBe("OIL");
    expect(getLatestReport("OIL.AX")?.frontmatter.ticker).toBe("OIL.AX");
    expect(filesForTicker("OIL").map(f => f.filePath)).not.toContain(getLatestReport("OIL.AX")?.filePath);
    expect(getReportPath("OIL", "2026-07-27")).not.toBe(getReportPath("OIL.AX", "2026-07-27"));
  });
  it("restores the last report, sidecar and database row if publication fails", () => {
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
      expect(db.select().from(schema.researchReports).all()).toEqual([]);
    } finally { fs.rmSync(dir, { recursive: true }); }
  });
});

const holding: SharesightHolding = { id: 1, symbol: "ABC", market: "ASX", name: "ABC", value: 12,
  quantity: 1, capital_gain: 2, capital_gain_percent: 20, payout_gain: 0 };
describe("Sharesight reconciliation", () => {
  it("rejects a partial snapshot before pruning holdings", () => {
    expect(() => validateSnapshot("1", { portfolio_id: 1, holdings: [] }, { portfolio_id: 1, holdings: [holding] })).toThrow();
    expect(() => validateSnapshot("1", { portfolio_id: 1, holdings: [] }, { portfolio_id: 1, holdings: [] })).not.toThrow();
  });
  it("closes only synced positions owned by this account and is safe to retry", () => {
    for (const [ticker, account, source] of [["SOLD.AX","personal","sharesight"],["SOLD.AX","maxwell","sharesight"],
      ["LEDGER","super","super"],["MANUAL.AX","personal","manual"]]) {
      db.insert(schema.portfolioHoldings).values({ ticker, account, source, shares: 1, avgCost: 10 }).run();
    }
    db.insert(schema.fundTransactions).values({ ticker: "LEDGER", account: "super", date: "2026-01-01", type: "buy", units: 1 }).run();
    reconcileHoldings(db, "personal", [holding]);
    reconcileHoldings(db, "personal", [holding]);
    expect(db.select().from(schema.portfolioHoldings).all().map(h => [h.ticker,h.account])).toEqual([
      ["SOLD.AX","maxwell"], ["LEDGER","super"], ["MANUAL.AX","personal"], ["ABC.AX","personal"],
    ]);
    expect(() => reconcileHoldings(db, "personal", [{ ...holding, quantity: 2 }, holding])).toThrow();
    expect(db.select().from(schema.portfolioHoldings).all().at(-1)?.shares).toBe(1);
  });
});
