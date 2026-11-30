import { createHash } from "node:crypto";
import matter from "gray-matter";
import { VERIFIED_REPORT_SOURCE } from "./report-currency";
import { getObservedQuote } from "./yahoo-finance";

const listings = {
  "CMX.AX": {
    company: "Cosmos Exploration / EAU Lithium — historical code mismatch",
    symbol: "EAU.AX", issuer: "EAU Lithium Limited", currency: "AUD",
    note: "The archived report names Cosmos Exploration. ASX records its change from C1X to EAU. CMX identifies a separate issuer, ChemX Materials. The observations below follow the company named in the archived report.",
    source: "https://www.asx.com.au/markets/market-resources/asx-codes-and-descriptors/asx-code-changes",
  },
  "NIB.AX": {
    company: "nib holdings limited", symbol: "NHF.AX", issuer: "nib holdings limited", currency: "AUD",
    note: "nib identifies NHF as its ASX listing. [Read the current NHF valuation and research history](/research/NHF.AX).",
    source: "https://www.nib.com.au/shareholders/faqs",
  },
  "URW.AX": {
    company: "Unibail-Rodamco-Westfield — former ASX CDIs",
    symbol: "URW.PA", issuer: "Unibail-Rodamco-Westfield SE", currency: "EUR",
    note: "The Australian CDI register closed in August 2025. The figures below describe one ordinary share traded in Paris. Applying them to a former CDI holding would require its conversion or sale records.",
    source: "https://asxonline.com/public/notices/2025/august/0980.25.08.html",
  },
  "OIL.AX": {
    company: "Optiscan Imaging Limited", symbol: "OIL.AX", issuer: "Optiscan Imaging Limited", currency: "AUD",
    note: "Optiscan identifies OIL as its ASX code. An earlier entry described an oil fund under this code. The separate [crude oil research report](/research/OIL) follows the commodity.",
    source: "https://www.optiscan.com/investor/share-price-information",
  },
};

export function hasListingReport(ticker: string): ticker is keyof typeof listings | "CXM.AX" {
  return ticker === "CXM.AX" || Object.hasOwn(listings, ticker);
}

export async function listingReport(ticker: keyof typeof listings | "CXM.AX", reportDate: string) {
  let companyName: string;
  let paragraphs: string[];
  if (ticker === "CXM.AX") {
    companyName = "Centrex Limited — delisted";
    const notice = "https://announcements.asx.com.au/asxpdf/20250912/pdf/06p4bnq6x51fb4.pdf";
    const response = await fetch(notice, { cache: "no-store", signal: AbortSignal.timeout(20000) });
    if (!response.ok || createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex") !==
      "3d1a26a0946644008764490f7a7d66a00e1611bb442aae53bec387c7c674c66d") {
      throw new Error("Could not verify the original ASX Centrex removal notice");
    }
    paragraphs = [
      "ASX removed Centrex from the Official List on 12 September 2025 after its remaining securities transferred to PRL Global and its nominee. Exchange trading in that listing has ended.",
      `The weekly check verified the [original ASX removal notice](${notice}) on ${reportDate}. This is a listing-status record. Portfolio cost, proceeds and tax treatment require the holder’s own records.`,
    ];
  } else {
    const listing = listings[ticker];
    companyName = listing.company;
    const quote = await getObservedQuote(listing.symbol);
    if (!quote || quote.currency !== listing.currency || quote.issuer?.toLowerCase() !== listing.issuer.toLowerCase()) {
      throw new Error(`Recent issuer-matched ${listing.currency} quote unavailable for ${listing.symbol}`);
    }
    const unit = listing.currency;
    paragraphs = [
      listing.note + ` [Listing information](${listing.source})`,
      `## Market observations for ${listing.symbol}`,
      `One share of ${quote.issuer} traded at **${unit} ${quote.price}** as of ${quote.asOf}.`,
    ];
    if (quote.changePercent != null) paragraphs.push(`Change from the previous close was ${quote.changePercent.toFixed(2)}%.`);
    if (quote.yearLow != null && quote.yearHigh != null) paragraphs.push(`The reported 52-week range was ${unit} ${quote.yearLow} to ${unit} ${quote.yearHigh}.`);
    paragraphs.push(`[Yahoo Finance market data](https://finance.yahoo.com/quote/${listing.symbol}/)`);
  }
  const meta = {
    ticker, companyName, reportDate, generatedBy: VERIFIED_REPORT_SOURCE, reportType: "listing review",
    verdict: null, intrinsicValueLow: null, intrinsicValueHigh: null, modelBuyBelow: null,
    modelSellAbove: null, marginOfSafety: null,
  };
  return { meta, content: matter.stringify(paragraphs.join("\n\n"), meta), sidecar: null };
}
