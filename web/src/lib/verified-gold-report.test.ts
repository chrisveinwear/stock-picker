import { generate as scheduledRefresh } from "../../scripts/refresh-report";
import { filesForTicker, readReport } from "./report-store";
import { readValuationSidecar } from "./valuation/store";
import { goldEvidence } from "./gold-evidence";
import { commentary } from "./ai/commentary";
import matter from "gray-matter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/research/generate/route";
import {
  getCommodityQuote,
  getEquityFundamentals,
  getFinancialTimeSeries,
  isRecentMarketPrice,
} from "./yahoo-finance";
import { getReferenceRate } from "./fx";
import type { ReportFrontmatter } from "./report-store";
import { commitRevision } from "@/db/report-archive";
import { drizzle } from "drizzle-orm/better-sqlite3";
import Database from "better-sqlite3";
import { runCommodityValuation } from "./valuation/commodity";
import { renderVerifiedReport, trustedReportThresholds } from "./verified-report";

let sqlite: Database.Database;
vi.mock("@/db", () => ({ getDb: () => drizzle(sqlite) }));
vi.mock("@/db/report-archive", () => ({ commitRevision: vi.fn(), recoverReportExports: vi.fn() }));
vi.mock("./fx", async importOriginal => ({
  ...await importOriginal<typeof import("./fx")>(),
  getReferenceRate: vi.fn(),
}));
vi.mock("./yahoo-finance", async importOriginal => ({
  ...await importOriginal<typeof import("./yahoo-finance")>(),
  getCommodityQuote: vi.fn(),
  getEquityFundamentals: vi.fn(),
  getFinancialTimeSeries: vi.fn(),
}));
vi.mock("./report-store", async importOriginal => ({
  ...await importOriginal<typeof import("./report-store")>(),
  filesForTicker: vi.fn(() => []), readReport: vi.fn(),
}));

vi.mock("./market-research", () => ({ marketResearch: async () => "Current CFTC gold positioning unavailable." }));
vi.mock("./gold-evidence", async original => ({
  ...await original<typeof import("./gold-evidence")>(), goldEvidence: vi.fn(async () => ({ balance: null, realYield: null, dollar: null })),
}));
vi.mock("./valuation/store", async original => ({
  ...await original<typeof import("./valuation/store")>(), readValuationSidecar: vi.fn(),
}));
vi.mock("./ai/commentary", () => ({ commentary: vi.fn() }));

const asOf = "2026-11-30T02:00:00.000Z";
const quote = { symbol: "GC=F", price: 3700, currency: "USD", asOf, changePercent: null };
const fx = { base: "USD", quote: "AUD", rate: 1.5, date: "2026-11-27" };
const postGold = () => POST(new Request("http://localhost/api/research/generate", {
  method: "POST",
  body: JSON.stringify({ ticker: "GOLD", type: "metal" }),
}) as Parameters<typeof POST>[0]);

beforeEach(() => {
  sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE valuation_assumptions(id INTEGER PRIMARY KEY,scope TEXT,key TEXT,value REAL,note TEXT,updated_at TEXT)");
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T05:00:00Z"));
  vi.clearAllMocks();
});
afterEach(() => { sqlite.close(); vi.useRealTimers(); });

describe("sourced report publication", () => {
  it("refuses stale or missing quotes before creating a report", async () => {
    vi.mocked(getCommodityQuote).mockResolvedValue({ ...quote, asOf: "2026-11-16T02:00:00Z" });
    const response = await postGold();
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("timestamped Yahoo Finance quote") });
    vi.mocked(getCommodityQuote).mockResolvedValue(null);
    expect((await postGold()).status).toBe(422);
    expect(getReferenceRate).not.toHaveBeenCalled();
    expect(commitRevision).not.toHaveBeenCalled();
  });

  it("refuses to publish when a USD observation cannot be converted", async () => {
    vi.mocked(getCommodityQuote).mockResolvedValue(quote);
    vi.mocked(getReferenceRate).mockResolvedValue(null);
    expect((await postGold()).status).toBe(422);
    expect(getReferenceRate).toHaveBeenCalledWith("USD", "AUD", "2026-11-30");
    expect(commitRevision).not.toHaveBeenCalled();
  });

  it("passes sourced markdown and its matching sidecar to the publication transaction", async () => {
    vi.mocked(getCommodityQuote).mockResolvedValue(quote);
    vi.mocked(getReferenceRate).mockResolvedValue(fx);
    const response = await postGold();
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('__DONE__:{"path":"/research/GOLD"}');
    const [, , file, revision] = vi.mocked(commitRevision).mock.calls[0];
    expect(file).toMatch(/GOLD\/2026-11-30\.md$/);
    expect(matter(revision.markdown).data).toMatchObject({ observedPriceAUD: 5550, valuationRunId: revision.id });
    expect(JSON.parse(revision.sidecar!)).toMatchObject({ valuationRunId:revision.id, market: quote, fx });
  });

  it("publishes successive manual and scheduled GOLD theses against the same cost curve", async () => {
    vi.mocked(getCommodityQuote).mockResolvedValueOnce(quote).mockResolvedValueOnce({ ...quote, price: 3800 });
    vi.mocked(getReferenceRate).mockResolvedValue(fx);
    const observation = (value: number) => ({ balance: null, dollar: null, realYield: {
      latest: { date: "2026-11-27", value }, previous: { date: "2026-10-27", value: 1.5 }, url: "https://fred.stlouisfed.org/series/DFII10",
    } });
    vi.mocked(goldEvidence).mockResolvedValueOnce(observation(1.6)).mockResolvedValueOnce(observation(1.7));
    const local = { model: "ollama/qwen3:4b", allowPaid: false, capUsd: 0 };
    vi.mocked(commentary).mockResolvedValueOnce({ model: local.model, text: "The earlier thesis weighed rising real yields." })
      .mockResolvedValueOnce({ model: "opencode/test-free", text: "Higher real yields weigh on the monetary thesis." });
    const response = await POST(new Request("http://localhost/api/research/generate", { method: "POST",
      body: JSON.stringify({ ticker: "GOLD", type: "metal", commentary: local }) }) as Parameters<typeof POST>[0]);
    expect(response.ok).toBe(true);
    const first = vi.mocked(commitRevision).mock.calls[0][3];
    const report = matter(first.markdown);
    const file = { ticker: "GOLD", date: first.date, filePath: "reports/GOLD/" + first.date + ".md" };
    vi.mocked(filesForTicker).mockReturnValueOnce([file]);
    vi.mocked(readReport).mockReturnValueOnce({ frontmatter: report.data as ReportFrontmatter, content: report.content, filePath: file.filePath });
    vi.mocked(readValuationSidecar).mockResolvedValueOnce(JSON.parse(first.sidecar!));
    const refresh = await scheduledRefresh({ ticker: "GOLD", type: "metal", name: null, source: ["metals"], lastReportDate: first.date, ageDays: 0 });
    expect(refresh.ok).toBe(true);
    const second = vi.mocked(commitRevision).mock.calls[1][3];
    const refreshed = matter(second.markdown);
    expect(goldEvidence).toHaveBeenCalledTimes(2);
    expect(refreshed.data.modelFairValue).toBe(report.data.modelFairValue);
    expect(refreshed.data.modelBuyBelow).toBe(report.data.modelBuyBelow);
    expect(refreshed.data.valuationRunId).not.toBe(first.id);
    expect(refreshed.content).toContain("from US$3,700 to US$3,800");
    expect(refreshed.content).toContain("cost assumptions are unchanged");
    expect(refreshed.content).toContain("Real yield moved from 1.6% (2026-11-27) to 1.7%");
    expect(refreshed.content).toContain("## Investment thesis");
    expect(refreshed.content).toContain("Higher real yields weigh on the monetary thesis.");
    expect(refreshed.content).toContain("quarterly balance could not be verified");
    expect(commentary).toHaveBeenLastCalledWith({ model: "auto-online", allowPaid: false, capUsd: 0 },
      expect.stringContaining("The earlier thesis weighed rising real yields."), "gold");
  });

  it("records the futures symbol and observation instead of asserting a spot price", async () => {
    const model = await runCommodityValuation("GOLD", quote);
    const report = renderVerifiedReport({
      ticker: "GOLD", date: "2026-11-30", model, fx, market: { ...quote, instrument: "futures proxy" },
    });
    const parsed = matter(report.content);
    expect(parsed.data).toMatchObject({ observedPriceAUD: 5550, priceSymbol: "GC=F", priceInstrument: "futures proxy" });
    expect(parsed.data).not.toHaveProperty("spotPrice");
    expect(parsed.content).toContain("Maintained estimates");
    expect(report.sidecar).toMatchObject({ market: quote, fx, dbThresholds: expect.any(Object) });

    const row = { ...report.meta, buyBelow: report.meta.modelBuyBelow, sellAbove: report.meta.modelSellAbove };
    const fm = parsed.data as ReportFrontmatter;
    expect(trustedReportThresholds(row, fm)).toMatchObject({ buyBelow: row.buyBelow, sellAbove: row.sellAbove });
    expect(trustedReportThresholds({ ...row, generatedBy: "claude-code" }, fm)).toBeNull();
    expect(trustedReportThresholds({ ...row, buyBelow: 1 }, fm)).toBeNull();
    expect(trustedReportThresholds(row, { ...fm, costCurveAsOf: "2024-01" })).toBeNull();

    const stale = renderVerifiedReport({
      ticker: "GOLD", date: "2026-11-30", model: { ...model, costCurve: { ...model.costCurve, asOf: "2024-01" } },
      fx, market: { ...quote, instrument: "futures proxy" },
    });
    expect(stale.sidecar.dbThresholds).toBeNull();
    expect(stale.meta).toMatchObject({ modelBuyBelow: null, modelSellAbove: null });
  });

  it("rejects prices with a future timestamp or a non-finite value", () => {
    expect(isRecentMarketPrice(3700, asOf)).toBe(true);
    expect(isRecentMarketPrice(3700, "2026-11-30T06:00:00Z")).toBe(false);
    expect(isRecentMarketPrice(Infinity, asOf)).toBe(false);
  });
});
