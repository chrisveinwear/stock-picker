/**
 * Distance to entry: for every instrument with a current report, how far the
 * price must fall before it is a buy. Thresholds come from getResearchAlerts()
 * when it returns one; otherwise entry is fair value less the 30% house margin.
 * This module only shapes data handed to it, so it has no I/O of its own.
 */
import { marginOfSafetyPct } from "../mos";
import type { ReportFrontmatter } from "../report-store";
import type { ResearchAlert } from "../research-alerts";
import { trackedSymbol } from "../tracked-symbol";

export const HOUSE_MARGIN = 0.3;

/**
 * verified / provisional: the model's buy threshold, with or without every eligibility check passed.
 * manual: the owner's own target. withheld: the model published no threshold, so entry is fair value less 30%.
 */
export type EntryConfidence = "verified" | "provisional" | "manual" | "withheld" | "legacy range" | "unchecked" | "no fair value";
export type ThresholdConfidence = "verified" | "provisional" | "manual";
export type EntryThreshold = { buyBelow: number | null; confidence: ThresholdConfidence | null; note: string | null; withheldReason: string | null };
export type EntryRow = {
  /** Shown in full, so OIL (crude oil) and OIL.AX (Optiscan) stay distinct. */
  ticker: string;
  kind: "equity" | "commodity";
  companyName: string | null;
  verdict: string | null;
  reportDate: string | null;
  reportAgeDays: number | null;
  price: number | null;
  priceBasis: "live" | "report" | null;
  fairValue: number | null;
  marginOfSafetyPct: number | null;
  entryPrice: number | null;
  entryBasis: "model threshold" | "manual target" | "fair value less 30%" | null;
  /** % the price must fall to reach entry. Zero or negative means it is already there. */
  fallToEntryPct: number | null;
  confidence: EntryConfidence;
  confidenceNote: string | null;
  onWatchlist: boolean;
};

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

export function daysBetween(isoDate: string | null | undefined, today: Date): number | null {
  const at = isoDate ? Date.parse(isoDate.slice(0, 10) + "T00:00:00Z") : NaN;
  return Number.isFinite(at) ? Math.max(0, Math.floor((today.getTime() - at) / 86_400_000)) : null;
}

export function entryRow(input: {
  ticker: string; companyName?: string | null; verdict?: string | null; reportDate?: string | null;
  kind?: "equity" | "commodity";
  price: number | null; priceBasis: "live" | "report" | null;
  fairValue: number | null; fairValueBasis?: string | null;
  /** Buy threshold decided by the alerts code, if it returned one. */
  buyBelow?: number | null;
  /** How far that threshold can be trusted; ResearchAlert.thresholdConfidence. */
  thresholdConfidence?: ThresholdConfidence | null;
  /** Failed eligibility checks for a provisional threshold; ResearchAlert.thresholdNote. */
  thresholdNote?: string | null;
  thresholdWithheldReason?: string | null;
  onWatchlist: boolean; today: Date;
}): EntryRow {
  const fairValue = positive(input.fairValue) ? input.fairValue : null;
  const price = positive(input.price) ? input.price : null;
  const threshold = positive(input.buyBelow) ? input.buyBelow : null;
  const entryPrice = threshold ?? (fairValue != null ? fairValue * (1 - HOUSE_MARGIN) : null);
  const withheld = input.thresholdWithheldReason?.trim() || null;
  const kind = input.kind ?? (input.ticker.includes(".") ? "equity" : "commodity");
  const [confidence, confidenceNote]: [EntryConfidence, string | null] =
    threshold != null
      ? input.thresholdConfidence === "manual" ? ["manual", "Your own target price on the watch list."]
      : input.thresholdConfidence === "verified" ? ["verified", "The valuation model passed every eligibility check."]
      : ["provisional", input.thresholdNote?.trim() || "The model did not pass every eligibility check."]
    : fairValue == null ? ["no fair value", "The report publishes no fair value in AUD."]
    : withheld ? ["withheld", withheld]
    : input.fairValueBasis === "legacy range" ? ["legacy range", "Midpoint of an older narrative report's range, not a model value."]
    : ["unchecked", "No buy threshold was returned for this report."];
  return {
    ticker: input.ticker, kind,
    companyName: input.companyName ?? null, verdict: input.verdict ?? null,
    reportDate: input.reportDate ?? null, reportAgeDays: daysBetween(input.reportDate, input.today),
    price, priceBasis: price == null ? null : input.priceBasis,
    fairValue, marginOfSafetyPct: marginOfSafetyPct(fairValue, price),
    entryPrice,
    entryBasis: entryPrice == null ? null
      : threshold == null ? "fair value less 30%"
      : input.thresholdConfidence === "manual" ? "manual target" : "model threshold",
    fallToEntryPct: entryPrice != null && price != null ? (1 - entryPrice / price) * 100 : null,
    confidence, confidenceNote, onWatchlist: input.onWatchlist,
  };
}

export type ReportRef = { ticker: string; date: string; frontmatter: ReportFrontmatter };
type Amounts = { fairValue: number | null; fairValueBasis: string | null; spot: number | null };

/**
 * One row per instrument with a current report. Delisted or renamed tickers
 * are skipped, as is a bare legacy code when the same company has a ".AX" report.
 */
export async function buildEntryRows(args: {
  reports: ReportRef[];
  alerts: ResearchAlert[];
  amounts: (fm: ReportFrontmatter, date: string) => Promise<Amounts>;
  /** Live AUD price for an equity, or null. */
  livePrice: (ticker: string) => Promise<number | null>;
  /**
   * Threshold decision for a report the alerts code does not cover (not on the
   * watch list and not held). Without it such rows fall back to fair value less 30%.
   */
  threshold?: (ticker: string, fm: ReportFrontmatter) => EntryThreshold | null;
  today: Date;
}): Promise<EntryRow[]> {
  const alerts = new Map(args.alerts.map(a => [a.ticker, a]));
  const tickers = new Set(args.reports.map(r => r.ticker));
  const rows = await Promise.all(args.reports.map(async ({ ticker, date, frontmatter: fm }) => {
    if (trackedSymbol(ticker) !== ticker) return null;
    if (!ticker.includes(".") && !fm.commodity && tickers.has(`${ticker}.AX`)) return null;
    const alert = alerts.get(ticker);
    const kind = fm.commodity ? "commodity" as const : "equity" as const;
    const decided: EntryThreshold | null = alert
      ? { buyBelow: alert.buyBelow, confidence: alert.thresholdConfidence, note: alert.thresholdNote, withheldReason: alert.thresholdWithheldReason }
      : args.threshold?.(ticker, fm) ?? null;
    const base = {
      ticker, kind,
      companyName: alert?.companyName ?? fm.companyName ?? fm.company ?? (fm.commodity ? commodityName(String(fm.commodity)) : null),
      verdict: fm.verdict ?? alert?.verdict ?? null, reportDate: fm.reportDate ?? fm.date ?? date,
      buyBelow: decided?.buyBelow ?? null,
      thresholdConfidence: decided?.confidence ?? null,
      thresholdNote: decided?.note ?? null,
      thresholdWithheldReason: decided?.withheldReason ??
        (typeof fm.thresholdWithheldReason === "string" ? fm.thresholdWithheldReason : null),
      onWatchlist: !!alert, today: args.today,
    };
    if (alert?.source === "research" && alert.fairValue != null) {
      return entryRow({ ...base, price: alert.currentPrice, priceBasis: "live", fairValue: alert.fairValue,
        fairValueBasis: alert.fairValueBasis });
    }
    const amounts = await args.amounts(fm, date);
    const live = alert?.currentPrice ?? (fm.commodity ? null : await args.livePrice(ticker));
    return entryRow({ ...base, price: live ?? amounts.spot, priceBasis: live != null ? "live" : "report",
      fairValue: amounts.fairValue, fairValueBasis: amounts.fairValueBasis });
  }));
  return rows.filter((r): r is EntryRow => r != null).sort(byNearestEntry);
}

/** "oil" → "Oil (physical commodity)". */
export function commodityName(commodity: string): string {
  const name = commodity.trim().replace(/[-_]/g, " ");
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} (physical commodity)`;
}

/** Nearest to entry first; rows with no distance last. */
export function byNearestEntry(a: EntryRow, b: EntryRow): number {
  if (a.fallToEntryPct == null || b.fallToEntryPct == null) {
    return (a.fallToEntryPct == null ? 1 : 0) - (b.fallToEntryPct == null ? 1 : 0) || a.ticker.localeCompare(b.ticker);
  }
  return a.fallToEntryPct - b.fallToEntryPct;
}

// ── Morningstar columns (shared by the screen and entry tables) ─────────────

export type MorningstarCell = { priceToFairValue: number | null; starRating: number | null; moat: string | null; asOfDate: string };
export const MORNINGSTAR_STALE_DAYS = 30;

export function morningstarView(
  snapshots: { ticker: string; priceToFairValue: number | null; starRating: number | null; economicMoat: string | null; asOfDate: string }[],
  today: Date,
) {
  const byTicker: Record<string, MorningstarCell> = {};
  let latest: string | null = null;
  for (const s of snapshots) {
    const held = byTicker[s.ticker];
    if (!held || s.asOfDate > held.asOfDate) {
      byTicker[s.ticker] = { priceToFairValue: s.priceToFairValue, starRating: s.starRating, moat: s.economicMoat, asOfDate: s.asOfDate };
    }
    if (!latest || s.asOfDate > latest) latest = s.asOfDate;
  }
  const ageDays = daysBetween(latest, today);
  return {
    byTicker, latestAsOf: latest, ageDays,
    stale: ageDays != null && ageDays > MORNINGSTAR_STALE_DAYS,
    message: latest == null ? "No Morningstar import yet. Import one from the Research page."
      : `Morningstar import is ${ageDays} day${ageDays === 1 ? "" : "s"} old (as of ${latest}).`,
  };
}
