/**
 * Dashboard tiles built from the portfolio report (loadPortfolioReport), so the
 * dashboard and the Portfolio page agree. A position with no price is listed,
 * never counted as zero; a position valued at an old price is counted and flagged.
 */
import type { AssetClass, PortfolioReport, ReportRow, Scope } from "./portfolio-report";

export type Tile = {
  count: number;
  priced: number;
  value: number;
  /** Cost of the priced positions that have a cost base, so value − cost is a like-for-like gain. */
  cost: number;
  pnl: number;
  pnlPct: number | null;
  staleValue: number;
  unpriced: { ticker: string; costBase: number | null }[];
  stale: { ticker: string; since: string | null }[];
  units: number;
  names: string[];
};

export type ScopeTiles = {
  label: string;
  total: Tile;
  byClass: Record<AssetClass, Tile>;
};

export type DashboardPortfolio = {
  owner: ScopeTiles;
  maxwell: ScopeTiles;
  household: { value: number; staleValue: number; cost: number; pnl: number; pnlPct: number | null; priced: number; count: number };
  pricesAsOf: PortfolioReport["pricesAsOf"];
  /** The super fund unit price: when it was set and whether it is older than the report allows (14 days). */
  superPrice: { ticker: string; asOf: string | null; stale: boolean }[];
};

function tile(rows: ReportRow[]): Tile {
  let value = 0, cost = 0, staleValue = 0, priced = 0, units = 0;
  const unpriced: Tile["unpriced"] = [];
  const stale: Tile["stale"] = [];
  for (const r of rows) {
    units += r.units;
    if (r.value == null || r.priceStatus === "unpriced") {
      unpriced.push({ ticker: r.ticker, costBase: r.costBase });
      continue;
    }
    priced++;
    value += r.value;
    if (r.stale) { staleValue += r.value; stale.push({ ticker: r.ticker, since: r.priceAsOf }); }
    if (r.costBase != null && r.costBase > 0) cost += r.costBase;
  }
  const comparable = rows.filter(r => r.value != null && r.priceStatus !== "unpriced" && r.costBase != null && r.costBase > 0)
    .reduce((sum, r) => sum + (r.value as number), 0);
  const pnl = comparable - cost;
  return {
    count: rows.length, priced, value, cost, pnl, pnlPct: cost > 0 ? (pnl / cost) * 100 : null,
    staleValue, unpriced, stale, units, names: [...new Set(rows.map(r => r.name ?? r.ticker))],
  };
}

const CLASSES: AssetClass[] = ["shares", "super", "metals"];

function scopeTiles(report: PortfolioReport, scope: Scope): ScopeTiles {
  const rows = report.rows.filter(r => r.scope === scope);
  return {
    label: report.scopes.find(s => s.scope === scope)?.label ?? scope,
    total: tile(rows),
    byClass: Object.fromEntries(CLASSES.map(c => [c, tile(rows.filter(r => r.assetClass === c))])) as Record<AssetClass, Tile>,
  };
}

export function dashboardPortfolio(report: PortfolioReport): DashboardPortfolio {
  const owner = scopeTiles(report, "owner");
  const maxwell = scopeTiles(report, "maxwell");
  const all = tile(report.rows);
  return {
    owner, maxwell,
    household: { value: all.value, staleValue: all.staleValue, cost: all.cost, pnl: all.pnl, pnlPct: all.pnlPct, priced: all.priced, count: all.count },
    pricesAsOf: report.pricesAsOf,
    superPrice: report.rows.filter(r => r.assetClass === "super")
      .map(r => ({ ticker: r.ticker, asOf: r.priceAsOf, stale: r.stale })),
  };
}

/** "3 of 5 priced", or null when everything is priced. */
export function pricedNote(t: Pick<Tile, "priced" | "count">): string | null {
  return t.priced < t.count ? `${t.priced} of ${t.count} priced` : null;
}
