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
  const ledgerKeys = new Set(db.selectDistinct({ ticker: fundTransactions.ticker, account: fundTransactions.account })
    .from(fundTransactions).all().map(r => `${r.ticker}|${r.account}`));
  const names = reportCompanyNames(db);
  const holdings = db.select().from(portfolioHoldings).all().map(h => ({
    ...h, companyName: names.get(h.ticker) ?? h.companyName, hasLedger: ledgerKeys.has(`${h.ticker}|${h.account}`),
  }));
  const cashFlows = db.select().from(portfolioCashFlows).all();
  const metals = getMetalPositions(db);

  const live = holdings.filter(h => h.priceType !== "manual").map(h => h.ticker);
  const firstShareFlow = cashFlows.map(f => f.date).sort()[0];
  let metalPrices: MetalPrices | null = null, metalPriceError: string | null = null;
  const [priced, benchmarkHistory] = await Promise.all([
    live.length ? getQuotesDetailed(live, true) : { quotes: [], unpriced: [] },
    firstShareFlow ? getAdjustedHistory(BENCHMARK_SYMBOL, firstShareFlow).catch(() => []) : [],
    metals.length ? getMetalPrices().then(p => { metalPrices = p; }, err => { metalPriceError = err instanceof Error ? err.message : String(err); }) : null,
  ]);

  let consensus = {};
  try { consensus = getPortfolioConsensus(); } catch { /* valuations are shown as unavailable */ }

  return buildPortfolioReport({
    now: new Date().toISOString(),
    holdings,
    facts: db.select().from(holdingFacts).all(),
    quotes: priced.quotes,
    unpriced: priced.unpriced,
    metals, metalPrices, metalPriceError,
    metalTransactions: db.select().from(metalTransactions).all(),
    fundTransactions: db.select().from(fundTransactions).all(),
    cashFlows,
    closed: db.select().from(closedPositions).all(),
    consensus,
    benchmark: benchmarkHistory.length ? { symbol: BENCHMARK_SYMBOL, history: benchmarkHistory } : null,
  });
}
