import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  JOBS, describeSchedule, evaluateJob, getJobHealth, nextRun, previousRun, readJobStatus, writeJobStatus,
  type JobDef, type JobStatusFile,
} from "./job-status";

// Local-time constructor, because launchd schedules by the Mac's local clock.
const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const news = JOBS.find((job) => job.key === "news")!;
const research = JOBS.find((job) => job.key === "research")!;
const data = JOBS.find((job) => job.key === "app")!;

describe("schedule arithmetic", () => {
  it("finds the surrounding scheduled times within a day", () => {
    expect(previousRun(research.schedule, local(9, 12, 0))).toEqual(local(9, 7, 30));
    expect(nextRun(research.schedule, local(9, 12, 0))).toEqual(local(9, 13, 30));
  });
  it("crosses midnight in both directions", () => {
    expect(previousRun(research.schedule, local(9, 0, 15))).toEqual(local(8, 19, 30));
    expect(nextRun(research.schedule, local(9, 23, 0))).toEqual(local(10, 1, 30));
    expect(previousRun(news.schedule, local(9, 6, 59))).toEqual(local(8, 7, 0));
    expect(nextRun(news.schedule, local(9, 7, 0))).toEqual(local(10, 7, 0));
  });
  it("counts a run as due at its exact minute", () => {
    expect(previousRun(news.schedule, local(9, 7, 0))).toEqual(local(9, 7, 0));
  });
  it("describes a schedule in words", () => {
    expect(describeSchedule(data.schedule)).toBe("Daily at 06:30, 18:30");
  });
});

describe("the schedule the app expects is the one launchd is given", () => {
  const scripts = path.join(__dirname, "..", "..", "scripts");
  const template = (label: string) => readFileSync(path.join(scripts, `${label}.plist`), "utf8");

  it("has one template per job and no stray templates", () => {
    const templates = readdirSync(scripts).filter((name) => /^com\.stockpicker\..*\.plist$/.test(name)).sort();
    expect(templates).toEqual(JOBS.map((job) => `${job.label}.plist`).sort());
  });

  it.each(JOBS.map((job) => [job.label, job] as const))("%s matches its template", (_label, job) => {
    const xml = template(job.label);
    const slots = [...xml.matchAll(/<key>Hour<\/key>\s*<integer>(\d+)<\/integer>\s*<key>Minute<\/key>\s*<integer>(\d+)<\/integer>/g)]
      .map(([, hour, minute]) => ({ hour: Number(hour), minute: Number(minute) }));
    expect(slots).toEqual(job.schedule);
    expect(xml).toContain(`<string>${job.label}</string>`);
    expect(xml).toContain(`<string>${job.script}</string>`);
    expect(xml).toContain(`<string>__WEB_DIR__/${job.log}</string>`);
    // launchd starts jobs with no shell environment: everything must be absolute or a placeholder.
    expect(xml).toMatch(/<string>__NODE_BIN__<\/string>\s*<string>--import<\/string>\s*<string>tsx<\/string>/);
    expect(xml).toMatch(/<key>WorkingDirectory<\/key>\s*<string>__WEB_DIR__<\/string>/);
    expect(xml).toMatch(/<key>PATH<\/key>\s*<string>__PATH__<\/string>/);
    expect(xml).not.toMatch(/\/Users\//);
  });

  it("never lets the scheduled research run commit or push", () => {
    const args = template("com.stockpicker.refresh");
    expect(args).toContain("<string>--weekly</string>");
    expect(args).toContain("<string>--no-commit</string>");
  });

  it("keeps the installer's placeholders in step with the templates", () => {
    const installer = readFileSync(path.join(scripts, "install-launchd.sh"), "utf8");
    const used = new Set(JOBS.flatMap((job) => template(job.label).match(/__[A-Z_]+__/g) ?? []));
    for (const placeholder of used) expect(installer).toContain(`s|${placeholder}|`);
  });
});

describe("evaluateJob", () => {
  const finished = (at: Date, extra: Partial<JobStatusFile> = {}): JobStatusFile => ({
    startedAt: new Date(at.getTime() - 60_000).toISOString(), updatedAt: at.toISOString(),
    finishedAt: at.toISOString(), running: null, ...extra,
  });

  it("flags a job that has never run", () => {
    const health = evaluateJob(news, null, local(9, 12));
    expect(health).toMatchObject({ state: "never", lastFinished: null });
    expect(health.problem).toMatch(/never run/);
    expect(health.nextRun).toBe(local(10, 7).toISOString());
  });

  it("is quiet when the last scheduled run happened and succeeded", () => {
    const health = evaluateJob(news, finished(local(9, 7, 4)), local(9, 12));
    expect(health).toMatchObject({ state: "ok", problem: null, lastFinished: local(9, 7, 4).toISOString(), errors: [] });
  });

  it("allows a grace period after the scheduled time before calling a run overdue", () => {
    const yesterday = finished(local(8, 7, 4));
    expect(evaluateJob(news, yesterday, local(9, 8, 29)).state).toBe("ok");      // 89 minutes late
    const late = evaluateJob(news, yesterday, local(9, 8, 31));                  // 91 minutes late
    expect(late.state).toBe("overdue");
    expect(late.problem).toMatch(/missed its scheduled run/);
    expect(late.expectedBy).toBe(local(9, 7).toISOString());
  });

  it("calls a days-old run overdue even while the latest slot is inside its grace period", () => {
    // 13:30 slot was 30 minutes ago (inside 90-minute grace), but the last run finished days earlier.
    const old = evaluateJob(research, finished(local(5, 7, 40)), local(9, 14, 0));
    expect(old.state).toBe("overdue");
    expect(old.problem).toMatch(/last ran 4 days ago/);
    expect(evaluateJob(news, finished(local(6, 7, 5)), local(9, 7, 30)).state).toBe("overdue");
    // A run that finished after the previous slot's deadline is still fine.
    expect(evaluateJob(research, finished(local(9, 7, 50)), local(9, 14, 0)).state).toBe("ok");
  });

  it("judges by the last finished run, not the latest write", () => {
    const abandoned: JobStatusFile = { startedAt: local(5, 7, 0).toISOString(), updatedAt: local(9, 6, 0).toISOString(), finishedAt: local(5, 7, 20).toISOString(), running: null };
    expect(evaluateJob(news, abandoned, local(9, 12)).state).toBe("overdue");
  });

  it("says a hand-run job is not scheduled when launchd does not have it", () => {
    const health = evaluateJob(news, finished(local(6, 7, 5)), local(9, 12), false);
    expect(health.state).toBe("unscheduled");
    expect(health.problem).toBe("News is not scheduled and last ran 3 days ago, so news for holdings and the watchlist only change when you refresh by hand");
    // A recent hand run with no schedule is not a problem yet.
    expect(evaluateJob(news, finished(local(9, 7, 5)), local(9, 12), false).state).toBe("ok");
  });

  it("words the never-run message for every job", () => {
    for (const job of JOBS) {
      expect(evaluateJob(job, null, local(9, 12)).problem).toBe(`${job.title} has never run, so nothing refreshes ${job.covers} unless you run it by hand`);
    }
  });

  it("says how long ago an abandoned schedule last ran", () => {
    expect(evaluateJob(data, finished(local(1, 6, 35)), local(9, 12)).problem).toMatch(/last ran 8 days ago/);
  });

  it("shows a run in progress without alarm, and a stalled one with it", () => {
    const running: JobStatusFile = { startedAt: local(9, 7, 30).toISOString(), updatedAt: local(9, 7, 40).toISOString(), finishedAt: null, running: "BHP.AX" };
    expect(evaluateJob(research, running, local(9, 7, 50))).toMatchObject({ state: "running", problem: null, lastFinished: null, runningStep: "BHP.AX" });
    const stalled = evaluateJob(research, running, local(9, 8, 30));
    expect(stalled.state).toBe("stalled");
    expect(stalled.problem).toMatch(/stopped part-way through \(BHP\.AX\)/);
  });

  it("reports failures from the last run, by name when there is only one", () => {
    const one = evaluateJob(data, finished(local(9, 6, 40), {
      results: { "Sharesight personal": { error: "HTTP 401" }, "Quote CBA.AX": {} },
    }), local(9, 9));
    expect(one).toMatchObject({ state: "failed", errors: [{ label: "Sharesight personal", error: "HTTP 401" }] });
    expect(one.problem).toBe("Portfolio, prices and alerts: Sharesight personal failed (HTTP 401)");

    const several = evaluateJob(research, finished(local(9, 7, 45), {
      failures: { "OIL": { attemptedAt: "x", error: "Claude CLI is not signed in." }, "COPPER": { attemptedAt: "x", error: "timeout" } },
    }), local(9, 9));
    expect(several.problem).toBe("Research reports: 2 steps failed in the last run");
  });

  it("reports a crashed run", () => {
    const health = evaluateJob(data, finished(local(9, 6, 31), { fatal: "SqliteError: database is locked" }), local(9, 9));
    expect(health.errors).toEqual([{ label: "Run stopped", error: "SqliteError: database is locked" }]);
    expect(health.state).toBe("failed");
  });

  it("does not raise the alarm for a backlog of old reports alone", () => {
    const health = evaluateJob(research, finished(local(9, 7, 45), {
      failures: {}, overdue: [{ ticker: "CSL.AX", lastReportDate: "2026-11-20" }],
    }), local(9, 9));
    expect(health).toMatchObject({ state: "ok", problem: null });
    expect(health.overdueReports).toHaveLength(1);
  });

  it("separates news warnings from news failures, and surfaces a classifier failure", () => {
    const health = evaluateJob(news, finished(local(9, 7, 6), {
      results: {
        "CBA.AX": { error: "Firecrawl failed, used Yahoo", retryNeeded: false },
        "WOW.AX": { error: "no news source available", retryNeeded: true },
        "CSL.AX": { error: null, retryNeeded: false },
      },
      classifier: { error: "Claude CLI is not signed in.", unclassified: 12 },
    }), local(9, 9));
    expect(health.warnings).toEqual([{ label: "CBA.AX", error: "Firecrawl failed, used Yahoo" }]);
    expect(health.errors).toEqual([
      { label: "WOW.AX", error: "no news source available" },
      { label: "News classifier", error: "Claude CLI is not signed in. · 12 item(s) stored without a rating" },
    ]);
    expect(health.state).toBe("failed");
  });

  it("reads a status file written before start and finish times were recorded", () => {
    const legacy = evaluateJob(data, { updatedAt: local(9, 6, 40).toISOString(), running: null, results: {} }, local(9, 9));
    expect(legacy).toMatchObject({ state: "ok", lastStarted: null, lastFinished: local(9, 6, 40).toISOString() });
  });
});

describe("status files", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "job-status-"));
    mkdirSync(path.join(root, "data"));
    mkdirSync(path.join(root, "scripts"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("round-trips a status and leaves no temporary file behind", () => {
    writeJobStatus("news", { startedAt: "2026-12-09T07:00:00.000Z", finishedAt: null, running: "Fetching news" }, root);
    expect(readJobStatus("news", root)).toMatchObject({ running: "Fetching news", finishedAt: null });
    expect(Date.parse(readJobStatus("news", root)!.updatedAt)).not.toBeNaN();
    expect(readdirSync(path.join(root, "data"))).toEqual(["news-refresh-status.json"]);
  });

  it("treats a missing or damaged file as never run", () => {
    expect(readJobStatus("app", root)).toBeNull();
    writeFileSync(path.join(root, "data", "app-refresh-status.json"), "{ not json");
    expect(readJobStatus("app", root)).toBeNull();
    writeFileSync(path.join(root, "data", "app-refresh-status.json"), "{}");
    expect(readJobStatus("app", root)).toBeNull();
  });

  it("watches the screen job only once its script exists", () => {
    const optional = JOBS.filter((job: JobDef) => job.optional).map((job) => job.key);
    expect(optional).toEqual(["screen", "filings"]);
    expect(getJobHealth(local(9, 12), root).map((job) => job.key)).toEqual(["research", "app", "news"]);
    expect(getJobHealth(local(9, 12), root).every((job) => job.state === "never")).toBe(true);
    writeFileSync(path.join(root, "scripts", "screen-universe.ts"), "");
    expect(getJobHealth(local(9, 12), root).map((job) => job.key)).toEqual(["research", "app", "news", "screen"]);
  });

  it("checks whether each job's plist is installed", () => {
    const agents = path.join(root, "LaunchAgents");
    expect(getJobHealth(local(9, 12), root, agents).every((job) => job.scheduleInstalled === null)).toBe(true);
    mkdirSync(agents);
    writeFileSync(path.join(agents, "com.stockpicker.news.plist"), "");
    const byKey = Object.fromEntries(getJobHealth(local(9, 12), root, agents).map((job) => [job.key, job.scheduleInstalled]));
    expect(byKey).toEqual({ research: false, app: false, news: true });
  });

  it("shows a hand-run universe screen once its script writes status", () => {
    writeFileSync(path.join(root, "scripts", "screen-universe.ts"), "");
    writeJobStatus("screen", { startedAt: local(9, 10).toISOString(), finishedAt: local(9, 10, 5).toISOString(), running: null, fatal: null, results: {} }, root);
    const screen = getJobHealth(local(9, 12), root).find((job) => job.key === "screen")!;
    expect(screen.state).not.toBe("never");
    expect(screen.lastFinished).toBe(local(9, 10, 5).toISOString());
  });
});
