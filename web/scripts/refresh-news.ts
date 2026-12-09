/**
 * Headless news refresh.
 *
 * For every ASX equity held or watched, fetches news since the last recorded
 * fetch, rates each item with the news classifier (sentiment / impact /
 * thesis-relevance), and stores it in news_items. Runs daily.
 *
 * Run from the web/ directory:
 *   node --import tsx scripts/refresh-news.ts
 *
 * Progress and failures go to data/news-refresh-status.json. When the
 * classifier fails, items are stored unrated and the status file says so
 * (`classifier.error`), which fails the run and raises the in-app banner.
 * The DB is gitignored — nothing to commit.
 */
import "@/lib/load-env"; // FIRST — loads FIRECRAWL_API_KEY etc.
import { buildNewsDigest, type RefreshResult } from "@/lib/news-intel";
import { classifierAvailable } from "@/lib/ai/classifier";
import { acquireJobLock } from "@/lib/job-lock";
import { writeJobStatus } from "@/lib/job-status";
import { setTimeout as delay } from "node:timers/promises";

function log(...parts: unknown[]) {
  console.log(`[refresh-news ${new Date().toISOString()}]`, ...parts);
}

const startedAt = new Date().toISOString();
const results = new Map<string, RefreshResult>();
let classifier: { error: string | null; unclassified: number } = { error: null, unclassified: 0 };

function saveStatus(running: string | null, fatal?: string) {
  writeJobStatus("news", {
    startedAt, finishedAt: running ? null : new Date().toISOString(), running, fatal: fatal ?? null,
    results: Object.fromEntries(results), classifier,
  });
}

async function main() {
  const lock = await acquireJobLock("refresh-news", { log });
  try {
    if (!process.env.FIRECRAWL_API_KEY) log("warning: FIRECRAWL_API_KEY not set — news will fall back to Yahoo.");
    if (!classifierAvailable()) log("warning: Claude CLI not found — news stored unclassified.");
    saveStatus("Fetching news");

    const pauseMs = process.env.FIRECRAWL_API_KEY ? 7_000 : 0;
    const run = await buildNewsDigest({ pauseMs });
    for (const result of run.results) results.set(result.ticker, result);
    // A failed attempt stays recorded until a later attempt succeeds; a retry
    // with nothing to rate says nothing either way.
    const noteClassifier = (attempt: { classified: boolean; classifyError: string | null; unclassified: number }) => {
      const error = attempt.classifyError ?? (attempt.classified ? null : classifier.error);
      classifier = { error: attempt.unclassified ? error : null, unclassified: attempt.unclassified };
    };
    noteClassifier(run);
    let added = run.added;
    for (let attempt = 2; attempt <= 3; attempt++) {
      const failed = new Set([...results.values()].filter((result) => result.retryNeeded).map((result) => result.ticker));
      if (!failed.size) break;
      log(`retry ${attempt}: ${[...failed].join(", ")}`);
      saveStatus(`Retry ${attempt}: ${[...failed].join(", ")}`);
      await delay(30_000);
      const retry = await buildNewsDigest({ tickers: failed, pauseMs });
      added += retry.added;
      for (const result of retry.results) results.set(result.ticker, result);
      noteClassifier(retry);
    }
    log(`checked ${run.refreshed} tickers · ${added} new item(s)`);
    for (const r of results.values()) if (r.added > 0) log(`  + ${r.ticker}: ${r.added}`);
    for (const e of results.values()) if (e.error) log(`  ! ${e.ticker}: ${e.error}`);
    if (classifier.error) log(`  ! classifier: ${classifier.error} — ${classifier.unclassified} item(s) unrated`);
    saveStatus(null);
    if (classifier.error || [...results.values()].some((result) => result.retryNeeded)) process.exitCode = 1;
    log("done.");
  } finally {
    lock.release();
  }
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (e) => {
    console.error("[refresh-news] fatal", e);
    try { saveStatus(null, String(e)); } catch (statusError) { console.error(statusError); }
    process.exit(1);
  }
);
