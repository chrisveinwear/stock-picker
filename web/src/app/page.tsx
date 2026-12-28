import { getDb } from "@/db";
import { watchlist, stockPicks, researchReports } from "@/db/schema";
import { desc } from "drizzle-orm";
import { loadPortfolioReport } from "@/lib/portfolio-report-loader";
import { dashboardPortfolio, type DashboardPortfolio, type Tile } from "@/lib/dashboard-portfolio";
import { alertCoverage, getResearchAlerts } from "@/lib/research-alerts";
import { checkAlerts } from "@/lib/alerts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import NewsDigestPanel from "@/components/NewsDigestPanel";
import Link from "next/link";

export const dynamic = "force-dynamic";

const verdictStyles: Record<string, string> = {
  buy: "bg-emerald-900 text-emerald-300",
  watch: "bg-amber-900 text-amber-300",
  avoid: "bg-red-900 text-red-300",
  hold: "bg-blue-900 text-blue-300",
};

function fmt(n: number) {
  return n.toLocaleString("en-AU", { maximumFractionDigits: 0 });
}

function pnlColour(pnl: number) {
  return pnl >= 0 ? "text-emerald-400" : "text-red-400";
}

/** "9 Dec 2026" for a date or ISO time. */
function asOfDate(iso: string) {
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

async function loadPortfolioTiles(): Promise<{ portfolio: DashboardPortfolio | null; portfolioError: string | null }> {
  try {
    return { portfolio: dashboardPortfolio(await loadPortfolioReport()), portfolioError: null };
  } catch (error) {
    return { portfolio: null, portfolioError: error instanceof Error ? error.message : String(error) };
  }
}

function PortfolioTile({ href, title, titleClass = "text-zinc-200", tile, sub, subWarn = false }: {
  href: string; title: string; titleClass?: string; tile: Tile; sub: string; subWarn?: boolean;
}) {
  return (
    <Link href={href} className="block">
      <div className="flex items-center justify-between gap-3 p-3 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-600 transition-colors">
        <div className="min-w-0">
          <p className={`text-sm font-medium ${titleClass}`}>{title}</p>
          <p className={`text-xs ${subWarn ? "text-amber-400" : "text-zinc-500"}`}>{sub}</p>
          {tile.unpriced.length > 0 && (
            <p className="text-xs text-amber-400">
              No price: {tile.unpriced.map(u => u.ticker).join(", ")} (not in the total)
            </p>
          )}
          {tile.stale.length > 0 && (
            <p className="text-xs text-amber-400">
              Old price: {tile.stale.map(s => `${s.ticker}${s.since ? ` since ${asOfDate(s.since)}` : ""}`).join(", ")}
            </p>
          )}
        </div>
        <div className="shrink-0 text-right">
          <p className={`text-sm font-semibold ${tile.staleValue > 0 ? "text-amber-300" : ""}`}>{tile.priced > 0 ? `$${fmt(tile.value)}` : "—"}</p>
          {tile.priced < tile.count && <p className="text-[11px] text-amber-400">{tile.priced} of {tile.count} priced</p>}
          {tile.pnlPct != null && (
            <p className={`text-xs ${pnlColour(tile.pnl)}`}>
              {tile.pnl >= 0 ? "+" : ""}{tile.pnlPct.toFixed(1)}%
            </p>
          )}
        </div>
      </div>
    </Link>
  );
}

export default async function DashboardPage() {
  const db = getDb();
  const allWatchItems = await db.select().from(watchlist);
  const recentReports = await db.select().from(researchReports).orderBy(desc(researchReports.createdAt)).limit(5);
  // Headline count = tickers covered (matches the /research page badge), not
  // the length of the 5-row "recent" preview query.
  const researchedTickers = new Set(
    (await db.select({ ticker: researchReports.ticker }).from(researchReports)).map((r) => r.ticker)
  ).size;
  const allPicks     = await db.select().from(stockPicks);
  const activePicks  = allPicks.filter(p => p.status === "bought");

  // ── Portfolio totals: the same report the Portfolio page uses ────────────
  // A position with no price is listed, not counted as zero; old prices are flagged.
  const { portfolio, portfolioError } = await loadPortfolioTiles();
  const household = portfolio?.household;
  const unpriced = portfolio ? [...portfolio.owner.total.unpriced, ...portfolio.maxwell.total.unpriced] : [];
  const stalePositions = portfolio ? [...portfolio.owner.total.stale, ...portfolio.maxwell.total.stale] : [];
  const superAsOf = portfolio?.superPrice.map(p => p.asOf).filter((d): d is string => !!d).sort()[0] ?? null;
  const superAge = !portfolio?.superPrice.length ? null
    : superAsOf ? `as of ${asOfDate(superAsOf)}${portfolio.superPrice.some(p => p.stale) ? " (stale)" : ""}`
    : "has no date (stale)";

  // Buy/sell zones from the same source as the Action Alerts page: the latest
  // research report's thresholds with commodity-aware pricing (lib/research-alerts).
  // The old dashboard-local check compared live quotes to the watchlist's
  // targetBuyPrice — a seed frozen at first-report time (CSL's was $244 against
  // a current buy-below of $98) — and equity-quoted commodities like OIL.
  const watchValues = new Map<string, string>();
  let buyZoneItems: string[] = [];
  let sellZoneItems: string[] = [];
  let coverage: ReturnType<typeof alertCoverage> | null = null;
  const provisional = new Set<string>();
  try {
    const zones = await getResearchAlerts();
    coverage = alertCoverage(zones);
    for (const zone of zones) if (zone.thresholdConfidence === "provisional") provisional.add(zone.ticker);
    // Opening the dashboard records any zone change in the inbox. Only transitions are
    // written, so repeated visits add nothing while a name stays where it is.
    try { await checkAlerts(zones); } catch (error) { console.error("[alerts] could not record zone changes:", error); }
    for (const zone of zones) {
      if (zone.fairValue == null) continue;
      const label = zone.fairValueBasis === "legacy range" ? "Legacy reference" : zone.fairValueBasis === "manual" ? "Manual value" : "Fair value";
      watchValues.set(zone.ticker,`${label} A$${zone.fairValue.toFixed(2)}`);
    }
    buyZoneItems = zones.filter(a => a.alertEnabled && a.zone === "buy").map(a => a.ticker);
    sellZoneItems = zones.filter(a => a.alertEnabled && a.zone === "sell").map(a => a.ticker);
  } catch {}
  const buyZoneCount = buyZoneItems.length;
  const alertCount = buyZoneItems.length + sellZoneItems.length;
  const zoneNames = (tickers: string[]) => tickers.map(t => provisional.has(t) ? `${t} (provisional)` : t).join(", ");

  return (
    <div className="space-y-8 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold">Dashboard</h1>
        <p className="text-zinc-400 text-sm mt-1">
          All portfolios · AUD
          {household && ` · ${household.priced} of ${household.count} positions priced`}
          {portfolio?.pricesAsOf.newest && ` · prices as of ${asOfDate(portfolio.pricesAsOf.newest)}`}
        </p>
      </div>

      {(unpriced.length > 0 || stalePositions.length > 0) && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
          {unpriced.length > 0 && (
            <p>
              {unpriced.length} position{unpriced.length === 1 ? " has" : "s have"} no price and {unpriced.length === 1 ? "is" : "are"} left out of the totals:{" "}
              {unpriced.map(u => `${u.ticker}${u.costBase ? ` (cost $${fmt(u.costBase)})` : ""}`).join(", ")}.
            </p>
          )}
          {stalePositions.length > 0 && household && (
            <p>
              ${fmt(household.staleValue)} of the total is valued at old prices:{" "}
              {stalePositions.map(s => `${s.ticker}${s.since ? ` since ${asOfDate(s.since)}` : ""}`).join(", ")}.
            </p>
          )}
        </div>
      )}

      {buyZoneCount > 0 && (
        <Link href="/watchlist">
          <div className="rounded-lg border border-emerald-700 bg-emerald-950/40 p-4 hover:bg-emerald-950/60 transition-colors">
            <p className="text-emerald-400 font-semibold text-sm">
              🟢 {buyZoneCount} in buy zone ({zoneNames(buyZoneItems)}) — check Action Alerts
            </p>
          </div>
        </Link>
      )}

      {sellZoneItems.length > 0 && (
        <Link href="/watchlist">
          <div className="rounded-lg border border-red-800 bg-red-950/30 p-4 hover:bg-red-950/50 transition-colors">
            <p className="text-red-400 font-semibold text-sm">
              🔴 {sellZoneItems.length} in sell zone ({zoneNames(sellZoneItems)}) — check Action Alerts
            </p>
          </div>
        </Link>
      )}

      {coverage && (
        <p className="text-xs text-zinc-400">
          {coverage.live} of {coverage.total} tracked {coverage.total === 1 ? "name has" : "names have"} live thresholds
          {coverage.provisional > 0 && ` (${coverage.provisional} provisional)`}.
          {coverage.live < coverage.total && (
            <> <Link href="/watchlist" className="underline hover:text-zinc-200">See which are missing</Link>.</>
          )}
        </p>
      )}

      {/* ── Grand total ──────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card className="bg-zinc-900 border-zinc-800 col-span-1">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs text-zinc-400 font-medium uppercase tracking-wide">Total Value — All Portfolios</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-bold">{household && household.priced > 0 ? `$${fmt(household.value)}` : "—"}</p>
            {household && household.pnlPct != null && household.pnl !== 0 && (
              <p className={`text-sm mt-1 ${pnlColour(household.pnl)}`}>
                {household.pnl >= 0 ? "+" : "−"}${fmt(Math.abs(household.pnl))} ({household.pnlPct >= 0 ? "+" : ""}{household.pnlPct.toFixed(1)}%) unrealised
              </p>
            )}
            {household && household.priced < household.count && (
              <p className="text-xs mt-1 text-amber-400">{household.priced} of {household.count} positions priced</p>
            )}
            {household && household.staleValue > 0 && (
              <p className="text-xs mt-1 text-amber-400">${fmt(household.staleValue)} on old prices</p>
            )}
          </CardContent>
        </Card>

        <Card className="bg-zinc-900 border-zinc-800">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs text-zinc-400 font-medium uppercase tracking-wide">Watchlist</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-bold">{allWatchItems.length}</p>
            <p className={`text-sm mt-1 ${buyZoneCount > 0 ? "text-emerald-400" : "text-zinc-500"}`}>
              {buyZoneCount} in buy zone
            </p>
          </CardContent>
        </Card>

        <Card className="bg-zinc-900 border-zinc-800">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs text-zinc-400 font-medium uppercase tracking-wide">Research Reports</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-bold">{researchedTickers}</p>
            <p className="text-sm mt-1 text-zinc-500">
              {recentReports[0] ? `Last: ${recentReports[0].ticker}` : "None yet"}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* ── Per-portfolio breakdown ──────────────────────────────────────── */}
      {!portfolio ? (
        <p role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200">
          Portfolio figures could not be loaded{portfolioError ? ` (${portfolioError})` : ""}. <Link href="/portfolio" className="underline">Open the portfolio page</Link>.
        </p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {([["owner", "My Portfolio"], ["maxwell", "Maxwell's Portfolio"]] as const).map(([scope, heading]) => {
            const s = portfolio[scope];
            return (
              <div key={scope} className="space-y-3">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
                  <h2 className="font-semibold text-zinc-100">{heading}</h2>
                  {s.total.priced > 0 && (
                    <span className="text-sm text-zinc-400">
                      <span className="font-medium text-zinc-100">${fmt(s.total.value)}</span>
                      {s.total.pnlPct != null && (
                        <span className={`ml-2 text-xs ${pnlColour(s.total.pnl)}`}>
                          {s.total.pnl >= 0 ? "+" : ""}{s.total.pnlPct.toFixed(1)}%
                        </span>
                      )}
                    </span>
                  )}
                </div>
                {s.total.count > 0 && (
                  <p className="text-xs text-zinc-500 px-1">
                    {s.total.priced} of {s.total.count} positions priced
                    {s.total.staleValue > 0 && <span className="text-amber-400"> · ${fmt(s.total.staleValue)} on old prices</span>}
                  </p>
                )}
                {s.byClass.shares.count > 0 && (
                  <PortfolioTile href="/portfolio" title="Equities" tile={s.byClass.shares}
                    sub={`${s.byClass.shares.count} holding${s.byClass.shares.count !== 1 ? "s" : ""}${scope === "owner" ? ` · ${activePicks.length} active picks` : ""}`} />
                )}
                {s.byClass.super.count > 0 && (
                  <PortfolioTile href="/portfolio" title="Superannuation" tile={s.byClass.super}
                    sub={`${s.byClass.super.count} fund${s.byClass.super.count !== 1 ? "s" : ""}${superAge ? ` · unit price ${superAge}` : ""}`}
                    subWarn={portfolio.superPrice.some(p => p.stale)} />
                )}
                {s.byClass.metals.count > 0 && (
                  <PortfolioTile href="/metals" title="◆ Metals" titleClass="text-amber-400" tile={s.byClass.metals}
                    sub={`${s.byClass.metals.units.toFixed(4)} oz · ${s.byClass.metals.names.join(", ")}`} />
                )}
                {s.total.count === 0 && <p className="text-zinc-500 text-sm px-1">No holdings yet.</p>}
              </div>
            );
          })}
        </div>
      )}

      {/* ── Investment Pipeline ──────────────────────────────────────────── */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-semibold text-zinc-100">Investment Pipeline</h2>
          <span className="text-xs text-zinc-500">Watchlist → Buy Zone → Action Alerts</span>
        </div>
        <div className="flex flex-col items-stretch gap-2 sm:flex-row">

          {/* Stage 1 — Watchlist */}
          <Link href="/picks" className="flex-1 block">
            <div className="h-full rounded-lg bg-zinc-900 border border-zinc-700 p-4 hover:border-zinc-500 transition-colors">
              <p className="text-xs text-zinc-500 uppercase tracking-wide font-medium mb-2">👁 Watchlist</p>
              <p className="text-3xl font-bold">{allWatchItems.length}</p>
              <p className="text-xs text-zinc-500 mt-1">stocks monitoring</p>
            </div>
          </Link>

          {/* Arrow */}
          <div className="hidden items-center text-zinc-600 text-xl px-1 shrink-0 sm:flex">→</div>

          {/* Stage 2 — Buy Zone */}
          <Link href="/watchlist" className="flex-1 block">
            <div className={`h-full rounded-lg border p-4 transition-colors ${buyZoneCount > 0 ? "bg-emerald-950/40 border-emerald-700 hover:border-emerald-500" : "bg-zinc-900 border-zinc-700 hover:border-zinc-500"}`}>
              <p className={`text-xs uppercase tracking-wide font-medium mb-2 ${buyZoneCount > 0 ? "text-emerald-400" : "text-zinc-500"}`}>🟢 Buy Zone</p>
              <p className="text-3xl font-bold">{buyZoneCount}</p>
              <p className={`text-xs mt-1 ${buyZoneCount > 0 ? "text-emerald-500" : "text-zinc-500"}`}>
                {buyZoneCount > 0 ? "at or below buy price" : "none at buy price"}
              </p>
            </div>
          </Link>

          {/* Arrow */}
          <div className="hidden items-center text-zinc-600 text-xl px-1 shrink-0 sm:flex">→</div>

          {/* Stage 3 — Action Alerts: live in-zone count from the same source as
              the Action Alerts page (was the unrelated manual stock_picks count) */}
          <Link href="/watchlist" className="flex-1 block">
            <div className={`h-full rounded-lg border p-4 transition-colors ${alertCount > 0 ? "bg-amber-950/30 border-amber-700 hover:border-amber-500" : "bg-zinc-900 border-zinc-700 hover:border-zinc-500"}`}>
              <p className={`text-xs uppercase tracking-wide font-medium mb-2 ${alertCount > 0 ? "text-amber-400" : "text-zinc-500"}`}>🔔 Action Alerts</p>
              <p className="text-3xl font-bold">{alertCount}</p>
              <p className={`text-xs mt-1 ${alertCount > 0 ? "text-amber-500" : "text-zinc-500"}`}>
                {buyZoneItems.length} buy · {sellZoneItems.length} sell
              </p>
            </div>
          </Link>

        </div>
      </div>

      {/* ── Portfolio News Digest ────────────────────────────────────────── */}
      <NewsDigestPanel />

      {/* ── Research & Recent Watchlist ──────────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card className="bg-zinc-900 border-zinc-800">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-sm">Recent Research</CardTitle>
            <Link href="/research" className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">View all →</Link>
          </CardHeader>
          <CardContent>
            {recentReports.length === 0 ? (
              <p className="text-zinc-500 text-sm">No reports yet. Ask Claude to analyse a stock.</p>
            ) : (
              <div className="space-y-1">
                {recentReports.map((r) => (
                  <Link key={r.id} href={`/research/${encodeURIComponent(r.ticker)}`} className="flex items-center justify-between p-2 rounded hover:bg-zinc-800 transition-colors">
                    <div>
                      <span className="font-medium text-sm">{r.ticker}</span>
                      {r.companyName && <span className="text-zinc-500 text-xs ml-2">{r.companyName}</span>}
                    </div>
                    <div className="flex items-center gap-2">
                      {r.verdict && <Badge className={`text-xs capitalize ${verdictStyles[r.verdict] ?? "bg-zinc-700 text-zinc-300"}`}>{r.verdict}</Badge>}
                      <span className="text-zinc-500 text-xs">{r.reportDate}</span>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="bg-zinc-900 border-zinc-800">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-sm">Watchlist</CardTitle>
            <Link href="/picks" className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">View all →</Link>
          </CardHeader>
          <CardContent>
            {allWatchItems.length === 0 ? (
              <p className="text-zinc-500 text-sm">No watchlist stocks yet.</p>
            ) : (
              <div className="space-y-1">
                {allWatchItems.slice(0, 6).map((w) => (
                  <Link key={w.id} href="/picks"className="flex items-center justify-between p-2 rounded hover:bg-zinc-800 transition-colors">
                    <div>
                      <span className="font-medium text-sm">{w.ticker}</span>
                      {w.companyName && <span className="text-zinc-500 text-xs ml-2">{w.companyName}</span>}
                    </div>
                    {watchValues.has(w.ticker) && <span className="text-zinc-400 text-xs">{watchValues.get(w.ticker)}</span>}
                  </Link>
                ))}
                {allWatchItems.length > 6 && <p className="text-zinc-500 text-xs pt-1">+{allWatchItems.length - 6} more</p>}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
