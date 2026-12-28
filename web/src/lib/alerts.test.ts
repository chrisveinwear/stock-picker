import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { getTableColumns, getTableName, type Table } from "drizzle-orm";
import * as schema from "@/db/schema";
import * as reports from "./report-store";
import type { ReportFrontmatter } from "./report-store";
import { alertCoverage, getResearchAlerts, isMonetaryMetal, priceZone, type ResearchAlert } from "./research-alerts";
import {
  checkAlerts, dismissAlert, getAlertLog, markAlertRead, recordMaterialChanges, sqliteTimestamp, unreadAlertCount,
} from "./alerts";
import {
  modelThresholdDecision, reportThresholdDecision, reportVerdict, verdictLabel, VERIFIED_REPORT_SOURCE,
} from "./verified-report";
import type { ValuationModel } from "./valuation/store";
import type { MaterialChange } from "./report-history";
import { describeAlert } from "./alert-messages";

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle<typeof schema>>;
const quotes: Record<string, { price: number; currency: string; asOf: string } | null> = {};
vi.mock("@/db", () => ({ getDb: () => db }));
vi.mock("./yahoo-finance", () => ({
  getObservedQuote: async (ticker: string) => quotes[ticker] ?? null,
  getCommodityQuote: async (ticker: string) => quotes[ticker] ?? null,
}));
vi.mock("./fx", async original => ({
  ...await original<typeof import("./fx")>(),
  getReferenceRate: async (base: string, quote = "AUD", date = "2026-12-09") => ({ base, quote, date, rate: base === "USD" ? 1.5 : 1 }),
}));

function createTable(table: Table, unique?: string) {
  const columns = Object.values(getTableColumns(table)).map(c =>
    `${c.name} ${c.getSQLType()}${c.primary ? " PRIMARY KEY" : ""}`);
  if (unique) columns.push(`UNIQUE (${unique})`);
  sqlite.exec(`CREATE TABLE ${getTableName(table)} (${columns.join(", ")})`);
}

const TODAY = "2026-12-09";
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(TODAY + "T02:00:00Z"));
  sqlite = new Database(":memory:");
  db = drizzle(sqlite, { schema });
  createTable(schema.portfolioHoldings, "ticker,account");
  createTable(schema.watchlist, "ticker");
  createTable(schema.researchReports);
  createTable(schema.metalTransactions);
  createTable(schema.alertLog);
  for (const key of Object.keys(quotes)) delete quotes[key];
});
afterEach(() => {
  sqlite.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const row = { ticker: "CSL.AX", reportDate: "2026-12-01", generatedBy: VERIFIED_REPORT_SOURCE, buyBelow: 70, sellAbove: 130, fairValue: 100 };
const sourced: ReportFrontmatter = {
  ticker: "CSL.AX", reportDate: "2026-12-01", generatedBy: VERIFIED_REPORT_SOURCE, currency: "AUD", modelCurrency: "AUD",
  modelFairValue: 100, modelBuyBelow: 70, modelSellAbove: 130,
};

describe("report threshold decisions", () => {
  it("issues verified thresholds for an eligible sourced report", () => {
    expect(reportThresholdDecision(row, sourced, TODAY)).toEqual({ thresholds: { buyBelow: 70, sellAbove: 130 }, confidence: "verified", reason: null });
  });

  it("keeps thresholds and marks them provisional when the model failed an eligibility check", () => {
    const fm = { ...sourced, thresholdConfidence: "provisional", thresholdProvisionalReason: "Terminal value share is high." };
    expect(reportThresholdDecision(row, fm, TODAY)).toEqual({
      thresholds: { buyBelow: 70, sellAbove: 130 }, confidence: "provisional", reason: "Terminal value share is high.",
    });
  });

  it("derives provisional thresholds for an archived report that has a fair value but withheld its thresholds", () => {
    const legacyRow = { ...row, buyBelow: null, sellAbove: null };
    const fm = { ...sourced, modelBuyBelow: null, modelSellAbove: null, thresholdWithheldReason: "Sensitivity range too wide." };
    expect(reportThresholdDecision(legacyRow, fm, TODAY)).toEqual({
      thresholds: { buyBelow: 70, sellAbove: 130 }, confidence: "provisional", reason: "Sensitivity range too wide.",
    });
  });

  it("withholds thresholds when there is no fair value, and keeps the stated reason", () => {
    const abstained = { ...sourced, modelFairValue: null, modelBuyBelow: null, modelSellAbove: null, thresholdWithheldReason: "No annual statements." };
    expect(reportThresholdDecision({ ...row, buyBelow: null, sellAbove: null, fairValue: null }, abstained, TODAY))
      .toEqual({ thresholds: null, confidence: null, reason: "No annual statements." });
  });

  it("keeps the identity, currency and three-month expiry gates", () => {
    expect(reportThresholdDecision(row, { ...sourced, modelCurrency: "USD" }, TODAY).thresholds).toBeNull();
    expect(reportThresholdDecision(row, { ...sourced, currency: "USD" }, TODAY).thresholds).toBeNull();
    expect(reportThresholdDecision(row, { ...sourced, modelCurrency: "AUD/share" }, TODAY).thresholds).toBeNull();
    expect(reportThresholdDecision(row, { ...sourced, ticker: "COH.AX" }, TODAY).thresholds).toBeNull();
    expect(reportThresholdDecision({ ...row, buyBelow: 60 }, sourced, TODAY).thresholds).toBeNull();
    expect(reportThresholdDecision({ ...row, fairValue: 90 }, sourced, TODAY).thresholds).toBeNull();
    expect(reportThresholdDecision(row, sourced, "2027-03-01").thresholds).not.toBeNull();
    expect(reportThresholdDecision(row, sourced, "2027-03-02")).toMatchObject({ thresholds: null, reason: expect.stringContaining("validity") });
    expect(reportThresholdDecision({ ...row, generatedBy: "claude-code:opus" }, { ...sourced, generatedBy: "claude-code:opus" }, TODAY).thresholds).toBeNull();
  });

  const copperRow = { ticker: "COPPER", reportDate: "2026-12-01", generatedBy: "claude-code:claude-opus", buyBelow: 6.5, sellAbove: 9.75 };
  const copper: ReportFrontmatter = {
    ticker: "COPPER", reportDate: "2026-12-01", generatedBy: "claude-code:claude-opus", commodity: "Copper", unit: "AUD/lb",
    currency: "AUD", modelVersion: "commodity-v1", modelCurrency: "AUD/lb", modelFairValue: 7.5, modelBuyBelow: 6.5,
    modelSellAbove: 9.75, costCurveAsOf: "2026-10",
  };

  it("accepts code-stamped AUD-per-unit thresholds on an AI-written commodity report", () => {
    expect(reportThresholdDecision(copperRow, copper, TODAY)).toEqual({ thresholds: { buyBelow: 6.5, sellAbove: 9.75 }, confidence: "verified", reason: null });
  });

  it("marks a code-stamped commodity report provisional when its cost-curve date was not recorded", () => {
    expect(reportThresholdDecision(copperRow, { ...copper, costCurveAsOf: undefined }, TODAY)).toMatchObject({ thresholds: { buyBelow: 6.5 }, confidence: "provisional" });
  });

  it("rejects commodity thresholds that are not code-stamped, not in AUD, stale or altered", () => {
    expect(reportThresholdDecision(copperRow, { ...copper, modelVersion: undefined }, TODAY).thresholds).toBeNull();
    expect(reportThresholdDecision(copperRow, { ...copper, modelCurrency: "USD/lb" }, TODAY).thresholds).toBeNull();
    expect(reportThresholdDecision(copperRow, { ...copper, costCurveAsOf: "2024-01" }, TODAY).thresholds).toBeNull();
    // The row holds the report's own consensus figures instead of the code model's.
    expect(reportThresholdDecision({ ...copperRow, buyBelow: 5 }, copper, TODAY).thresholds).toBeNull();
    expect(reportThresholdDecision({ ...copperRow, generatedBy: "nemotron" }, copper, TODAY).thresholds).toBeNull();
    // An AI-written equity report is never trusted.
    expect(reportThresholdDecision(copperRow, { ...copper, commodity: undefined }, TODAY).thresholds).toBeNull();
  });
});

describe("model thresholds and verdicts", () => {
  const model = (price: number, eligible = true, extra: object = {}) => ({
    kind: "equity", ok: true, modelVersion: "dcf-v5", price, codeFairValue: 10, warnings: [],
    assumptions: { marginOfSafety: { value: 0.3, source: "default" } }, sensitivity: { lowConfidence: false },
    eligibility: { eligible, reasons: eligible ? [] : ["Terminal value share is high.", "Beta is unverified."] }, ...extra,
  }) as unknown as ValuationModel;

  it("issues fair value x (1 -/+ margin of safety) with a verified or provisional confidence", () => {
    const verified = modelThresholdDecision(model(10), TODAY);
    expect(verified).toMatchObject({ confidence: "verified", reason: null });
    expect(verified.thresholds?.buyBelow).toBeCloseTo(7);
    expect(verified.thresholds?.sellAbove).toBeCloseTo(13);
    const provisional = modelThresholdDecision(model(10, false), TODAY);
    expect(provisional).toMatchObject({ confidence: "provisional", reason: "Terminal value share is high. Beta is unverified." });
    expect(provisional.thresholds).toEqual(verified.thresholds);
  });

  it("uses the house margin of safety when the model does not record one", () => {
    expect(modelThresholdDecision(model(10, true, { assumptions: {} }), TODAY).thresholds?.buyBelow).toBeCloseTo(7);
  });

  it("withholds thresholds only when the model produced no usable fair value", () => {
    expect(modelThresholdDecision(model(10, false, { ok: false }), TODAY)).toMatchObject({ thresholds: null, confidence: null });
    expect(modelThresholdDecision(model(10, true, { codeFairValue: 0 }), TODAY).thresholds).toBeNull();
  });

  it("reaches buy, hold and avoid from provisional thresholds as it does from verified ones", () => {
    for (const eligible of [true, false]) {
      const verdict = (price: number) => {
        const m = model(price, eligible);
        return reportVerdict(m, modelThresholdDecision(m, TODAY).thresholds);
      };
      expect(verdict(7)).toBe("buy");
      expect(verdict(6)).toBe("buy");
      expect(verdict(10)).toBe("hold");
      expect(verdict(13)).toBe("avoid");
    }
    expect(reportVerdict(model(5), null)).toBe("watch");
  });

  it("labels a provisional verdict in both directions", () => {
    expect(verdictLabel("buy", "provisional")).toBe("buy (provisional)");
    expect(verdictLabel("avoid", "provisional")).toBe("avoid (provisional)");
    expect(verdictLabel("buy", "verified")).toBe("buy");
  });
});

const live = (price: number) => ({ price, currency: "AUD", asOf: TODAY + "T01:00:00Z" });
async function publish(fm: ReportFrontmatter, values: Partial<typeof schema.researchReports.$inferInsert> = {}) {
  await db.insert(schema.researchReports).values({
    ticker: fm.ticker, reportDate: fm.reportDate!, generatedBy: String(fm.generatedBy), verdict: fm.verdict ?? null,
    fairValue: fm.generatedBy === VERIFIED_REPORT_SOURCE ? fm.modelFairValue as number : null,
    buyBelow: fm.modelBuyBelow as number | null, sellAbove: fm.modelSellAbove as number | null, ...values,
  });
}

describe("alert set", () => {
  it("evaluates the watchlist, live-priced holdings and metal positions, GOLD included", async () => {
    const gold: ReportFrontmatter = {
      ticker: "GOLD", reportDate: "2026-12-01", generatedBy: VERIFIED_REPORT_SOURCE, commodity: "GOLD", unit: "AUD/oz", currency: "AUD",
      modelCurrency: "AUD", modelFairValue: 4000, modelBuyBelow: 3200, modelSellAbove: 5400, costCurveAsOf: "2026-10",
    };
    const held = { ...sourced, ticker: "WOW.AX", thresholdConfidence: "provisional", thresholdProvisionalReason: "Beta is unverified." };
    const files: Record<string, ReportFrontmatter> = { "CSL.AX": sourced, "WOW.AX": held, GOLD: gold };
    vi.spyOn(reports, "getLatestReport").mockImplementation(ticker =>
      files[ticker] ? { frontmatter: files[ticker], content: "", filePath: "" } : null);
    for (const fm of Object.values(files)) await publish(fm);

    await db.insert(schema.watchlist).values([{ ticker: "CSL.AX", alertEnabled: true }, { ticker: "WOW.AX", alertEnabled: false }]);
    await db.insert(schema.portfolioHoldings).values([
      { ticker: "WOW.AX", shares: 10, avgCost: 30, priceType: "live", account: "personal" },
      { ticker: "WOW.AX", shares: 5, avgCost: 31, priceType: "live", account: "super" },
      { ticker: "TLS.AX", shares: 100, avgCost: 4, priceType: "live", account: "personal" },
      { ticker: "FSF0581AU", shares: 100, avgCost: 1, priceType: "manual", manualPrice: 1.2, account: "super" },
    ]);
    await db.insert(schema.metalTransactions).values({ metal: "gold", type: "buy", date: "2024-01-01", ounces: 2, pricePerOzAud: 3000 });
    Object.assign(quotes, { "CSL.AX": live(65), "WOW.AX": live(100), "TLS.AX": live(4), GOLD: { ...live(3700), currency: "USD" } });

    const rows = await getResearchAlerts();
    const byTicker = Object.fromEntries(rows.map(r => [r.ticker, r]));
    expect(Object.keys(byTicker).sort()).toEqual(["CSL.AX", "GOLD", "TLS.AX", "WOW.AX"]);
    expect(byTicker["CSL.AX"]).toMatchObject({ zone: "buy", thresholdConfidence: "verified", held: false, origins: ["watchlist"], alertEnabled: true });
    // A held name alerts even if its watchlist entry is switched off, and appears once across accounts.
    expect(byTicker["WOW.AX"]).toMatchObject({
      zone: "hold", thresholdConfidence: "provisional", thresholdNote: "Beta is unverified.", thresholdWithheldReason: null,
      held: true, origins: ["watchlist", "portfolio"], alertEnabled: true,
    });
    // Gold is a monetary metal: its cost-curve sell level is withheld, so a price above it is a hold.
    expect(byTicker.GOLD).toMatchObject({ zone: "hold", currentPrice: 5550, sellAbove: null, buyBelow: 3200, isCommodity: true, origins: ["metals"], alertEnabled: true, watchlistId: null });
    expect(byTicker["TLS.AX"]).toMatchObject({ zone: "unknown", buyBelow: null, thresholdWithheldReason: "No research report yet." });
    expect(alertCoverage(rows)).toEqual({ total: 4, live: 3, provisional: 1 });
    expect(rows.map(r => r.zone).sort()).toEqual(["buy", "hold", "hold", "unknown"]);
  });

  it("alerts on an AI-written commodity report with code-stamped thresholds", async () => {
    const oil: ReportFrontmatter = {
      ticker: "OIL", reportDate: "2026-12-01", generatedBy: "claude-code:claude-opus", commodity: "Crude oil", unit: "AUD/bbl", currency: "AUD",
      modelVersion: "commodity-v1", modelCurrency: "AUD/bbl", modelFairValue: 110, modelBuyBelow: 95, modelSellAbove: 140, costCurveAsOf: "2026-10",
    };
    vi.spyOn(reports, "getLatestReport").mockReturnValue({ frontmatter: oil, content: "", filePath: "" });
    await publish(oil);
    await db.insert(schema.watchlist).values({ ticker: "OIL", alertEnabled: true });
    quotes.OIL = { ...live(60), currency: "USD" };
    expect((await getResearchAlerts())[0]).toMatchObject({ ticker: "OIL", zone: "buy", currentPrice: 90, buyBelow: 95, fairValue: 110, thresholdConfidence: "verified" });
  });

  it("classifies a price against its thresholds", () => {
    expect(priceZone(7, 7, 13)).toBe("buy");
    expect(priceZone(13, 7, 13)).toBe("sell");
    expect(priceZone(10, 7, 13)).toBe("hold");
    expect(priceZone(10, null, null)).toBe("unknown");
    expect(priceZone(null, 7, 13)).toBe("unknown");
  });

  it("identifies the monetary metals whose sell level is withheld", () => {
    expect(isMonetaryMetal("GOLD")).toBe(true);
    expect(isMonetaryMetal("SILVER")).toBe(true);
    expect(isMonetaryMetal("COPPER")).toBe(false);
    expect(isMonetaryMetal("TLS.AX")).toBe(false);
  });
});

describe("in-app notifications", () => {
  const at = (zone: ResearchAlert["zone"], currentPrice: number | null = zone === "buy" ? 6 : zone === "sell" ? 14 : 10, extra: Partial<ResearchAlert> = {}) => ({
    ticker: "CSL.AX", companyName: "CSL", alertEnabled: true, source: "research", zone, currentPrice, buyBelow: 7, sellAbove: 13,
    fairValue: 10, thresholdConfidence: "provisional", ...extra,
  }) as ResearchAlert;
  const log = async () => await db.select().from(schema.alertLog).orderBy(schema.alertLog.id);

  it("records zone transitions once instead of re-logging a name that stays in its zone", async () => {
    expect(await checkAlerts([at("hold")])).toEqual([]);
    expect(await log()).toEqual([]);

    expect(await checkAlerts([at("buy")])).toMatchObject([{ alertType: "buy_zone", isNew: true, confidence: "provisional" }]);
    vi.setSystemTime(new Date("2026-12-12T02:00:00Z"));
    // Three days later and still in the buy zone: reported as current, but not logged again.
    expect(await checkAlerts([at("buy")])).toMatchObject([{ alertType: "buy_zone", isNew: false }]);
    expect(await log()).toMatchObject([{ alertType: "buy_zone", triggerPrice: 6, targetPrice: 7, marginOfSafety: 40, confidence: "provisional" }]);

    // No price or no thresholds is not an exit.
    await checkAlerts([at("unknown", null)]);
    expect(await log()).toHaveLength(1);

    await checkAlerts([at("hold")]);
    await checkAlerts([at("hold")]);
    await checkAlerts([at("sell")]);
    await checkAlerts([at("sell")]);
    await checkAlerts([at("buy")]);
    expect((await log()).map(e => [e.alertType, e.detail, e.targetPrice])).toEqual([
      ["buy_zone", null, 7], ["zone_exit", "buy", 7], ["sell_zone", null, 13], ["buy_zone", null, 7],
    ]);
    expect((await log()).every(e => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(e.triggeredAt!))).toBe(true);
  });

  it("tracks each instrument separately and skips names with alerts switched off", async () => {
    await checkAlerts([at("buy"), at("sell", 14, { ticker: "COPPER" }), at("buy", 6, { ticker: "OFF.AX", alertEnabled: false })]);
    await checkAlerts([at("buy"), at("hold", 10, { ticker: "COPPER" })]);
    expect((await log()).map(e => [e.ticker, e.alertType, e.detail])).toEqual([
      ["CSL.AX", "buy_zone", null], ["COPPER", "sell_zone", null], ["COPPER", "zone_exit", "sell"],
    ]);
  });

  it("never records a sell-zone entry or exit for gold or silver", async () => {
    // A sell entry logged before the monetary-metal sell level was withdrawn.
    await db.insert(schema.alertLog).values({ ticker: "SILVER", alertType: "sell_zone", triggerPrice: 90, targetPrice: 80, triggeredAt: sqliteTimestamp() });
    await checkAlerts([at("hold", 85, { ticker: "SILVER", sellAbove: null }), at("sell", 9000, { ticker: "GOLD" })]);
    expect((await log()).map(e => [e.ticker, e.alertType])).toEqual([["SILVER", "sell_zone"]]);
    // A real buy-zone move is still recorded.
    await checkAlerts([at("buy", 50, { ticker: "SILVER", buyBelow: 60, sellAbove: null })]);
    expect((await log()).map(e => [e.ticker, e.alertType])).toEqual([["SILVER", "sell_zone"], ["SILVER", "buy_zone"]]);
  });

  it("words a zone exit whose threshold has been withdrawn", () => {
    const exit = { alertType: "zone_exit", triggerPrice: 85.5, targetPrice: null, marginOfSafety: null, detail: "sell" };
    expect(describeAlert(exit)).toBe("Price A$85.50. The sell threshold has been withdrawn, so this is no longer counted as in the sell zone.");
    expect(describeAlert(exit)).not.toContain("—");
    expect(describeAlert({ ...exit, targetPrice: 80 })).toBe("Price A$85.50 moved back below the sell threshold of A$80.00. It is no longer in the sell zone.");
    expect(describeAlert({ ...exit, detail: "buy", targetPrice: 70 })).toMatch(/moved back above the buy threshold of A\$70\.00/);
  });

  const change = (kind: MaterialChange["kind"]): MaterialChange => ({
    kind, detail: kind === "fv_change" ? "Fair value up 20.0% (10.00 → 12.00)" : "Verdict changed hold → buy",
    previousFairValue: 10, newFairValue: 12, changePct: 20,
  });

  it("records a fair-value or verdict change once per day, comparing dates in SQLite's own format", async () => {
    expect(recordMaterialChanges(db, "OIL", [change("fv_change"), change("verdict_change")])).toHaveLength(2);
    // The commodity path used an ISO cutoff with "T", which never matched and logged duplicates.
    expect(recordMaterialChanges(db, "OIL", [change("fv_change")])).toEqual([]);
    expect(recordMaterialChanges(db, "COPPER", [change("fv_change")])).toHaveLength(1);
    expect((await log()).filter(e => e.ticker === "OIL")).toMatchObject([
      { alertType: "fv_change", triggerPrice: 12, targetPrice: 10, marginOfSafety: 20, detail: "Fair value up 20.0% (10.00 → 12.00)" },
      { alertType: "verdict_change", detail: "Verdict changed hold → buy" },
    ]);
    // An entry written by SQLite's own default earlier the same day is also seen as a duplicate.
    sqlite.exec("DELETE FROM alert_log");
    sqlite.prepare("INSERT INTO alert_log (ticker, alert_type, triggered_at) VALUES ('OIL', 'fv_change', ?)").run(sqliteTimestamp(new Date(Date.now() - 3600_000)));
    expect(recordMaterialChanges(db, "OIL", [change("fv_change")])).toEqual([]);
    vi.setSystemTime(new Date("2026-12-11T02:00:00Z"));
    expect(recordMaterialChanges(db, "OIL", [change("fv_change")])).toHaveLength(1);
  });

  it("serves the inbox with unread counts, mark-read and dismiss", async () => {
    await checkAlerts([at("buy"), at("sell", 14, { ticker: "COPPER" })]);
    recordMaterialChanges(db, "OIL", [change("fv_change")]);
    expect(await unreadAlertCount()).toBe(3);
    const [first, second, third] = await getAlertLog();
    expect(first).toMatchObject({ read: false, dismissed: false });

    await markAlertRead(first.id);
    expect(await unreadAlertCount()).toBe(2);
    await dismissAlert(second.id);
    expect(await unreadAlertCount()).toBe(1);
    expect((await getAlertLog()).map(e => e.id).sort()).toEqual([first.id, third.id].sort());
    expect(await getAlertLog({ includeDismissed: true })).toHaveLength(3);

    await markAlertRead();
    expect(await unreadAlertCount()).toBe(0);
    await dismissAlert();
    expect(await getAlertLog()).toEqual([]);
    // Dismissing an entry does not reset zone tracking: the name is still in its zone.
    await checkAlerts([at("buy")]);
    expect(await getAlertLog()).toEqual([]);
  });

  it("adds the inbox columns to a database created before them and reads old rows as unread", async () => {
    sqlite.close();
    sqlite = new Database(":memory:");
    db = drizzle(sqlite, { schema });
    sqlite.exec(`CREATE TABLE alert_log (id INTEGER PRIMARY KEY, ticker TEXT NOT NULL, alert_type TEXT, trigger_price REAL,
      target_price REAL, margin_of_safety REAL, triggered_at TEXT DEFAULT (datetime('now')), dismissed INTEGER DEFAULT 0);
      INSERT INTO alert_log (ticker, alert_type, trigger_price, target_price) VALUES ('CSL.AX', 'buy_zone', 6, 7)`);
    expect(await getAlertLog()).toMatchObject([{ ticker: "CSL.AX", read: false, dismissed: false, confidence: null, detail: null }]);
    expect(await unreadAlertCount()).toBe(1);
    recordMaterialChanges(db, "CSL.AX", [change("verdict_change")]);
    expect(await unreadAlertCount()).toBe(2);
  });
});
