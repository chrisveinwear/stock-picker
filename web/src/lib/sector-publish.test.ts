import matter from "gray-matter";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/research/generate/route";
import { getEquityFundamentals, getFinancialTimeSeries } from "./yahoo-finance";
import { getReferenceRate } from "./fx";
import { commitRevision } from "@/db/report-archive";
import { drizzle } from "drizzle-orm/better-sqlite3";
import Database from "better-sqlite3";
import { apa, cba } from "./valuation/sector-fixtures";
import type { EquityObservations } from "./valuation/inputs";

let sqlite: Database.Database;
vi.mock("@/db", () => ({ getDb: () => drizzle(sqlite) }));
vi.mock("@/db/report-archive", () => ({ commitRevision: vi.fn(), recoverReportExports: vi.fn() }));
vi.mock("./morningstar", () => ({ getMorningstar: () => null }));
vi.mock("./fx", async original => ({ ...await original<typeof import("./fx")>(), getReferenceRate: vi.fn() }));
vi.mock("./yahoo-finance", async original => ({
  ...await original<typeof import("./yahoo-finance")>(),
  getEquityFundamentals: vi.fn(), getFinancialTimeSeries: vi.fn(), captureAsxBetaEvidence: vi.fn().mockResolvedValue(null),
}));
vi.mock("./report-store", async original => ({
  ...await original<typeof import("./report-store")>(), filesForTicker: vi.fn(() => []),
}));

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
  sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE valuation_assumptions(id INTEGER PRIMARY KEY,scope TEXT,key TEXT,value REAL,note TEXT,updated_at TEXT)");
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T07:00:00Z"));
  vi.clearAllMocks();
});
afterEach(() => { sqlite.close(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function publish(snapshot: EquityObservations, ticker: string) {
  vi.mocked(getEquityFundamentals).mockResolvedValue({ companyName: ticker, ...snapshot.fundamentals } as NonNullable<Awaited<ReturnType<typeof getEquityFundamentals>>>);
  vi.mocked(getFinancialTimeSeries).mockResolvedValue(snapshot.history);
  vi.mocked(getReferenceRate).mockResolvedValue({ base: "AUD", quote: "AUD", rate: 1, date: "2026-12-11" });
  const response = await POST(new Request("http://localhost/api/research/generate", {
    method: "POST", body: JSON.stringify({ ticker, type: "stock" }),
  }) as Parameters<typeof POST>[0]);
  expect(response.status).toBe(200);
  const revision = vi.mocked(commitRevision).mock.calls[0][3];
  return { revision, fm: matter(revision.markdown).data, body: matter(revision.markdown).content };
}

it("publishes a bank through the same report, threshold and sidecar path as the DCF", async () => {
  const { revision, fm, body } = await publish(cba(), "CBA");
  expect(fm).toMatchObject({ modelVersion: "bank-ri-v1", verdict: "avoid", modelCurrency: "AUD" });
  expect(fm.modelFairValue).toBeGreaterThan(70);
  expect(fm.modelBuyBelow).toBeCloseTo(fm.modelFairValue * 0.7, 1);
  expect(fm.modelSellAbove).toBeCloseTo(fm.modelFairValue * 1.3, 1);
  // Offline, the RBA yield is unavailable, so the thresholds publish as provisional with that reason.
  expect(fm.thresholdConfidence).toBe("provisional");
  expect(fm.thresholdProvisionalReason).toMatch(/yield unavailable/);
  expect(JSON.parse(revision.sidecar!).model.sectorModel.kind).toBe("bank");
  // Sections 2, 5, 6 and 10 describe residual income, not the DCF's revenue and margin assumptions.
  const section = (n: number) => body.split(`### ${n}.`)[1].split("\n### ")[0];
  expect(section(2)).toMatch(/Book value of A\$46\.35 per share/);
  expect(section(2)).toMatch(/Return on equity settles at 13\.5%/);
  expect(section(2)).not.toMatch(/Revenue grows|Net margin starts/);
  expect(section(5)).toMatch(/Price-to-book: 3\.61× observed against 1\.68× justified/);
  expect(section(6)).toMatch(/\| Residual income \(justified price-to-book\) \| A\$/);
  expect(section(6)).toMatch(/Dividend discount/);
  expect(section(6)).not.toMatch(/DCF of equity cash flows/);
  expect(section(10)).toMatch(/residual income on book value/);
  expect(section(10)).toMatch(/\| Cost of equity \| g = /);
  expect(body).toContain("### Valuation sensitivity");
  expect(body).toContain("### Sector model: Residual income (justified price-to-book)");
  expect(body).toContain("Franking credits are not valued");
  expect(body).not.toContain("### Cash base selection");
  expect(body).not.toContain("## Valuation withheld");
});

it("publishes APA on its distribution with the infrastructure workings", async () => {
  const { fm, body } = await publish(apa(), "APA");
  expect(fm.modelVersion).toBe("infra-dist-v1");
  expect(fm.modelFairValue).toBeCloseTo(10.31, 1);
  expect(fm.thresholdConfidence).toBe("provisional");
  expect(fm.thresholdProvisionalReason).toMatch(/above the 50% limit/);
  expect(body).toMatch(/The distribution of A\$0\.59 per security is sustainable: operating cash covers it 1\.61×/);
  expect(body).toContain("### Sector model: Distribution discount, capped at operating cash");
  expect(body).toContain("Return on book (regulated-return lens)");
  expect(body).toContain("### Historical cash flow reconciliation");
});
