/**
 * Gathers the weekly digest's inputs. Each source may fail on its own; the
 * digest then shows that section as unavailable instead of failing the page.
 */
import { desc } from "drizzle-orm";
import { getDb } from "@/db";
import { screenResults, screenRuns } from "@/db/schema";
import { getAlertLog, unreadAlertCount } from "./alerts";
import { buildDigest, type Digest, type DigestInput } from "./digest";
import { getJobHealth } from "./job-status";
import { getResearchAlerts, type ResearchAlert } from "./research-alerts";
import { loadEntryRows } from "./screener/entry-loader";
import { ensureScreenTables, runPassingTickers } from "./screener/store";

export type LoadedDigest = { digest: Digest; unavailable: string[] };

async function attempt<T>(label: string, unavailable: string[], fallback: T, load: () => T | Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    unavailable.push(`${label} (${error instanceof Error ? error.message : String(error)})`);
    return fallback;
  }
}

export async function loadDigest(weeksBack: number, now = new Date()): Promise<LoadedDigest> {
  const unavailable: string[] = [];
  const db = getDb();
  const alerts = await attempt<ResearchAlert[]>("Tracked names and thresholds", unavailable, [], () => getResearchAlerts());
  const [log, entryRows, screen, jobs, unread] = await Promise.all([
    attempt("Inbox history", unavailable, [] as DigestInput["log"], () => getAlertLog({ includeDismissed: true })),
    attempt("Entry prices", unavailable, [] as DigestInput["entryRows"], () => loadEntryRows(alerts, now)),
    attempt("Screener runs", unavailable, { runs: [] as DigestInput["screenRuns"], names: {} as DigestInput["screenNames"] }, async () => {
      ensureScreenTables(db.$client);
      const runs = (await db.select().from(screenRuns).orderBy(desc(screenRuns.id)))
        .map(r => ({ id: r.id, finishedAt: r.finishedAt, passing: runPassingTickers(r) }));
      const names = Object.fromEntries((await db.select({ ticker: screenResults.ticker, name: screenResults.companyName })
        .from(screenResults)).map(r => [r.ticker, r.name]));
      return { runs, names };
    }),
    attempt("Scheduled job status", unavailable, [] as DigestInput["jobs"], () => getJobHealth(now)),
    attempt("Unread inbox count", unavailable, 0, () => unreadAlertCount()),
  ]);

  const digest = buildDigest({
    now, weeksBack, log, entryRows, jobs, unread,
    instruments: alerts.map(a => ({
      ticker: a.ticker, companyName: a.companyName ?? null, held: a.held, origins: a.origins,
      currentPrice: a.currentPrice, sellAbove: a.sellAbove, zone: a.zone, verdict: a.verdict,
      reportDate: a.reportDate, thresholdConfidence: a.thresholdConfidence,
    })),
    screenRuns: screen.runs, screenNames: screen.names,
    // No code in the app fetches company results (reporting) dates yet.
    resultsDates: null,
  });
  return { digest, unavailable };
}
