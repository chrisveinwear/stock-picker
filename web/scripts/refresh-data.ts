/**
 * Scheduled data refresh: both Sharesight portfolios, quote caches, commodity
 * and metal prices, then the price-alert check. Each step is tried three times.
 *
 * Run from the web/ directory:
 *   node --import tsx scripts/refresh-data.ts
 *
 * Progress and failures go to data/app-refresh-status.json (shown on the
 * Refresh Status page and in the app-wide banner).
 */
import { trackedSymbol } from "@/lib/tracked-symbol";
import "@/lib/load-env";
import { setTimeout as delay } from "node:timers/promises";
import { NextRequest } from "next/server";
import { getDb } from "@/db";
import { portfolioHoldings, stockPicks } from "@/db/schema";
import { buildRefreshTargets } from "@/lib/refresh-queue";
import { getCommodityQuote, getMetalPrices, getQuote } from "@/lib/yahoo-finance";
import { POST as syncSharesight } from "@/app/api/sharesight/sync/route";
import { POST as checkAlerts } from "@/app/api/alerts/check/route";
import { acquireJobLock } from "@/lib/job-lock";
import { writeJobStatus } from "@/lib/job-status";

const startedAt = new Date().toISOString();
const results: Record<string, { attempts: number; error?: string }> = {};

function saveStatus(running: string | null, fatal?: string) {
  writeJobStatus("app", {
    startedAt, finishedAt: running ? null : new Date().toISOString(), running, fatal: fatal ?? null, results,
  });
}

async function runStep(label: string, task: () => Promise<unknown>) {
  saveStatus(label);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await task();
      results[label] = { attempts: attempt };
      console.log(new Date().toISOString(), "OK", label);
      break;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results[label] = { attempts: attempt, error: message };
      console.error(new Date().toISOString(), label, `attempt ${attempt}: ${message}`);
      saveStatus(label);
      if (attempt < 3) await delay(attempt * 5_000);
    }
  }
}

async function requireSuccess(response: Response) {
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  throw new Error(body?.error ?? `HTTP ${response.status}`);
}

async function main() {
  const lock = await acquireJobLock("refresh-data", { log: (message) => console.log(new Date().toISOString(), message) });
  try {
    saveStatus("Starting");
    const portfolios = [
      [process.env.SHARESIGHT_PORTFOLIO_ID ?? "515525", "personal"],
      [process.env.SHARESIGHT_MAXWELL_PORTFOLIO_ID ?? "1280686", "maxwell"],
    ];
    for (const [id, account] of portfolios) {
      await runStep(`Sharesight ${account}`, async () => {
        const params = new URLSearchParams({ portfolioId: id, account });
        await requireSuccess(await syncSharesight(new NextRequest(`http://localhost/api/sharesight/sync?${params}`)));
      });
    }

    const db = getDb();
    const targets = await buildRefreshTargets();
    const symbols = new Set([
      ...targets.filter((target) => target.type === "stock").map((target) => target.ticker),
      ...(await db.select().from(portfolioHoldings)).filter((row) => row.priceType !== "manual").map((row) => row.ticker),
      ...(await db.select().from(stockPicks)).filter((row) => row.status !== "sold").map((row) => row.ticker),
    ]);
    for (const ticker of new Set([...symbols].map(trackedSymbol))) {
      if (!ticker) continue;
      await runStep(`Quote ${ticker}`, () => getQuote(ticker, true));
    }
    for (const target of targets.filter((target) => target.type === "commodity")) {
      await runStep(`Commodity ${target.ticker}`, async () => {
        if (!await getCommodityQuote(target.ticker)) throw new Error("Quote unavailable");
      });
    }
    await runStep("Metal prices", getMetalPrices);
    await runStep("Watchlist alerts", async () => requireSuccess(await checkAlerts()));
    saveStatus(null);
    if (Object.values(results).some((result) => result.error)) process.exitCode = 1;
  } finally {
    lock.release();
  }
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (error) => {
    console.error(error);
    try { saveStatus(null, String(error)); } catch (statusError) { console.error(statusError); }
    process.exit(1);
  },
);
