import Link from "next/link";
import type { ReactNode } from "react";
import { getResearchAlerts } from "@/lib/research-alerts";
import { FAIR_VALUE_GAP_FLAG, fairValueGap, latestScreen, latestStocksByTicker, recentResearch } from "@/lib/morningstar-capture";

export const dynamic = "force-dynamic";

const money = (v: number | null | undefined) => v == null ? "—" : `A$${v.toFixed(2)}`;
const pct = (v: number | null | undefined, dp = 0) => v == null ? "—" : `${(v * 100).toFixed(dp)}%`;
const day = (iso: string | null | undefined) => iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—";
const starText = (n: number | null | undefined) => n ? "★".repeat(n) : "—";
const research = (t: string) => <Link href={`/research/${encodeURIComponent(t)}`} className="font-medium text-zinc-100 hover:underline">{t.replace(/\.AX$/, "")}</Link>;

function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="font-semibold text-zinc-100">{title}</h2>
        {note && <span className="text-xs text-zinc-500">{note}</span>}
      </div>
      {children}
    </section>
  );
}

export default async function MorningstarPage() {
  const [tracked, stocks, screen, notes] = await Promise.all([
    getResearchAlerts().catch(() => []), latestStocksByTicker(), latestScreen(), recentResearch(30),
  ]);
  const screenBy = new Map(screen.rows.map(r => [r.ticker, r]));
  const trackedSet = new Set(tracked.map(t => t.ticker));
  const equities = tracked.filter(t => !t.isCommodity);

  const rows = equities.map(t => {
    const st = stocks.get(t.ticker);
    const sc = screenBy.get(t.ticker);
    const gap = fairValueGap(t.fairValue, st?.fairValue);
    return { t, st, sc, gap };
  }).sort((a, b) => Math.abs(b.gap ?? 0) - Math.abs(a.gap ?? 0));
  const notCaptured = rows.filter(r => !r.st && r.sc).map(r => r.t.ticker);
  const uncovered = rows.filter(r => !r.st && !r.sc).map(r => r.t.ticker);

  const cheap = screen.rows
    .filter(r => (r.stars ?? 0) >= 4 && r.priceToFairValue != null)
    .sort((a, b) => a.priceToFairValue! - b.priceToFairValue!);

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Morningstar</h1>
        <p className="text-sm text-zinc-400">
          Analyst fair values, ratings and notes from Morningstar Investor, read in the browser pane on request.
          Screener {screen.asOf ? `captured ${day(screen.asOf)}` : "not captured yet"}.
          {" "}To refresh, ask Claude to “run the Morningstar capture” while you are signed in.
        </p>
      </div>

      <Section title="Our fair value against Morningstar's" note={`Flagged when the gap is over ${pct(FAIR_VALUE_GAP_FLAG)}`}>
        {!rows.length ? <p className="text-sm text-zinc-500">No tracked stocks.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="ms-compare">
              <thead className="text-left text-xs text-zinc-500">
                <tr>
                  <th className="py-1 pr-3">Stock</th><th className="pr-3 text-right">Our FV</th><th className="pr-3 text-right">M* FV</th>
                  <th className="pr-3 text-right">Gap</th><th className="pr-3 text-right">M* P/FV</th><th className="pr-3">Stars</th><th className="pr-3">Moat</th>
                  <th className="pr-3">Uncertainty</th><th className="pr-3 text-right">M* CoE</th><th className="pr-3">Last note</th><th>Captured</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ t, st, sc, gap }) => (
                  <tr key={t.ticker} className="border-t border-zinc-800">
                    <td className="py-1 pr-3">{research(t.ticker)}{t.held && <span className="ml-1 text-xs text-zinc-500">held</span>}</td>
                    <td className="pr-3 text-right">{money(t.fairValue)}</td>
                    <td className="pr-3 text-right">{money(st?.fairValue)}</td>
                    <td className={`pr-3 text-right ${gap != null && Math.abs(gap) > FAIR_VALUE_GAP_FLAG ? "font-medium text-amber-300" : ""}`}>{gap == null ? "—" : `${gap > 0 ? "+" : ""}${pct(gap)}`}</td>
                    <td className="pr-3 text-right">{sc?.priceToFairValue?.toFixed(2) ?? "—"}</td>
                    <td className="pr-3">{starText(st?.stars ?? sc?.stars)}</td>
                    <td className="pr-3">{st?.moat ?? sc?.moat ?? "—"}</td>
                    <td className="pr-3">{st?.uncertainty ?? sc?.uncertainty ?? "—"}</td>
                    <td className="pr-3 text-right">{pct(st?.costOfEquity, 1)}</td>
                    <td className="pr-3 text-xs text-zinc-400">{st?.latestNoteDate ? day(st.latestNoteDate) : "—"}</td>
                    <td className="text-xs text-zinc-500">{st ? day(st.asOf) : sc ? "screener only" : "not covered"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {notCaptured.length > 0 && <p className="text-xs text-zinc-500">No stock-page capture yet for {notCaptured.join(", ")}: only the screener&apos;s ratio is shown.</p>}
        {uncovered.length > 0 && <p className="text-xs text-zinc-500">Morningstar&apos;s analysts do not cover {uncovered.join(", ")}.</p>}
      </Section>

      <Section title="4 and 5 star stocks" note={`${cheap.length} of ${screen.rows.length} covered, cheapest to fair value first`}>
        {!cheap.length ? <p className="text-sm text-zinc-500">No screener capture yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-zinc-500">
                <tr>
                  <th className="py-1 pr-3">Stock</th><th className="pr-3">Stars</th><th className="pr-3 text-right">P/FV</th><th className="pr-3">Moat</th>
                  <th className="pr-3">Uncertainty</th><th className="pr-3 text-right">P/E</th><th className="pr-3 text-right">ROE</th>
                  <th className="pr-3 text-right">D/E</th><th className="pr-3 text-right">Yield</th><th className="text-right">Franked</th>
                </tr>
              </thead>
              <tbody>
                {cheap.map(r => (
                  <tr key={r.ticker} className="border-t border-zinc-800">
                    <td className="py-1 pr-3">
                      <span className="font-medium text-zinc-100">{r.ticker.replace(/\.AX$/, "")}</span>
                      <span className="ml-2 text-xs text-zinc-500">{r.name}</span>
                      {trackedSet.has(r.ticker) && <span className="ml-1 text-xs text-emerald-400">tracked</span>}
                    </td>
                    <td className="pr-3">{starText(r.stars)}</td>
                    <td className="pr-3 text-right">{r.priceToFairValue?.toFixed(2)}</td>
                    <td className="pr-3">{r.moat ?? "—"}</td>
                    <td className="pr-3">{r.uncertainty ?? "—"}</td>
                    <td className="pr-3 text-right">{r.pe?.toFixed(1) ?? "—"}</td>
                    <td className="pr-3 text-right">{pct(r.roe)}</td>
                    <td className="pr-3 text-right">{r.debtToEquity?.toFixed(2) ?? "—"}</td>
                    <td className="pr-3 text-right">{pct(r.dividendYield, 1)}</td>
                    <td className="text-right">{pct(r.frankingPct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Latest analyst notes" note={notes.length ? `${notes.length} most recent` : undefined}>
        {!notes.length ? <p className="text-sm text-zinc-500">No research list captured yet.</p> : (
          <ul className="space-y-1 text-sm">
            {notes.map(n => (
              <li key={n.id} className="flex flex-wrap gap-x-2">
                <span className="w-24 text-xs text-zinc-500">{day(n.date)}</span>
                {trackedSet.has(n.ticker) ? research(n.ticker) : <span className="font-medium text-zinc-300">{n.ticker.replace(/\.AX$/, "")}</span>}
                <span className="text-zinc-300">{n.title}</span>
                {n.analyst && <span className="text-xs text-zinc-500">{n.analyst}</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
