/**
 * Persistence and the run loop for the universe screen. The loop takes its
 * data fetchers, clock and sleep as arguments so tests run it against fixtures.
 */
import type Database from "better-sqlite3";
import { desc, eq, isNull } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { screenResults, screenRuns } from "@/db/schema";
import type { EquityFundamentals, FinancialYear } from "../yahoo-finance";
import { METRICS, screenCompany, type MetricKey, type MetricResult } from "./screen";
import type { Universe } from "./universe";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = BetterSQLite3Database<any> & { $client: Database.Database };
export type ScreenRow = typeof screenResults.$inferSelect;
export type ScreenRun = typeof screenRuns.$inferSelect;

const ready = new WeakSet<Database.Database>();

/** The app has no migration step, so the screen creates its own tables. Keep in step with db/schema.ts. */
export function ensureScreenTables(sqlite: Database.Database) {
  if (ready.has(sqlite)) return;
  sqlite.exec(`CREATE TABLE IF NOT EXISTS screen_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    universe_as_of TEXT,
    universe_size INTEGER NOT NULL,
    passing_tickers TEXT
  );
  CREATE TABLE IF NOT EXISTS screen_results (
    ticker TEXT PRIMARY KEY NOT NULL,
    run_id INTEGER NOT NULL,
    company_name TEXT, sector TEXT, industry TEXT, kind TEXT,
    status TEXT NOT NULL, error TEXT,
    price REAL, market_cap REAL, pe REAL, pb REAL,
    roe_avg REAL, roe_years INTEGER, net_margin REAL, debt_to_equity REAL,
    interest_cover REAL, fcf_positive_years INTEGER,
    passes INTEGER NOT NULL DEFAULT 0, fails INTEGER NOT NULL DEFAULT 0,
    gaps INTEGER NOT NULL DEFAULT 0, not_applicable INTEGER NOT NULL DEFAULT 0,
    metrics_json TEXT, latest_statement_date TEXT, screened_at TEXT NOT NULL
  );`);
  const runColumns = new Set((sqlite.prepare("PRAGMA table_info(screen_runs)").all() as { name: string }[]).map(c => c.name));
  if (!runColumns.has("passing_tickers")) sqlite.exec("ALTER TABLE screen_runs ADD COLUMN passing_tickers TEXT");
  ready.add(sqlite);
}

/** A ticker passes the screen when it has data and every applicable metric passed (no fails, no gaps). */
export function passesScreen(row: Pick<ScreenRow, "status" | "fails" | "gaps" | "passes">): boolean {
  return row.status === "ok" && row.fails === 0 && row.gaps === 0 && row.passes > 0;
}

/** The passing tickers recorded for a completed run, or null if none were recorded. */
export function runPassingTickers(run: Pick<ScreenRun, "passingTickers">): string[] | null {
  if (!run.passingTickers) return null;
  try {
    const parsed = JSON.parse(run.passingTickers);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : null;
  } catch {
    return null;
  }
}

export type ScreenDeps = {
  fundamentals: (ticker: string) => Promise<EquityFundamentals | null>;
  history: (ticker: string) => Promise<FinancialYear[]>;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  log?: (line: string) => void;
};

export type ScreenOptions = {
  /** Start a new run even if an unfinished one exists. */
  fresh?: boolean;
  /** Stop after this many tickers (the run stays open and resumes next time). */
  limit?: number;
  /** Pause between tickers. */
  delayMs?: number;
  /** An unfinished run older than this is abandoned rather than resumed. */
  resumeWithinHours?: number;
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/**
 * Screen every constituent once. Resumable: a run stays open until every
 * ticker has an "ok" row for it, so an interrupted job picks up where it
 * stopped and retries tickers whose fetch failed. After one full pass the run
 * is closed even if some tickers still errored; those rows keep status "error".
 */
export async function runScreen(db: Db, universe: Universe, deps: ScreenDeps, options: ScreenOptions = {}) {
  ensureScreenTables(db.$client);
  const { fresh = false, limit = Infinity, delayMs = 1000, resumeWithinHours = 72 } = options;
  const log = deps.log ?? (() => {});
  const startedAt = deps.now().toISOString();

  let run = fresh ? undefined : (await db.select().from(screenRuns).where(isNull(screenRuns.finishedAt)).orderBy(desc(screenRuns.id)).limit(1))[0];
  if (run && deps.now().getTime() - Date.parse(run.startedAt) > resumeWithinHours * 3_600_000) run = undefined;
  const resumed = !!run;
  if (!run) {
    // Close anything left open so only one run is ever in progress.
    await db.update(screenRuns).set({ finishedAt: startedAt }).where(isNull(screenRuns.finishedAt));
    run = (await db.insert(screenRuns).values({ startedAt, universeAsOf: universe.asOf, universeSize: universe.constituents.length }).returning())[0];
  }
  const runId = run.id;
  const done = new Set((await db.select({ ticker: screenResults.ticker, status: screenResults.status }).from(screenResults)
    .where(eq(screenResults.runId, runId))).filter(r => r.status === "ok").map(r => r.ticker));
  const pending = universe.constituents.filter(c => !done.has(c.ticker));
  log(`${resumed ? "Resuming" : "Starting"} run ${runId}: ${pending.length} of ${universe.constituents.length} tickers to screen`);

  let screened = 0, errors = 0;
  for (const c of pending) {
    if (screened >= limit) break;
    if (screened > 0) await deps.sleep(delayMs);
    let fundamentals: EquityFundamentals | null = null;
    let history: FinancialYear[] | null = null;
    const problems: string[] = [];
    try { fundamentals = await deps.fundamentals(c.ticker); if (!fundamentals) problems.push("No quote or fundamentals returned"); }
    catch (e) { problems.push(`Fundamentals: ${errorText(e)}`); }
    try { history = await deps.history(c.ticker); if (!history.length) problems.push("No annual statements returned"); }
    catch (e) { problems.push(`Statements: ${errorText(e)}`); }

    // With neither source there is nothing to judge. One source is still screened; its gaps show per metric.
    const failed = !fundamentals && !history?.length;
    const outcome = screenCompany({ sector: c.sector, name: c.name, fundamentals, history });
    const value = (k: MetricKey) => outcome.metrics[k].value;
    const row = {
      ticker: c.ticker, runId, companyName: fundamentals?.companyName ?? c.name, sector: c.sector,
      industry: fundamentals?.industry ?? null, kind: outcome.kind,
      status: failed ? "error" : "ok", error: problems.join("; ") || null,
      price: fundamentals?.price ?? null, marketCap: fundamentals?.marketCap ?? null,
      pe: value("pe"), pb: value("pb"), roeAvg: value("roe"), roeYears: outcome.roeYears,
      netMargin: value("netMargin"), debtToEquity: value("debtToEquity"), interestCover: value("interestCover"),
      fcfPositiveYears: value("fcf"),
      passes: outcome.passes, fails: outcome.fails, gaps: outcome.gaps, notApplicable: outcome.notApplicable,
      metricsJson: JSON.stringify(outcome.metrics), latestStatementDate: outcome.latestStatementDate,
      screenedAt: deps.now().toISOString(),
    };
    await db.insert(screenResults).values(row).onConflictDoUpdate({ target: screenResults.ticker, set: row });
    screened++;
    if (failed) errors++;
    log(`${c.ticker}: ${failed ? `no data (${row.error})` : `${outcome.passes} pass, ${outcome.fails} fail, ${outcome.gaps} gap, ${outcome.notApplicable} n/a`}`);
  }

  const complete = screened === pending.length;
  if (complete) {
    // Drop tickers that have left the index so the table matches the list.
    const current = new Set(universe.constituents.map(c => c.ticker));
    for (const r of await db.select({ ticker: screenResults.ticker }).from(screenResults)) {
      if (!current.has(r.ticker)) await db.delete(screenResults).where(eq(screenResults.ticker, r.ticker));
    }
    // Record what passed, so the weekly digest can list names that newly pass.
    const passing = (await db.select().from(screenResults)).filter(passesScreen).map(r => r.ticker).sort();
    await db.update(screenRuns).set({ finishedAt: deps.now().toISOString(), passingTickers: JSON.stringify(passing) })
      .where(eq(screenRuns.id, runId));
  }
  return { runId, resumed, screened, errors, remaining: pending.length - screened, complete };
}

export function parseMetrics(row: Pick<ScreenRow, "metricsJson">): Record<MetricKey, MetricResult> {
  let parsed: Partial<Record<MetricKey, MetricResult>> = {};
  try { parsed = JSON.parse(row.metricsJson ?? "{}") ?? {}; } catch { /* treated as gaps */ }
  return Object.fromEntries(METRICS.map(k => [k, parsed[k] ?? { value: null, status: "gap", note: "Not screened" }])) as Record<MetricKey, MetricResult>;
}

/** Everything the screen page needs about the state of the screen itself. */
export async function getScreenState(db: Db) {
  ensureScreenTables(db.$client);
  const rows = await db.select().from(screenResults);
  const runs = await db.select().from(screenRuns).orderBy(desc(screenRuns.id));
  const lastFinished = runs.find(r => r.finishedAt) ?? null;
  const inProgress = runs.find(r => !r.finishedAt) ?? null;
  return {
    rows, lastFinished, inProgress,
    inProgressDone: inProgress ? rows.filter(r => r.runId === inProgress.id && r.status === "ok").length : 0,
    withGaps: rows.filter(r => r.status !== "ok" || r.gaps > 0).length,
    noData: rows.filter(r => r.status !== "ok").length,
  };
}
