/**
 * Headless portfolio news refresh.
 *
 * For every held ASX equity, fetches news since the last recorded fetch, classifies
 * each item with Haiku (sentiment / impact / thesis-relevance), and stores it in
 * news_items. Drives the dashboard "what moved my holdings" digest. Cheap and fast
 * (Firecrawl + one Haiku call per ticker with new news), so it runs daily.
 *
 * Run from the web/ directory:
 *   npx tsx scripts/refresh-news.ts
 *
 * The DB is gitignored — nothing to commit.
 */
import "@/lib/load-env"; // FIRST — loads FIRECRAWL_API_KEY etc.
import { buildNewsDigest } from "@/lib/news-intel";
import { classifierAvailable } from "@/lib/ai/classifier";
import { renameSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

function log(...parts: unknown[]) {
  console.log(`[refresh-news ${new Date().toISOString()}]`, ...parts);
}

async function main() {
  if (!process.env.FIRECRAWL_API_KEY) log("warning: FIRECRAWL_API_KEY not set — news will fall back to Yahoo.");
  if (!classifierAvailable()) log("warning: Claude CLI not found — news stored unclassified.");

  const pauseMs = process.env.FIRECRAWL_API_KEY ? 7_000 : 0;
  const run = await buildNewsDigest({ pauseMs });
  const results = new Map(run.results.map((result) => [result.ticker, result]));
  let added = run.added;
  const status = "data/news-refresh-status.json";
  const saveStatus = (running: string | null) => {
    writeFileSync(status + ".tmp", JSON.stringify({
      updatedAt: new Date().toISOString(), running, results: Object.fromEntries(results),
    }, null, 2) + "\n");
    renameSync(status + ".tmp", status);
  };
  for (let attempt = 2; attempt <= 3; attempt++) {
    const failed = new Set([...results.values()].filter((result) => result.retryNeeded).map((result) => result.ticker));
    if (!failed.size) break;
    log(`retry ${attempt}: ${[...failed].join(", ")}`);
    saveStatus(`Retry ${attempt}: ${[...failed].join(", ")}`);
    await delay(30_000);
    const retry = await buildNewsDigest({ tickers: failed, pauseMs });
    added += retry.added;
    for (const result of retry.results) results.set(result.ticker, result);
  }
  log(`checked ${run.refreshed} holdings · ${added} new item(s)`);
  for (const r of results.values()) if (r.added > 0) log(`  + ${r.ticker}: ${r.added}`);
  for (const e of results.values()) if (e.error) log(`  ! ${e.ticker}: ${e.error}`);
  saveStatus(null);
  if ([...results.values()].some((result) => result.retryNeeded)) process.exitCode = 1;
  log("done.");
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (e) => {
    console.error("[refresh-news] fatal", e);
    process.exit(1);
  }
);
