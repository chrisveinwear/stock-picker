import { Card, CardContent } from "@/components/ui/card";
import {
  FAIR_VALUE_GAP_FLAG, fairValueGap, latestMorningstarForecast, latestMorningstarStock, latestScreen, recentResearch,
} from "@/lib/morningstar-capture";

const money = (v: number | null | undefined) => v == null ? "—" : `A$${v.toFixed(2)}`;
const pct = (v: number | null | undefined, dp = 1) => v == null ? "—" : `${(v * 100).toFixed(dp)}%`;
const day = (iso: string | null | undefined) => iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—";

/** Morningstar's analyst view beside ours: read from the latest browser capture, never fetched here. */
export default async function MorningstarCard({ ticker, ourFairValue, ourCostOfEquity }: {
  ticker: string; ourFairValue: number | null; ourCostOfEquity?: number | null;
}) {
  const stock = await latestMorningstarStock(ticker);
  const forecast = await latestMorningstarForecast(ticker);
  const notes = await recentResearch(5, ticker);
  const screenRow = stock ? null : (await latestScreen()).rows.find(r => r.ticker === ticker) ?? null;
  if (!stock && !screenRow && !notes.length) return null;

  const gap = fairValueGap(ourFairValue, stock?.fairValue);
  const stars = stock?.stars ?? screenRow?.stars ?? null;

  return (
    <Card className="bg-zinc-900 border-zinc-800" data-testid="morningstar-card">
      <CardContent className="pt-5 pb-4 space-y-3 text-sm">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-xs text-zinc-400 uppercase tracking-wider font-medium">Morningstar analyst view</p>
          <span className="text-xs text-zinc-500">
            {stock ? `Captured ${day(stock.asOf)}${stock.latestNoteDate ? ` · last note ${day(stock.latestNoteDate)}` : ""}` : `Screener only · ${day(screenRow?.asOf)}`}
          </span>
        </div>

        {stock ? (
          <div className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
            <div><span className="text-zinc-500">Fair value</span> <span className="font-medium text-zinc-100">{money(stock.fairValue)}</span></div>
            <div><span className="text-zinc-500">Price/FV</span> {stock.fairValue && stock.closePrice ? (stock.closePrice / stock.fairValue).toFixed(2) : "—"}</div>
            <div><span className="text-zinc-500">Stars</span> {stars ? "★".repeat(stars) : "—"}</div>
            <div><span className="text-zinc-500">Moat</span> {stock.moat ?? "—"}</div>
            <div><span className="text-zinc-500">Uncertainty</span> {stock.uncertainty ?? "—"}</div>
            <div><span className="text-zinc-500">Capital allocation</span> {stock.capitalAllocation ?? "—"}</div>
            <div><span className="text-zinc-500">5★ below</span> {money(stock.fiveStarPrice)}</div>
            <div><span className="text-zinc-500">1★ above</span> {money(stock.oneStarPrice)}</div>
          </div>
        ) : screenRow && (
          <div className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
            <div><span className="text-zinc-500">Price/FV</span> {screenRow.priceToFairValue?.toFixed(2) ?? "—"}</div>
            <div><span className="text-zinc-500">Stars</span> {stars ? "★".repeat(stars) : "—"}</div>
            <div><span className="text-zinc-500">Moat</span> {screenRow.moat ?? "—"}</div>
            <div><span className="text-zinc-500">Uncertainty</span> {screenRow.uncertainty ?? "—"}</div>
          </div>
        )}

        {stock && (
          <p className={gap != null && Math.abs(gap) > FAIR_VALUE_GAP_FLAG ? "text-amber-300" : "text-zinc-400"} data-testid="morningstar-gap">
            {gap == null
              ? "No model fair value to compare."
              : `Our model ${money(ourFairValue)} is ${Math.abs(gap * 100).toFixed(0)}% ${gap < 0 ? "below" : "above"} Morningstar's ${money(stock.fairValue)}.`}
            {gap != null && Math.abs(gap) > FAIR_VALUE_GAP_FLAG && " Worth checking which assumptions differ."}
            {stock.costOfEquity != null && ` Morningstar's stated cost of equity is ${pct(stock.costOfEquity)}${ourCostOfEquity != null ? `; ours is ${pct(ourCostOfEquity)}` : ""}.`}
          </p>
        )}

        {stock?.analysis.length ? (
          <div className="space-y-1">
            {stock.analysis.map(b => (
              <details key={b.kind} className="rounded border border-zinc-800 px-3 py-1.5">
                <summary className="cursor-pointer text-zinc-200">
                  {b.kind === b.title ? b.kind : <>{b.kind}: <span className="text-zinc-400">{b.title}</span></>}
                  {b.rating && <span className="ml-2 text-xs text-zinc-500">{b.rating}</span>}
                  {b.date && <span className="ml-2 text-xs text-zinc-500">{day(b.date)}{b.author ? ` · ${b.author}` : ""}</span>}
                </summary>
                <p className="mt-2 whitespace-pre-line text-zinc-300">{b.text}</p>
              </details>
            ))}
          </div>
        ) : null}

        {forecast && forecast.tables.length > 0 && (
          <details className="rounded border border-zinc-800 px-3 py-1.5">
            <summary className="cursor-pointer text-zinc-200">Morningstar estimates <span className="text-xs text-zinc-500">as of {day(forecast.estimatesAsOf)} · Morningstar&apos;s own, not consensus</span></summary>
            {forecast.tables.map((t, i) => (
              <table key={i} className="mt-2 w-full text-xs">
                <tbody>
                  {t.filter(r => r.some(c => c.trim())).map((r, j) => (
                    <tr key={j} className={j <= 1 ? "text-zinc-500" : "text-zinc-300"}>
                      {r.map((c, k) => <td key={k} className={k ? "px-2 text-right" : "pr-2"}>{c}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
          </details>
        )}

        {notes.length > 0 && (
          <ul className="space-y-0.5 text-xs text-zinc-400">
            {notes.map(n => <li key={n.id}>{day(n.date)} · {n.title}{n.analyst ? ` · ${n.analyst}` : ""}</li>)}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
