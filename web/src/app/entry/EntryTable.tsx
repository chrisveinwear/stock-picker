"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import type { EntryRow, MorningstarCell } from "@/lib/screener/entry";

const verdictStyles: Record<string, string> = {
  buy: "bg-emerald-900 text-emerald-300", watch: "bg-amber-900 text-amber-300",
  avoid: "bg-red-900 text-red-300", hold: "bg-blue-900 text-blue-300",
};
const confidenceStyles: Record<EntryRow["confidence"], string> = {
  verified: "text-emerald-400", provisional: "text-amber-400", manual: "text-sky-300", withheld: "text-amber-400",
  "legacy range": "text-amber-400", unchecked: "text-zinc-400", "no fair value": "text-zinc-600",
};
const confidenceLabel: Record<EntryRow["confidence"], string> = {
  verified: "Verified", provisional: "Provisional", manual: "Manual target", withheld: "Threshold withheld",
  "legacy range": "Legacy range", unchecked: "Unchecked", "no fair value": "No fair value",
};

type SortKey = "ticker" | "price" | "fairValue" | "mos" | "entry" | "fall" | "verdict" | "confidence" | "age" | "pfv" | "stars";

const money = (v: number | null) => v == null ? "—" : `A$${v >= 1000 ? v.toLocaleString("en-AU", { maximumFractionDigits: 0 }) : v.toFixed(2)}`;
const pct = (v: number | null) => v == null ? "—" : `${v.toFixed(1)}%`;

export default function EntryTable({ rows, morningstar }: { rows: EntryRow[]; morningstar: Record<string, MorningstarCell> }) {
  const [query, setQuery] = useState("");
  const [verdict, setVerdict] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "fall", dir: 1 });

  const value = (r: EntryRow, key: SortKey): number | string | null => {
    switch (key) {
      case "ticker": return r.ticker;
      case "price": return r.price;
      case "fairValue": return r.fairValue;
      case "mos": return r.marginOfSafetyPct;
      case "entry": return r.entryPrice;
      case "fall": return r.fallToEntryPct;
      case "verdict": return r.verdict;
      case "confidence": return r.confidence;
      case "age": return r.reportAgeDays;
      case "pfv": return morningstar[r.ticker]?.priceToFairValue ?? null;
      case "stars": return morningstar[r.ticker]?.starRating ?? null;
    }
  };

  const verdicts = useMemo(() => [...new Set(rows.map(r => r.verdict).filter((v): v is string => !!v))].sort(), [rows]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows
      .filter(r => (!q || r.ticker.toLowerCase().includes(q) || (r.companyName ?? "").toLowerCase().includes(q)) &&
        (verdict === "all" || r.verdict === verdict))
      .sort((a, b) => {
        const [x, y] = [value(a, sort.key), value(b, sort.key)];
        if (x == null || y == null) return (x == null ? 1 : 0) - (y == null ? 1 : 0) || a.ticker.localeCompare(b.ticker);
        const cmp = typeof x === "string" || typeof y === "string" ? String(x).localeCompare(String(y)) : x - y;
        return cmp * sort.dir || a.ticker.localeCompare(b.ticker);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, query, verdict, sort, morningstar]);

  const header = (key: SortKey, label: string, title?: string, align = "text-right") => (
    <th
      className={`cursor-pointer select-none whitespace-nowrap px-2 py-2 font-medium hover:text-zinc-200 ${align}`}
      title={title}
      aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
      onClick={() => setSort(s => s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 })}
    >
      {label}{sort.key === key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
    </th>
  );
  const control = "rounded-md border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-sm text-zinc-100";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search ticker or name" aria-label="Search ticker or name" className={`${control} w-52`} />
        <select value={verdict} onChange={e => setVerdict(e.target.value)} aria-label="Verdict" className={control}>
          <option value="all">All verdicts</option>
          {verdicts.map(v => <option key={v} value={v}>{v}</option>)}
        </select>
        <span className="ml-auto text-xs text-zinc-500">{visible.length} of {rows.length} shown</span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-zinc-800">
        <table className="w-full text-sm">
          <thead className="border-b border-zinc-800 bg-zinc-900 text-xs text-zinc-400">
            <tr>
              {header("ticker", "Instrument", undefined, "text-left")}
              {header("price", "Price")}
              {header("fairValue", "Fair value")}
              {header("mos", "Margin of safety", "Discount of the price to fair value")}
              {header("entry", "Entry price", "Model buy threshold, or fair value less 30%")}
              {header("fall", "Fall to entry", "How far the price must fall to reach the entry price")}
              {header("verdict", "Verdict", undefined, "text-left")}
              {header("confidence", "Confidence", "How much weight the entry price can bear", "text-left")}
              {header("age", "Report age")}
              {header("pfv", "M* P/FV", "Morningstar price to fair value at the import date")}
              {header("stars", "M* stars", "Morningstar star rating")}
            </tr>
          </thead>
          <tbody>
            {visible.map(r => {
              const ms = morningstar[r.ticker];
              const fall = r.fallToEntryPct;
              return (
                <tr key={r.ticker} className="border-b border-zinc-800/60 hover:bg-zinc-900/60">
                  <td className="px-2 py-2">
                    <Link href={`/research/${r.ticker}`} className="font-medium text-zinc-100 hover:underline">{r.ticker}</Link>
                    {r.kind === "commodity" && <span className="ml-1.5 rounded bg-zinc-800 px-1 py-0.5 text-[10px] text-zinc-400">commodity</span>}
                    <div className="max-w-56 truncate text-xs text-zinc-500" title={r.companyName ?? ""}>{r.companyName}</div>
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums" title={r.priceBasis === "report" ? "Price recorded in the report; no live quote was available" : undefined}>
                    {money(r.price)}{r.priceBasis === "report" && <span className="ml-1 text-[10px] text-amber-400">report</span>}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">{money(r.fairValue)}</td>
                  <td className={`px-2 py-2 text-right tabular-nums ${r.marginOfSafetyPct == null ? "text-zinc-600" : r.marginOfSafetyPct >= 30 ? "text-emerald-400" : r.marginOfSafetyPct >= 0 ? "text-zinc-200" : "text-red-400"}`}>
                    {pct(r.marginOfSafetyPct)}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums" title={r.entryBasis ?? undefined}>
                    {money(r.entryPrice)}
                    {r.entryBasis && <div className="text-[10px] text-zinc-500">{r.entryBasis}</div>}
                  </td>
                  <td className={`px-2 py-2 text-right font-medium tabular-nums ${fall == null ? "text-zinc-600" : fall <= 0 ? "text-emerald-400" : fall <= 10 ? "text-amber-300" : "text-zinc-200"}`}>
                    {fall == null ? "—" : fall <= 0 ? `At entry (${Math.abs(fall).toFixed(1)}% below)` : `−${fall.toFixed(1)}%`}
                  </td>
                  <td className="px-2 py-2 text-xs">
                    {r.verdict ? <span className={`rounded px-1.5 py-0.5 capitalize ${verdictStyles[r.verdict] ?? "bg-zinc-800 text-zinc-300"}`}>{r.verdict}</span> : <span className="text-zinc-600">—</span>}
                  </td>
                  <td className={`max-w-56 px-2 py-2 text-xs ${confidenceStyles[r.confidence]}`} title={r.confidenceNote ?? undefined}>
                    <span>{confidenceLabel[r.confidence]}</span>
                    {(r.confidence === "provisional" || r.confidence === "withheld") && r.confidenceNote && <div className="truncate text-[11px] text-zinc-500">{r.confidenceNote}</div>}
                  </td>
                  <td className={`px-2 py-2 text-right tabular-nums ${r.reportAgeDays != null && r.reportAgeDays > 30 ? "text-amber-400" : "text-zinc-300"}`} title={r.reportDate ?? undefined}>
                    {r.reportAgeDays == null ? "—" : `${r.reportAgeDays}d`}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-zinc-300" title={ms ? `As of ${ms.asOfDate}` : "Not in the Morningstar import"}>
                    {ms?.priceToFairValue != null ? ms.priceToFairValue.toFixed(2) : "—"}
                  </td>
                  <td className="px-2 py-2 text-right text-amber-300" title={ms ? `As of ${ms.asOfDate}` : "Not in the Morningstar import"}>
                    {ms?.starRating != null ? `${ms.starRating}★` : <span className="text-zinc-600">—</span>}
                  </td>
                </tr>
              );
            })}
            {visible.length === 0 && (
              <tr><td colSpan={11} className="px-3 py-6 text-center text-sm text-zinc-500">No instruments match these filters.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
