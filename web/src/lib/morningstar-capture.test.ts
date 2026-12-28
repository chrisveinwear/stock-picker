import { describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@/db/schema";
import { createTableSql } from "./portfolio-schema";
import type { Db } from "@/db";
import {
  appTicker, decodePayload, fairValueGap, isoDate, latestMorningstarForecast, latestMorningstarStock, latestScreen,
  num, parseAnalysis, parseResearch, parseScreener, parseStock, pct, recentResearch, saveCapture, splitNameCell,
  statedCostOfEquity, stars, type CapturePayload, type StockItem,
} from "./morningstar-capture";

// Synthetic text in the page's layout. Not Morningstar's words.
const ANALYSIS = [
  "Morningstar’s Analysis",
  "Example Bank: Results In Line, Fair Value Unchanged",
  "Analyst Note",
  "Jane Analyst,",
  "Published on Nov 11, 2026",
  "Results were in line with our forecasts.",
  "We keep our fair value estimate.",
  "Growth Steady As Margins Hold",
  "Business Strategy and Outlook",
  "Jane Analyst,",
  "Published on Aug 14, 2026",
  "The bank keeps a funding cost advantage.",
  "Bulls Say/Bears Say",
  "Bulls Say",
  "Low funding costs.",
  "Bears Say",
  "Housing exposure.",
  "Economic Moat",
  "Wide",
  "Jane Analyst,",
  "Published on Aug 14, 2026",
  "Scale and switching costs.",
  "Fair Value and Profit Drivers",
  "Jane Analyst,",
  "Published on Aug 14, 2026",
  "Our fair value uses an 8.6% cost of equity and 16% return on equity.",
  "Risk and Uncertainty",
  "Medium",
  "Jane Analyst,",
  "Published on Aug 14, 2026",
  "A housing downturn is the main risk.",
].join("\n");

const STOCK: StockItem = {
  kind: "stock", exchange: "ASX", ticker: "XBK", url: "https://example/ASX/XBK", capturedAt: "2026-12-12T01:00:00.000Z",
  name: "Example Bank Ltd", starsLabel: "rating of 1 out of 5 stars",
  summaryText: "SummaryFair Value AssessmentOvervalued (54% Premium)Fair Value108.00UncertaintyMediumClose Price167.19Dec 11, 2026 | Market Closed",
  ratingPanel: [["Close Price", "167.19"], ["Fair Value", "108.00"], ["Valuation", "Overvalued (54% Premium)"], ["Uncertainty", "Medium"],
    ["1-Star Price", "> 145.80"], ["5-Star Price", "< 75.60"], ["Economic Moat", "Wide"], ["Capital Allocation", "Exemplary"]],
  sections: {
    Analysis: { opened: true, text: ANALYSIS, tables: [] },
    "Key Metrics": { opened: true, views: {
      "Financial Summary": [[["Income Statement (in Bil, except ratios)", "06/2026", "06/2025"], ["Revenue", "30.22", "28.47"]]],
      Growth: [[["Income Statement (in Bil, except ratios)", "06/2026"], ["Revenue", "99"]], [["Growth", "06/2026"], ["EPS Growth %", "4.10%"]]],
    } },
    Valuation: { opened: true, tables: [[["Calendar", "2025", "Current"], ["Price/Earnings", "26.53", "25.65"]]] },
    Dividends: { opened: true, tables: [], text: "Franked % 100.00" },
  },
};

function memoryDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec(createTableSql(schema.morningstarData, "ticker, as_of_date"));
  return drizzle(sqlite, { schema }) as unknown as Db;
}

describe("cell parsers", () => {
  it("reads numbers, percentages, dates and stars", () => {
    expect(num("1,234.5")).toBe(1234.5);
    expect(num("> 9.59")).toBe(9.59);
    expect(num("—")).toBeNull();
    expect(num("")).toBeNull();
    expect(pct("17.06%")).toBeCloseTo(0.1706);
    expect(pct("-41.76%")).toBeCloseTo(-0.4176);
    expect(isoDate("Published on Nov 11, 2026")).toBe("2026-11-11");
    expect(isoDate("as of 11 Nov 2026")).toBe("2026-11-11");
    expect(isoDate("11/12/2026")).toBe("2026-12-11");
    expect(stars("rating of 4 out of 5 stars")).toBe(4);
    expect(appTicker("cba")).toBe("CBA.AX");
    expect(appTicker("CBA.AX")).toBe("CBA.AX");
    expect(splitNameCell("Abacus Group ABG")).toEqual({ name: "Abacus Group", code: "ABG" });
  });
  it("finds a stated cost of equity in either word order", () => {
    expect(statedCostOfEquity("uses an 8.6% cost of equity")).toBeCloseTo(0.086);
    expect(statedCostOfEquity("assumes a cost of equity of 9%")).toBeCloseTo(0.09);
    expect(statedCostOfEquity("a WACC of 7.4%")).toBeCloseTo(0.074);
    expect(statedCostOfEquity("no rate stated")).toBeNull();
  });
  it("measures our model's gap to Morningstar's fair value", () => {
    expect(fairValueGap(55.34, 108)).toBeCloseTo(-0.4876, 3);
    expect(fairValueGap(null, 108)).toBeNull();
    expect(fairValueGap(10, 0)).toBeNull();
  });
});

describe("parseAnalysis", () => {
  it("splits the section into dated blocks with headlines and ratings", () => {
    const blocks = parseAnalysis(ANALYSIS);
    expect(blocks.map(b => b.kind)).toEqual([
      "Analyst Note", "Business Strategy and Outlook", "Bulls Say/Bears Say", "Economic Moat", "Fair Value and Profit Drivers", "Risk and Uncertainty",
    ]);
    expect(blocks[0]).toMatchObject({ title: "Example Bank: Results In Line, Fair Value Unchanged", author: "Jane Analyst", date: "2026-11-11" });
    expect(blocks[0].text).toContain("in line with our forecasts");
    expect(blocks[0].text).not.toContain("Growth Steady");
    expect(blocks[1].title).toBe("Growth Steady As Margins Hold");
    expect(blocks[2].text).toContain("Housing exposure.");
    expect(blocks[3]).toMatchObject({ rating: "Wide", date: "2026-08-14" });
    expect(blocks[5].rating).toBe("Medium");
  });
  it("returns nothing for missing text", () => {
    expect(parseAnalysis(null)).toEqual([]);
  });
});

describe("parseStock", () => {
  it("reads the rating panel and analysis", () => {
    const s = parseStock(STOCK);
    expect(s).toMatchObject({
      ticker: "XBK.AX", asOf: "2026-12-12", fairValue: 108, closePrice: 167.19, closeDate: "2026-12-11", stars: 1,
      moat: "Wide", uncertainty: "Medium", capitalAllocation: "Exemplary", oneStarPrice: 145.8, fiveStarPrice: 75.6,
      assessment: "Overvalued (54% Premium)", analyst: "Jane Analyst", latestNoteDate: "2026-11-11",
    });
    expect(s.costOfEquity).toBeCloseTo(0.086);
    // The first view's copy of a shared table wins.
    expect(s.keyMetrics["Income Statement (in Bil, except ratios)"][1]).toEqual(["Revenue", "30.22", "28.47"]);
    expect(Object.keys(s.keyMetrics)).toContain("Growth");
  });
});

describe("parseScreener and parseResearch", () => {
  it("merges views into one row per stock", () => {
    const rows = parseScreener({
      kind: "screener", ticker: "/investments/screener/ST/au-stocks", url: "", capturedAt: "2026-12-12T01:00:00Z",
      views: {
        Valuation: { header: ["Name", "Morningstar rating", "Price/Fair value", "Price/Earnings", "Actions"], rows: [["Abacus Group ABG", "rating of 4 out of 5 stars", "0.82", "—", "More"]] },
        Quality: { header: ["Name", "Economic moat", "Return on equity", "Actions"], rows: [["Abacus Group ABG", "None", "8.35%", "More"], ["bad row", "x"]] },
      },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ticker: "ABG.AX", name: "Abacus Group", stars: 4, priceToFairValue: 0.82, pe: null, moat: "None" });
    expect(rows[0].roe).toBeCloseTo(0.0835);
  });
  it("reads research rows and skips malformed ones", () => {
    const rows = parseResearch({ kind: "research", ticker: "latest-research", url: "", capturedAt: "2026-12-12T01:00:00Z", header: null, rows: [
      ["INA", "Ingenia Communities Group\nA Headline\nASX\nSome Analyst\nAnalyst Note Summary", "11/12/2026", "More"],
      ["", "nothing", "", ""],
    ] });
    expect(rows).toEqual([expect.objectContaining({ ticker: "INA.AX", date: "2026-12-11", title: "A Headline", analyst: "Some Analyst", noteType: "Analyst Note Summary" })]);
  });
});

describe("saveCapture", () => {
  const payload: CapturePayload = { version: 1, items: [
    STOCK,
    { kind: "forecast", exchange: "ASX", ticker: "XBK", url: "", capturedAt: STOCK.capturedAt, asOfText: "11 Nov 2026", tables: [[["Fiscal Year", "2027"], ["Revenue (AUD Mil)", "31,408"]]] },
    { kind: "screener", ticker: "/s", url: "", capturedAt: STOCK.capturedAt, views: { Valuation: { header: ["Name", "Morningstar rating", "Price/Fair value"], rows: [["Example Bank Ltd XBK", "rating of 1 out of 5 stars", "1.55"], ["Other Co OTH", "rating of 3 out of 5 stars", "0.97"]] } } },
    { kind: "research", ticker: "latest-research", url: "", capturedAt: STOCK.capturedAt, header: null, rows: [["XBK", "Example Bank\nHeadline\nASX\nJane Analyst\nAnalyst Note Summary", "11/11/2026", ""]] },
    { kind: "stock", exchange: "ASX", ticker: "EMP", url: "", capturedAt: STOCK.capturedAt, ratingPanel: [], sections: {} },
  ] };

  it("stores every kind, mirrors into morningstar_data and is idempotent", async () => {
    const db = memoryDb();
    const first = saveCapture(payload, db);
    expect(first).toMatchObject({ stocks: ["XBK.AX"], forecasts: ["XBK.AX"], screened: 2, research: 1 });
    expect(first.skipped).toEqual(["EMP.AX: page had no readable data"]);
    const again = saveCapture(payload, db);
    expect(again.research).toBe(0);

    const stock = (await latestMorningstarStock("XBK.AX", db))!;
    expect(stock.fairValue).toBe(108);
    expect(stock.analysis).toHaveLength(6);
    expect((await latestMorningstarForecast("XBK.AX", db))!.estimatesAsOf).toBe("2026-11-11");
    expect((await latestScreen(db)).rows).toHaveLength(2);
    expect(await recentResearch(10, "XBK.AX", db)).toHaveLength(1);

    const mirrored = await db.select().from(schema.morningstarData);
    expect(mirrored).toHaveLength(2);
    const xbk = mirrored.find(r => r.ticker === "XBK.AX")!;
    // The stock page's close/fair value wins over the screener's rounded ratio.
    expect(xbk.priceToFairValue).toBeCloseTo(167.19 / 108);
    expect(xbk).toMatchObject({ starRating: 1, economicMoat: "Wide", capitalAllocation: "Exemplary", fairValueType: "analyst", asOfDate: "2026-12-12" });
  });

  it("decodes the extractor's gzip base64url hand-off", () => {
    const gz = gzipSync(Buffer.from(JSON.stringify({ version: 1, items: [] }))).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(decodePayload(gz).items).toEqual([]);
    expect(() => decodePayload(gzipSync(Buffer.from("{}")).toString("base64"))).toThrow("no items");
  });
});
