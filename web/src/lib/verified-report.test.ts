import matter from "gray-matter";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/research/generate/route";
import { getEquityFundamentals, getFinancialTimeSeries } from "./yahoo-finance";
import { getReferenceRate } from "./fx";
import { commitRevision } from "@/db/report-archive";
import { drizzle } from "drizzle-orm/better-sqlite3";
import Database from "better-sqlite3";

let sqlite: Database.Database;
vi.mock("@/db", () => ({ getDb: () => drizzle(sqlite) }));
vi.mock("@/db/report-archive", () => ({ commitRevision: vi.fn(), recoverReportExports: vi.fn() }));
vi.mock("./fx", async original => ({...await original<typeof import("./fx")>(), getReferenceRate:vi.fn()}));
vi.mock("./yahoo-finance", async original => ({
  ...await original<typeof import("./yahoo-finance")>(),
  getEquityFundamentals:vi.fn(), getFinancialTimeSeries:vi.fn(), captureAsxBetaEvidence:vi.fn().mockResolvedValue(null),
}));
vi.mock("./report-store", async original => ({
  ...await original<typeof import("./report-store")>(), filesForTicker: vi.fn(() => []),
}));

const asOf = "2026-11-30T02:00:00.000Z";
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
  sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE valuation_assumptions(id INTEGER PRIMARY KEY,scope TEXT,key TEXT,value REAL,note TEXT,updated_at TEXT)");
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T05:00:00Z"));
  vi.clearAllMocks();
});
afterEach(() => {sqlite.close();vi.useRealTimers();vi.unstubAllGlobals();});

it("refuses an equity report without a timestamped quote", async () => {
  vi.mocked(getEquityFundamentals).mockResolvedValue(null);
  const response = await POST(new Request("http://localhost/api/research/generate",{
    method:"POST",body:JSON.stringify({ticker:"CBA",type:"stock"}),
  }) as Parameters<typeof POST>[0]);
  expect(response.status).toBe(422);
  expect(commitRevision).not.toHaveBeenCalled();
});

it("records an abstention when an equity has no recent financial statements", async () => {
  vi.mocked(getEquityFundamentals).mockResolvedValue({
    ticker: "CBA.AX", price: 100, priceAsOf: asOf, priceCurrency: "AUD",
    financialCurrency: "AUD", sharesOutstanding: 1800000000,
    epsForward: 10, forwardPE: 10,
  } as NonNullable<Awaited<ReturnType<typeof getEquityFundamentals>>>);
  vi.mocked(getFinancialTimeSeries).mockResolvedValue([]);
  vi.mocked(getReferenceRate).mockResolvedValue({ base: "AUD", quote: "AUD", rate: 1, date: "2026-11-30" });
  const response = await POST(new Request("http://localhost/api/research/generate", {
    method: "POST", body: JSON.stringify({ ticker: "CBA", type: "stock" }),
  }) as Parameters<typeof POST>[0]);
  expect(response.status).toBe(200);
  const revision = vi.mocked(commitRevision).mock.calls[0][3];
  expect(matter(revision.markdown).data).toMatchObject({
    modelFairValue: null, modelBuyBelow: null, thresholdWithheldReason: expect.stringMatching(/annual|cash/i),
  });
  expect(JSON.parse(revision.replay!).snapshot.ticker).toBe("CBA.AX");
  expect(revision.markdown).toContain("A supported base DCF and stressed range are unavailable.");
  expect(revision.markdown).not.toContain("The full high-to-low range is");
  // Abstentions still carry the CLAUDE.md structure, with placeholders where data is missing.
  for (const heading of ["## VERDICT", "## Valuation withheld", "### 1. Circle of competence", "### 17. McKinsey macro context (Australia)", "## Model workings"]) {
    expect(revision.markdown).toContain(heading);
  }
  expect(matter(revision.markdown).data.observedPriceAUD).toBe(100);
});
