import { describe, expect, it } from "vitest";
import { buildDigest, clampWeeksBack, digestWindow, parseLogTime, type DigestInput, type DigestInstrument, type DigestLogEntry } from "./digest";
import { entryRow } from "./screener/entry";
import type { JobHealth } from "./job-status";

const now = new Date("2026-12-12T02:00:00Z");
let nextId = 1;
const entry = (over: Partial<DigestLogEntry>): DigestLogEntry => ({
  id: nextId++, ticker: "CSL.AX", alertType: "buy_zone", triggerPrice: 100, targetPrice: 110, marginOfSafety: 35,
  triggeredAt: "2026-12-10 03:00:00", confidence: "verified", detail: null, ...over,
});
const instrument = (over: Partial<DigestInstrument>): DigestInstrument => ({
  ticker: "CSL.AX", companyName: "CSL", held: false, origins: ["watchlist"], currentPrice: 100, sellAbove: 200, zone: "hold",
  verdict: "hold", reportDate: "2026-12-01", thresholdConfidence: "verified", ...over,
});
const job = (over: Partial<JobHealth>): JobHealth => ({
  key: "news", title: "News", label: "com.stockpicker.news", log: "x", schedule: "Daily at 07:00", scheduleInstalled: true,
  state: "ok", problem: null, lastStarted: null, lastFinished: null, lastUpdate: null, expectedBy: "", nextRun: "",
  runningStep: null, errors: [], warnings: [], overdueReports: [], ...over,
});
const base = (over: Partial<DigestInput> = {}): DigestInput => ({
  now, weeksBack: 0, log: [], instruments: [], entryRows: [], screenRuns: [], screenNames: {}, jobs: [], unread: 0,
  resultsDates: null, ...over,
});

describe("digest window", () => {
  it("covers the seven days to now, or a whole earlier week", () => {
    expect(digestWindow(now, 0)).toEqual({ start: Date.parse("2026-12-05T02:00:00Z"), end: now.getTime() });
    expect(digestWindow(now, 2)).toEqual({ start: Date.parse("2026-11-21T02:00:00Z"), end: Date.parse("2026-11-28T02:00:00Z") });
  });
  it("reads the week from the query string safely", () => {
    expect([undefined, "", "abc", "-1", "1.5", "0"].map(clampWeeksBack)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(clampWeeksBack("3")).toBe(3);
    expect(clampWeeksBack(["2", "5"])).toBe(2);
    expect(clampWeeksBack("999")).toBe(26);
  });
  it("parses SQLite and ISO timestamps as UTC", () => {
    expect(parseLogTime("2026-12-10 03:00:00")).toBe(Date.parse("2026-12-10T03:00:00Z"));
    expect(parseLogTime("2026-12-10T03:00:00.000Z")).toBe(Date.parse("2026-12-10T03:00:00Z"));
    expect(parseLogTime(null)).toBeNull();
  });
});

describe("history sections", () => {
  const log = [
    entry({ ticker: "CSL.AX", alertType: "buy_zone", triggeredAt: "2026-12-10 03:00:00" }),
    entry({ ticker: "SILVER", alertType: "zone_exit", detail: "sell", targetPrice: null, triggerPrice: 85.5, triggeredAt: "2026-12-09 03:00:00" }),
    entry({ ticker: "OLD.AX", alertType: "sell_zone", triggeredAt: "2026-11-20 03:00:00" }),
    entry({ ticker: "BIG.AX", alertType: "fv_change", marginOfSafety: -14.2, triggerPrice: 8.58, targetPrice: 10, triggeredAt: "2026-12-11 03:00:00" }),
    entry({ ticker: "SMALL.AX", alertType: "fv_change", marginOfSafety: 6, triggeredAt: "2026-12-11 04:00:00" }),
    entry({ ticker: "EDGE.AX", alertType: "fv_change", marginOfSafety: 10, triggeredAt: "2026-12-11 05:00:00" }),
    entry({ ticker: "VER.AX", alertType: "verdict_change", detail: "Verdict changed hold → buy", triggerPrice: 12, triggeredAt: "2026-12-08 05:00:00" }),
  ];

  it("lists zone transitions in the week, newest first, worded as in the inbox", () => {
    const d = buildDigest(base({ log }));
    expect(d.zoneChanges.map(l => l.ticker)).toEqual(["CSL.AX", "SILVER"]);
    expect(d.zoneChanges[1].text).toBe("Price A$85.50. The sell threshold has been withdrawn, so this is no longer counted as in the sell zone.");
  });

  it("keeps only fair-value moves over 10% either way, plus verdict changes", () => {
    const d = buildDigest(base({ log }));
    expect(d.fairValueChanges.map(l => l.ticker)).toEqual(["BIG.AX"]);
    expect(d.fairValueChanges[0].text).toBe("Fair value moved from A$10.00 to A$8.58 (-14.2%).");
    expect(d.verdictChanges.map(l => l.ticker)).toEqual(["VER.AX"]);
  });

  it("shows an earlier week's history when one is selected", () => {
    const d = buildDigest(base({ log, weeksBack: 3 }));
    expect(d.window.current).toBe(false);
    expect(d.zoneChanges.map(l => l.ticker)).toEqual(["OLD.AX"]);
  });
});

describe("state sections", () => {
  it("flags holdings at, near or rated against their sell level, but never a name only watched", () => {
    const d = buildDigest(base({ instruments: [
      instrument({ ticker: "AT.AX", held: true, origins: ["portfolio"], currentPrice: 210, sellAbove: 200, zone: "sell" }),
      instrument({ ticker: "NEAR.AX", held: true, origins: ["portfolio"], currentPrice: 185, sellAbove: 200, thresholdConfidence: "provisional" }),
      instrument({ ticker: "FAR.AX", held: true, origins: ["portfolio"], currentPrice: 100, sellAbove: 200 }),
      instrument({ ticker: "AVOID.AX", held: true, origins: ["portfolio"], currentPrice: 100, sellAbove: null, verdict: "avoid" }),
      instrument({ ticker: "GOLD", held: true, origins: ["metals"], currentPrice: 6000, sellAbove: null }),
      instrument({ ticker: "WATCH.AX", held: false, currentPrice: 199, sellAbove: 200 }),
    ] }));
    expect(d.nearSell.map(h => h.ticker)).toEqual(["AT.AX", "NEAR.AX", "AVOID.AX"]);
    expect(d.nearSell[1]).toMatchObject({ provisional: true, reason: "Within 8.1% of the sell threshold." });
  });

  it("lists watch-list names within 10% of entry using the entry-price rows", () => {
    const today = now;
    const row = (ticker: string, price: number, buyBelow: number) =>
      entryRow({ ticker, price, priceBasis: "live", fairValue: buyBelow / 0.7, buyBelow, thresholdConfidence: "verified", onWatchlist: true, today });
    const d = buildDigest(base({
      instruments: [instrument({ ticker: "A.AX" }), instrument({ ticker: "B.AX" }), instrument({ ticker: "C.AX" }),
        instrument({ ticker: "HELD.AX", origins: ["portfolio"], held: true })],
      entryRows: [row("A.AX", 105, 100), row("B.AX", 95, 100), row("C.AX", 130, 100), row("HELD.AX", 101, 100), row("X.AX", 101, 100)],
    }));
    expect(d.nearEntry.map(w => w.ticker)).toEqual(["B.AX", "A.AX"]);
    expect(d.nearEntry[1].fallToEntryPct).toBeCloseTo(4.76, 1);
    expect(d.nearEntry[1].confidence).toBe("verified");
  });

  it("finds tracked reports older than 90 days or missing", () => {
    const d = buildDigest(base({ instruments: [
      instrument({ ticker: "NEW.AX", reportDate: "2026-12-01" }),
      instrument({ ticker: "OLD.AX", reportDate: "2026-08-01" }),
      instrument({ ticker: "EDGE.AX", reportDate: "2026-09-13" }), // exactly 90 days
      instrument({ ticker: "NONE.AX", reportDate: null }),
    ] }));
    expect(d.staleReports.map(r => [r.ticker, r.ageDays])).toEqual([["NONE.AX", null], ["OLD.AX", 133]]);
  });

  it("carries job problems, the unread count and says results dates are not available", () => {
    const d = buildDigest(base({ unread: 4, jobs: [job({}), job({ title: "Research reports", problem: "Research reports last ran 4 days ago" })] }));
    expect(d.staleData).toEqual([{ title: "Research reports", problem: "Research reports last ran 4 days ago" }]);
    expect(d.unread).toBe(4);
    expect(d.resultsDates).toEqual({ available: false, message: "Not available: no data source in the app supplies results dates." });
  });
});

describe("screener passes", () => {
  const run = (id: number, finishedAt: string | null, passing: string[] | null) => ({ id, finishedAt, passing });

  it("lists names that pass now but did not pass the last run before the week", () => {
    const d = buildDigest(base({
      screenNames: { "NEW.AX": "Newco" },
      screenRuns: [
        run(1, "2026-11-28T19:00:00Z", ["A.AX", "B.AX"]),
        run(2, "2026-12-06T19:00:00Z", ["A.AX", "C.AX"]),
        run(3, "2026-12-11T19:00:00Z", ["A.AX", "C.AX", "NEW.AX"]),
      ],
    }));
    expect(d.screener).toMatchObject({
      state: "compared", passing: 3, previousFinished: "2026-11-28T19:00:00Z",
      newPasses: [{ ticker: "C.AX", name: null }, { ticker: "NEW.AX", name: "Newco" }], dropped: ["B.AX"],
    });
  });

  it("says so when no run finished, or the first recorded run has nothing to compare with", () => {
    expect(buildDigest(base()).screener).toMatchObject({ state: "none", message: "No universe screen finished this week." });
    expect(buildDigest(base({ screenRuns: [run(1, "2026-12-09T19:00:00Z", null)] })).screener)
      .toMatchObject({ state: "none", message: expect.stringMatching(/recorded no pass list/) });
    expect(buildDigest(base({ screenRuns: [run(1, "2026-12-09T19:00:00Z", ["A.AX"]), run(2, null, null)] })).screener)
      .toMatchObject({ state: "baseline", passing: 1 });
  });
});
