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

  it("uses an unlabelled older snapshot only when a shared figure agrees", () => {
    const fresh = [year("2024-06-30", { netIncome: 2000 })];
    const unlabelled = (netIncome: number) => [{ date: "2026-11-30", history: [{ ...emptyFinancialYear("2024-06-30"), netIncome, totalRevenue: 14690 }] }];
    const matched = fillClosedYears(fresh, unlabelled(2001)).history[0];
    expect(matched.totalRevenue).toBe(14690);
    expect(matched.fieldCurrencies?.totalRevenue).toBe("USD");
    // A different scale (for example an AUD-converted snapshot) is rejected.
    expect(fillClosedYears(fresh, unlabelled(3000)).history[0].totalRevenue).toBeNull();
  });

  it("does not mix currencies", () => {
    const fresh = [year("2024-03-31", { netIncome: 50 }, "USD")];
    const saved = [{ date: "2026-12-07", history: [year("2024-03-31", { totalRevenue: 500 }, "AUD")] }];
    expect(fillClosedYears(fresh, saved).history[0].totalRevenue).toBeNull();
  });
});
