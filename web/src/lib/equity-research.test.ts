import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { describe, expect, it } from "vitest";
import {
  NOT_ASSESSED, circleOfCompetence, renderEquityResearch, revenueCagr, technicalLevels, technicalSignal, yearMetrics,
  type EquityResearchInput,
} from "./equity-research";
import { fmtPct, fmtPrice, roundPct, roundPrice } from "./report-format";
import type { TechnicalReading } from "./technicals";
import type { ValuationResult } from "./valuation";
import type { IssuerFiling } from "./valuation/filings";
import { provenanceLines, renderVerifiedReport } from "./verified-report";

// A committed, sourced dcf-v4 run (CKF.AX, 5 Dec 2026) is the fixture: real shapes, no network.
const sidecar = JSON.parse(fs.readFileSync(path.join(process.cwd(), "reports/CKF.AX/2026-12-05.valuation.json"), "utf8"));
const model = sidecar.model as ValuationResult;
const fundamentals = {
  sector: "Consumer Cyclical", industry: "Restaurants", trailingPE: 23.63, priceToBook: 2.65, epsTrailing: 0.4,
  epsForward: 0.6225, dividendYieldPct: 3.1, price: 9.45, marketCap: 1.12e9,
};
const technicals: TechnicalReading = {
  asOf: "2026-12-04", close: 9.45, sma50: 8.89, sma100: 8.48, sma200: 8.54, pctVsSma50: 6.2, pctVsSma100: 11.4,
  pctVsSma200: 10.7, goldenCross: true, rsi14: 60.7, macd: { macd: 0.116, signal: 0.126, histogram: -0.01, state: "bearish" },
  high52w: 11.04, low52w: 7.67, support3m: 7.67, resistance3m: null, support6m: 7.67, resistance6m: null,
  volumeRatio1mVs3m: 1.11, return3mPct: 17, return1yPct: -10.7,
};
const base: EquityResearchInput = {
  ticker: "CKF.AX", companyName: "Collins Foods Limited", verdict: "watch", withheldReason: "Blocked.", priceAUD: 9.45,
  fairAUD: 3.85, lowAUD: 1.04, highAUD: 5.24, mosPct: -145.5, model, fxRate: 1, listingCurrency: "AUD",
  fundamentals, technicals, morningstar: null, reportDate: "2026-12-05",
};
const all = (r: ReturnType<typeof renderEquityResearch>) => [r.verdict, r.partA, r.partB].join("\n\n");

describe("renderEquityResearch", () => {
  const text = all(renderEquityResearch(base));

  it("includes every section heading CLAUDE.md requires, in order", () => {
    const headings = ["## VERDICT", "## Part A", "### 1. Circle of competence", "### 2. Key assumptions", "### 3. Business quality and moat",
      "### 4. Management assessment", "### 5. Financial snapshot", "### 6. Valuation and margin of safety", "### 7. Sell criteria check",
      "### 8. Monitoring indicators", "## Part B", "### 9. Goldman Sachs screener", "### 10. Morgan Stanley DCF",
      "### 11. Bain competitive landscape", "### 12. JPMorgan earnings analysis", "### 13. Bridgewater risk assessment",
      "### 14. Harvard endowment dividend analysis", "### 15. Citadel technical analysis", "### 16. Renaissance quant patterns",
      "### 17. McKinsey macro context (Australia)"];
    const positions = headings.map(h => text.indexOf(h));
    expect(positions.every(p => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("labels judgement sections as not assessed instead of inventing them", () => {
    const section = (n: number) => text.slice(text.indexOf(`### ${n}.`), text.indexOf(`### ${n + 1}.`) > 0 ? text.indexOf(`### ${n + 1}.`) : undefined);
    expect(section(3)).toContain(NOT_ASSESSED);
    expect(section(4)).toContain(NOT_ASSESSED);
    expect(section(11)).toContain(NOT_ASSESSED);
    expect(section(11)).toMatch(/data not available/i);
  });

  it("follows the CLAUDE.md data rules: no consensus table, Renaissance figures unavailable", () => {
    expect(text).not.toMatch(/\|\s*Consensus/i);
    expect(text).toContain("No EPS-versus-consensus table is shown.");
    const quant = text.slice(text.indexOf("### 16."), text.indexOf("### 17."));
    expect(quant).toContain("Insider buying and selling: data not available.");
    expect(quant).toContain("Institutional ownership trend: data not available.");
    expect(quant).toContain("Short interest: data not available.");
  });

  it("takes technical readings only from the computed block and labels missing resistance honestly", () => {
    const tech = text.slice(text.indexOf("### 15."), text.indexOf("### 16."));
    expect(tech).toContain("System-Computed Technical Readings");
    expect(tech).toContain("none (price at window closing high)");
    expect(tech).toContain("no overhead resistance in that window");
    // Target is the 52-week closing high, the only overhead level.
    expect(tech).toContain("| 12-month technical target | AUD 11.04 |");
    const none = all(renderEquityResearch({ ...base, technicals: null }));
    expect(none.slice(none.indexOf("### 15."), none.indexOf("### 16."))).toContain("No computed technical readings");
  });

  it("uses the published figures and never prints long decimals outside the computed technicals table", () => {
    expect(text).toContain("| Current price | A$9.45 |");
    expect(text).toContain("| Margin of safety | -145.5% |");
    expect(text).toContain("A$2.70"); // entry at 30% below A$3.85
    const prose = all(renderEquityResearch({ ...base, technicals: null }));
    expect(prose).not.toMatch(/\d\.\d{3,}/);
  });

  it("computes the screening table from the statements", () => {
    expect(text).toMatch(/\| Debt\/equity \(latest year\) \| 2\.00× \| < 1\.0× \| Fail \|/);
    expect(text).toMatch(/\| Free cash flow positive \(last 3 years\) \| \+ \+ \+ \| Yes \| Pass \|/);
    expect(text).toContain("| P/E (trailing) | 23.63× | < 20× | Fail |");
  });

  it("renders the grid sensitivity and an overvalued DCF verdict", () => {
    expect(text).toContain("| Discount rate | g = 2.0% | g = 2.5% | g = 3.0% |");
    expect(text).toContain("**Verdict: Overvalued.**");
  });

  it("skips the dividend lens when no dividend is reported", () => {
    const r = all(renderEquityResearch({ ...base, fundamentals: { ...fundamentals, dividendYieldPct: 0 } }));
    expect(r).toContain("Skipped: no dividend is reported for this stock.");
  });

  it("renders a withheld valuation without any fair-value figures", () => {
    const withheld = { ...model, ok: false, grid: [], forecast: null, scenarios: null,
      eligibility: { eligible: false, reasons: ["Financial institutions require distributable-capital or residual-income valuation."] } } as unknown as ValuationResult;
    const r = all(renderEquityResearch({ ...base, model: withheld, fairAUD: null, lowAUD: null, highAUD: null, mosPct: null, withheldReason: null,
      fundamentals: { ...fundamentals, sector: "Financial Services", industry: "Banks - Diversified" } }));
    expect(r).toContain("| Model fair value | Withheld |");
    expect(r).toContain("**Inside.**");
    expect(r).toContain("**Verdict: none, because the valuation was withheld.**");
    expect(r).toContain("Cannot judge: the valuation was withheld.");
    expect(r).not.toContain("A$3.85");
    // Industrial leverage and cash screens are not applied to a bank.
    expect(r).toContain("| Debt/equity (latest year) | Not meaningful for a financial institution | < 1.0× | n/a |");
    expect(r).not.toContain("Owner earnings (model cash base)");
  });
});

describe("helpers", () => {
  it("maps sectors onto the circle of competence", () => {
    expect(circleOfCompetence("Consumer Defensive", "Grocery Stores").status).toBe("Inside");
    expect(circleOfCompetence("Financial Services", "Banks - Diversified").status).toBe("Inside");
    expect(circleOfCompetence("Financial Services", "Capital Markets").status).toBe("Boundary");
    expect(circleOfCompetence("Healthcare", "Biotechnology").status).toBe("Outside");
    expect(circleOfCompetence("Healthcare", "Biotechnology", true).status).toBe("Inside");
    expect(circleOfCompetence("Technology", "Software - Application").status).toBe("Inside");
    expect(circleOfCompetence("Basic Materials", "Gold").status).toBe("Outside");
    expect(circleOfCompetence("Basic Materials", "Other Industrial Metals & Mining").status).toBe("Boundary");
    expect(circleOfCompetence(null, null).status).toBe("Unknown");
  });

  it("derives ratios from statements", () => {
    const [prior, latest] = yearMetrics([
      { date: "2025-06-30", totalRevenue: 100, netIncome: 10, stockholdersEquity: 80, totalDebt: 40, ebit: 20, interestExpense: 4,
        operatingCashFlow: 15, capitalExpenditure: -5, freeCashFlow: null, cashAndCashEquivalents: 10, ordinarySharesNumber: 100 },
      { date: "2026-06-30", totalRevenue: 110, netIncome: 12, stockholdersEquity: 120, totalDebt: 60, ebit: 22, interestExpense: -4,
        operatingCashFlow: 18, capitalExpenditure: -6, freeCashFlow: 12, cashAndCashEquivalents: 20, ordinarySharesNumber: 105 },
    ] as unknown as ValuationResult["history"]);
    expect(prior.freeCashFlow).toBe(10);
    expect(latest.revenueGrowth).toBeCloseTo(0.1);
    expect(latest.roe).toBeCloseTo(12 / 100);
    expect(latest.debtToEquity).toBeCloseTo(0.5);
    expect(latest.interestCoverage).toBeCloseTo(5.5);
    expect(latest.roic).toBeCloseTo(22 * 0.7 / 160);
  });

  it("computes revenue CAGR between the first and last years", () => {
    const c = revenueCagr([{ date: "2021-06-30", totalRevenue: 100 }, { date: "2026-06-30", totalRevenue: 161.051 }] as unknown as ValuationResult["history"])!;
    expect(c.cagr).toBeCloseTo(0.1, 3);
    expect(c.years).toBeCloseTo(5, 1);
  });

  it("tallies the computed technical signals and derives levels with stated rules", () => {
    expect(technicalSignal(technicals)).toEqual({ signal: "Buy", score: 1, counted: 4 });
    const lv = technicalLevels(technicals);
    expect(lv.entry.value).toBe(8.89);
    expect(lv.stop!.value).toBe(7.67);
    expect(lv.target!.value).toBe(11.04);
    expect(lv.riskReward).toBeCloseTo((11.04 - 8.89) / (8.89 - 7.67));
  });

  it("rounds for display: prices 2dp (4dp below 10c), percentages 1dp", () => {
    expect(roundPrice(1.040210729293257)).toBe(1.04);
    expect(roundPrice(0.034567)).toBe(0.0346);
    expect(roundPct(-145.1983484116217)).toBe(-145.2);
    expect(fmtPrice(3.854022696815235)).toBe("3.85");
    expect(fmtPct(108.87)).toBe("108.9%");
  });
});

describe("renderVerifiedReport (equity)", () => {
  const latest = model.history.at(-1)!;
  const filing: IssuerFiling = {
    ticker: "CKF.AX", issuer: latest.filing!.issuer, publishedAt: latest.filing!.publishedAt, currency: "AUD", scale: 1,
    reference: latest.filing!.reference, url: latest.filing!.url,
    periods: [{ end: "2025-04-27" }, { end: "2026-05-03" }] as IssuerFiling["periods"],
  };
  const report = renderVerifiedReport({
    ticker: "CKF.AX", date: "2026-12-05", model, market: sidecar.market, fx: sidecar.fx, companyName: "Collins Foods Limited",
    financialCurrency: "AUD", filings: [filing], technicals, morningstar: null, fundamentals,
  });
  const fm = matter(report.content).data;

  it("publishes thresholds whenever a fair value exists and labels an ineligible run provisional", () => {
    const eligible = model.eligibility.eligible;
    expect(fm.modelBuyBelow).toBe(roundPrice(model.codeFairValue * 0.7));
    expect(fm.modelSellAbove).toBe(roundPrice(model.codeFairValue * 1.3));
    expect(fm.thresholdWithheldReason).toBeNull();
    expect(fm.thresholdConfidence).toBe(eligible ? "verified" : "provisional");
    expect(fm.thresholdProvisionalReason).toBe(eligible ? null : model.eligibility.reasons.join(" "));
    expect(report.sidecar?.dbThresholds).toMatchObject({ source: model.modelVersion });
    // Price 9.45 is above the sell threshold, so the verdict is avoid in either case.
    expect(fm.verdict).toBe("avoid");
    expect(report.content).toContain(eligible ? "**Avoid** —" : "**Avoid (provisional)** —");
    if (!eligible) expect(report.content).toContain("The alert thresholds and this verdict are provisional until these model checks clear:");

    const cheap = renderVerifiedReport({
      ticker: "CKF.AX", date: "2026-12-05", model: { ...model, price: 2 }, market: { ...sidecar.market, price: 2 }, fx: sidecar.fx,
      financialCurrency: "AUD", technicals: null, morningstar: null, fundamentals,
    });
    expect(cheap.meta.verdict).toBe("buy");
    expect(cheap.content).toContain(eligible ? "**Buy** —" : "**Buy (provisional)** —");
  });

  it("rounds frontmatter: prices 2dp, MOS 1dp from the published figures", () => {
    expect(fm.modelFairValue).toBe(3.85);
    expect(fm.intrinsicValueLow).toBe(1.04);
    expect(fm.intrinsicValueHigh).toBe(5.24);
    expect(fm.observedPriceAUD).toBe(9.45);
    expect(fm.marginOfSafety).toBe(-145.5);
    expect(Math.abs(fm.marginOfSafety - 100 * (1 - fm.observedPriceAUD / fm.modelFairValue))).toBeLessThanOrEqual(0.05);
    // The sidecar keeps the unrounded model value for audit and replay.
    expect(report.sidecar?.model.codeFairValue).toBe(model.codeFairValue);
  });

  it("states the long filing reference once", () => {
    const snippet = "The consolidated cash flow includes discontinued Taco Bell operations.";
    expect(report.content.split(snippet).length - 1).toBe(1);
    expect(report.content).toContain("- issuer filing — Collins Foods Limited for 2025-04-27, 2026-05-03 · details under Annual financial statements");
  });

  it("shows the vendor operating cash the model actually accepted", () => {
    expect(report.content).not.toMatch(/\| AUD \| Unavailable \| -75,626,000 AUD/);
    expect(report.content).toContain("| 146,216,000 AUD (direct method) |");
  });

  it("puts the verdict and both parts before the model workings, with no duplicate technicals section", () => {
    const body = matter(report.content).content;
    expect(body.indexOf("## VERDICT")).toBe(0);
    expect(body.indexOf("## Part B")).toBeLessThan(body.indexOf("## Model workings"));
    expect(body).not.toContain("## Technical indicators");
    expect(body.split("System-Computed Technical Readings").length - 1).toBe(1);
  });

  it("formats rate assumptions as percentages", () => {
    expect(report.content).toContain("- riskFreeRate — 4.9% [derived]");
    expect(report.content).toContain("- exitMultiple — 12.5 [derived]");
  });
});

it("collapses per-period filing provenance into one bullet", () => {
  const lines = provenanceLines({
    price: { value: 9.45, source: "Yahoo Finance market quote" },
    "filing_2025-04-27": { value: "Issuer", source: "Long reference https://example.com" },
    "filing_2026-05-03": { value: "Issuer", source: "Long reference https://example.com" },
  });
  expect(lines).toEqual([
    "- price — 9.45 · Yahoo Finance market quote",
    "- issuer filing — Issuer for 2025-04-27, 2026-05-03 · details under Annual financial statements",
  ]);
});
