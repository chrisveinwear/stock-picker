import Link from "next/link";
import { getDb } from "@/db";
import { listDocuments, listFacts, sourceChecks, type FactStatus } from "@/lib/filings/store";
import { loadRegistry, type FilingRegistry } from "@/lib/filings/sources";
import { metricsFor } from "@/lib/filings/kpi-schema";
import { FactReview } from "./FactReview";

export const dynamic = "force-dynamic";

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" }) : "—";
const FILTERS = [
  { key: "", label: "All" }, { key: "auto", label: "To review" }, { key: "confirmed", label: "Confirmed" },
  { key: "rejected", label: "Rejected" }, { key: "flagged", label: "Disagrees with Yahoo" },
] as const;
const statusStyle: Record<FactStatus, string> = {
  auto: "text-amber-300", confirmed: "text-emerald-300", rejected: "text-zinc-500 line-through",
};

function scaleLabel(scale: number) {
  return scale === 1e9 ? " bn" : scale === 1e6 ? " m" : scale === 1e3 ? " k" : "";
}

export default async function FilingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const ticker = typeof params.ticker === "string" ? params.ticker.toUpperCase() : "";
  const filter = typeof params.status === "string" ? params.status : "";
  const db = getDb().$client;

  let registry: FilingRegistry | null = null, registryError: string | null = null;
  try { registry = loadRegistry(); } catch (e) { registryError = e instanceof Error ? e.message : String(e); }
  const checks = sourceChecks(db);
  const documents = listDocuments(db, ticker || undefined);
  const statuses = filter === "auto" || filter === "confirmed" || filter === "rejected" ? [filter as FactStatus] : undefined;
  const facts = listFacts(db, { ticker: ticker || undefined, statuses }).filter(f => filter !== "flagged" || f.flag);
  const labels = new Map(registry?.sources.flatMap(s => metricsFor(s.schema).map(m => [m.key, m.label] as const)) ?? []);
  const query = (next: Record<string, string>) => {
    const q = new URLSearchParams({ ...(ticker ? { ticker } : {}), ...(filter ? { status: filter } : {}), ...next });
    for (const [k, v] of [...q]) if (!v) q.delete(k);
    return `/filings${q.size ? `?${q}` : ""}`;
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">Company reports</h1>
        <p className="text-sm text-zinc-400">
          Reports downloaded from each company&apos;s investor centre, and the figures read from them. Every figure quotes the line and page it came from.
          Only <span className="text-emerald-300">confirmed</span> figures reach valuations: statutory figures fill gaps in Yahoo&apos;s statements, and sector figures appear as notes and cross-checks.
        </p>
      </header>

      <section className="space-y-2 rounded-lg border border-zinc-800 p-4">
        <h2 className="font-semibold">Sources</h2>
        {registryError && <p className="text-sm text-red-300">data/filings-sources.json: {registryError}</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr><th className="py-1 pr-3">Ticker</th><th className="pr-3">Schema</th><th className="pr-3">Last checked</th><th className="pr-3">Discovery</th><th>Pages</th></tr>
            </thead>
            <tbody>
              {registry?.sources.map(s => {
                const c = checks.get(s.ticker);
                return (
                  <tr key={s.ticker} className="border-t border-zinc-800 align-top">
                    <td className="py-1 pr-3"><Link href={query({ ticker: s.ticker })} className="font-medium hover:underline">{s.ticker}</Link></td>
                    <td className="pr-3 text-zinc-400">{s.schema}</td>
                    <td className="pr-3 text-zinc-400">{c ? when(c.checkedAt) : "never"}</td>
                    <td className={`pr-3 ${!c ? "text-zinc-500" : c.ok ? "text-emerald-300" : "text-red-300"}`}>
                      {!c ? "not yet run" : c.ok ? `${c.linksFound} report link(s), ${c.newDocuments} new` : c.error}
                    </td>
                    <td className="text-xs text-zinc-500">{s.pages.map(p => <a key={p.url} href={p.url} className="block hover:underline" rel="noreferrer" target="_blank">{p.url}</a>)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <nav className="flex flex-wrap items-center gap-2 text-sm">
        {ticker && <Link href={query({ ticker: "" })} className="rounded border border-zinc-700 px-2 py-0.5">{ticker} ✕</Link>}
        {FILTERS.map(f => (
          <Link key={f.key} href={query({ status: f.key })}
            className={`rounded border px-2 py-0.5 ${filter === f.key ? "border-sky-500 text-sky-300" : "border-zinc-700 text-zinc-400"}`}>{f.label}</Link>
        ))}
      </nav>

      <section className="space-y-2 rounded-lg border border-zinc-800 p-4">
        <h2 className="font-semibold">Figures <span className="text-sm font-normal text-zinc-500">{facts.length}</span></h2>
        {!facts.length && <p className="text-sm text-zinc-500">No figures yet. Run <code>node --import tsx scripts/refresh-filings.ts</code> from web/.</p>}
        <ul className="space-y-3">
          {facts.map(f => (
            <li key={f.id} className="space-y-1 border-t border-zinc-800 pt-2 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-medium">{f.ticker}</span>
                <span>{labels.get(f.metric) ?? f.metric}{f.label ? ` · ${f.label}` : ""}</span>
                <span className="font-mono text-zinc-100">{f.value.toLocaleString("en-AU")}{scaleLabel(f.scale)} {f.unit}</span>
                <span className="text-zinc-400">{f.period}{f.periodEnd ? ` (to ${f.periodEnd})` : ""}</span>
                <span className={statusStyle[f.status]}>{f.status === "auto" ? "unreviewed" : f.status}</span>
                <FactReview id={f.id} status={f.status} />
              </div>
              <blockquote className="border-l-2 border-zinc-700 pl-2 text-zinc-300">&ldquo;{f.quote}&rdquo;</blockquote>
              <p className="text-xs text-zinc-500">
                <a href={`${f.documentUrl}#page=${f.page}`} target="_blank" rel="noreferrer" className="hover:underline">{f.documentTitle}, page {f.page}</a>
                {" · "}read {when(f.extractedAt)}{f.model ? ` by ${f.model}` : ""}
              </p>
              {f.flag && <p className="text-xs text-amber-300">⚠ {f.flag}</p>}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2 rounded-lg border border-zinc-800 p-4">
        <h2 className="font-semibold">Documents <span className="text-sm font-normal text-zinc-500">{documents.length}</span></h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr><th className="py-1 pr-3">Ticker</th><th className="pr-3">Document</th><th className="pr-3">Type</th><th className="pr-3">Period</th><th className="pr-3">Downloaded</th><th className="pr-3">Pages</th><th>Status</th></tr>
            </thead>
            <tbody>
              {documents.map(d => (
                <tr key={d.id} className="border-t border-zinc-800 align-top">
                  <td className="py-1 pr-3">{d.ticker}</td>
                  <td className="pr-3"><a href={d.url} target="_blank" rel="noreferrer" className="hover:underline">{d.title}</a>
                    <div className="font-mono text-xs text-zinc-600" title={d.filePath}>sha256 {d.sha256.slice(0, 12)}…</div></td>
                  <td className="pr-3 text-zinc-400">{d.documentType}</td>
                  <td className="pr-3 text-zinc-400">{d.period ?? "—"}</td>
                  <td className="pr-3 text-zinc-400">{when(d.fetchedAt)}</td>
                  <td className="pr-3 text-zinc-400">{d.pages ?? "—"}</td>
                  <td className={d.status === "failed" ? "text-red-300" : "text-zinc-400"}>{d.status}{d.error ? `: ${d.error}` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
