import { afterEach, expect, it, vi } from "vitest";
import { marketResearch } from "./market-research";
import { fetchRecentNews } from "./news-fetcher";

vi.mock("./news-fetcher", () => ({ fetchRecentNews: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("refreshes gold positioning and includes only recent dated source links", async () => {
  const item = { title: "Gold flows", publishedAt: "2026-11-25", url: "https://example.org/flows", source: "yahoo" as const };
  vi.mocked(fetchRecentNews).mockResolvedValue({ items: [item, item, { ...item, title: "Old", publishedAt: "2025-11-25" }], source: "yahoo" });
  const request = vi.fn(async () => Response.json([{ report_date_as_yyyy_mm_dd: "2026-11-24T00:00:00.000",
    m_money_positions_long_all: "300", m_money_positions_short_all: "100" }]));
  vi.stubGlobal("fetch", request);
  for (let i = 0; i < 2; i++) {
    const text = await marketResearch("GOLD", "2026-11-30", null, "GC=F");
    expect(text).toContain("200 contracts net long");
    expect(text.match(/Gold flows/g)).toHaveLength(1);
    expect(text).not.toContain("Old");
  }
  expect(fetchRecentNews).toHaveBeenCalledTimes(2);
  expect(fetchRecentNews).toHaveBeenCalledWith("GOLD", undefined, "GC=F");
  expect(request).toHaveBeenCalledTimes(2);
});

it("reports missing evidence when sources fail", async () => {
  vi.mocked(fetchRecentNews).mockResolvedValue({ items: [], source: "none" });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));
  const text = await marketResearch("GOLD", "2026-11-30", null, "GC=F");
  expect(text).toContain("positioning unavailable");
  expect(text).toContain("News providers were unavailable");
});
