/**
 * Headless research refresh. Regenerates reports by driving the same generate
 * route the web app uses — no running Next.js server required.
 *
 * Run from the web/ directory (so data/ and reports/ resolve):
 *   node --import tsx scripts/refresh-due.ts --weekly
 *
 * Two modes:
 *
 * --weekly (what launchd runs, four times a day)
 *   Keeps every tracked report under a week old: reports six or more days old
 *   are due, and each run works through up to a fifth of the tracked list.
 *   Writes data/research-refresh-status.json. NEVER commits or pushes: the
 *   job runs unattended in the main checkout, where a commit could land on
 *   whatever branch is checked out and a push could publish it. Report
 *   history is kept in the SQLite archive either way; commit web/reports/ by
 *   hand when you want it in Git.
 *
 * default (manual, monthly rotation) and --ticker=X (one report)
 *   Commits the new files under web/reports/ and pushes, unless --no-commit.
 *
 * Flags:
 *   --weekly         scheduled mode described above
 *   --retry-now      weekly: retry failed tickers without the 5-hour cooldown
 *   --per-day=N      override how many to refresh this run
 *   --min-age=N      manual mode: staleness threshold in days (default 25)
 *   --dry-run        print what would be refreshed, generate nothing
 *   --no-commit      manual mode: generate reports but don't commit/push them
 */
import "@/lib/load-env"; // FIRST — loads .env.local so FIRECRAWL_API_KEY etc. are set
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { acquireJobLock } from "@/lib/job-lock";
import { writeJobStatus } from "@/lib/job-status";
import { buildRefreshTargets, selectDueTargets, type RefreshTarget } from "@/lib/refresh-queue";
import { generate } from "./refresh-report";

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=")[1] : undefined;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

function log(...parts: unknown[]) {
  console.log(`[refresh-due ${new Date().toISOString()}]`, ...parts);
}

function git(root: string, args: string[]): { code: number; out: string } {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf-8" });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

/**
 * Commit and push the report files produced this run. Scoped to web/reports/ so
 * unrelated working-tree changes (or the gitignored DB) are never swept in. Push
 * failures are logged, not fatal — and a non-fast-forward is retried after an
 * autostash rebase so a concurrent push doesn't block the daily commit.
 */
function commitAndPushReports(tickers: string[]): void {
  if (!tickers.length) return;
  const root = path.resolve(process.cwd(), ".."); // cwd is web/, repo root is its parent

  git(root, ["add", "web/reports"]);
  if (git(root, ["diff", "--cached", "--quiet"]).code === 0) {
    log("auto-commit: no new report files to commit.");
    return;
  }

  const date = new Date().toISOString().slice(0, 10);
  const msg = `Auto-refresh research reports (${tickers.join(", ")}) — ${date}`;
  const commit = git(root, ["commit", "-m", msg]);
  if (commit.code !== 0) {
    log(`auto-commit failed: ${commit.out}`);
    return;
  }
  log(`auto-committed ${tickers.length} report(s): ${tickers.join(", ")}`);

  let push = git(root, ["push"]);
  if (push.code !== 0) {
    log(`push failed, retrying after rebase: ${push.out}`);
    const rebase = git(root, ["pull", "--rebase", "--autostash"]);
    if (rebase.code !== 0) {
      log(`auto-push aborted (rebase failed): ${rebase.out}`);
      return;
    }
    push = git(root, ["push"]);
  }
  log(push.code === 0 ? "auto-pushed reports to remote." : `auto-push failed: ${push.out}`);
}

const weeklyStatusFile = "data/research-refresh-status.json";
type ResearchFailure = { attemptedAt: string; error: string };

async function refreshWeekly(dryRun: boolean, perRun?: number) {
  const previous: { failures: Record<string, ResearchFailure> } = existsSync(weeklyStatusFile)
    ? JSON.parse(readFileSync(weeklyStatusFile, "utf8"))
    : { failures: {} };
  const all = await buildRefreshTargets(true);
  const due = all.filter((target) => target.ageDays === null || target.ageDays >= 6);
  const failures = Object.fromEntries(due.flatMap(({ ticker }) =>
    previous.failures?.[ticker] ? [[ticker, previous.failures[ticker]]] : []
  ));
  const targets = due
    .filter(({ ticker }) => hasFlag("retry-now") || !failures[ticker] ||
      Date.now() - Date.parse(failures[ticker].attemptedAt) >= 5 * 60 * 60 * 1000)
    .sort((a, b) => (failures[a.ticker]?.attemptedAt ?? "").localeCompare(failures[b.ticker]?.attemptedAt ?? ""))
    .slice(0, perRun ?? Math.ceil(all.length / 5));

  log(`${all.length} tracked · ${due.length} due · ${targets.length} selected`);
  if (dryRun) {
    for (const target of targets) log(`DRY-RUN would refresh ${target.ticker} (${target.type})`);
    return;
  }

  const startedAt = new Date().toISOString();
  let lastOverdue: unknown[] = [];
  async function saveStatus(running: string | null) {
    const current = await buildRefreshTargets(true);
    const overdue = current.filter(({ ageDays }) => ageDays === null || ageDays >= 7);
    lastOverdue = overdue;
    writeJobStatus("research", {
      startedAt, finishedAt: running ? null : new Date().toISOString(), running, fatal: null, failures,
      overdue,
    });
    return overdue.length;
  }

  const lock = await acquireJobLock("refresh-due", { log });
  try {
    await saveStatus("Starting");
    for (const target of targets) {
      const attemptedAt = new Date().toISOString();
      log(`refreshing ${target.ticker} (${target.type})`);
      await saveStatus(target.ticker);
      try {
        const result = await generate(target);
        if (!result.ok) throw new Error(result.message);
        delete failures[target.ticker];
        log(`✓ ${target.ticker}: ${result.message}`);
      } catch (error) {
        failures[target.ticker] = { attemptedAt, error: String(error) };
        log(`✗ ${target.ticker}: ${error}`);
      }
    }

    const overdue = await saveStatus(null);
    log(`finished · ${overdue} overdue · ${Object.keys(failures).length} with unresolved errors`);
    // A backlog of old reports is normal after an outage and clears over the
    // next runs; only a report that could not be generated fails the job.
    if (Object.keys(failures).length) process.exitCode = 1;
  } catch (error) {
    // The run itself broke (database, disk). Record it without touching the
    // database again, so the app can show why the schedule stopped.
    writeJobStatus("research", {
      startedAt, finishedAt: new Date().toISOString(), running: null, fatal: String(error), failures,
      overdue: lastOverdue as { ticker: string; lastReportDate: string | null }[],
    });
    throw error;
  } finally {
    lock.release();
  }
}

async function main() {
  const perDay = arg("per-day") ? Number(arg("per-day")) : undefined;
  const minAgeDays = arg("min-age") ? Number(arg("min-age")) : undefined;
  const dryRun = hasFlag("dry-run");
  const noCommit = hasFlag("no-commit");
  if (hasFlag("weekly")) {
    if (perDay !== undefined && (!Number.isSafeInteger(perDay) || perDay < 1)) {
      throw new Error("--per-day must be a positive integer");
    }
    return refreshWeekly(dryRun, perDay);
  }
  const refreshed: string[] = []; // tickers whose reports succeeded this run

  // --ticker=GOLD forces a one-off regeneration of a specific item, bypassing
  // the staleness rotation (e.g. to fix or refresh a single report on demand).
  const onlyTicker = arg("ticker");
  if (onlyTicker) {
    const type = (arg("type") ?? "stock") as "stock" | "metal" | "commodity";
    const target: RefreshTarget = {
      ticker: onlyTicker.toUpperCase(),
      type,
      name: arg("name") ?? null,
      source: [],
      lastReportDate: null,
      ageDays: null,
    };
    log(`forced refresh of ${target.ticker} (${target.type}) …`);
    const result = await generate(target);
    log(result.ok ? `✓ ${target.ticker}: ${result.message}` : `✗ ${target.ticker}: ${result.message}`);
    if (result.ok) refreshed.push(target.ticker);
    if (!noCommit) commitAndPushReports(refreshed);
    return;
  }

  const { targets, total, quota, dueCount } = await selectDueTargets({ perDay, minAgeDays });
  log(`tracking ${total} targets · quota ${quota}/day · ${dueCount} due · refreshing ${targets.length}`);

  if (!targets.length) {
    log("nothing due — all reports are fresh.");
    return;
  }

  for (const t of targets) {
    const age = t.ageDays === null ? "never" : `${t.ageDays}d old`;
    if (dryRun) {
      log(`DRY-RUN would refresh ${t.ticker} (${t.type}, ${age}, via ${t.source.join("+")})`);
      continue;
    }
    log(`refreshing ${t.ticker} (${t.type}, last report ${age}) …`);
    try {
      const result = await generate(t);
      log(result.ok ? `✓ ${t.ticker}: ${result.message}` : `✗ ${t.ticker}: ${result.message}`);
      if (result.ok) refreshed.push(t.ticker);
      // If we hit the CLI usage limit, stop — the rest will be retried tomorrow.
      if (!result.ok && /usage limit|rate limit|not authenticated/i.test(result.message)) {
        log("stopping early — CLI unavailable; remaining targets will roll to the next run.");
        break;
      }
    } catch (e) {
      log(`✗ ${t.ticker}: threw ${e}`);
    }
  }

  // Commit whatever succeeded — even on an early stop, so partial progress is saved.
  if (!noCommit) commitAndPushReports(refreshed);

  log("done.");
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (e) => {
    console.error("[refresh-due] fatal", e);
    process.exit(1);
  }
);
