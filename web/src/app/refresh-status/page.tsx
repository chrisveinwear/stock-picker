import { readFileSync } from "node:fs";
import path from "node:path";

export const dynamic = "force-dynamic";

type RefreshStatus = {
  updatedAt: string;
  running?: string | null;
  overdue?: { ticker: string; lastReportDate: string | null }[];
  failures?: Record<string, { attemptedAt: string; error: string }>;
  results?: Record<string, { error?: string | null }>;
};

const jobs = [
  { key: "research", title: "Research reports", staleAfterHours: 8 },
  { key: "app", title: "Portfolio, prices and alerts", staleAfterHours: 14 },
  { key: "news", title: "Portfolio news", staleAfterHours: 26 },
];

function readStatus(key: string): RefreshStatus | null {
  try {
    return JSON.parse(readFileSync(path.join(process.cwd(), "data", `${key}-refresh-status.json`), "utf8"));
  } catch {
    return null;
  }
}

export default function RefreshStatusPage() {
  return (
    <div className="max-w-3xl space-y-5">
      <h1 className="text-2xl font-bold">Refresh status</h1>
      {jobs.map(({ key, title, staleAfterHours }) => {
        const status = readStatus(key);
        const errors = Object.entries(status?.failures ?? status?.results ?? {}).filter(([, result]) => result.error);
        const updatedAt = status ? new Date(status.updatedAt) : null;
        const stale = updatedAt && Date.now() - updatedAt.getTime() > staleAfterHours * 3_600_000;
        return (
          <section key={key} className="space-y-3 rounded-lg border border-zinc-800 p-4">
            <h2 className="font-semibold">{title}</h2>
            <p className="text-sm text-zinc-400">
              {updatedAt
                ? `Last update ${updatedAt.toLocaleString("en-AU", { timeZone: "Australia/Brisbane" })} AEST`
                : "No refresh status recorded yet."}
            </p>
            {stale && <p className="text-sm text-amber-300">No update within the expected schedule.</p>}
            {status?.running && <p className="text-sm">Last reported step: {status.running}</p>}
            {!!status?.overdue?.length && (
              <details className="text-sm text-amber-300">
                <summary>{status.overdue.length} overdue reports</summary>
                <ul className="mt-2 space-y-1">
                  {status.overdue.map(({ ticker, lastReportDate }) => (
                    <li key={ticker}>{ticker} · {lastReportDate ?? "No report yet"}</li>
                  ))}
                </ul>
              </details>
            )}
            {!!errors.length && (
              <details open className="text-sm text-amber-300">
                <summary>{errors.length} {key === "news" ? "warnings or failures" : "unresolved failures"}</summary>
                <ul className="mt-2 space-y-1">
                  {errors.map(([label, result]) => <li key={label}>{label} · {result.error}</li>)}
                </ul>
              </details>
            )}
          </section>
        );
      })}
    </div>
  );
}
