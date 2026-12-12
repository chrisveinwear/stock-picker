import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import cbaFixture from "./fixtures/cba-fy26-results-pages.json";
import { classify, discoverLinks, documentFileName, followLinks, inferPeriod, parseAnchors } from "./discover";
import { numbersIn, quoteContainsValue, selectPages, validateFacts, parseFactsJson, buildInstruction, type ExtractedFact } from "./extract";
import { metricsFor } from "./kpi-schema";
import { MIN_GAP_MS, parseRobots, PoliteClient, robotsAllows, USER_AGENT } from "./http";
import { itemsToLines, pdfPages } from "./pdf-text";
import { isDue, loadRegistry, validateRegistry } from "./sources";
import { listDocuments, listFacts, setFactStatus, sourceChecks, saveFacts, insertDocument } from "./store";
import { runTicker, type PipelineDeps } from "./pipeline";
import { fillFromFilingFacts, latestFilingFacts, latestOf, type FilingFact } from "./facts";
import { crossCheckFact } from "./crosscheck";
import { sectorFilingChecks, sectorFilingFacts } from "./sector-checks";
import { emptyFinancialYear, type FinancialYear } from "../yahoo-finance";
import { fillClosedYears } from "../valuation/statement-fallback";

/** The real CBA FY26 results deck, as page text (five pages kept, the rest empty). */
const cbaPages: string[] = Array.from({ length: cbaFixture.pageCount }, (_, i) => (cbaFixture.pages as Record<string, string>)[String(i + 1)] ?? "");

/**
 * SYNTHETIC page text in the layout of a REIT results presentation and a miner's quarterly report.
 * Real Dexus, BHP, Santos and Woodside PDFs could not be fetched from this sandbox (403s, a 10 MB
 * tool limit), so these figures are made up to exercise the validator, not quoted from a filing.
 */
const reitPages = [
  "Example Property Trust\nHalf year results presentation\nSix months ended 31 December 2026",
  "Key metrics\nFFO per security 26.8 cents\nAFFO per security 21.9 cents\nNTA per security $9.36\nLook-through gearing 31.4%\nPortfolio WALE 4.6 years\nOccupancy 94.2%\nWeighted average capitalisation rate 6.12%",
  "Outlook\nFY27 distribution guidance of 37.0 cents per security, subject to no material change in conditions",
];
const minerPages = [
  "Example Resources Quarterly Activities Report\nQuarter ended 30 September 2026",
  "Production summary\nCopper production (kt) 452.1 401.3 12%\nIron ore production (Mt) 64.3 62.0 4%\nWAIO C1 unit cost (US$/t) 17.95 18.20",
  "FY27 guidance\nCopper production guidance unchanged at 1,800 – 2,000 kt\nAverage realised copper price US$4.31/lb",
];

const fact = (f: Partial<ExtractedFact>): ExtractedFact => ({
  metric: "cet1Ratio", label: "", period: "FY26", periodEnd: "2026-06-30", periodType: "point", value: 12.0, unit: "%", scale: 1, page: 55,
  quote: "657 485 505 12.3% 12.0% 18.7% 18.3%", ...f,
});

describe("discovery", () => {
  const cbaPage = `<html><body>
    <a href="/content/dam/commbank-assets/investors/2026/CBA-2026-Full-Year-Results-Presentation.pdf">2026 Full Year Results Presentation</a>
    <a href="/content/dam/commbank-assets/investors/2026/Annual-Review-2026.pdf">2026 Annual Review (PDF)</a>
    <a href="/content/dam/commbank-assets/investors/2026/CBA-2026-Corporate-Governance-Statement.pdf">2026 Corporate Governance Statement (PDF)</a>
    <a href="https://www.asx.com.au/asxpdf/20260812/pdf/x.pdf">ASX announcement</a>
    <a href="/about-us/investors/results.html">Results</a>
    <a href='/content/dam/commbank-assets/investors/2026/Basel-III-Pillar-3-Sep-26.pdf' title="Pillar 3 quarterly">Download</a>
  </body></html>`;
  const page = { url: "https://www.commbank.com.au/about-us/investors.html" };

  it("finds report PDFs, classifies them, and skips governance and ASX links", () => {
    const links = discoverLinks(cbaPage, page, {});
    expect(links.map(l => [l.documentType, l.period])).toEqual([
      ["results-presentation", "FY2026"], ["annual-report", "FY2026"], ["pillar-3", "2026"],
    ]);
    expect(links[0].url).toBe("https://www.commbank.com.au/content/dam/commbank-assets/investors/2026/CBA-2026-Full-Year-Results-Presentation.pdf");
    expect(links[1].title).toBe("2026 Annual Review");
  });

  it("keeps only the document types a page is configured for, and applies a site's link rules", () => {
    expect(discoverLinks(cbaPage, { ...page, documentTypes: ["pillar-3"] }, {}).map(l => l.documentType)).toEqual(["pillar-3"]);
    expect(classify("Results summary", "https://x.com/a.pdf", { linkRules: [{ documentType: "investor-data-pack", pattern: "results summary" }] })).toBe("investor-data-pack");
  });

  it("reads Dexus's results event page, whose PDFs sit under a sustainability path", () => {
    const html = `<a href="/content/dam/dexus/documents/corporate/sustainability/sustainability-reports/2026/2026-dexus-results-presentation.pdf">2026 Dexus Annual Results Presentation <span>Download</span></a>
      <a href="https://webcast.openbriefing.com/dxs-hyr-2026/">Webcast</a>`;
    const links = discoverLinks(html, { url: "https://www.dexus.com/investing/results-events/dxs-full-year-results.html" }, {});
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ documentType: "results-presentation", period: "FY2026" });
  });

  it("treats links matching a source's pdfLinkPattern as PDFs", () => {
    const html = `<a href="/docs/2026-annual-report">2026 Annual Report</a><a href="/docs/privacy">Privacy</a>
      <a href="https://wcsecure.weblink.com.au/clients/redox/headline.aspx?headlineid=1">Annual Report to shareholders</a>`;
    const page = { url: "https://www.nib.com.au/shareholders/company-reporting/financial-results" };
    expect(discoverLinks(html, page, {})).toHaveLength(0);
    expect(discoverLinks(html, page, { pdfLinkPattern: "nib\\.com\\.au/docs/" }).map(l => l.documentType)).toEqual(["annual-report"]);
    expect(discoverLinks(html, page, { pdfLinkPattern: "weblink\\.com\\.au/clients/redox/headline\\.aspx" })).toHaveLength(1);
  });

  it("follows same-site results pages only", () => {
    const html = `<a href="/investors/results-and-reports">Results and reports</a><a href="https://other.com/results">Results</a><a href="/careers">Careers</a>`;
    expect(followLinks(html, { url: "https://www.example.com/investors" })).toEqual(["https://www.example.com/investors/results-and-reports"]);
  });

  it("infers periods from link text and file names", () => {
    expect(inferPeriod("1H27 results presentation", "results-presentation")).toBe("HY2027");
    expect(inferPeriod("Operational Review for the quarter ended 30 September 2026", "quarterly-report")).toBe("Quarter to Sep 2026");
    expect(inferPeriod("Q1 FY27 report", "quarterly-report")).toBe("Q1 FY2027");
    expect(inferPeriod("Annual Report 2026", "annual-report")).toBe("FY2026");
  });

  it("parses anchors with entities and nested markup", () => {
    expect(parseAnchors(`<a class="x" href="/a.pdf?x=1&amp;y=2"><b>Half&nbsp;Year</b> Report</a>`)).toEqual([{ href: "/a.pdf?x=1&y=2", text: "Half Year Report" }]);
  });

  it("names downloads <date>-<slug>.pdf", () => {
    expect(documentFileName("2026-12-12", "2026 Full Year Results Presentation", "x")).toBe("2026-12-12-2026-full-year-results-presentation.pdf");
  });
});

describe("registry", () => {
  it("loads the seeded registry", () => {
    const registry = loadRegistry(path.join(__dirname, "..", "..", ".."));
    const tickers = registry.sources.map(s => s.ticker);
    for (const t of ["CBA.AX", "NHF.AX", "DXS.AX", "APA.AX", "TCL.AX", "BHP.AX", "NEM.AX", "WDS.AX", "A2M.AX"]) expect(tickers).toContain(t);
    expect(registry.sources.find(s => s.ticker === "DXS.AX")?.schema).toBe("reit");
  });

  it("refuses ASX announcement pages and bad entries", () => {
    const base = { ticker: "CBA.AX", issuer: "CBA", schema: "bank", pages: [{ url: "https://www.asx.com.au/markets/company/CBA" }] };
    expect(() => validateRegistry({ version: 1, sources: [base] })).toThrow(/asx\.com\.au/);
    expect(() => validateRegistry({ version: 1, sources: [{ ...base, pages: [{ url: "http://x.com" }] }] })).toThrow(/https/);
    expect(() => validateRegistry({ version: 1, sources: [{ ...base, schema: "bogus" }] })).toThrow(/schema/);
  });

  it("is due when never checked, after a failure, or after its interval", () => {
    const s = { ticker: "CBA.AX", issuer: "x", schema: "bank" as const, pages: [] };
    const now = new Date("2026-12-12T04:00:00Z");
    expect(isDue(s, null, now)).toBe(true);
    expect(isDue(s, { checkedAt: "2026-12-11T04:00:00Z", ok: false }, now)).toBe(true);
    expect(isDue(s, { checkedAt: "2026-12-11T04:00:00Z", ok: true }, now)).toBe(false);
    expect(isDue(s, { checkedAt: "2026-12-04T04:00:00Z", ok: true }, now)).toBe(true);
  });
});

describe("polite client", () => {
  it("honours robots.txt for User-agent: *", () => {
    const rules = parseRobots("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private/\nAllow: /private/reports/\nDisallow: /*.zip$");
    expect(robotsAllows(rules, new URL("https://x.com/investors"))).toBe(true);
    expect(robotsAllows(rules, new URL("https://x.com/private/a"))).toBe(false);
    expect(robotsAllows(rules, new URL("https://x.com/private/reports/a.pdf"))).toBe(true);
    expect(robotsAllows(rules, new URL("https://x.com/a.zip"))).toBe(false);
  });

  it("throttles per host, sends a generic agent, revalidates pages and blocks disallowed paths", async () => {
    let clock = 0;
    const slept: number[] = [];
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      calls.push({ url, headers });
      clock += 100;
      if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nDisallow: /secret");
      if (headers["If-None-Match"] === "\"v1\"") return new Response(null, { status: 304 });
      return new Response("<html>v1</html>", { headers: { etag: "\"v1\"" } });
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "filings-http-"));
    const client = new PoliteClient(path.join(dir, "cache.json"), fetchImpl, async ms => { slept.push(ms); clock += ms; }, () => clock);
    expect((await client.page("https://x.com/investors")).changed).toBe(true);
    const again = await client.page("https://x.com/investors");
    expect(again).toMatchObject({ changed: false, status: 304, html: "<html>v1</html>" });
    await expect(client.page("https://x.com/secret/page")).rejects.toThrow(/disallows/);
    expect(calls.map(c => c.url)).toEqual(["https://x.com/robots.txt", "https://x.com/investors", "https://x.com/investors"]);
    expect(calls.every(c => c.headers["User-Agent"] === USER_AGENT)).toBe(true);
    expect(USER_AGENT).not.toMatch(/@|mccallum|fable/i);
    expect(slept.every(ms => ms > 0 && ms <= MIN_GAP_MS)).toBe(true);
    expect(slept.length).toBe(2);
    client.save();
    expect(JSON.parse(fs.readFileSync(path.join(dir, "cache.json"), "utf8"))["https://x.com/investors"].etag).toBe("\"v1\"");
  });
});

/** A one-page PDF with the given lines, built by hand so the parser test needs no saved file. */
function tinyPdf(lines: string[]): Uint8Array {
  const stream = "BT /F1 12 Tf 72 720 Td 14 TL " + lines.map(l => `(${l.replace(/[()\\]/g, "\\$&")}) Tj T*`).join(" ") + " ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("pdf text", () => {
  it("reads page text as lines", async () => {
    const pages = await pdfPages(tinyPdf(["Key metrics", "CET1 ratio 12.0%", "NIM 2.05%"]));
    expect(pages).toEqual(["Key metrics\nCET1 ratio 12.0%\nNIM 2.05%"]);
  });

  it("groups text items into rows by baseline, left to right", () => {
    const item = (s: string, x: number, y: number) => ({ str: s, transform: [10, 0, 0, 10, x, y], width: s.length * 5 });
    expect(itemsToLines([item("12.0%", 200, 500), item("CET1", 50, 501), item("Next row", 50, 480)])).toEqual(["CET1 12.0%", "Next row"]);
  });

  // The real decks are too large to commit. Point FILINGS_REAL_PDFS at a folder holding the CBA FY26 results deck to run this.
  const realDir = process.env.FILINGS_REAL_PDFS;
  it.skipIf(!realDir || !fs.existsSync(path.join(realDir ?? "", "cba-fy26-results.pdf")))("matches the committed fixture for the real CBA deck", async () => {
    const pages = await pdfPages(fs.readFileSync(path.join(realDir!, "cba-fy26-results.pdf")));
    expect(pages).toHaveLength(cbaFixture.pageCount);
    for (const [n, text] of Object.entries(cbaFixture.pages)) expect(pages[Number(n) - 1]).toBe(text);
  }, 60_000);
});

describe("extraction checks", () => {
  it("reads numbers as printed", () => {
    expect(numbersIn("Loan impairment expense 788 8.5% 47.0%")).toEqual([788, 8.5, 47.0]);
    expect(numbersIn("Dec 25 (76) $1,234.5 2,303%")).toEqual([25, -76, 1234.5, 2303]);
    expect(quoteContainsValue("+20c 505 115%", 505)).toBe(true);
    expect(quoteContainsValue("Loan impairment expense (788)", 788)).toBe(true);
    expect(quoteContainsValue("Loan impairment expense 788", 78.8)).toBe(false);
  });

  it("accepts traceable figures from the real CBA deck", () => {
    const metrics = metricsFor("bank");
    const raw = [
      fact({}),
      fact({ metric: "netInterestMargin", periodType: "annual", value: 2.05, quote: "10,982 2.08% 2.05% 45.7% 45.5% 13.5% 14.0%" }),
      fact({ metric: "creditImpairmentCharge", periodType: "annual", value: 788, unit: "AUD", scale: 1e6, page: 24, quote: "Loan impairment expense 788 8.5% 47.0%" }),
      fact({ metric: "dividendPerShare", label: "full year", periodType: "annual", value: 505, unit: "AUc", scale: 1, quote: "657 485 505 12.3% 12.0% 18.7% 18.3%" }),
      fact({ metric: "ntaPerShare", value: 41.94, unit: "AUD", page: 114, periodEnd: "2026-06-30", quote: "41.94" }),
    ];
    const { accepted, rejected } = validateFacts(raw, cbaPages, metrics);
    expect(rejected).toEqual([]);
    expect(accepted.map(f => f.metric)).toEqual(["cet1Ratio", "netInterestMargin", "creditImpairmentCharge", "dividendPerShare", "ntaPerShare"]);
  });

  it("rejects figures whose quote does not hold the number or is not on the page", () => {
    const metrics = metricsFor("bank");
    const { accepted, rejected } = validateFacts([
      fact({ value: 12.5 }),                                                         // number not in the line
      fact({ quote: "CET1 (APRA) 12.0%" }),                                          // made-up line
      fact({ page: 24 }),                                                            // right line, wrong page
      fact({ page: 400 }),                                                           // no such page
      fact({ metric: "ebitdaMargin" }),                                              // not in the schema
      fact({ unit: "percent" }),                                                     // ratio must be in %
      fact({ metric: "dividendPerShare", label: "", unit: "AUc", quote: "+20c 505 115%", page: 33, value: 505 }), // needs a label
      fact({ periodEnd: "30/06/2026" }),
      fact({ scale: 100 }),
    ], cbaPages, metrics);
    expect(accepted).toEqual([]);
    expect(rejected.map(r => r.reason)).toEqual([
      "quote does not contain the number 12.5",
      "quote does not appear on page 55",
      "quote does not appear on page 24",
      "page 400 is not in the document",
      "unknown metric ebitdaMargin",
      "cet1Ratio must be in % with scale 1",
      "dividendPerShare needs a label (asset, commodity or segment)",
      "period end 30/06/2026 is not an ISO date",
      "scale 100 is not 1, 1e3, 1e6 or 1e9",
    ]);
  });

  it("rejects pages that were not sent and duplicates", () => {
    const { rejected } = validateFacts([fact({}), fact({})], cbaPages, metricsFor("bank"), new Set([55]));
    expect(rejected.map(r => r.reason)).toEqual(["duplicate of an earlier figure"]);
    expect(validateFacts([fact({})], cbaPages, metricsFor("bank"), new Set([24])).rejected[0].reason).toMatch(/not among the pages provided/);
  });

  it("checks REIT figures (synthetic page text)", () => {
    const { accepted, rejected } = validateFacts([
      { metric: "ffoPerSecurity", label: "", period: "1H27", periodEnd: "2026-12-31", periodType: "half", value: 26.8, unit: "AUc", scale: 1, page: 2, quote: "FFO per security 26.8 cents" },
      { metric: "ntaPerSecurity", label: "", period: "31 December 2026", periodEnd: "2026-12-31", periodType: "point", value: 9.36, unit: "AUD", scale: 1, page: 2, quote: "NTA per security $9.36" },
      { metric: "gearing", label: "", period: "31 December 2026", periodEnd: "2026-12-31", periodType: "point", value: 31.4, unit: "%", scale: 1, page: 2, quote: "Look-through gearing 31.4%" },
      { metric: "wale", label: "portfolio", period: "31 December 2026", periodEnd: "2026-12-31", periodType: "point", value: 4.6, unit: "years", scale: 1, page: 2, quote: "Portfolio WALE 4.6 years" },
      { metric: "distributionGuidance", label: "", period: "FY27 guidance", periodEnd: "2027-06-30", periodType: "guidance", value: 37, unit: "AUc", scale: 1, page: 3, quote: "FY27 distribution guidance of 37.0 cents per security, subject to no material change in conditions" },
      { metric: "capRate", label: "portfolio", period: "31 December 2026", periodEnd: "2026-12-31", periodType: "point", value: 6.21, unit: "%", scale: 1, page: 2, quote: "Weighted average capitalisation rate 6.12%" },
    ], reitPages, metricsFor("reit"));
    expect(accepted.map(f => f.metric)).toEqual(["ffoPerSecurity", "ntaPerSecurity", "gearing", "wale", "distributionGuidance"]);
    expect(rejected.map(r => r.reason)).toEqual(["quote does not contain the number 6.21"]);
  });

  it("checks miner figures (synthetic page text)", () => {
    const { accepted, rejected } = validateFacts([
      { metric: "production", label: "copper", period: "Sep-26 quarter", periodEnd: "2026-09-30", periodType: "quarter", value: 452.1, unit: "kt", scale: 1, page: 2, quote: "Copper production (kt) 452.1 401.3 12%" },
      { metric: "unitCost", label: "WAIO C1", period: "Sep-26 quarter", periodEnd: "2026-09-30", periodType: "quarter", value: 17.95, unit: "USD/t", scale: 1, page: 2, quote: "WAIO C1 unit cost (US$/t) 17.95 18.20" },
      { metric: "productionGuidance", label: "copper low", period: "FY27 guidance", periodEnd: "2027-06-30", periodType: "guidance", value: 1800, unit: "kt", scale: 1, page: 3, quote: "Copper production guidance unchanged at 1,800 – 2,000 kt" },
      { metric: "realisedPrice", label: "copper", period: "Sep-26 quarter", periodEnd: "2026-09-30", periodType: "quarter", value: 4.31, unit: "USD/lb", scale: 1, page: 3, quote: "Average realised copper price US$4.31/lb" },
      { metric: "production", label: "", period: "Sep-26 quarter", periodEnd: "2026-09-30", periodType: "quarter", value: 64.3, unit: "Mt", scale: 1, page: 2, quote: "Iron ore production (Mt) 64.3 62.0 4%" },
    ], minerPages, metricsFor("resources"));
    expect(accepted.map(f => `${f.metric}:${f.label}`)).toEqual(["production:copper", "unitCost:WAIO C1", "productionGuidance:copper low", "realisedPrice:copper"]);
    expect(rejected[0].reason).toMatch(/needs a label/);
  });

  it("sends the pages that hold the metrics", () => {
    const chosen = selectPages(cbaPages, metricsFor("bank"));
    expect(chosen).toEqual(expect.arrayContaining([1, 24, 33, 55, 114]));
    const small = selectPages(cbaPages, metricsFor("bank"), 1000);
    expect(small[0]).toBe(1);
    expect(small.reduce((n, p) => n + cbaPages[p - 1].length + 20, 0)).toBeLessThanOrEqual(1000);
  });

  it("parses replies with code fences and demands the quote rule in the prompt", () => {
    expect(parseFactsJson("```json\n{\"facts\":[{\"metric\":\"x\"}]}\n```")).toEqual([{ metric: "x" }]);
    expect(() => parseFactsJson("I could not find them")).toThrow();
    const text = buildInstruction({ ticker: "CBA.AX", issuer: "CBA", title: "t", documentType: "results-presentation", metrics: metricsFor("bank") });
    expect(text).toMatch(/copied character for character/);
    expect(text).toMatch(/cet1Ratio/);
  });
});

describe("pipeline", () => {
  const source = { ticker: "CBA.AX", issuer: "Commonwealth Bank of Australia", schema: "bank" as const,
    pages: [{ url: "https://www.commbank.com.au/about-us/investors.html" }] };
  const html = `<a href="/content/dam/commbank-assets/investors/2026/CBA-2026-Full-Year-Results-Presentation.pdf">2026 Full Year Results Presentation</a>
    <a href="/content/dam/commbank-assets/investors/2020/Annual-Report-2020.pdf">2020 Annual Report</a>`;
  const pdf = Buffer.from(tinyPdf(["CET1 12.0%"]));

  function setup(overrides: Partial<PipelineDeps> = {}) {
    const db = new Database(":memory:");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "filings-pipe-"));
    const fetched: string[] = [];
    let extractCalls = 0;
    const deps: PipelineDeps = {
      db, root, now: () => new Date("2026-12-12T04:00:00Z"),
      client: {
        page: async url => { fetched.push(url); return { html, changed: true, status: 200 }; },
        pdf: async url => { fetched.push(url); return { bytes: pdf, finalUrl: url }; },
      },
      readPages: async () => cbaPages,
      extract: async () => {
        extractCalls++;
        return { accepted: [
          fact({}),
          fact({ metric: "revenue", periodType: "annual", value: 30224, unit: "AUD", scale: 1e6, page: 24, quote: "Operating income 30,224 6.2% 1.2%" }),
        ], rejected: [{ fact: {}, reason: "x" }], pagesSent: [24, 55], model: "test-model" };
      },
      providerHistory: async () => [{ ...emptyFinancialYear("2026-06-30"), totalRevenue: 27_000e6, fieldCurrencies: { totalRevenue: "AUD" } }],
      ...overrides,
    };
    return { db, root, deps, fetched, extractCalls: () => extractCalls };
  }

  it("discovers, downloads once, extracts, stores figures with sources and flags disagreements with Yahoo", async () => {
    const { db, root, deps, fetched, extractCalls } = setup();
    const first = await runTicker(source, deps);
    expect(first.errors).toEqual([]);
    expect(first.downloaded).toHaveLength(1); // the 2020 annual report is too old
    const [doc] = listDocuments(db, "CBA.AX");
    expect(doc).toMatchObject({ documentType: "results-presentation", period: "FY2026", status: "extracted", pages: 139,
      filePath: path.join("data", "filings", "CBA", "2026-12-12-2026-full-year-results-presentation.pdf") });
    expect(doc.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.readFileSync(path.join(root, doc.filePath))).toEqual(pdf);
    const facts = listFacts(db, { ticker: "CBA.AX" });
    expect(facts.map(f => [f.metric, f.status, f.page])).toEqual(expect.arrayContaining([["cet1Ratio", "auto", 55], ["revenue", "auto", 24]]));
    expect(facts.find(f => f.metric === "revenue")!.flag).toMatch(/10\.7% lower/);
    expect(first.flagged).toBe(1);
    expect(sourceChecks(db).get("CBA.AX")).toMatchObject({ ok: true, linksFound: 2, newDocuments: 1 });

    // Second run: the PDF is never fetched again and nothing is re-extracted.
    const second = await runTicker(source, deps);
    expect(second.downloaded).toEqual([]);
    expect(fetched.filter(u => u.endsWith(".pdf"))).toHaveLength(1);
    expect(extractCalls()).toBe(1);
  });

  it("keeps the owner's review when a document is extracted again", async () => {
    const { db, deps } = setup();
    await runTicker(source, deps);
    const cet1 = listFacts(db, { ticker: "CBA.AX" }).find(f => f.metric === "cet1Ratio")!;
    setFactStatus(db, cet1.id, "confirmed");
    saveFacts(db, { ticker: "CBA.AX", documentId: cet1.documentId, facts: [fact({ value: 18.3, quote: "657 485 505 12.3% 12.0% 18.7% 18.3%" })], model: "m", at: "2026-12-13" });
    expect(listFacts(db, { ticker: "CBA.AX" }).find(f => f.id === cet1.id)).toMatchObject({ status: "confirmed", value: 12.0 });
  });

  it("records a page that fails or lists nothing, so the job status shows it", async () => {
    const blocked = setup({ client: { page: async () => { throw new Error("https://www.bhp.com/investors returned HTTP 403"); }, pdf: async () => { throw new Error("unused"); } } });
    const out = await runTicker({ ...source, ticker: "BHP.AX" }, blocked.deps);
    expect(out.discovery.ok).toBe(false);
    expect(out.errors[0]).toMatch(/Discovery: .*HTTP 403/);
    expect(sourceChecks(blocked.db).get("BHP.AX")).toMatchObject({ ok: false });

    const empty = setup({ client: { page: async () => ({ html: "<p>Loading…</p>", changed: true, status: 200 }), pdf: async () => { throw new Error("unused"); } } });
    const none = await runTicker(source, empty.deps);
    expect(none.errors[0]).toMatch(/No report links found/);
  });

  it("marks a document failed when extraction fails, and retries it next run", async () => {
    const { db, deps } = setup({ extract: async () => ({ accepted: [], rejected: [], pagesSent: [], model: null, error: "Claude Code CLI: timed out" }) });
    const out = await runTicker(source, deps);
    expect(out.errors).toEqual(["Extraction of 2026 Full Year Results Presentation: Claude Code CLI: timed out"]);
    expect(listDocuments(db)[0]).toMatchObject({ status: "failed", error: "Claude Code CLI: timed out" });
  });
});

describe("facts for valuations", () => {
  const confirmed = (f: Partial<FilingFact>): FilingFact => ({
    metric: "revenue", label: "", period: "FY26", periodEnd: "2026-06-30", periodType: "annual", value: 7042.9, unit: "USD", scale: 1e6,
    status: "confirmed", source: { documentId: 1, title: "FY26 Annual Report", url: "https://x.com/a.pdf", page: 81, quote: "Revenue 7,042.9" }, ...f,
  });

  it("returns only confirmed figures unless asked, newest first per metric", () => {
    const db = new Database(":memory:");
    const id = insertDocument(db, { ticker: "DXS.AX", url: "https://x.com/a.pdf", title: "HY27", documentType: "results-presentation", period: null,
      sourcePage: null, fetchedAt: "2026-12-12", sha256: "a", filePath: "a.pdf", bytes: 1, status: "extracted" });
    saveFacts(db, { ticker: "DXS.AX", documentId: id, at: "2026-12-12", model: null, facts: [
      { metric: "ntaPerSecurity", label: "", period: "FY26", periodEnd: "2026-06-30", periodType: "point", value: 9.1, unit: "AUD", scale: 1, page: 2, quote: "q" },
      { metric: "ntaPerSecurity", label: "", period: "1H27", periodEnd: "2026-12-31", periodType: "point", value: 9.36, unit: "AUD", scale: 1, page: 2, quote: "q" },
    ] });
    expect(latestFilingFacts("DXS.AX", { db })).toEqual([]);
    for (const f of listFacts(db)) setFactStatus(db, f.id, "confirmed");
    expect(latestFilingFacts("DXS.AX", { db }).map(f => f.value)).toEqual([9.36]);
    expect(latestFilingFacts("DXS.AX", { db: null })).toEqual([]);
  });

  it("fills only missing provider fields, in the same currency, with the source recorded", () => {
    const year: FinancialYear = { ...emptyFinancialYear("2026-06-30"), netIncome: 954e6, fieldCurrencies: { netIncome: "USD" } };
    const { history, notes } = fillFromFilingFacts([year], [
      confirmed({}),
      confirmed({ metric: "netProfit", value: 1000 }),                // provider value kept
      confirmed({ metric: "capex", value: 1137.8 }),                   // signed negative
      confirmed({ metric: "operatingCashFlow", unit: "AUD" }),         // wrong currency
      confirmed({ metric: "sharesOnIssue", value: 1373, unit: "shares", scale: 1e6 }),
      confirmed({ metric: "revenue", periodEnd: "2025-06-30", value: 1 }), // another year
      confirmed({ metric: "capex", status: "auto" as const }),
    ]);
    expect(history[0]).toMatchObject({ totalRevenue: 7042.9e6, netIncome: 954e6, capitalExpenditure: -1137.8e6, operatingCashFlow: null, ordinarySharesNumber: 1373e6 });
    expect(history[0].filingFacts).toEqual({ totalRevenue: "FY26 Annual Report p.81", capitalExpenditure: "FY26 Annual Report p.81", ordinarySharesNumber: "FY26 Annual Report p.81" });
    expect(notes).toHaveLength(3);
  });

  it("never copies a filing-filled value forward from a saved snapshot", () => {
    const fresh: FinancialYear = { ...emptyFinancialYear("2026-06-30"), netIncome: 954e6, fieldCurrencies: { netIncome: "USD" } };
    const saved = { ...fresh, totalRevenue: 7042.9e6, fieldCurrencies: { netIncome: "USD", totalRevenue: "USD" }, filingFacts: { totalRevenue: "FY26 p.81" } };
    expect(fillClosedYears([fresh], [{ date: "2026-11-30", history: [saved] }]).history[0].totalRevenue).toBeNull();
  });

  it("cross-checks statutory figures against Yahoo at 2%", () => {
    const history = [{ ...emptyFinancialYear("2026-06-28"), totalRevenue: 7100e6, capitalExpenditure: -1137e6, fieldCurrencies: { totalRevenue: "USD", capitalExpenditure: "USD" } }];
    expect(crossCheckFact({ ...confirmed({}), flag: null } as never, history)).toBeNull();
    expect(crossCheckFact({ ...confirmed({ value: 6800 }) } as never, history)).toMatch(/4\.4% higher/);
    expect(crossCheckFact({ ...confirmed({ metric: "capex", value: 1137.8 }) } as never, history)).toBeNull();
    expect(crossCheckFact({ ...confirmed({ unit: "AUD" }) } as never, history)).toMatch(/Not compared/);
    expect(crossCheckFact({ ...confirmed({ metric: "cet1Ratio", unit: "%", scale: 1 }) } as never, history)).toBeNull();
  });

  it("gives sector models notes and cross-checks without touching values", () => {
    const f = (metric: string, value: number, unit: string, label = ""): FilingFact =>
      confirmed({ metric, value, unit, label, scale: 1, periodType: metric === "concessionEnd" ? "point" : "point" });
    const facts = sectorFilingFacts(latestOf([f("cet1Ratio", 12.0, "%"), f("ntaPerShare", 41.94, "AUD"), f("netInterestMargin", 2.05, "%")]));
    expect(facts.map(x => x.metric)).toEqual(["cet1Ratio", "ntaPerShare"]);
    const bank = sectorFilingChecks("bank", facts, { priceCurrency: "AUD", asOf: "2026-12-12T00:00:00Z", book: 45, cashDriver: null, fair: 120 });
    expect(bank.notes[0]).toMatch(/Reported CET1 ratio 12% at 2026-06-30/);
    expect(bank.notes[1]).toMatch(/41\.94 vs the model's book value per share 45\.00 \(7% higher\)/);
    expect(bank.crossChecks).toEqual([{ method: "Reported NTA per share (company filing)", perShare: 41.94, note: "FY26 Annual Report, p.81 at 2026-06-30" }]);

    const reit = sectorFilingChecks("reit", [f("ffoPerSecurity", 26.8, "AUc"), f("ntaPerSecurity", 9.36, "AUD")],
      { priceCurrency: "AUD", asOf: "2026-12-12T00:00:00Z", book: 10, cashDriver: 0.5, fair: 8 });
    expect(reit.notes[0]).toMatch(/Reported FFO per security 0\.27 vs the model's AFFO proxy 0\.50/);
    expect(reit.crossChecks[0].perShare).toBe(9.36);

    const infra = sectorFilingChecks("infrastructure", [f("concessionEnd", 2048, "year", "Asset A"), f("concessionEnd", 2060, "year", "Asset B")],
      { priceCurrency: "AUD", asOf: "2026-12-12T00:00:00Z", book: null, cashDriver: null, fair: 10 });
    expect(infra.notes[0]).toMatch(/Asset A 2048, Asset B 2060/);
    expect(infra.notes[1]).toMatch(/Asset A's concession ends in 2048 \(22 years\)/);

    // A different currency is never mixed in, and old figures are dropped.
    expect(sectorFilingChecks("bank", [f("ntaPerShare", 41.94, "USD")], { priceCurrency: "AUD", asOf: "2026-12-12", book: 45, cashDriver: null, fair: 1 }).crossChecks).toEqual([]);
    expect(sectorFilingChecks("bank", [confirmed({ metric: "cet1Ratio", unit: "%", scale: 1, periodEnd: "2022-06-30" })], { priceCurrency: "AUD", asOf: "2026-12-12", book: 45, cashDriver: null, fair: 1 }).notes).toEqual([]);
  });
});
