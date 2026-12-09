"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { readOptions } from "@/app/research/model-options";
import type { MorningstarCell } from "@/lib/screener/entry";
import { METRICS, METRIC_LABELS, type MetricKey, type MetricResult } from "@/lib/screener/metrics";

export type ScreenTableRow = {
  ticker: string; companyName: string | null; sector: string | null; industry: string | null; kind: string | null;
  status: string; error: string | null; price: number | null; marketCap: number | null;
  passes: number; fails: number; gaps: number; notApplicable: number; roeYears: number | null;
  screenedAt: string; metrics: Record<MetricKey, MetricResult>;
  report: { verdict: string | null; reportDate: string } | null;
  morningstar: MorningstarCell | null;
};

const verdictStyles: Record<string, string> = {
  buy: "bg-emerald-900 text-emerald-300", watch: "bg-amber-900 text-amber-300",
  avoid: "bg-red-900 text-red-300", hold: "bg-blue-900 text-blue-300",
};
const statusStyles: Record<MetricResult["status"], string> = {
  pass: "text-emerald-400", fail: "text-red-400", gap: "text-zinc-500 italic", na: "text-zinc-600",
};
const shortLabels: Record<MetricKey, string> = {
  pe: "P/E", pb: "P/B", roe: "ROE", netMargin: "Margin", debtToEquity: "D/E", interestCover: "Int. cover", fcf: "FCF 3y",
};

function metricText(key: MetricKey, m: MetricResult): string {
  if (m.status === "na") return "n/a";
  if (m.value == null) return m.status === "gap" ? "gap" : m.status === "pass" ? "✓" : "✗";
  switch (key) {
    case "roe": case "netMargin": return `${(m.value * 100).toFixed(1)}%`;
    case "fcf": return `${m.value}/3`;
    case "debtToEquity": case "pb": return m.value.toFixed(2);
    default: return m.value.toFixed(1);
  }
}

type SortKey = "ticker" | "sector" | "passes" | "price" | "pfv" | "stars" | "report" | MetricKey;

function sortValue(row: ScreenTableRow, key: SortKey): number | string | null {
  switch (key) {
    case "ticker": return row.ticker;
    case "sector": return row.sector ?? "";
    case "passes": return row.passes - row.fails / 100;
    case "price": return row.price;
    case "pfv": return row.morningstar?.priceToFairValue ?? null;
    case "stars": return row.morningstar?.starRating ?? null;
    case "report": return row.report?.verdict ?? null;
    default: return row.metrics[key].status === "na" ? null : row.metrics[key].value;
  }
}

function ResearchButton({ row }: { row: ScreenTableRow }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "running" | "done" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [path, setPath] = useState<string | null>(null);

  async function request() {
    setState("running");
    setMessage(null);
    try {
      const res = await fetch("/api/research/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commentary: readOptions(), ticker: row.ticker, type: "stock", name: row.companyName ?? undefined, provider: "auto" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const text = await res.text();
      const errorAt = text.indexOf("__ERROR__:");
      if (errorAt !== -1) throw new Error(text.slice(errorAt + 10).trim() || "Generation failed");
      const doneAt = text.indexOf("__DONE__:");
      if (doneAt === -1) throw new Error("Generation ended without saving a report");
      let saved = `/research/${row.ticker}`;
      try { saved = JSON.parse(text.slice(doneAt + 9)).path ?? saved; } catch { /* keep the default path */ }
      setPath(saved);
      setState("done");
      router.refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
      setState("error");
    }
  }

  if (state === "done" && path) return <Link href={path} className="text-xs text-emerald-400 underline">Open report</Link>;
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <button
        onClick={request}
        disabled={state === "running"}
        className="rounded bg-zinc-700 px-2 py-1 text-xs text-zinc-100 hover:bg-zinc-600 disabled:opacity-50"
      >
        {state === "running" ? "Researching…" : row.report ? "Refresh research" : "Request research"}
      </button>
      {state === "running" && <span className="text-[11px] text-zinc-500">Takes 1–3 minutes</span>}
      {state === "error" && <span className="max-w-48 text-[11px] text-red-400">{message}</span>}
    </span>
  );
}

export default function ScreenTable({ rows }: { rows: ScreenTableRow[] }) {
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState("all");
  const [minPasses, setMinPasses] = useState(0);
  const [noFails, setNoFails] = useState(false);
  const [reportFilter, setReportFilter] = useState<"all" | "with" | "without">("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "passes", dir: -1 });

  const sectors = useMemo(() => [...new Set(rows.map(r => r.sector ?? "Unknown"))].sort(), [rows]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = rows.filter(r =>
      (!q || r.ticker.toLowerCase().includes(q) || (r.companyName ?? "").toLowerCase().includes(q)) &&
      (sector === "all" || (r.sector ?? "Unknown") === sector) &&
      r.passes >= minPasses && (!noFails || (r.fails === 0 && r.status === "ok")) &&
      (reportFilter === "all" || (reportFilter === "with") === !!r.report));
    return filtered.sort((a, b) => {
      const [x, y] = [sortValue(a, sort.key), sortValue(b, sort.key)];
      // Missing values sort last in either direction.
      if (x == null || y == null) return (x == null ? 1 : 0) - (y == null ? 1 : 0) || a.ticker.localeCompare(b.ticker);
      const cmp = typeof x === "string" || typeof y === "string" ? String(x).localeCompare(String(y)) : x - y;
      return cmp * sort.dir || a.ticker.localeCompare(b.ticker);
    });
  }, [rows, query, sector, minPasses, noFails, reportFilter, sort]);

  const header = (key: SortKey, label: string, title?: string, align = "text-right") => (
    <th
      className={`cursor-pointer select-none whitespace-nowrap px-2 py-2 font-medium hover:text-zinc-200 ${align}`}
      title={title}
      aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
      onClick={() => setSort(s => s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === "ticker" || key === "sector" ? 1 : -1 })}
    >
      {label}{sort.key === key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
    </th>
  );
  const control = "rounded-md border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-sm text-zinc-100";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search ticker or name" aria-label="Search ticker or name" className={`${control} w-52`} />
        <select value={sector} onChange={e => setSector(e.target.value)} aria-label="Sector" className={control}>
          <option value="all">All sectors</option>
          {sectors.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={minPasses} onChange={e => setMinPasses(Number(e.target.value))} aria-label="Minimum passes" className={control}>
          {[0, 3, 4, 5, 6, 7].map(n => <option key={n} value={n}>{n === 0 ? "Any number of passes" : `${n}+ passes`}</option>)}
        </select>
        <select value={reportFilter} onChange={e => setReportFilter(e.target.value as typeof reportFilter)} aria-label="Research report" className={control}>
          <option value="all">With or without a report</option>
          <option value="without">No report yet</option>
          <option value="with">Has a report</option>
        </select>
        <label className="flex items-center gap-1.5 text-zinc-300">
          <input type="checkbox" checked={noFails} onChange={e => setNoFails(e.target.checked)} /> No failed tests
        </label>
        <span className="ml-auto text-xs text-zinc-500">{visible.length} of {rows.length} shown</span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-zinc-800">
        <table className="w-full text-sm">
          <thead className="border-b border-zinc-800 bg-zinc-900 text-xs text-zinc-400">
            <tr>
              {header("ticker", "Company", undefined, "text-left")}
              {header("sector", "Sector", undefined, "text-left")}
              {header("passes", "Passes", "Tests passed out of those that apply")}
              {METRICS.map(k => <Header key={k}>{header(k, shortLabels[k], METRIC_LABELS[k])}</Header>)}
              {header("pfv", "M* P/FV", "Morningstar price to fair value at the import date")}
              {header("stars", "M* stars", "Morningstar star rating")}
              {header("report", "Research", undefined, "text-left")}
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {visible.map(r => {
              const applicable = r.passes + r.fails + r.gaps;
              return (
                <tr key={r.ticker} className="border-b border-zinc-800/60 hover:bg-zinc-900/60">
                  <td className="px-2 py-2">
                    <div className="font-medium text-zinc-100">{r.ticker.replace(/\.AX$/, "")}</div>
                    <div className="max-w-52 truncate text-xs text-zinc-500" title={r.companyName ?? ""}>{r.companyName}</div>
                  </td>
                  <td className="px-2 py-2 text-xs text-zinc-400">
                    {r.sector}
                    {r.kind && <div className="text-[11px] text-zinc-500" title="Some ratios do not apply to this kind of business">{r.kind}</div>}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums" title={r.status !== "ok" ? r.error ?? "No data" : `${r.fails} failed, ${r.gaps} data gaps, ${r.notApplicable} not applicable`}>
                    {r.status !== "ok" ? <span className="text-xs italic text-zinc-500">no data</span> : (
                      <>
                        <span className="font-semibold text-zinc-100">{r.passes}</span><span className="text-zinc-500">/{applicable}</span>
                        {r.gaps > 0 && <div className="text-[11px] text-zinc-500">{r.gaps} gap{r.gaps === 1 ? "" : "s"}</div>}
                      </>
                    )}
                  </td>
                  {METRICS.map(k => {
                    const m = r.metrics[k];
                    const note = [METRIC_LABELS[k], m.status === "na" ? "Ratio not applicable" : m.status === "gap" ? "Data gap" : m.status, m.note].filter(Boolean).join(" · ");
                    return (
                      <td key={k} className={`px-2 py-2 text-right tabular-nums ${statusStyles[m.status]}`} title={note}>
                        {metricText(k, m)}
                        {k === "roe" && m.status !== "na" && m.value != null && r.roeYears ? <span className="ml-0.5 text-[10px] text-zinc-500">{r.roeYears}y</span> : null}
                      </td>
                    );
                  })}
                  <td className="px-2 py-2 text-right tabular-nums text-zinc-300" title={r.morningstar ? `As of ${r.morningstar.asOfDate}` : "Not in the Morningstar import"}>
                    {r.morningstar?.priceToFairValue != null ? r.morningstar.priceToFairValue.toFixed(2) : "—"}
                  </td>
                  <td className="px-2 py-2 text-right text-amber-300" title={r.morningstar ? `As of ${r.morningstar.asOfDate}` : "Not in the Morningstar import"}>
                    {r.morningstar?.starRating != null ? `${r.morningstar.starRating}★` : <span className="text-zinc-600">—</span>}
                  </td>
                  <td className="px-2 py-2 text-xs">
                    {r.report ? (
                      <Link href={`/research/${r.ticker}`} className="inline-flex items-center gap-1.5">
                        <span className={`rounded px-1.5 py-0.5 capitalize ${verdictStyles[r.report.verdict ?? ""] ?? "bg-zinc-800 text-zinc-300"}`}>{r.report.verdict ?? "report"}</span>
                        <span className="text-zinc-500">{r.report.reportDate}</span>
                      </Link>
                    ) : <span className="text-zinc-600">None</span>}
                  </td>
                  <td className="px-2 py-2"><ResearchButton row={r} /></td>
                </tr>
              );
            })}
            {visible.length === 0 && (
              <tr><td colSpan={METRICS.length + 7} className="px-3 py-6 text-center text-sm text-zinc-500">No companies match these filters.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// A fragment wrapper so mapped header cells can carry a key.
function Header({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
