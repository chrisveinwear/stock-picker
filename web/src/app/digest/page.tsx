import Link from "next/link";
import type { ReactNode } from "react";
import { alertKindLabel } from "@/lib/alert-messages";
import { clampWeeksBack, FAIR_VALUE_CHANGE_PCT, MAX_WEEKS_BACK, NEAR_ENTRY_PCT, NEAR_SELL_PCT, STALE_REPORT_DAYS, type Digest, type DigestLine } from "@/lib/digest";
import { loadDigest } from "@/lib/digest-loader";

export const dynamic = "force-dynamic";

// The server is this Mac, so local time is the owner's time.
const day = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const logTime = (s: string | null) => s
  ? new Date(/^\d{4}-\d{2}-\d{2} /.test(s) ? s.replace(" ", "T") + "Z" : s).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
  : "";
const money = (v: number | null) => v == null ? "—" : `A$${v.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function Section({ title, note, count, children }: { title: string; note?: string; count?: number; children: ReactNode }) {
  return (
    <section className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-semibold text-zinc-100">{title}{count != null && <span className="ml-2 text-sm font-normal text-zinc-500">{count}</span>}</h2>
        {note && <span className="text-xs text-zinc-500">{note}</span>}
      </div>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-sm text-zinc-500">{children}</p>;

function Lines({ lines, empty }: { lines: DigestLine[]; empty: string }) {
  if (!lines.length) return <Empty>{empty}</Empty>;
  return (
    <ul className="space-y-1.5 text-sm">
      {lines.map((l, i) => (
        <li key={`${l.ticker}-${l.when}-${i}`} className="flex flex-wrap gap-x-2">
          <Link href={`/research/${encodeURIComponent(l.ticker)}`} className="font-medium text-zinc-100 hover:underline">{l.ticker}</Link>
          <span className="text-xs text-zinc-500">{alertKindLabel[l.kind] ?? l.kind} · {logTime(l.when)}{l.confidence === "provisional" ? " · provisional" : ""}</span>
          <span className="w-full text-zinc-300">{l.text}</span>
        </li>
      ))}
    </ul>
  );
}

function ScreenerSection({ s }: { s: Digest["screener"] }) {
  if (s.state === "none") return <Empty>{s.message}</Empty>;
  if (s.state === "baseline") return <Empty>{s.passing} names passed the run that finished {day(s.runFinished)}. {s.message}</Empty>;
  return (
    <div className="space-y-1 text-sm">
      <p className="text-zinc-400">
        Run finished {day(s.runFinished)}: {s.passing} names pass, compared with the run of {day(s.previousFinished)}.
      </p>
      {s.newPasses.length ? (
        <ul className="space-y-1">
          {s.newPasses.map(p => (
            <li key={p.ticker}>
              <Link href={`/research/${encodeURIComponent(p.ticker)}`} className="font-medium text-emerald-300 hover:underline">{p.ticker}</Link>
              {p.name && <span className="ml-2 text-zinc-400">{p.name}</span>}
            </li>
          ))}
        </ul>
      ) : <Empty>No name newly passes the screen.</Empty>}
      {s.dropped.length > 0 && <p className="text-xs text-zinc-500">No longer passing: {s.dropped.join(", ")}.</p>}
      <Link href="/screen" className="text-xs text-zinc-400 underline underline-offset-2">Open the screener</Link>
    </div>
  );
}

export default async function DigestPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const weeksBack = clampWeeksBack((await searchParams).week);
  const { digest: d, unavailable } = await loadDigest(weeksBack);
  const stateNote = d.window.current ? undefined : "As of today";

  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold">Weekly Digest</h1>
          <p className="mt-1 text-sm text-zinc-400">
            {day(d.window.start)} to {d.window.current ? "now" : day(d.window.end)}
            {!d.window.current && ` (${weeksBack} week${weeksBack === 1 ? "" : "s"} ago)`}. In-app only; nothing is sent anywhere.
          </p>
        </div>
        <form method="get" className="flex items-center gap-2 text-sm">
          {weeksBack < MAX_WEEKS_BACK && <Link href={`/digest?week=${weeksBack + 1}`} className="text-zinc-400 hover:text-zinc-200">← Earlier</Link>}
          <label className="sr-only" htmlFor="week">Week</label>
          <select id="week" name="week" defaultValue={String(weeksBack)} className="rounded-md border border-zinc-700 bg-zinc-800 px-2 py-1 text-zinc-100">
            {Array.from({ length: 13 }, (_, i) => (
              <option key={i} value={i}>{i === 0 ? "Last 7 days" : `${i} week${i === 1 ? "" : "s"} ago`}</option>
            ))}
          </select>
          <button type="submit" className="rounded-md border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800">Show</button>
          {weeksBack > 0 && <Link href={weeksBack === 1 ? "/digest" : `/digest?week=${weeksBack - 1}`} className="text-zinc-400 hover:text-zinc-200">Later →</Link>}
        </form>
      </div>

      <Link href="/inbox" className="block rounded-lg border border-sky-800 bg-sky-950/30 px-4 py-3 text-sm text-sky-200 hover:bg-sky-950/50">
        {d.unread > 0 ? `${d.unread} unread inbox ${d.unread === 1 ? "entry" : "entries"}` : "No unread inbox entries"} · open the inbox →
      </Link>

      {unavailable.length > 0 && (
        <p role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
          Could not load: {unavailable.join("; ")}. Those sections may be empty.
        </p>
      )}

      <Section title="Zone changes" count={d.zoneChanges.length}>
        <Lines lines={d.zoneChanges} empty="No name entered or left a buy or sell zone this week." />
      </Section>

      <Section title={`Fair value moves over ${FAIR_VALUE_CHANGE_PCT}%`} count={d.fairValueChanges.length}>
        <Lines lines={d.fairValueChanges} empty={`No fair value moved by more than ${FAIR_VALUE_CHANGE_PCT}% this week.`} />
        {d.verdictChanges.length > 0 && (
          <div className="pt-2">
            <h3 className="mb-1 text-xs uppercase tracking-wide text-zinc-500">Verdict changes</h3>
            <Lines lines={d.verdictChanges} empty="" />
          </div>
        )}
      </Section>

      <Section title="Holdings near the sell criteria" count={d.nearSell.length} note={stateNote}>
        {d.nearSell.length ? (
          <ul className="space-y-1.5 text-sm">
            {d.nearSell.map(h => (
              <li key={h.ticker}>
                <Link href={`/research/${encodeURIComponent(h.ticker)}`} className="font-medium text-zinc-100 hover:underline">{h.ticker}</Link>
                {h.name && <span className="ml-2 text-zinc-500">{h.name}</span>}
                <span className="ml-2 text-zinc-400">{money(h.price)}{h.sellAbove != null && ` · sell above ${money(h.sellAbove)}`}{h.provisional && " (provisional)"}</span>
                <p className="text-amber-300">{h.reason}</p>
              </li>
            ))}
          </ul>
        ) : <Empty>No holding is within {NEAR_SELL_PCT}% of its sell threshold or rated Avoid. Gold and silver have no sell threshold.</Empty>}
      </Section>

      <Section title={`Watch list within ${NEAR_ENTRY_PCT}% of entry`} count={d.nearEntry.length} note={stateNote}>
        {d.nearEntry.length ? (
          <ul className="space-y-1.5 text-sm">
            {d.nearEntry.map(w => (
              <li key={w.ticker} className="flex flex-wrap gap-x-2">
                <Link href={`/research/${encodeURIComponent(w.ticker)}`} className="font-medium text-zinc-100 hover:underline">{w.ticker}</Link>
                {w.name && <span className="text-zinc-500">{w.name}</span>}
                <span className={w.fallToEntryPct <= 0 ? "text-emerald-400" : "text-amber-300"}>
                  {w.fallToEntryPct <= 0 ? "At or below entry" : `−${w.fallToEntryPct.toFixed(1)}% to entry`}
                </span>
                <span className="text-zinc-400">{money(w.price)} vs entry {money(w.entryPrice)} · {w.confidence}</span>
              </li>
            ))}
          </ul>
        ) : <Empty>No watch-list name is within {NEAR_ENTRY_PCT}% of its entry price.</Empty>}
        <Link href="/entry" className="text-xs text-zinc-400 underline underline-offset-2">All entry prices</Link>
      </Section>

      <Section title="New screener passes" note="Every applicable metric passed">
        <ScreenerSection s={d.screener} />
      </Section>

      <Section title={`Reports older than ${STALE_REPORT_DAYS} days`} count={d.staleReports.length} note={stateNote}>
        {d.staleReports.length ? (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {d.staleReports.map(r => (
              <li key={r.ticker}>
                <Link href={`/research/${encodeURIComponent(r.ticker)}`} className="font-medium text-zinc-100 hover:underline">{r.ticker}</Link>
                <span className="ml-1 text-zinc-500">{r.reportDate ? `${r.reportDate} (${r.ageDays} days)` : "no report yet"}</span>
              </li>
            ))}
          </ul>
        ) : <Empty>Every tracked name has a report from the last {STALE_REPORT_DAYS} days.</Empty>}
      </Section>

      <Section title="Data freshness" count={d.staleData.length} note={stateNote}>
        {d.staleData.length ? (
          <ul className="space-y-1 text-sm text-amber-300">
            {d.staleData.map(j => <li key={j.title}>{j.problem}.</li>)}
          </ul>
        ) : <Empty>Every scheduled job ran on time without errors.</Empty>}
        <Link href="/refresh-status" className="text-xs text-zinc-400 underline underline-offset-2">Refresh status</Link>
      </Section>

      <Section title="Upcoming results dates">
        {d.resultsDates.available ? (
          d.resultsDates.upcoming.length ? (
            <ul className="text-sm">{d.resultsDates.upcoming.map(r => <li key={r.ticker}>{r.ticker} · {r.date}</li>)}</ul>
          ) : <Empty>No results dates in the next weeks.</Empty>
        ) : <Empty>{d.resultsDates.message}</Empty>}
      </Section>
    </div>
  );
}
