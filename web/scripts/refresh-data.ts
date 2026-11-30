import { trackedSymbol } from "@/lib/tracked-symbol";
import "@/lib/load-env";
import { renameSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { NextRequest } from "next/server";
import { getDb } from "@/db";
import { portfolioHoldings, stockPicks } from "@/db/schema";
import { buildRefreshTargets } from "@/lib/refresh-queue";
import { getCommodityQuote, getMetalPrices, getQuote } from "@/lib/yahoo-finance";
import { POST as syncSharesight } from "@/app/api/sharesight/sync/route";
import { POST as checkAlerts } from "@/app/api/alerts/check/route";

const statusFile = "data/app-refresh-status.json";
const results: Record<string, { attempts: number; error?: string }> = {};

function saveStatus(running: string | null) {
  writeFileSync(statusFile + ".tmp", JSON.stringify({
    updatedAt: new Date().toISOString(), running, results,
  }, null, 2) + "\n");
  renameSync(statusFile + ".tmp", statusFile);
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
  const targets = buildRefreshTargets();
  const symbols = new Set([
    ...targets.filter((target) => target.type === "stock").map((target) => target.ticker),
    ...db.select().from(portfolioHoldings).all().filter((row) => row.priceType !== "manual").map((row) => row.ticker),
    ...db.select().from(stockPicks).all().filter((row) => row.status !== "sold").map((row) => row.ticker),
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
}

main().catch((error) => {
  results["Refresh job"] = { attempts: 1, error: String(error) };
  saveStatus(null);
  console.error(error);
  process.exitCode = 1;
});
