/**
 * Screen the ASX index universe against the thresholds in CLAUDE.md and store
 * one row per ticker in screen_results. Uses only keyless Yahoo Finance data
 * and makes no AI calls.
 *
 * Run from web/ (so data/ resolves):
 *   node --import tsx scripts/screen-universe.ts
 *
 * About one ticker per second, so a 200-name list takes four to five minutes.
 * Safe to interrupt: the next run resumes the unfinished pass and retries
 * tickers whose fetch failed.
 *
 * Flags:
 *   --fresh        start a new pass instead of resuming an unfinished one
 *   --limit=N      screen at most N tickers this invocation
 *   --delay-ms=N   pause between tickers (default 1000)
 */
import { getDb } from "@/db";
import { getEquityFundamentals, getFinancialTimeSeries } from "@/lib/yahoo-finance";
import { runScreen } from "@/lib/screener/store";
import { getUniverse, universeAgeDays } from "@/lib/screener/universe";
import { writeJobStatus } from "@/lib/job-status";
import { acquireJobLock } from "@/lib/job-lock";

function numberArg(name: string): number | undefined {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`));
  const n = hit ? Number(hit.split("=")[1]) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

const startedAt = new Date().toISOString();

/** data/screen-refresh-status.json, read by /refresh-status and the stale-data banner. */
function saveStatus(running: string | null, results: Record<string, { error?: string }> = {}, fatal: string | null = null) {
  writeJobStatus("screen", {
    startedAt, finishedAt: running ? null : new Date().toISOString(), running, fatal, results,
  });
}

async function main() {
  const universe = getUniverse();
  const log = (line: string) => console.log(`[screen-universe ${new Date().toISOString()}] ${line}`);
  const lock = await acquireJobLock("screen-universe", { log });
  try {
    saveStatus("Screening");
    const age = universeAgeDays(universe);
    log(`${universe.index}: ${universe.constituents.length} constituents, list as of ${universe.asOf}${age != null && age > 120 ? ` (${age} days old; run scripts/refresh-universe.ts)` : ""}`);
    const result = await runScreen(getDb(), universe, {
      fundamentals: getEquityFundamentals,
      history: ticker => getFinancialTimeSeries(ticker),
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      now: () => new Date(),
      log,
    }, { fresh: process.argv.includes("--fresh"), limit: numberArg("limit"), delayMs: numberArg("delay-ms") });
    const summary = `Run ${result.runId} ${result.complete ? "complete" : "paused"}: ${result.screened} screened, ${result.errors} with no data, ${result.remaining} remaining`;
    log(summary);
    // Every ticker failing means the provider or network is down, which a scheduler should see.
    const allFailed = result.screened > 0 && result.errors === result.screened;
    saveStatus(null, {
      [`Screen run ${result.runId}`]: allFailed ? { error: `every ticker returned no data (${result.errors})` } : {},
    });
    if (allFailed) process.exitCode = 2;
  } catch (error) {
    saveStatus(null, {}, error instanceof Error ? error.message : String(error));
    throw error;
  } finally {
    lock.release();
  }
}

main().catch(err => { console.error(err instanceof Error ? err.stack : err); process.exit(1); });
