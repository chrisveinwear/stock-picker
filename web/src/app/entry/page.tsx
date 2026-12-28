import { getAllLatestMorningstar } from "@/lib/morningstar";
import { getResearchAlerts, type ResearchAlert } from "@/lib/research-alerts";
import { morningstarView } from "@/lib/screener/entry";
import { loadEntryRows } from "@/lib/screener/entry-loader";
import EntryTable from "./EntryTable";

export const dynamic = "force-dynamic";

export default async function EntryPage() {
  const now = new Date();
  let alerts: ResearchAlert[] = [];
  let alertsError: string | null = null;
  try { alerts = await getResearchAlerts(); }
  catch (err) { alertsError = err instanceof Error ? err.message : String(err); }

  const rows = await loadEntryRows(alerts, now);
  const morningstar = morningstarView(await getAllLatestMorningstar(), now);
  const atEntry = rows.filter(r => r.fallToEntryPct != null && r.fallToEntryPct <= 0).length;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Entry Prices</h1>
        <p className="mt-1 max-w-3xl text-sm text-zinc-400">
          Every instrument with a current research report, ordered by how far its price must fall to become a buy.
          Entry is the model&rsquo;s buy threshold where one is published, otherwise fair value less the 30% margin of safety.
        </p>
      </div>

      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
        <span className="text-zinc-400">{rows.length} instruments · {atEntry} at or below entry</span>
        <span className={morningstar.stale || !morningstar.latestAsOf ? "text-amber-400" : "text-zinc-400"}>
          {morningstar.message}{morningstar.stale ? " Price to fair value moves with the share price, so treat it as out of date." : ""}
        </span>
        {alertsError && <span className="text-amber-400">Thresholds for tracked names could not be loaded ({alertsError}); their entry prices fall back to each report&rsquo;s own threshold or fair value less 30%.</span>}
      </div>

      {rows.length === 0
        ? <p className="rounded-lg border border-zinc-800 bg-zinc-900 p-6 text-sm text-zinc-400">No research reports yet. Request one from the Research or Screener page.</p>
        : <EntryTable rows={rows} morningstar={morningstar.byTicker} />}
    </div>
  );
}
