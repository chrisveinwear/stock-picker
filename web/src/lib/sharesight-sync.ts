import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/db";
import { closedPositions, fundTransactions, holdingFacts, portfolioCashFlows, portfolioHoldings } from "@/db/schema";
import { costBase, isApirCode, normaliseTicker, type SharesightActivity, type SharesightHolding } from "./sharesight";
import { ensurePortfolioSchema } from "./portfolio-schema";

const EXPIRED_SYMBOLS = new Set(["CIM", "LNK"]);

export type SyncOptions = {
  /** ISO date the Sharesight values were struck at. Defaults to today in Brisbane. */
  asOf?: string;
  /** Accept a response that closes most or all synced holdings. */
  force?: boolean;
};

/** Thrown before anything is written when a response would remove too many holdings. */
export class SyncRefusedError extends Error {
  constructor(message: string, readonly closing: string[]) {
    super(message);
    this.name = "SyncRefusedError";
  }
}

export function brisbaneDate(now = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Australia/Brisbane" }).format(now);
}

/** The accounts a Sharesight portfolio feeds: the personal one also carries super. */
function accountFor(account: string, symbol: string) {
  return isApirCode(symbol) && account === "personal" ? "super" : account;
}

export function reconcileHoldings(database: Db, account: string, holdings: SharesightHolding[], options: SyncOptions = {}) {
  ensurePortfolioSchema(database);
  const asOf = options.asOf ?? brisbaneDate();
  return database.transaction(db => {
    const results: { ticker: string; action: string; shares: number; avgCost: number; costMethod?: string }[] = [];
    const seen = new Set<string>();
    const existing = db.select().from(portfolioHoldings).all();
    const local = new Map(existing.map(h => [`${h.ticker}|${h.account}`, h]));
    const facts = new Map(db.select().from(holdingFacts).all().map(f => [`${f.ticker}|${f.account}`, f]));
    // Ledger-backed holdings (e.g. FSF0581AU) derive units/avg cost from
    // fund_transactions. Sharesight's unit count lags the ledger, so units and
    // cost are left alone; only the unit price Sharesight supplies is taken.
    const ledgerRows = db.selectDistinct({ ticker: fundTransactions.ticker, account: fundTransactions.account }).from(fundTransactions).all();
    const ledgerKeys = new Set(ledgerRows.map((r) => `${r.ticker}|${r.account}`));
    const now = new Date().toISOString();

    for (const h of holdings) {
      if (h.quantity === 0 || EXPIRED_SYMBOLS.has(h.symbol)) continue;

      const ticker = normaliseTicker(h.symbol, h.market);
      const cost = costBase(h);
      const avgCost = cost.avgCost;
      const isSuper = isApirCode(h.symbol);
      const priceType = isSuper ? "manual" : "live";
      const source = isSuper && account === "personal" ? "super" : "sharesight";
      const holdingAccount = accountFor(account, h.symbol);
      const unitPrice = h.value / h.quantity;
      const manualPrice = isSuper ? unitPrice : null;

      const key = `${ticker}|${holdingAccount}`;
      if (seen.has(key)) throw new Error(`Duplicate holding ${ticker}`);
      seen.add(key);
      const row = local.get(key);
      if (row?.source === "manual") continue;

      const fact = {
        ticker, account: holdingAccount, sharesightHoldingId: h.id, costMethod: cost.method,
        costBaseAud: cost.costBaseAud, percentCostBaseAud: cost.percentCostBaseAud, valueAud: h.value,
        unitPriceAud: Number.isFinite(unitPrice) && unitPrice > 0 ? unitPrice : null,
        capitalGainAud: Number.isFinite(h.capital_gain) ? h.capital_gain : null,
        payoutGainAud: Number.isFinite(h.payout_gain) ? h.payout_gain : null,
        currencyGainAud: h.currency_gain != null && Number.isFinite(h.currency_gain) ? h.currency_gain : null,
        priceDate: asOf, priceSource: "sharesight", syncedAt: now,
      };
      const saveFact = () => db.insert(holdingFacts).values(fact).onConflictDoUpdate({
        target: [holdingFacts.ticker, holdingFacts.account], set: fact,
      }).run();

      if (ledgerKeys.has(key)) {
        if (row && fact.unitPriceAud != null) {
          db.update(portfolioHoldings).set({ manualPrice: fact.unitPriceAud, updatedAt: now })
            .where(eq(portfolioHoldings.id, row.id)).run();
          // The ledger owns units and cost; keep only the price facts.
          const priceOnly = { ...fact, costMethod: "ledger", costBaseAud: null, percentCostBaseAud: null, capitalGainAud: null, valueAud: null };
          db.insert(holdingFacts).values(priceOnly).onConflictDoUpdate({
            target: [holdingFacts.ticker, holdingFacts.account], set: priceOnly,
          }).run();
          results.push({ ticker, action: "price updated (ledger-derived)", shares: row.shares, avgCost: row.avgCost });
        } else {
          results.push({ ticker, action: "skipped (ledger-derived)", shares: h.quantity, avgCost });
        }
        continue;
      }

      const values = { companyName: h.name, shares: h.quantity, avgCost, account: holdingAccount,
        source, priceType, manualPrice, updatedAt: now,
        ...(isSuper && !row?.sector ? { sector: "Superannuation fund" } : {}) };
      db.insert(portfolioHoldings).values({ ticker, ...values }).onConflictDoUpdate({
        target: [portfolioHoldings.ticker, portfolioHoldings.account], set: values,
      }).run();
      saveFact();

      results.push({ ticker, action: "upserted", shares: h.quantity, avgCost, costMethod: cost.method });
    }

    const owned = existing.filter(h => {
      const mine = (h.account === account && h.source === "sharesight") ||
        (account === "personal" && h.account === "super" && h.source === "super");
      return mine && !ledgerKeys.has(`${h.ticker}|${h.account}`);
    });
    const closing = owned.filter(h => !seen.has(`${h.ticker}|${h.account}`));
    // An empty or sharply shrunken response is far more likely to be a
    // Sharesight fault than a real sale of everything. Throwing here rolls the
    // whole transaction back, so nothing above is kept either.
    if (!options.force && closing.length > 0 &&
        (seen.size === 0 || (closing.length >= 3 && closing.length > owned.length / 3))) {
      throw new SyncRefusedError(
        seen.size === 0
          ? `Sharesight returned no open holdings, but ${closing.length} are stored. Nothing was changed.`
          : `Sharesight's response would remove ${closing.length} of ${owned.length} synced holdings. Nothing was changed.`,
        closing.map(h => h.ticker));
    }

    for (const h of closing) {
      const f = facts.get(`${h.ticker}|${h.account}`);
      db.insert(closedPositions).values({
        ticker: h.ticker, account: h.account ?? account, companyName: h.companyName, sector: h.sector,
        shares: h.shares, avgCost: h.avgCost, costBaseAud: f?.costBaseAud ?? (h.avgCost > 0 ? h.avgCost * h.shares : null),
        lastValueAud: f?.valueAud ?? null, capitalGainAud: f?.capitalGainAud ?? null,
        payoutGainAud: f?.payoutGainAud ?? null, currencyGainAud: f?.currencyGainAud ?? null,
        firstBoughtDate: h.boughtDate, closedAt: asOf, source: h.source,
      }).run();
      db.delete(portfolioHoldings).where(eq(portfolioHoldings.id, h.id)).run();
      db.delete(holdingFacts).where(and(eq(holdingFacts.ticker, h.ticker), eq(holdingFacts.account, h.account ?? account))).run();
      results.push({ ticker: h.ticker, action: "closed", shares: 0, avgCost: h.avgCost });
    }
    return results;
  }, { behavior: "immediate" });
}

/**
 * Store dated trades and payouts, and set each holding's first purchase date.
 * Replaces this portfolio's earlier flows so a trade corrected in Sharesight
 * is corrected here. An empty activity list is ignored rather than trusted.
 */
export function recordActivity(database: Db, account: string, activity: SharesightActivity) {
  ensurePortfolioSchema(database);
  if (!activity.flows.length) return { stored: 0, skipped: activity.skipped };
  return database.transaction(db => {
    const accounts = account === "personal" ? ["personal", "super"] : [account];
    let skipped = activity.skipped;
    const rows = activity.flows.flatMap(f => {
      try {
        return [{ externalId: `${account}:${f.externalId}`, account: accountFor(account, f.symbol),
          ticker: normaliseTicker(f.symbol, f.market), date: f.date, kind: f.kind, amountAud: f.amountAud,
          frankingCreditAud: f.frankingCreditAud, quantity: f.quantity }];
      } catch {
        skipped++; // unsupported market
        return [];
      }
    });
    db.delete(portfolioCashFlows).where(inArray(portfolioCashFlows.account, accounts)).run();
    for (const row of rows) db.insert(portfolioCashFlows).values(row).onConflictDoNothing().run();

    const firstBuy = new Map<string, string>();
    for (const r of rows) {
      if (r.kind !== "buy") continue;
      const key = `${r.ticker}|${r.account}`;
      if (!firstBuy.has(key) || r.date < firstBuy.get(key)!) firstBuy.set(key, r.date);
    }
    for (const h of db.select().from(portfolioHoldings).where(inArray(portfolioHoldings.account, accounts)).all()) {
      const date = firstBuy.get(`${h.ticker}|${h.account}`);
      if (date && h.source !== "manual" && h.boughtDate !== date) {
        db.update(portfolioHoldings).set({ boughtDate: date }).where(eq(portfolioHoldings.id, h.id)).run();
      }
    }
    return { stored: rows.length, skipped };
  }, { behavior: "immediate" });
}

/** Fill in missing sectors. The lookup is injected so the sync can run without a network in tests. */
export async function populateSectors(database: Db, lookup: (ticker: string) => Promise<string | null>) {
  const missing = (await database.select().from(portfolioHoldings).where(isNull(portfolioHoldings.sector)))
    .filter(h => h.priceType !== "manual" && !isApirCode(h.ticker));
  let filled = 0;
  const found = await Promise.all(missing.map(async h => ({ h, sector: await lookup(h.ticker).catch(() => null) })));
  for (const { h, sector } of found) {
    if (!sector) continue;
    await database.update(portfolioHoldings).set({ sector }).where(eq(portfolioHoldings.id, h.id));
    filled++;
  }
  return { filled, stillMissing: missing.length - filled };
}
