import { getDb } from "@/db";
import { closedPositions, fundTransactions, holdingFacts, metalTransactions, portfolioCashFlows, portfolioHoldings } from "@/db/schema";
import { reportCompanyNames } from "./display-name";
import { getMetalPositions } from "./metals";
import { getPortfolioConsensus } from "./portfolio-consensus";
import { BENCHMARK_SYMBOL, buildPortfolioReport, type PortfolioReport } from "./portfolio-report";
import { ensurePortfolioSchema } from "./portfolio-schema";
import { getAdjustedHistory, getMetalPrices, getQuotesDetailed, type MetalPrices } from "./yahoo-finance";

/** Loads everything the report needs. Each outside source may fail without taking the rest down. */
export async function loadPortfolioReport(): Promise<PortfolioReport> {
  const db = getDb();
  ensurePortfolioSchema(db);
  const ledgerKeys = new Set((await db.selectDistinct({ ticker: fundTransactions.ticker, account: fundTransactions.account })
    .from(fundTransactions)).map(r => `${r.ticker}|${r.account}`));
  const names = await reportCompanyNames(db);
  const holdings = (await db.select().from(portfolioHoldings)).map(h => ({
    ...h, companyName: names.get(h.ticker) ?? h.companyName, hasLedger: ledgerKeys.has(`${h.ticker}|${h.account}`),
  }));
  const cashFlows = await db.select().from(portfolioCashFlows);
  const metals = await getMetalPositions(db);

  const live = holdings.filter(h => h.priceType !== "manual").map(h => h.ticker);
  const firstShareFlow = cashFlows.map(f => f.date).sort()[0];
  let metalPrices: MetalPrices | null = null, metalPriceError: string | null = null;
  const [priced, benchmarkHistory] = await Promise.all([
    live.length ? getQuotesDetailed(live, true) : { quotes: [], unpriced: [] },
    firstShareFlow ? getAdjustedHistory(BENCHMARK_SYMBOL, firstShareFlow).catch(() => []) : [],
    metals.length ? getMetalPrices().then(p => { metalPrices = p; }, err => { metalPriceError = err instanceof Error ? err.message : String(err); }) : null,
  ]);

  let consensus = {};
  try { consensus = await getPortfolioConsensus(); } catch { /* valuations are shown as unavailable */ }

  return buildPortfolioReport({
    now: new Date().toISOString(),
    holdings,
    facts: await db.select().from(holdingFacts),
    quotes: priced.quotes,
    unpriced: priced.unpriced,
    metals, metalPrices, metalPriceError,
    metalTransactions: await db.select().from(metalTransactions),
    fundTransactions: await db.select().from(fundTransactions),
    cashFlows,
    closed: await db.select().from(closedPositions),
    consensus,
    benchmark: benchmarkHistory.length ? { symbol: BENCHMARK_SYMBOL, history: benchmarkHistory } : null,
  });
}
