import { getJobHealth, type JobHealth, type JobState } from "@/lib/job-status";

export const dynamic = "force-dynamic";

const stateLabel: Record<JobState, { text: string; className: string }> = {
  ok: { text: "On schedule", className: "border-emerald-500/40 text-emerald-300" },
  running: { text: "Running now", className: "border-sky-500/40 text-sky-300" },
  never: { text: "Never run", className: "border-amber-500/40 text-amber-300" },
  unscheduled: { text: "Not scheduled", className: "border-amber-500/40 text-amber-300" },
  overdue: { text: "Overdue", className: "border-amber-500/40 text-amber-300" },
  stalled: { text: "Stopped part-way", className: "border-red-500/40 text-red-300" },
  failed: { text: "Last run had failures", className: "border-red-500/40 text-red-300" },
};

// The server is this Mac, so its local time is the time launchd schedules by.
const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" }) : "—";

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="text-right text-zinc-200">{value}</dd>
    </div>
  );
}

function JobCard({ job }: { job: JobHealth }) {
  const badge = stateLabel[job.state];
  return (
    <section className="space-y-3 rounded-lg border border-zinc-800 p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">{job.title}</h2>
        <span className={`rounded border px-2 py-0.5 text-xs ${badge.className}`}>{badge.text}</span>
      </div>
      {job.problem && <p className="text-sm text-amber-300">{job.problem}.</p>}
      <dl className="space-y-1 text-sm">
        <Row label="Schedule" value={job.schedule} />
        <Row label="Last run started" value={when(job.lastStarted)} />
        <Row label="Last run finished" value={job.state === "never" ? "—" : job.lastFinished ? when(job.lastFinished) : "Not finished"} />
        <Row label="Most recent scheduled time" value={when(job.expectedBy)} />
        <Row label="Next expected run" value={when(job.nextRun)} />
        {job.runningStep && <Row label="Step in progress" value={job.runningStep} />}
      </dl>
      {job.errors.length > 0 ? (
        <details open className="text-sm text-red-300">
          <summary>Last error{job.errors.length > 1 ? `s (${job.errors.length})` : ""}</summary>
          <ul className="mt-2 space-y-1">
            {job.errors.map(({ label, error }) => <li key={label}>{label} · {error}</li>)}
          </ul>
        </details>
      ) : job.state !== "never" && <p className="text-sm text-zinc-500">No errors in the last run.</p>}
      {job.warnings.length > 0 && (
        <details className="text-sm text-amber-300">
          <summary>{job.warnings.length} warning{job.warnings.length > 1 ? "s" : ""}</summary>
          <ul className="mt-2 space-y-1">
            {job.warnings.map(({ label, error }) => <li key={label}>{label} · {error}</li>)}
          </ul>
        </details>
      )}
      {job.overdueReports.length > 0 && (
        <details className="text-sm text-amber-300">
          <summary>{job.overdueReports.length} reports older than seven days</summary>
          <ul className="mt-2 space-y-1">
            {job.overdueReports.map(({ ticker, lastReportDate }) => (
              <li key={ticker}>{ticker} · {lastReportDate ?? "No report yet"}</li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-xs text-zinc-600">
        launchd job <code>{job.label}</code> · log <code>web/{job.log}</code>
      </p>
    </section>
  );
}

export default function RefreshStatusPage() {
  const jobs = getJobHealth();
  const neverRun = jobs.length > 0 && jobs.every((job) => job.state === "never");
  const notInstalled = jobs.filter((job) => job.scheduleInstalled === false);
  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Refresh status</h1>
        <p className="mt-1 text-sm text-zinc-400">
          Jobs macOS runs in the background while you are logged in. A run missed while the Mac was asleep starts when it wakes.
        </p>
      </div>
      {(neverRun || notInstalled.length > 0) && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200">
          <p className="font-medium">
            {neverRun
              ? "No scheduled job has run yet."
              : `Not installed in launchd: ${notInstalled.map((job) => job.title).join(", ")}. These only run when you start them by hand.`}
          </p>
          <p className="mt-1">
            Turn the schedule on by running this once in Terminal from the project folder:
          </p>
          <pre className="mt-2 overflow-x-auto rounded bg-zinc-950 p-2 text-xs text-zinc-200">web/scripts/install-launchd.sh</pre>
          <p className="mt-2">To turn it off again: <code>web/scripts/install-launchd.sh --uninstall</code></p>
        </div>
      )}
      {jobs.map((job) => <JobCard key={job.key} job={job} />)}
    </div>
  );
}
