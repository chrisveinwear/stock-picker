import { afterEach, expect, it, vi } from "vitest";
import { goldEvidence, quarterValues, renderGoldEvidence } from "./gold-evidence";

const table = "<table><tr><td>&nbsp;</td><td>2025</td><td>Q4&#39;25</td><td>y/y %</td></tr>" +
  "<tr><td>Total Supply</td><td>5,000</td><td>1,345.0</td><td>3</td></tr>" +
  "<tr><td>ETFs and Similar Products</td><td>500</td><td>-12.8</td><td>-</td></tr></table>";
afterEach(() => vi.unstubAllGlobals());

it("reads the named quarter even in full-year tables and preserves outflows", () => {
  expect(quarterValues(table, 4, 2025)).toEqual([
    { label: "Total supply", tonnes: 1345 }, { label: "ETF net demand", tonnes: -12.8 },
  ]);
  expect(quarterValues(table, 3, 2026)).toEqual([]);
});

it("falls back to the published quarter and distinguishes stale and missing readings", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("q1-2026")) return new Response(null, { status: 404 });
    if (url.includes("full-year-2025")) return new Response(table);
    if (url.includes("DFII10")) return new Response("observation_date,DFII10\n2026-03-03,1.3\n2026-04-02,1.4\n2026-04-03,.\n2026-04-12,2.5");
    return new Response("observation_date,DTWEXBGS\n2026-02-01,115.2");
  });
  const evidence = await goldEvidence("2026-04-06");
  expect(evidence.balance?.date).toBe("2025-12-31");
  expect(evidence.realYield?.latest).toEqual({ date: "2026-04-02", value: 1.4 });
  expect(evidence.realYield?.previous?.value).toBe(1.3);
  expect(evidence.dollar).toBeNull();
  expect(renderGoldEvidence(evidence)).toContain("Central-bank net demand | Unavailable");
});
