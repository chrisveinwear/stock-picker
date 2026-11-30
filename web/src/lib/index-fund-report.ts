import matter from "gray-matter";
import { VERIFIED_REPORT_SOURCE } from "./report-currency";
import { getObservedQuote, isRecentMarketPrice } from "./yahoo-finance";

const funds = {
  "IOO.AX": { name: "iShares Global 100 ETF", path: "273428/ishares-global-100-etf" },
  "IOZ.AX": { name: "iShares Core S&P/ASX 200 ETF", path: "251852/ishares-cores-and-p-asx-200-etf" },
};

export function isSupportedIndexFund(ticker: string): ticker is keyof typeof funds {
  return Object.hasOwn(funds, ticker);
}

export function issuerNav(html: string, ticker: keyof typeof funds) {
  const header = html.split('id="fundHeader">')[1]?.split("</header>")[0] ?? "";
  const symbol = header.match(/<abbr>\s*(\w+)\s*<\/abbr>/)?.[1];
  const name = header.match(/class="product-title-main">([^<]+)</)?.[1].replace(/&amp;/g, "&");
  if (symbol !== ticker.split(".")[0] || name !== funds[ticker].name) return null;
  const field = header.match(/data-col="fundHeader\.multipleListingNav\.navAmount"[^>]*>([\s\S]*?)<\/li>/)?.[1] ?? "";
  const match = field.match(/NAV as of\s+(\d{2}-[A-Za-z]+-\d{4})\s*<\/span>\s*<span class="header-nav-data">\s*AUD\s*(\d+(?:\.\d+)?)\s*<\/span>/);
  if (!match) return null;
  const date = new Date(match[1].replace(/-/g, " ") + " 00:00:00 GMT");
  const value = Number(match[2]);
  if (!Number.isFinite(date.getTime()) || !isRecentMarketPrice(value, date.toISOString())) return null;
  return { date: date.toISOString().slice(0, 10), value };
}

export async function indexFundReport(ticker: keyof typeof funds, reportDate: string) {
  const fund = funds[ticker];
  const url = "https://www.blackrock.com/au/products/" + fund.path;
  const [quote, response] = await Promise.all([
    getObservedQuote(ticker),
    fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20000), redirect: "error" }),
  ]);
  if (!quote || quote.currency !== "AUD") throw new Error(`Recent AUD market quote unavailable for ${ticker}`);
  const nav = response.ok ? issuerNav(await response.text(), ticker) : null;
  if (!nav) throw new Error(`Recent BlackRock AUD NAV unavailable for ${ticker}`);
  const meta = {
    ticker, reportDate, companyName: fund.name, generatedBy: VERIFIED_REPORT_SOURCE, currency: "AUD",
    priceInstrument: "index ETF", priceSymbol: ticker, priceProvider: "Yahoo Finance",
    priceAsOf: quote.asOf, observedPriceAUD: quote.price, navPerUnitAUD: nav.value, navDate: nav.date,
    navSource: url, verdict: null, intrinsicValueLow: null, intrinsicValueHigh: null,
    modelBuyBelow: null, modelSellAbove: null, marginOfSafety: null,
  };
  const content = matter.stringify([
    `## ${fund.name}`,
    `The ASX-traded unit price was **A$${quote.price}** at ${quote.asOf}. [Yahoo Finance market quote](https://finance.yahoo.com/quote/${ticker}/)`,
    `BlackRock reported **A$${nav.value} net asset value per unit** as of ${nav.date}. [BlackRock Australia fund data](${url})`,
    "NAV measures the fund’s assets less liabilities per unit. The market price and NAV carry their own observation dates. These observations do not establish an intrinsic-value forecast or buy and sell thresholds.",
  ].join("\n\n"), meta);
  return { meta, content, sidecar: null };
}
