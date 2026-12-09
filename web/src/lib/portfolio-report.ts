// Builds the portfolio report from data already loaded. Pure: no database or
// network access, so every number here can be checked with fixtures.
import type { closedPositions, fundTransactions, holdingFacts, metalTransactions, portfolioCashFlows, portfolioHoldings } from "@/db/schema";
import type { MetalPosition } from "./metals";
import type { PortfolioConsensus } from "./portfolio-consensus";
import { marginOfSafetyPct } from "./mos";
import { annualisedSimplePct, benchmarkValue, HURDLE_PCT, moneyWeightedReturn, simpleReturnPct, type Flow, type MoneyWeighted, type PricePoint } from "./returns";

type Holding = typeof portfolioHoldings.$inferSelect & { hasLedger?: boolean };
type Fact = typeof holdingFacts.$inferSelect;
type CashFlow = typeof portfolioCashFlows.$inferSelect;
type Closed = typeof closedPositions.$inferSelect;
type FundTx = typeof fundTransactions.$inferSelect;
type MetalTx = typeof metalTransactions.$inferSelect;

export type QuoteInput = {
  ticker: string; lastPrice: number; fetchedAt: string; changePercent?: number | null;
  marketTime?: string | null; stale?: boolean; staleSince?: string | null; staleReason?: string | null;
};
export type MetalPriceInput = {
  goldAud: number; silverAud: number; fetchedAt: string;
  stale?: boolean; staleSince?: string | null; staleReason?: string | null;
};

export type ReportInput = {
  /** ISO datetime the report is built at. */
  now: string;
  holdings: Holding[];
  facts: Fact[];
  quotes: QuoteInput[];
  unpriced: { ticker: string; reason: string }[];
  metals: MetalPosition[];
  metalPrices: MetalPriceInput | null;
  metalPriceError?: string | null;
  metalTransactions: MetalTx[];
  fundTransactions: FundTx[];
  cashFlows: CashFlow[];
  closed: Closed[];
  consensus: Record<string, PortfolioConsensus>;
  benchmark: { symbol: string; history: PricePoint[] } | null;
};

export const MANUAL_PRICE_MAX_AGE_DAYS = 14;
export const SYNC_PRICE_MAX_AGE_DAYS = 5;
export const SINGLE_NAME_LIMIT_PCT = 10;
export const SECTOR_LIMIT_PCT = 30;
export const ASSET_CLASS_NOTE_PCT = 60;
export const BENCHMARK_SYMBOL = "IOZ.AX";
/** Sector the sync gives an exchange-traded fund. */
export const FUND_SECTOR = "ETF";

export type Scope = "owner" | "maxwell";
export type AssetClass = "shares" | "super" | "metals";
export type PriceStatus = "live" | "stale" | "sharesight" | "manual" | "unpriced";

const SCOPE_LABELS: Record<Scope, string> = { owner: "My portfolio (shares, super, metals)", maxwell: "Maxwell's portfolio" };
const CLASS_LABELS: Record<AssetClass, string> = { shares: "Shares", super: "Superannuation", metals: "Precious metals" };
const METAL_SPOT: Record<string, "goldAud" | "silverAud"> = { gold: "goldAud", silver: "silverAud" };
// Ledger rows that move units inside the fund without money entering or leaving.
const INTERNAL_FUND_TYPES = new Set(["fee_rebate", "tax"]);

export type ReportRow = {
  key: string;
  holdingId: number | null;
  ticker: string;
  name: string | null;
  account: string;
  scope: Scope;
  assetClass: AssetClass;
  sector: string;
  source: string | null;
  hasLedger: boolean;
  units: number;
  avgCost: number | null;
  costBase: number | null;
  costMethod: string | null;
  price: number | null;
  priceStatus: PriceStatus;
  /** Time the price was observed. Null when it was never recorded. */
  priceAsOf: string | null;
  stale: boolean;
  priceNote: string | null;
  changePercent: number | null;
  value: number | null;
  weightPct: number | null;
  unrealised: number | null;
  unrealisedPct: number | null;
  /** Dividends and distributions received on the open holding. */
  income: number | null;
  /** Gains already locked in by sales within this holding (ledger-backed assets). */
  realised: number | null;
  totalGain: number | null;
  /** Simple: total gain over cost, not annualised. */
  totalReturnPct: number | null;
  firstBought: string | null;
  /** The simple return compounded over the time since first purchase. */
  annualisedSimplePct: number | null;
  moneyWeighted: MoneyWeighted | null;
  moneyWeightedNote: string | null;
  fairValue: number | null;
  marginOfSafetyPct: number | null;
  verdict: string | null;
  reportDate: string | null;
  valuationNote: string | null;
};

export type Slice = { key: string; label: string; value: number; pct: number };
export type ReturnFigure = { moneyWeighted: MoneyWeighted | null; basis: string; excluded: string[] };

export type ScopeReport = {
  scope: Scope;
  label: string;
  count: number;
  priced: number;
  value: number;
  /** Value that rests on a last-known rather than a current price. */
  staleValue: number;
  cost: number;
  unrealised: number;
  unrealisedPct: number | null;
  income: number;
  realised: number;
  frankingCreditsEstimate: number;
  totalGain: number;
  /** Simple: total gain over the current cost base, not annualised. */
  totalReturnPct: number | null;
  returns: ReturnFigure;
  returnsByClass: Partial<Record<AssetClass, ReturnFigure>>;
  hurdle: { pct: number; met: boolean | null; annualisedPct: number | null };
  benchmark: { symbol: string; annualisedPct: number | null; periodPct: number | null; sharesAnnualisedPct: number | null; sharesPeriodPct: number | null; note: string } | null;
  unpriced: { ticker: string; account: string; costBase: number | null; reason: string }[];
  byAssetClass: Slice[];
  bySector: Slice[];
  byName: Slice[];
  warnings: string[];
};

export type ClosedRow = {
  ticker: string; account: string; scope: Scope; name: string | null; closedAt: string | null;
  costBase: number | null; totalGain: number | null; basis: string;
};

export type PortfolioReport = {
  asOf: string;
  pricesAsOf: { oldest: string | null; newest: string | null };
  rows: ReportRow[];
  scopes: ScopeReport[];
  household: { value: number; cost: number; staleValue: number };
  closed: ClosedRow[];
  metalPriceNote: string | null;
};

const DAY_MS = 86400000;
const scopeOf = (account: string | null): Scope => account === "maxwell" ? "maxwell" : "owner";
const ageDays = (from: string | null, now: string) => from ? (Date.parse(now) - Date.parse(from)) / DAY_MS : null;
const sum = (values: (number | null | undefined)[]) => values.reduce<number>((s, v) => s + (v ?? 0), 0);
const keyOf = (ticker: string, account: string | null) => `${ticker}|${account ?? "personal"}`;

function fundFlows(rows: FundTx[]): Flow[] {
  return rows.flatMap(r => {
    if (INTERNAL_FUND_TYPES.has(r.type)) return [];
    const amount = r.netAud ?? (r.unitPrice != null ? Math.abs(r.units) * r.unitPrice : null);
    return amount != null && amount > 0 ? [{ date: r.date, amount: r.units >= 0 ? -amount : amount }] : [];
  });
}

function metalFlows(rows: MetalTx[]): Flow[] {
  return rows.flatMap(r => {
    const amount = r.totalAud ?? (r.pricePerOzAud != null ? -(r.ounces * r.pricePerOzAud) - (r.feeAud ?? 0) : null);
    return amount != null && amount !== 0 ? [{ date: r.date, amount }] : [];
  });
}

function slices(entries: Map<string, { label: string; value: number }>, total: number): Slice[] {
  return [...entries].map(([key, v]) => ({ key, label: v.label, value: v.value, pct: total > 0 ? v.value / total * 100 : 0 }))
    .filter(s => s.value > 0).sort((a, b) => b.value - a.value);
}

export function buildPortfolioReport(input: ReportInput): PortfolioReport {
  const today = input.now.slice(0, 10);
  const facts = new Map(input.facts.map(f => [keyOf(f.ticker, f.account), f]));
  const quotes = new Map(input.quotes.map(q => [q.ticker, q]));
  const unpricedReason = new Map(input.unpriced.map(u => [u.ticker, u.reason]));
  const flowsByKey = new Map<string, CashFlow[]>();
  for (const f of input.cashFlows) {
    const key = keyOf(f.ticker, f.account);
    flowsByKey.set(key, [...(flowsByKey.get(key) ?? []), f]);
  }
  // Flows each row contributes to a combined money-weighted return.
  const rowFlows = new Map<string, Flow[]>();
  const rows: ReportRow[] = [];

  const valuation = (ticker: string, price: number | null) => {
    const con = input.consensus[ticker];
    if (!con) return { fairValue: null, marginOfSafetyPct: null, verdict: null, reportDate: null, valuationNote: "No research report" };
    return {
      fairValue: con.fairValue, marginOfSafetyPct: marginOfSafetyPct(con.fairValue, price),
      verdict: con.verdict, reportDate: con.reportDate,
      valuationNote: con.fairValue == null ? (con.thresholdWithheldReason ?? "The latest report publishes no fair value") : null,
    };
  };

  for (const h of input.holdings) {
    const account = h.account ?? "personal";
    const key = keyOf(h.ticker, account);
    const fact = facts.get(key);
    const assetClass: AssetClass = account === "super" || /^[A-Z]{3}\d{4}[A-Z]{2}$/.test(h.ticker) ? "super" : "shares";

    let price: number | null = null, priceStatus: PriceStatus = "unpriced", priceAsOf: string | null = null;
    let stale = false, priceNote: string | null = null, changePercent: number | null = null;
    if (h.priceType === "manual") {
      price = h.manualPrice != null && h.manualPrice > 0 ? h.manualPrice : null;
      priceAsOf = fact?.priceDate ?? null;
      if (price != null) {
        priceStatus = "manual";
        const age = ageDays(priceAsOf, input.now);
        stale = age == null || age > MANUAL_PRICE_MAX_AGE_DAYS;
        priceNote = age == null ? "The date of this unit price was never recorded. Sync or re-enter it."
          : stale ? `Unit price is ${Math.floor(age)} days old.`
          : null;
      } else priceNote = "No unit price entered.";
    } else {
      const quote = quotes.get(h.ticker);
      if (quote && quote.lastPrice > 0) {
        price = quote.lastPrice;
        changePercent = quote.stale ? null : quote.changePercent ?? null;
        priceAsOf = quote.stale ? quote.staleSince ?? quote.marketTime ?? quote.fetchedAt : quote.marketTime ?? quote.fetchedAt;
        stale = !!quote.stale;
        priceStatus = stale ? "stale" : "live";
        priceNote = stale ? quote.staleReason ?? "Last known price." : null;
      } else if (fact?.unitPriceAud != null && fact.unitPriceAud > 0 && fact.priceSource === "sharesight") {
        // Delisted, suspended or renamed on Yahoo, but Sharesight still values it.
        price = fact.unitPriceAud;
        priceStatus = "sharesight";
        priceAsOf = fact.priceDate;
        const age = ageDays(priceAsOf, input.now);
        stale = age == null || age > SYNC_PRICE_MAX_AGE_DAYS;
        priceNote = `No market quote (delisted, suspended or renamed). Valued at Sharesight's price from the ${priceAsOf ?? "last"} sync.`;
      } else {
        priceNote = `No price available: ${unpricedReason.get(h.ticker) ?? "no quote returned"}. It may be delisted, suspended or renamed.`;
      }
    }

    const costBase = h.avgCost > 0 ? h.avgCost * h.shares : null;
    const value = price != null ? price * h.shares : null;
    const unrealised = value != null && costBase != null ? value - costBase : null;
    const income = assetClass === "shares" ? fact?.payoutGainAud ?? null : null;
    const ledger = h.hasLedger ? input.fundTransactions.filter(t => t.ticker === h.ticker && (t.account ?? "super") === account) : [];
    const realised = ledger.length ? sum(ledger.map(t => t.realizedGainAud)) : null;
    const totalGain = unrealised != null ? unrealised + (income ?? 0) + (realised ?? 0) : null;
    const totalReturnPct = simpleReturnPct(totalGain, costBase);
    const firstBought = h.boughtDate ?? (ledger.length ? ledger.map(t => t.date).sort()[0] : null);

    // Money-weighted return needs a complete, dated history of the cash put in.
    let flows: Flow[] = [], moneyWeightedNote: string | null = null;
    if (ledger.length) {
      flows = fundFlows(ledger);
      moneyWeightedNote = "From the fund ledger. The opening balance is counted at its recorded cost on its date, so the figure before that date is not measured.";
    } else {
      const own = flowsByKey.get(key) ?? [];
      const buys = -sum(own.filter(f => f.kind === "buy").map(f => f.amountAud));
      const hasSales = own.some(f => f.kind === "sell");
      if (!own.length) moneyWeightedNote = h.source === "manual" ? "Manually entered holding: no dated trades." : "No dated trades stored yet. Run a Sharesight sync.";
      else if (!hasSales && costBase != null && Math.abs(buys - costBase) / costBase > 0.03) {
        moneyWeightedNote = `Stored trades total $${Math.round(buys).toLocaleString("en-AU")} but the cost base is $${Math.round(costBase).toLocaleString("en-AU")}. The trade history looks incomplete, so no money-weighted return is shown.`;
      } else flows = own.map(f => ({ date: f.date, amount: f.amountAud }));
    }
    const moneyWeighted = flows.length && value != null ? moneyWeightedReturn(flows, value, today) : null;
    if (flows.length && value != null) rowFlows.set(key, flows);

    rows.push({
      key, holdingId: h.id, ticker: h.ticker, name: h.companyName, account, scope: scopeOf(account), assetClass,
      sector: assetClass === "super" ? (h.sector ?? "Superannuation fund") : (h.sector ?? "Unclassified"),
      source: h.source, hasLedger: !!h.hasLedger, units: h.shares, avgCost: h.avgCost > 0 ? h.avgCost : null, costBase,
      costMethod: h.hasLedger ? "ledger" : fact?.costMethod ?? (h.source === "manual" ? "manual" : null),
      price, priceStatus, priceAsOf, stale, priceNote, changePercent, value, weightPct: null,
      unrealised, unrealisedPct: simpleReturnPct(unrealised, costBase), income, realised, totalGain, totalReturnPct,
      firstBought, annualisedSimplePct: annualisedSimplePct(totalReturnPct, firstBought, today),
      moneyWeighted, moneyWeightedNote: moneyWeighted ? moneyWeightedNote : moneyWeightedNote ?? "Not enough history.",
      ...valuation(h.ticker, price),
    });
  }

  const metalStale = !!input.metalPrices?.stale;
  for (const m of input.metals) {
    const spotKey = METAL_SPOT[m.metal];
    const spot = spotKey && input.metalPrices ? input.metalPrices[spotKey] : null;
    const price = spot != null && spot > 0 ? spot : null;
    const txs = input.metalTransactions.filter(t => (t.account ?? "personal") === m.account && t.metal === m.metal);
    const costBase = m.avgCostAud != null && m.avgCostAud > 0 ? m.avgCostAud * m.ounces : null;
    const value = price != null ? price * m.ounces : null;
    const unrealised = value != null && costBase != null ? value - costBase : null;
    const realised = sum(txs.map(t => t.realizedGainAud));
    const totalGain = unrealised != null ? unrealised + realised : null;
    const totalReturnPct = simpleReturnPct(totalGain, costBase);
    const flows = metalFlows(txs);
    const key = `metal:${m.id}`;
    if (flows.length && value != null) rowFlows.set(key, flows);
    const moneyWeighted = flows.length && value != null ? moneyWeightedReturn(flows, value, today) : null;
    rows.push({
      key, holdingId: null, ticker: m.metal.toUpperCase(), name: m.label, account: m.account, scope: scopeOf(m.account),
      assetClass: "metals", sector: "Precious metals", source: "ledger", hasLedger: true, units: m.ounces,
      avgCost: m.avgCostAud, costBase, costMethod: "ledger", price,
      priceStatus: price == null ? "unpriced" : metalStale ? "stale" : "live",
      priceAsOf: price == null ? null : metalStale ? input.metalPrices?.staleSince ?? input.metalPrices?.fetchedAt ?? null : input.metalPrices?.fetchedAt ?? null,
      stale: price != null && metalStale,
      priceNote: price == null ? `No spot price: ${spotKey ? input.metalPriceError ?? "price feed unavailable" : "this metal has no price feed"}.`
        : metalStale ? input.metalPrices?.staleReason ?? "Last known spot price." : "Estimated from futures converted to AUD, not the Perth Mint's own price.",
      changePercent: null, value, weightPct: null, unrealised, unrealisedPct: simpleReturnPct(unrealised, costBase),
      income: null, realised, totalGain, totalReturnPct, firstBought: m.purchaseDate,
      annualisedSimplePct: annualisedSimplePct(totalReturnPct, m.purchaseDate, today),
      moneyWeighted, moneyWeightedNote: moneyWeighted ? "From the metals ledger." : "Not enough history.",
      ...valuation(m.metal.toUpperCase(), price),
    });
  }

  // Closed positions: recorded at the sync that removed them, plus any ticker
  // whose stored trades show it was bought and fully sold before records began.
  const openKeys = new Set(rows.map(r => r.key));
  const closed: ClosedRow[] = [];
  const closedFlows = new Map<string, Flow[]>();
  const recorded = new Map(input.closed.map(c => [keyOf(c.ticker, c.account), c]));
  for (const key of new Set([...recorded.keys(), ...flowsByKey.keys()])) {
    if (openKeys.has(key)) continue;
    const record = recorded.get(key), flows = flowsByKey.get(key) ?? [];
    const [ticker, account] = key.split("|");
    const complete = flows.some(f => f.kind === "buy") && flows.some(f => f.kind === "sell");
    if (!record && !complete) continue;
    if (complete) closedFlows.set(key, flows.map(f => ({ date: f.date, amount: f.amountAud })));
    closed.push({
      ticker, account, scope: scopeOf(account), name: record?.companyName ?? null,
      closedAt: record?.closedAt ?? flows.map(f => f.date).sort().at(-1) ?? null,
      costBase: record?.costBaseAud ?? (complete ? -sum(flows.filter(f => f.kind === "buy").map(f => f.amountAud)) : null),
      totalGain: complete ? sum(flows.map(f => f.amountAud))
        : record && (record.capitalGainAud != null || record.payoutGainAud != null) ? sum([record.capitalGainAud, record.currencyGainAud, record.payoutGainAud]) : null,
      basis: complete ? "Exact: sale proceeds and dividends less purchases, from Sharesight trades."
        : "Approximate: gain and dividends as at the last sync before the position closed.",
    });
  }
  closed.sort((a, b) => (b.closedAt ?? "").localeCompare(a.closedAt ?? ""));

  const scopes: ScopeReport[] = (["owner", "maxwell"] as Scope[]).flatMap(scope => {
    const mine = rows.filter(r => r.scope === scope);
    const mineClosed = closed.filter(c => c.scope === scope);
    if (!mine.length && !mineClosed.length) return [];
    const priced = mine.filter(r => r.value != null);
    const value = sum(priced.map(r => r.value));
    for (const r of priced) r.weightPct = value > 0 ? r.value! / value * 100 : null;
    const comparable = priced.filter(r => r.costBase != null);
    const cost = sum(comparable.map(r => r.costBase));
    const unrealised = sum(comparable.map(r => r.unrealised));
    const income = sum(mine.map(r => r.income));
    const realised = sum(mine.map(r => r.realised)) + sum(mineClosed.map(c => c.totalGain));
    const totalGain = unrealised + income + realised;

    const combined = (classes: AssetClass[], basis: string): ReturnFigure & { flows: Flow[] } => {
      const members = mine.filter(r => classes.includes(r.assetClass));
      const covered = members.filter(r => rowFlows.has(r.key));
      const flows = covered.flatMap(r => rowFlows.get(r.key)!);
      if (classes.includes("shares")) {
        for (const [key, f] of closedFlows) if (scopeOf(key.split("|")[1]) === scope) flows.push(...f);
      }
      const excluded = members.filter(r => !rowFlows.has(r.key)).map(r => r.ticker);
      return { moneyWeighted: moneyWeightedReturn(flows, sum(covered.map(r => r.value)), today), basis, excluded, flows };
    };
    const strip = ({ moneyWeighted, basis, excluded }: ReturnFigure): ReturnFigure => ({ moneyWeighted, basis, excluded });
    const all = combined(["shares", "super", "metals"],
      "Money-weighted across every dated cash flow: share trades and dividends, super contributions and metal purchases.");
    const shares = combined(["shares"], "Money-weighted from Sharesight trades and dividends, closed positions included.");
    const returnsByClass: Partial<Record<AssetClass, ReturnFigure>> = {};
    if (mine.some(r => r.assetClass === "shares")) returnsByClass.shares = strip(shares);
    if (mine.some(r => r.assetClass === "super")) returnsByClass.super = strip(combined(["super"], "Money-weighted from the fund ledger since its opening balance."));
    if (mine.some(r => r.assetClass === "metals")) returnsByClass.metals = strip(combined(["metals"], "Money-weighted from the metals ledger."));

    let benchmark: ScopeReport["benchmark"] = null;
    if (input.benchmark && shares.flows.length) {
      const worth = benchmarkValue(shares.flows, input.benchmark.history, today);
      const result = worth != null ? moneyWeightedReturn(shares.flows, worth, today) : null;
      benchmark = {
        symbol: input.benchmark.symbol, annualisedPct: result?.annualisedPct ?? null, periodPct: result?.periodPct ?? null,
        sharesAnnualisedPct: shares.moneyWeighted?.annualisedPct ?? null, sharesPeriodPct: shares.moneyWeighted?.periodPct ?? null,
        note: result ? `The same share cash flows invested in ${input.benchmark.symbol} on the same dates, dividends reinvested.`
          : `${input.benchmark.symbol} price history does not cover every trade date, so no comparison is shown.`,
      };
    }

    const classTotals = new Map<string, { label: string; value: number }>();
    const sectorTotals = new Map<string, { label: string; value: number }>();
    const nameTotals = new Map<string, { label: string; value: number }>();
    for (const r of priced) {
      const add = (map: Map<string, { label: string; value: number }>, key: string, label: string) =>
        map.set(key, { label, value: (map.get(key)?.value ?? 0) + r.value! });
      add(classTotals, r.assetClass, CLASS_LABELS[r.assetClass]);
      add(sectorTotals, r.sector, r.sector);
      add(nameTotals, r.ticker, r.assetClass === "metals" ? `${r.ticker[0]}${r.ticker.slice(1).toLowerCase()}` : r.ticker);
    }
    const byAssetClass = slices(classTotals, value), bySector = slices(sectorTotals, value), byName = slices(nameTotals, value);

    const warnings: string[] = [];
    // An index fund or a super option is one product, not one company.
    const kindOf = new Map(priced.map(r => [r.ticker, r.assetClass === "super" || r.sector === FUND_SECTOR ? "fund" : r.assetClass]));
    for (const s of byName) {
      if (s.pct <= SINGLE_NAME_LIMIT_PCT) continue;
      const kind = kindOf.get(s.key);
      warnings.push(kind === "shares" ? `${s.label} is ${s.pct.toFixed(1)}% of this portfolio, above the ${SINGLE_NAME_LIMIT_PCT}% single-company guide.`
        : kind === "fund" ? `${s.label} is ${s.pct.toFixed(1)}% of this portfolio. It is a diversified fund, so the concentration is in one manager and product rather than one company.`
        : `${s.label} is ${s.pct.toFixed(1)}% of this portfolio.`);
    }
    const shareSectors = new Set(priced.filter(r => r.assetClass === "shares" && r.sector !== FUND_SECTOR).map(r => r.sector));
    for (const s of bySector) {
      if (s.pct > SECTOR_LIMIT_PCT && shareSectors.has(s.key)) {
        warnings.push(`${s.label} is ${s.pct.toFixed(1)}% of this portfolio, above the ${SECTOR_LIMIT_PCT}% sector guide.`);
      }
    }
    for (const s of byAssetClass) {
      if (s.pct > ASSET_CLASS_NOTE_PCT && byAssetClass.length > 0) warnings.push(`${s.label} makes up ${s.pct.toFixed(1)}% of this portfolio.`);
    }
    const unclassified = bySector.find(s => s.key === "Unclassified");
    if (unclassified) warnings.push(`${unclassified.pct.toFixed(1)}% of this portfolio has no sector recorded. Run a Sharesight sync to fill sectors in.`);

    const annualisedPct = all.moneyWeighted?.annualisedPct ?? null;
    return [{
      scope, label: SCOPE_LABELS[scope], count: mine.length, priced: priced.length, value,
      staleValue: sum(priced.filter(r => r.stale).map(r => r.value)), cost, unrealised,
      unrealisedPct: simpleReturnPct(unrealised, cost), income, realised,
      frankingCreditsEstimate: sum(input.cashFlows.filter(f => scopeOf(f.account) === scope).map(f => f.frankingCreditAud)),
      totalGain, totalReturnPct: simpleReturnPct(totalGain, cost),
      returns: strip(all), returnsByClass,
      hurdle: { pct: HURDLE_PCT, met: annualisedPct == null ? null : annualisedPct >= HURDLE_PCT, annualisedPct },
      benchmark,
      unpriced: mine.filter(r => r.value == null).map(r => ({ ticker: r.ticker, account: r.account, costBase: r.costBase, reason: r.priceNote ?? "No price" })),
      byAssetClass, bySector, byName, warnings,
    }];
  });

  const times = rows.filter(r => r.value != null && r.priceAsOf).map(r => r.priceAsOf!).sort((a, b) => Date.parse(a) - Date.parse(b));
  return {
    asOf: input.now,
    pricesAsOf: { oldest: times[0] ?? null, newest: times.at(-1) ?? null },
    rows, scopes,
    household: { value: sum(scopes.map(s => s.value)), cost: sum(scopes.map(s => s.cost)), staleValue: sum(scopes.map(s => s.staleValue)) },
    closed,
    metalPriceNote: input.metalPrices?.stale ? input.metalPrices.staleReason ?? null : input.metalPrices ? null : input.metalPriceError ?? null,
  };
}
