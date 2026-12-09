import { describe, expect, it } from "vitest";
import { emptyFinancialYear, type FinancialYear } from "../yahoo-finance";
import { fillClosedYears } from "./statement-fallback";

const year = (date: string, fields: Partial<FinancialYear>, currency = "USD"): FinancialYear => ({
  ...emptyFinancialYear(date), ...fields,
  fieldCurrencies: Object.fromEntries(Object.keys(fields).filter(k => k !== "ordinarySharesNumber").map(k => [k, currency])),
});

describe("fillClosedYears", () => {
  it("refills a field the provider dropped from the newest snapshot that has it", () => {
    const fresh = [year("2024-03-31", { netIncome: 50 }), year("2025-03-31", { netIncome: 60, totalRevenue: 600 })];
    const saved = [
      { date: "2026-12-08", history: [year("2024-03-31", { netIncome: 50 })] },
      { date: "2026-12-07", history: [year("2024-03-31", { netIncome: 50, totalRevenue: 500 })] },
    ];
    const { history, notes } = fillClosedYears(fresh, saved);
    expect(history[0].totalRevenue).toBe(500);
    expect(history[0].fieldCurrencies?.totalRevenue).toBe("USD");
    expect(notes).toEqual([expect.stringContaining("totalRevenue for 2024-03-31; filled from the saved 2026-12-07")]);
  });

  it("never overrides a reported value, so restatements win", () => {
    const fresh = [year("2024-03-31", { totalRevenue: 510 })];
    const saved = [{ date: "2026-12-07", history: [year("2024-03-31", { totalRevenue: 500 })] }];
    const { history, notes } = fillClosedYears(fresh, saved);
    expect(history[0].totalRevenue).toBe(510);
    expect(notes).toEqual([]);
  });

  it("uses an unlabelled older snapshot only when two shared figures agree", () => {
    const fresh = [year("2024-06-30", { netIncome: 2000, operatingCashFlow: 2500 })];
    const unlabelled = (netIncome: number, operatingCashFlow: number | null = 2500) =>
      [{ date: "2026-11-30", history: [{ ...emptyFinancialYear("2024-06-30"), netIncome, operatingCashFlow, totalRevenue: 14690 }] }];
    const matched = fillClosedYears(fresh, unlabelled(2001)).history[0];
    expect(matched.totalRevenue).toBe(14690);
    expect(matched.fieldCurrencies?.totalRevenue).toBe("USD");
    // A different scale (for example an AUD-converted snapshot) is rejected.
    expect(fillClosedYears(fresh, unlabelled(3000, 3750)).history[0].totalRevenue).toBeNull();
    // One matching figure can be a coincidence: it is not enough on its own.
    expect(fillClosedYears(fresh, unlabelled(2001, null)).history[0].totalRevenue).toBeNull();
    // Nor is one match beside more mismatches.
    const mixed = [{ date: "2026-11-30", history: [{ ...emptyFinancialYear("2024-06-30"), netIncome: 2000, operatingCashFlow: 9000, totalRevenue: 14690 }] }];
    expect(fillClosedYears(fresh, mixed).history[0].totalRevenue).toBeNull();
  });

  it("does not fill a monetary value when the fresh statements name no currency", () => {
    const fresh = [{ ...emptyFinancialYear("2024-03-31"), netIncome: 50 }];
    const saved = [{ date: "2026-12-07", history: [year("2024-03-31", { netIncome: 50, totalRevenue: 500, ordinarySharesNumber: 10 })] }];
    const { history } = fillClosedYears(fresh, saved);
    expect(history[0].totalRevenue).toBeNull();
    // A share count has no currency and is still restored.
    expect(history[0].ordinarySharesNumber).toBe(10);
  });

  it("takes the currency of an unlabelled fresh row from the rest of the fresh statements", () => {
    const fresh = [{ ...emptyFinancialYear("2024-03-31") }, year("2025-03-31", { netIncome: 60 })];
    const saved = [{ date: "2026-12-07", history: [year("2024-03-31", { totalRevenue: 500 })] }];
    expect(fillClosedYears(fresh, saved).history[0].totalRevenue).toBe(500);
    const aud = [{ date: "2026-12-07", history: [year("2024-03-31", { totalRevenue: 500 }, "AUD")] }];
    expect(fillClosedYears(fresh, aud).history[0].totalRevenue).toBeNull();
  });

  it("never takes a filed fact from a snapshot and keeps looking for a provider value", () => {
    const fresh = [year("2024-03-31", { netIncome: 50 })];
    const filedRow = { ...year("2024-03-31", { netIncome: 50, totalRevenue: 777 }), filing: { fields: ["totalRevenue"] } } as never;
    const saved = [
      { date: "2026-12-08", history: [filedRow] },
      { date: "2026-12-01", history: [year("2024-03-31", { netIncome: 50, totalRevenue: 500 })] },
    ];
    const { history } = fillClosedYears(fresh, saved);
    expect(history[0].totalRevenue).toBe(500);
    expect(history[0].filledFrom).toEqual({ totalRevenue: "2026-12-01" });
    expect(fillClosedYears(fresh, saved.slice(0, 1)).history[0].totalRevenue).toBeNull();
  });

  it("matches a filed row re-dated to the issuer's close, but not an unfiled neighbour", () => {
    const fresh = [year("2024-06-30", { netIncome: 50 })];
    const redated = { ...year("2024-06-26", { netIncome: 50, operatingCashFlow: 80 }), filing: { fields: ["netIncome"] } } as never;
    expect(fillClosedYears(fresh, [{ date: "2026-12-07", history: [redated] }]).history[0].operatingCashFlow).toBe(80);
    const neighbour = year("2024-06-26", { netIncome: 50, operatingCashFlow: 80 });
    const out = fillClosedYears(fresh, [{ date: "2026-12-07", history: [neighbour] }]).history;
    expect(out.find(y => y.date === "2024-06-30")!.operatingCashFlow).toBeNull();
    // Within a week of a year the provider returned, so it is not restored as a separate year either.
    expect(out).toHaveLength(1);
  });

  it("carries the snapshot a refilled value first came from, however many runs repeat it", () => {
    const fresh = [year("2024-03-31", { netIncome: 50 }), year("2025-03-31", { netIncome: 60, totalRevenue: 600 })];
    const first = fillClosedYears(fresh, [{ date: "2026-11-01", history: [year("2024-03-31", { netIncome: 50, totalRevenue: 500 })] }]);
    expect(first.history[0].filledFrom).toEqual({ totalRevenue: "2026-11-01" });
    // The next run reads the snapshot the first run saved.
    const second = fillClosedYears(fresh, [{ date: "2026-12-08", history: first.history }]);
    expect(second.history[0].filledFrom).toEqual({ totalRevenue: "2026-11-01" });
    expect(second.notes).toEqual([expect.stringContaining("saved 2026-11-01 valuation snapshot")]);
    expect(second.history).toEqual(first.history);
    // A value the provider returns carries no mark.
    expect(second.history[1].filledFrom).toBeUndefined();
  });

  it("restores a whole closed year the provider stopped returning", () => {
    const fresh = [year("2025-03-31", { netIncome: 60, totalRevenue: 600 })];
    const saved = [{ date: "2026-12-07", history: [
      year("2015-03-31", { netIncome: 10, totalRevenue: 100 }),
      year("2023-03-31", { netIncome: 40, totalRevenue: 400 }, "AUD"),
      { ...emptyFinancialYear("2022-03-31"), netIncome: 30, totalRevenue: 300 },
      year("2024-03-31", { netIncome: 50, totalRevenue: 500, ordinarySharesNumber: 10 }),
      year("2025-03-31", { netIncome: 60, totalRevenue: 600 }),
    ] }];
    const { history, notes } = fillClosedYears(fresh, saved);
    // Only the labelled, same-currency year inside the window comes back: not the ten-year-old
    // one, the other-currency one or the unlabelled one.
    expect(history.map(y => y.date)).toEqual(["2024-03-31", "2025-03-31"]);
    expect(history[0]).toMatchObject({ netIncome: 50, totalRevenue: 500, ordinarySharesNumber: 10 });
    expect(history[0].fieldCurrencies).toEqual({ netIncome: "USD", totalRevenue: "USD" });
    expect(history[0].filledFrom).toEqual({ netIncome: "2026-12-07", totalRevenue: "2026-12-07", ordinarySharesNumber: "2026-12-07" });
    expect(notes).toHaveLength(1);
  });

  it("gives the same history whether or not the provider drops a prior-year field", () => {
    const complete = [year("2023-06-30", { netIncome: 30, totalRevenue: 1500 }), year("2024-06-30", { netIncome: 31, totalRevenue: 1600 }),
      year("2025-06-30", { netIncome: 50, totalRevenue: 1700 })];
    const dropped = complete.map((y, i) => i === 2 ? y : year(y.date, { netIncome: y.netIncome! }));
    const saved = [{ date: "2026-12-07", history: complete }];
    const values = (rows: FinancialYear[]) => rows.map(y => [y.date, y.netIncome, y.totalRevenue]);
    expect(values(fillClosedYears(dropped, saved).history)).toEqual(values(fillClosedYears(complete, saved).history));
  });

  it("does not mix currencies", () => {
    const fresh = [year("2024-03-31", { netIncome: 50 }, "USD")];
    const saved = [{ date: "2026-12-07", history: [year("2024-03-31", { totalRevenue: 500 }, "AUD")] }];
    expect(fillClosedYears(fresh, saved).history[0].totalRevenue).toBeNull();
  });
});
