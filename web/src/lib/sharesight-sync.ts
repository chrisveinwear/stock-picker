import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { fundTransactions, portfolioHoldings } from "@/db/schema";
import { calcAvgCost, isApirCode, normaliseTicker, type SharesightHolding } from "./sharesight";

const EXPIRED_SYMBOLS = new Set(["CIM", "LNK"]);

export function reconcileHoldings(database: Db, account: string, holdings: SharesightHolding[]) {
  return database.transaction(db => {
    const results: { ticker: string; action: string; shares: number; avgCost: number }[] = [];
    const seen = new Set<string>();
    const existing = db.select().from(portfolioHoldings).all();
    const local = new Map(existing.map(h => [`${h.ticker}|${h.account}`, h]));
    // Ledger-backed holdings (e.g. FSF0581AU) derive units/avg cost from
    // fund_transactions — Sharesight's numbers lag behind (it has to be
    // manually refreshed) and would silently clobber the reconciled ledger
    // values, so skip them here entirely.
    const ledgerRows = db.selectDistinct({ ticker: fundTransactions.ticker, account: fundTransactions.account }).from(fundTransactions).all();
    const ledgerKeys = new Set(ledgerRows.map((r) => `${r.ticker}|${r.account}`));

    for (const h of holdings) {
      if (h.quantity === 0 || EXPIRED_SYMBOLS.has(h.symbol)) continue;

      const ticker = normaliseTicker(h.symbol, h.market);
      const avgCost = calcAvgCost(h);
      const isSuper = isApirCode(h.symbol);
      const priceType = isSuper ? "manual" : "live";
      const source = isSuper && account === "personal" ? "super" : "sharesight";
      // The personal portfolio also supplies the separate super account.
      const holdingAccount = isSuper && account === "personal" ? "super" : account;
      const manualPrice = isSuper ? h.value / h.quantity : null;

      const key = `${ticker}|${holdingAccount}`;
      if (seen.has(key)) throw new Error(`Duplicate holding ${ticker}`);
      seen.add(key);
      if (local.get(key)?.source === "manual") continue;
      if (ledgerKeys.has(key)) {
        results.push({ ticker, action: "skipped (ledger-derived)", shares: h.quantity, avgCost });
        continue;
      }

      const values = { companyName: h.name, shares: h.quantity, avgCost, account: holdingAccount,
        source, priceType, manualPrice, updatedAt: new Date().toISOString() };
      db.insert(portfolioHoldings).values({ ticker, ...values }).onConflictDoUpdate({
        target: [portfolioHoldings.ticker, portfolioHoldings.account], set: values,
      }).run();

      results.push({ ticker, action: "upserted", shares: h.quantity, avgCost });
    }

    for (const h of existing) {
      const key = `${h.ticker}|${h.account}`;
      const owned = (h.account === account && h.source === "sharesight") ||
        (account === "personal" && h.account === "super" && h.source === "super");
      if (!owned || seen.has(key) || ledgerKeys.has(key)) continue;
      db.delete(portfolioHoldings).where(eq(portfolioHoldings.id, h.id)).run();
      results.push({ ticker: h.ticker, action: "closed", shares: 0, avgCost: h.avgCost });
    }
    return results;
  }, { behavior: "immediate" });
}
