/**
 * Scheduled jobs: what should run, when, and whether it did.
 *
 * JOBS is the app's copy of the launchd schedule. The plist templates in
 * scripts/ are what launchd actually runs; job-status.test.ts fails if the two
 * drift apart. Times are the Mac's local time, as launchd reads them.
 *
 * Each job writes data/<key>-refresh-status.json as it runs:
 *   startedAt   ISO time this run began
 *   updatedAt   ISO time of the latest write (every step)
 *   finishedAt  ISO time the run ended; null while running
 *   running     the step in progress; null once finished
 *   fatal       message when the run itself crashed
 * plus one of `results` (label → { error? }) or `failures` (ticker → { error }).
 * Files written before startedAt/finishedAt existed still read correctly.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type Slot = { hour: number; minute: number };

export type JobDef = {
  key: string;
  /** launchd label; the template is scripts/<label>.plist. */
  label: string;
  title: string;
  /** What goes stale when this job stops, for the banner. */
  covers: string;
  script: string;
  log: string;
  schedule: Slot[];
  /** Minutes after a scheduled time before a missing run counts as overdue. */
  graceMinutes: number;
  /** Minutes without a status write before a run still marked running counts as stalled. */
  stallMinutes: number;
  /** Not monitored (or installed) until its script exists. */
  optional?: boolean;
};

const at = (hour: number, minute: number): Slot => ({ hour, minute });

export const JOBS: JobDef[] = [
  {
    key: "research", label: "com.stockpicker.refresh", title: "Research reports",
    covers: "research reports and fair values",
    script: "scripts/refresh-due.ts", log: "scripts/refresh-due.log",
    schedule: [at(1, 30), at(7, 30), at(13, 30), at(19, 30)], graceMinutes: 90, stallMinutes: 45,
  },
  {
    key: "app", label: "com.stockpicker.data", title: "Portfolio, prices and alerts",
    covers: "Sharesight holdings, prices and price alerts",
    script: "scripts/refresh-data.ts", log: "scripts/refresh-data.log",
    schedule: [at(6, 30), at(18, 30)], graceMinutes: 90, stallMinutes: 30,
  },
  {
    key: "news", label: "com.stockpicker.news", title: "News",
    covers: "news for holdings and the watchlist",
    script: "scripts/refresh-news.ts", log: "scripts/refresh-news.log",
    schedule: [at(7, 0)], graceMinutes: 90, stallMinutes: 45,
  },
  // ── Slot for the nightly universe screen ────────────────────────────────
  // Becomes active when scripts/screen-universe.ts exists. The script should
  // write data/screen-refresh-status.json in the shape described above
  // (writeJobStatus below does it).
  {
    key: "screen", label: "com.stockpicker.screen", title: "Universe screen",
    covers: "the universe screen results",
    script: "scripts/screen-universe.ts", log: "scripts/screen-universe.log",
    schedule: [at(3, 0)], graceMinutes: 120, stallMinutes: 60, optional: true,
  },
  // Company reports from investor centres. Runs daily; the script itself only checks tickers
  // that are due (daily in reporting season, weekly otherwise). A page that cannot be read or
  // lists no reports fails that ticker here.
  {
    key: "filings", label: "com.stockpicker.filings", title: "Company reports",
    covers: "figures read from company reports",
    script: "scripts/refresh-filings.ts", log: "scripts/refresh-filings.log",
    schedule: [at(4, 15)], graceMinutes: 180, stallMinutes: 90, optional: true,
  },
];

export type JobStatusFile = {
  updatedAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  running?: string | null;
  fatal?: string | null;
  overdue?: { ticker: string; lastReportDate: string | null }[];
  failures?: Record<string, { attemptedAt?: string; error: string }>;
  results?: Record<string, { error?: string | null; retryNeeded?: boolean }>;
  classifier?: { error: string | null; unclassified: number };
};

export const statusPath = (key: string, root = process.cwd()) =>
  path.join(root, "data", `${key}-refresh-status.json`);

export function readJobStatus(key: string, root = process.cwd()): JobStatusFile | null {
  try {
    const parsed = JSON.parse(readFileSync(statusPath(key, root), "utf8"));
    return typeof parsed?.updatedAt === "string" ? parsed : null;
  } catch {
    return null;
  }
}

/** Replace the status file in one step so a reader never sees half a file. */
export function writeJobStatus(key: string, status: Omit<JobStatusFile, "updatedAt">, root = process.cwd()) {
  const file = statusPath(key, root);
  writeFileSync(file + ".tmp", JSON.stringify({ updatedAt: new Date().toISOString(), ...status }, null, 2) + "\n");
  renameSync(file + ".tmp", file);
}

function slotOn(day: Date, slot: Slot, offsetDays: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offsetDays, slot.hour, slot.minute, 0, 0);
}

/** The most recent scheduled time at or before `now` (local time). */
export function previousRun(schedule: Slot[], now: Date): Date {
  const candidates = [-1, 0].flatMap((offset) => schedule.map((slot) => slotOn(now, slot, offset)));
  return candidates.filter((time) => time.getTime() <= now.getTime())
    .reduce((latest, time) => (time > latest ? time : latest));
}

/** The first scheduled time after `now` (local time). */
export function nextRun(schedule: Slot[], now: Date): Date {
  const candidates = [0, 1].flatMap((offset) => schedule.map((slot) => slotOn(now, slot, offset)));
  return candidates.filter((time) => time.getTime() > now.getTime())
    .reduce((earliest, time) => (time < earliest ? time : earliest));
}

export function describeSchedule(schedule: Slot[]): string {
  const times = schedule.map(({ hour, minute }) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
  return `Daily at ${times.join(", ")}`;
}

export type JobState = "ok" | "running" | "never" | "unscheduled" | "overdue" | "stalled" | "failed";

export type JobHealth = {
  key: string;
  title: string;
  label: string;
  log: string;
  schedule: string;
  /** Whether launchd has this job's plist; null when that could not be checked. */
  scheduleInstalled: boolean | null;
  state: JobState;
  /** One sentence for the banner; null when nothing is wrong. */
  problem: string | null;
  lastStarted: string | null;
  lastFinished: string | null;
  lastUpdate: string | null;
  expectedBy: string;
  nextRun: string;
  runningStep: string | null;
  /** Things the last run could not do. */
  errors: { label: string; error: string }[];
  /** Worth knowing, but the run still did its job. */
  warnings: { label: string; error: string }[];
  overdueReports: { ticker: string; lastReportDate: string | null }[];
};

function splitErrors(key: string, status: JobStatusFile) {
  const errors: JobHealth["errors"] = [];
  const warnings: JobHealth["warnings"] = [];
  if (status.fatal) errors.push({ label: "Run stopped", error: status.fatal });
  for (const [label, failure] of Object.entries(status.failures ?? {})) {
    if (failure?.error) errors.push({ label, error: failure.error });
  }
  for (const [label, result] of Object.entries(status.results ?? {})) {
    if (!result?.error) continue;
    // News keeps going on a provider warning; only a ticker with no source at all failed.
    (key === "news" && !result.retryNeeded ? warnings : errors).push({ label, error: result.error });
  }
  if (status.classifier?.error) {
    errors.push({
      label: "News classifier",
      error: `${status.classifier.error} · ${status.classifier.unclassified} item(s) stored without a rating`,
    });
  }
  return { errors, warnings };
}

const ago = (from: Date, now: Date) => {
  const hours = (now.getTime() - from.getTime()) / 3_600_000;
  if (hours < 1) return "under an hour ago";
  if (hours < 48) return `${Math.round(hours)} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
};

/** The latest scheduled time whose grace period has run out: a run must have finished after it. */
export function lastDeadline(job: JobDef, now: Date): Date {
  return previousRun(job.schedule, new Date(now.getTime() - job.graceMinutes * 60_000));
}

export function evaluateJob(
  job: JobDef, status: JobStatusFile | null, now: Date, scheduleInstalled: boolean | null = null,
): JobHealth {
  const expected = previousRun(job.schedule, now);
  const base = {
    key: job.key, title: job.title, label: job.label, log: job.log,
    schedule: describeSchedule(job.schedule),
    scheduleInstalled,
    expectedBy: expected.toISOString(),
    nextRun: nextRun(job.schedule, now).toISOString(),
  };
  if (!status) {
    return {
      ...base, state: "never",
      problem: `${job.title} has never run, so nothing refreshes ${job.covers} unless you run it by hand`,
      lastStarted: null, lastFinished: null, lastUpdate: null, runningStep: null,
      errors: [], warnings: [], overdueReports: [],
    };
  }

  const updated = new Date(status.updatedAt);
  const { errors, warnings } = splitErrors(job.key, status);
  const isRunning = !!status.running;
  const minutesSinceUpdate = (now.getTime() - updated.getTime()) / 60_000;
  // Older files have no finishedAt; a finished run's last write is its end.
  const lastFinished = status.finishedAt ?? (isRunning ? null : status.updatedAt);
  // Freshness is judged by when a run last finished. Comparing only against the
  // latest slot let a run days old pass while that slot was inside its grace period.
  const finished = lastFinished ? new Date(lastFinished) : null;
  const missedSlot = !finished || finished.getTime() < lastDeadline(job, now).getTime();
  const lastRanAgo = ago(finished ?? updated, now);

  let state: JobState = "ok";
  let problem: string | null = null;
  if (isRunning && minutesSinceUpdate > job.stallMinutes) {
    state = "stalled";
    problem = `${job.title} stopped part-way through (${status.running}) ${ago(updated, now)}`;
  } else if (isRunning) {
    state = "running";
  } else if (missedSlot && scheduleInstalled === false) {
    state = "unscheduled";
    problem = `${job.title} is not scheduled and last ran ${lastRanAgo}, so ${job.covers} only change when you refresh by hand`;
  } else if (missedSlot) {
    state = "overdue";
    problem = `${job.title} last ran ${lastRanAgo} and missed its scheduled run, so ${job.covers} may be out of date`;
  } else if (errors.length) {
    state = "failed";
    problem = errors.length === 1
      ? `${job.title}: ${errors[0].label} failed (${errors[0].error})`
      : `${job.title}: ${errors.length} steps failed in the last run`;
  }

  return {
    ...base, state, problem,
    lastStarted: status.startedAt ?? null,
    lastFinished,
    lastUpdate: status.updatedAt,
    runningStep: status.running ?? null,
    errors, warnings,
    overdueReports: status.overdue ?? [],
  };
}

/** Health of every monitored job. Optional jobs appear once their script exists. */
export function getJobHealth(now = new Date(), root = process.cwd(), launchAgentsDir?: string): JobHealth[] {
  return JOBS
    .filter((job) => !job.optional || existsSync(path.join(root, job.script)))
    .map((job) => evaluateJob(job, readJobStatus(job.key, root), now, isScheduleInstalled(job, launchAgentsDir)));
}

/** Whether install-launchd.sh has put this job's plist in place; null when the folder cannot be read. */
export function isScheduleInstalled(
  job: JobDef, launchAgentsDir = path.join(os.homedir(), "Library", "LaunchAgents"),
): boolean | null {
  if (!existsSync(launchAgentsDir)) return null;
  return existsSync(path.join(launchAgentsDir, `${job.label}.plist`));
}
