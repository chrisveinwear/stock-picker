/**
 * Weekly digest (CLAUDE.md "Weekly Routine"), shown in the app at /digest.
 * Nothing here sends anything anywhere: it only shapes data handed to it.
 *
 * History sections (zone moves, fair-value changes, screener passes) follow the
 * selected week. State sections (holdings near a sell level, watch-list names
 * near entry, stale reports, stale data) describe today, whichever week is shown.
 */
import { describeAlert } from "./alert-messages";
import type { JobHealth } from "./job-status";
import type { EntryRow } from "./screener/entry";

export const DIGEST_DAYS = 7;
export const FAIR_VALUE_CHANGE_PCT = 10;
export const NEAR_ENTRY_PCT = 10;
export const NEAR_SELL_PCT = 10;
export const STALE_REPORT_DAYS = 90;
export const MAX_WEEKS_BACK = 26;

export type DigestLogEntry = {
  id: number;
  ticker: string;
  alertType: string | null;
  triggerPrice: number | null;
  targetPrice: number | null;
  marginOfSafety: number | null;
  triggeredAt: string | null;
  confidence: string | null;
  detail: string | null;
};

/** The fields of a ResearchAlert the digest reads. */
export type DigestInstrument = {
  ticker: string;
  companyName?: string | null;
  held: boolean;
  origins: string[];
  currentPrice: number | null;
  sellAbove: number | null;
  zone: string;
  verdict: string | null;
  reportDate: string | null;
  thresholdConfidence: string | null;
};

export type DigestScreenRun = { id: number; finishedAt: string | null; passing: string[] | null };

export type DigestInput = {
  now: Date;
  /** 0 = the seven days to now; 1 = the seven days before that; and so on. */
  weeksBack: number;
  log: DigestLogEntry[];
  instruments: DigestInstrument[];
  entryRows: EntryRow[];
  screenRuns: DigestScreenRun[];
  screenNames: Record<string, string | null>;
  jobs: JobHealth[];
  unread: number;
  /** Whether any data source in the app supplies company results dates. */
  resultsDates: { ticker: string; date: string }[] | null;
};

export type DigestLine = { ticker: string; when: string | null; kind: string; text: string; confidence: string | null };

export type Digest = {
  window: { start: string; end: string; weeksBack: number; current: boolean };
  zoneChanges: DigestLine[];
  fairValueChanges: DigestLine[];
  verdictChanges: DigestLine[];
  nearSell: { ticker: string; name: string | null; price: number; sellAbove: number | null; distancePct: number | null; reason: string; provisional: boolean }[];
  nearEntry: { ticker: string; name: string | null; price: number | null; entryPrice: number; fallToEntryPct: number; confidence: string }[];
  screener:
    | { state: "none"; message: string }
    | { state: "baseline"; runFinished: string; passing: number; message: string }
    | { state: "compared"; runFinished: string; previousFinished: string; passing: number; newPasses: { ticker: string; name: string | null }[]; dropped: string[] };
  staleReports: { ticker: string; name: string | null; reportDate: string | null; ageDays: number | null }[];
  staleData: { title: string; problem: string }[];
  resultsDates: { available: false; message: string } | { available: true; upcoming: { ticker: string; date: string }[] };
  unread: number;
};

const DAY = 86_400_000;

/** alert_log stores UTC as "YYYY-MM-DD HH:MM:SS"; ISO strings also parse. */
export function parseLogTime(value: string | null): number | null {
  if (!value) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(" ", "T") + "Z" : value;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

export function clampWeeksBack(raw: unknown): number {
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isInteger(n) && n > 0 ? Math.min(n, MAX_WEEKS_BACK) : 0;
}

export function digestWindow(now: Date, weeksBack: number) {
  const end = now.getTime() - weeksBack * DIGEST_DAYS * DAY;
  return { start: end - DIGEST_DAYS * DAY, end };
}

function ageDays(isoDate: string | null, now: Date): number | null {
  const t = isoDate ? Date.parse(isoDate.slice(0, 10) + "T00:00:00Z") : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((now.getTime() - t) / DAY)) : null;
}

function line(e: DigestLogEntry): DigestLine {
  return { ticker: e.ticker, when: e.triggeredAt, kind: e.alertType ?? "alert", text: describeAlert(e), confidence: e.confidence };
}

function screenerSection(runs: DigestScreenRun[], window: { start: number; end: number }, names: Record<string, string | null>): Digest["screener"] {
  const recorded = runs
    .filter(r => r.finishedAt && r.passing)
    .map(r => ({ ...r, t: Date.parse(r.finishedAt!) }))
    .filter(r => Number.isFinite(r.t))
    .sort((a, b) => a.t - b.t);
  const inWeek = recorded.filter(r => r.t > window.start && r.t <= window.end);
  const latest = inWeek.at(-1);
  if (!latest) {
    const anyFinished = runs.some(r => r.finishedAt && Date.parse(r.finishedAt) > window.start && Date.parse(r.finishedAt) <= window.end);
    return {
      state: "none",
      message: anyFinished
        ? "A screen run finished this week but recorded no pass list (it ran before pass lists were kept)."
        : "No universe screen finished this week.",
    };
  }
  const previous = recorded.filter(r => r.t < latest.t).at(-1);
  // Compare against the last run before this week, so several runs in one week still read as one change.
  const baseline = recorded.filter(r => r.t <= window.start).at(-1) ?? previous;
  if (!baseline) {
    return {
      state: "baseline", runFinished: latest.finishedAt!, passing: latest.passing!.length,
      message: "This is the first screen run with a recorded pass list, so there is nothing earlier to compare with.",
    };
  }
  const before = new Set(baseline.passing!);
  const now = new Set(latest.passing!);
  return {
    state: "compared", runFinished: latest.finishedAt!, previousFinished: baseline.finishedAt!, passing: now.size,
    newPasses: [...now].filter(t => !before.has(t)).sort().map(ticker => ({ ticker, name: names[ticker] ?? null })),
    dropped: [...before].filter(t => !now.has(t)).sort(),
  };
}

export function buildDigest(input: DigestInput): Digest {
  const { now, weeksBack } = input;
  const window = digestWindow(now, weeksBack);
  const inWindow = input.log.filter(e => {
    const t = parseLogTime(e.triggeredAt);
    return t != null && t > window.start && t <= window.end;
  }).sort((a, b) => (parseLogTime(b.triggeredAt) ?? 0) - (parseLogTime(a.triggeredAt) ?? 0) || b.id - a.id);

  const names = new Map(input.instruments.map(i => [i.ticker, i.companyName ?? null]));

  const nearSell: Digest["nearSell"] = [];
  for (const i of input.instruments) {
    if (!i.held || i.currentPrice == null || !(i.currentPrice > 0)) continue;
    const provisional = i.thresholdConfidence === "provisional";
    const distancePct = i.sellAbove != null && i.sellAbove > 0 ? (i.sellAbove / i.currentPrice - 1) * 100 : null;
    if (i.zone === "sell" || (distancePct != null && distancePct <= 0)) {
      nearSell.push({ ticker: i.ticker, name: i.companyName ?? null, price: i.currentPrice, sellAbove: i.sellAbove, distancePct, provisional,
        reason: "At or above the sell threshold: check sell criterion 1 (severely overvalued)." });
    } else if (distancePct != null && distancePct <= NEAR_SELL_PCT) {
      nearSell.push({ ticker: i.ticker, name: i.companyName ?? null, price: i.currentPrice, sellAbove: i.sellAbove, distancePct, provisional,
        reason: `Within ${distancePct.toFixed(1)}% of the sell threshold.` });
    } else if (i.verdict === "avoid") {
      nearSell.push({ ticker: i.ticker, name: i.companyName ?? null, price: i.currentPrice, sellAbove: i.sellAbove, distancePct, provisional,
        reason: "The latest report's verdict is Avoid: review the sell criteria." });
    }
  }
  nearSell.sort((a, b) => (a.distancePct ?? Infinity) - (b.distancePct ?? Infinity));

  const watched = new Set(input.instruments.filter(i => i.origins.includes("watchlist")).map(i => i.ticker));
  const nearEntry = input.entryRows
    .filter(r => watched.has(r.ticker) && r.entryPrice != null && r.fallToEntryPct != null && r.fallToEntryPct <= NEAR_ENTRY_PCT)
    .sort((a, b) => a.fallToEntryPct! - b.fallToEntryPct!)
    .map(r => ({ ticker: r.ticker, name: r.companyName, price: r.price, entryPrice: r.entryPrice!, fallToEntryPct: r.fallToEntryPct!, confidence: r.confidence }));

  const staleReports = input.instruments
    .map(i => ({ ticker: i.ticker, name: i.companyName ?? null, reportDate: i.reportDate, ageDays: ageDays(i.reportDate, now) }))
    .filter(r => r.ageDays == null || r.ageDays > STALE_REPORT_DAYS)
    .sort((a, b) => (b.ageDays ?? Infinity) - (a.ageDays ?? Infinity));

  const today = now.toISOString().slice(0, 10);
  return {
    window: { start: new Date(window.start).toISOString(), end: new Date(window.end).toISOString(), weeksBack, current: weeksBack === 0 },
    zoneChanges: inWindow.filter(e => ["buy_zone", "sell_zone", "zone_exit"].includes(e.alertType ?? "")).map(line),
    fairValueChanges: inWindow
      .filter(e => e.alertType === "fv_change" && e.marginOfSafety != null && Math.abs(e.marginOfSafety) > FAIR_VALUE_CHANGE_PCT)
      .map(line),
    verdictChanges: inWindow.filter(e => e.alertType === "verdict_change").map(line),
    nearSell,
    nearEntry,
    screener: screenerSection(input.screenRuns, window, input.screenNames),
    staleReports: staleReports.map(r => ({ ...r, name: r.name ?? names.get(r.ticker) ?? null })),
    staleData: input.jobs.filter(j => j.problem).map(j => ({ title: j.title, problem: j.problem! })),
    resultsDates: input.resultsDates == null
      ? { available: false, message: "Not available: no data source in the app supplies results dates." }
      : { available: true, upcoming: input.resultsDates.filter(d => d.date >= today).sort((a, b) => a.date.localeCompare(b.date)) },
    unread: input.unread,
  };
}
