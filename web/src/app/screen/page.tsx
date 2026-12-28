import { desc } from "drizzle-orm";
import { getDb } from "@/db";
import { researchReports } from "@/db/schema";
import { getAllLatestMorningstar } from "@/lib/morningstar";
import { morningstarView } from "@/lib/screener/entry";
import { getScreenState, parseMetrics } from "@/lib/screener/store";
import { getUniverse, universeAgeDays } from "@/lib/screener/universe";
import ScreenTable, { type ScreenTableRow } from "./ScreenTable";

export const dynamic = "force-dynamic";

const when = (iso: string | null | undefined) => iso
  ? new Date(iso).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: "Australia/Brisbane" })
  : null;

export default async function ScreenPage() {
  const db = getDb();
  const universe = getUniverse();
  const state = await getScreenState(db);
  const now = new Date();
  const morningstar = morningstarView(await getAllLatestMorningstar(), now);

  const reports = new Map<string, { verdict: string | null; reportDate: string }>();
  for (const r of await db.select().from(researchReports).orderBy(desc(researchReports.reportDate), desc(researchReports.id))) {
    if (!reports.has(r.ticker)) reports.set(r.ticker, { verdict: r.verdict, reportDate: r.reportDate });
  }

  const rows: ScreenTableRow[] = state.rows.map(r => ({
    ticker: r.ticker, companyName: r.companyName, sector: r.sector, industry: r.industry, kind: r.kind,
    status: r.status, error: r.error, price: r.price, marketCap: r.marketCap,
    passes: r.passes, fails: r.fails, gaps: r.gaps, notApplicable: r.notApplicable,
    roeYears: r.roeYears, screenedAt: r.screenedAt, metrics: parseMetrics(r),
    report: reports.get(r.ticker) ?? null,
    morningstar: morningstar.byTicker[r.ticker] ?? null,
  }));

  const listAge = universeAgeDays(universe, now);
  const run = state.lastFinished;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Screener</h1>
        <p className="mt-1 max-w-3xl text-sm text-zinc-400">
          Every {universe.index} company tested against the screening thresholds. A pass here is a reason to
          investigate, not a valuation: request research to get a fair value and an entry price.
        </p>
      </div>

      <div className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-3">
          <p className="text-xs text-zinc-500">Last completed screen</p>
          <p className="mt-1 font-medium">{when(run?.finishedAt) ?? "Never run"}</p>
          {state.inProgress && (
            <p className="mt-1 text-xs text-amber-400">
              A run started {when(state.inProgress.startedAt)} is unfinished ({state.inProgressDone} of {state.inProgress.universeSize} done).
            </p>
          )}
        </div>
        <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-3">
          <p className="text-xs text-zinc-500">Index list as of</p>
          <p className="mt-1 font-medium">{universe.asOf} · {universe.constituents.length} companies</p>
          <p className={`mt-1 text-xs ${listAge != null && listAge > 120 ? "text-amber-400" : "text-zinc-500"}`}>
            {listAge != null ? `${listAge} days old. ` : ""}{universe.source}
          </p>
        </div>
        <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-3">
          <p className="text-xs text-zinc-500">Tickers with data gaps</p>
          <p className="mt-1 font-medium">{state.withGaps} of {state.rows.length}</p>
          <p className="mt-1 text-xs text-zinc-500">
            {state.noData} returned no data at all. A gap is never counted as a pass or a fail.
          </p>
        </div>
        <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-3">
          <p className="text-xs text-zinc-500">Morningstar</p>
          <p className={`mt-1 text-xs ${morningstar.stale || !morningstar.latestAsOf ? "text-amber-400" : "text-zinc-300"}`}>
            {morningstar.message}{morningstar.stale ? " Price to fair value moves with the share price, so treat it as out of date." : ""}
          </p>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-6 text-sm text-zinc-400">
          <p>The screen has not been run yet. From <code className="text-zinc-200">web/</code> run:</p>
          <pre className="mt-2 rounded bg-zinc-950 p-3 text-xs text-zinc-200">node --import tsx scripts/screen-universe.ts</pre>
          <p className="mt-2">It takes about five minutes for {universe.constituents.length} companies and can be interrupted and resumed.</p>
        </div>
      ) : (
        <ScreenTable rows={rows} />
      )}

      <p className="max-w-3xl text-xs text-zinc-500">
        Figures come from Yahoo Finance. ROE is the average of the annual statements available (usually four to six
        years, not the ten the threshold asks for). Banks, insurers and property trusts show &ldquo;n/a&rdquo; where a
        ratio does not describe the business; hover any cell for the reason.
      </p>
    </div>
  );
}
