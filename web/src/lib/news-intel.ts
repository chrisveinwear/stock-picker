import { trackedSymbol } from "@/lib/tracked-symbol";
/**
 * Portfolio news intelligence — the "what moved my holdings" digest.
 *
 * Per holding we fetch news since the last recorded fetch (gap-proof for users
 * who open the app irregularly), dedupe by URL, then classify ALL new items
 * across every holding in ONE Claude CLI call (sentiment / impact / thesis),
 * and persist to news_items. The dashboard reads the cached classification — no
 * live fetch on page load.
 */
import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { newsItems, newsFetchState, portfolioHoldings, researchReports, stockPicks, watchlist } from "@/db/schema";
import { fetchRecentNews } from "@/lib/news-fetcher";
import { reportCompanyNames } from "@/lib/display-name";
import { classifyNews, classifierAvailable, type ClassifyInput, type NewsClassification } from "@/lib/ai/classifier";

// First run / long absence: never look back further than this.
const MAX_LOOKBACK_DAYS = 30;
// Dashboard window — match the lookback so nothing we fetch is hidden.
const DIGEST_WINDOW_DAYS = 30;

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

/** True if an item is newer than `sinceISO`. Undated/relative dates count as recent. */
function isAfter(publishedAt: string | undefined, sinceISO: string): boolean {
  if (!publishedAt) return true;
  const t = Date.parse(publishedAt);
  if (Number.isNaN(t)) return true; // relative strings ("1 week ago") — keep
  return t >= Date.parse(sinceISO);
}

const IMPACT_RANK: Record<string, number> = { high: 3, medium: 2, low: 1 };

/**
 * Unique ASX-listed tickers news is followed for, with a display name:
 * portfolio holdings across all accounts first, then names being watched
 * (the watchlist table and picks that have not been sold).
 */
export async function trackedEquityTickers(): Promise<{ ticker: string; companyName: string | null }[]> {
  const db = getDb();
  const reportNames = await reportCompanyNames(db);
  const seen = new Map<string, string | null>();
  const add = (raw: string, companyName: string | null) => {
    const upper = raw.trim().toUpperCase();
    if (!upper.endsWith(".AX")) return; // skip managed funds, super codes, metals and commodities
    const ticker = trackedSymbol(upper);
    if (ticker && !seen.has(ticker)) seen.set(ticker, reportNames.get(upper) ?? companyName);
  };
  for (const h of await db.select().from(portfolioHoldings)) add(h.ticker, h.companyName);
  for (const w of await db.select().from(watchlist)) add(w.ticker, w.companyName);
  for (const p of await db.select().from(stockPicks)) if (p.status !== "sold") add(p.ticker, p.companyName);
  return [...seen.entries()].map(([ticker, companyName]) => ({ ticker, companyName }));
}

/** Row in news_fetch_state that records the classifier's last outcome (not a ticker). */
const CLASSIFIER_STATE = "__classifier__";

async function unclassifiedRows(tickers: string[]) {
  if (!tickers.length) return [];
  return await getDb().select().from(newsItems).where(and(
    inArray(newsItems.ticker, tickers),
    isNull(newsItems.sentiment),
    gte(newsItems.fetchedAt, isoDaysAgo(MAX_LOOKBACK_DAYS)),
  )).orderBy(desc(newsItems.fetchedAt));
}

export type NewsHealth = {
  /** Recent items stored with no sentiment or impact rating. */
  unclassified: number;
  /** Why the last classification attempt failed; null if it worked or was not needed. */
  classifierError: string | null;
  /** When that attempt was made. */
  checkedAt: string | null;
  /** The unrated headlines, newest first, so they are not hidden. */
  items: { id: number; ticker: string; title: string; url: string | null; publishedAt: string | null }[];
};

/**
 * Whether news is being rated. Unrated items never reach the announcement
 * list (it shows high-impact and thesis-relevant items only), so the pages
 * that show news use this to say so instead of looking quietly empty.
 */
export async function getNewsHealth(maxItems = 25): Promise<NewsHealth> {
  const db = getDb();
  const rows = await unclassifiedRows((await trackedEquityTickers()).map(({ ticker }) => ticker));
  const state = (await db.select().from(newsFetchState).where(eq(newsFetchState.ticker, CLASSIFIER_STATE)).limit(1))[0];
  return {
    unclassified: rows.length,
    // An old failure with nothing left unrated has since been made good.
    classifierError: rows.length ? state?.lastError ?? null : null,
    checkedAt: state?.updatedAt ?? null,
    items: rows.slice(0, maxItems).map(({ id, ticker, title, url, publishedAt }) => ({ id, ticker, title, url, publishedAt })),
  };
}

/** Short thesis context for the classifier: latest report verdict/IV + any pick thesis. */
async function getThesisContext(ticker: string): Promise<string> {
  const db = getDb();
  const report = (await db
    .select()
    .from(researchReports)
    .where(eq(researchReports.ticker, ticker))
    .orderBy(desc(researchReports.reportDate)).limit(1))[0];
  const pick = (await db.select().from(stockPicks).where(eq(stockPicks.ticker, ticker)).limit(1))[0];

  const parts: string[] = [];
  if (report?.verdict) {
    const iv =
      report.intrinsicValueLow != null && report.intrinsicValueHigh != null
        ? `, IV ${report.intrinsicValueLow}–${report.intrinsicValueHigh}`
        : "";
    parts.push(`verdict ${report.verdict.toUpperCase()}${iv} (${report.reportDate})`);
  }
  if (pick?.thesis) parts.push(pick.thesis);
  if (pick?.moatType) parts.push(`moat: ${pick.moatType}`);
  return parts.join("; ");
}

export type RefreshResult = { ticker: string; added: number; error: string | null; retryNeeded: boolean };
export type DigestRunResult = {
  refreshed: number;
  added: number;
  classified: boolean;
  /** Set when items needed rating and no model could do it. */
  classifyError: string | null;
  /** Recent items still unrated after this run. */
  unclassified: number;
  results: RefreshResult[];
};

type NovelItem = { title: string; url: string; publishedAt?: string; summary?: string };
type Collected = {
  ticker: string;
  companyName: string | null;
  prevPointer: string | null;
  advance: boolean;
  novel: NovelItem[];
  error: string | null;
};

/**
 * Refresh news for every held ASX equity: fetch since last fetch, dedupe, then
 * classify all new items in a single CLI call, store, and advance fetch pointers.
 */
export async function buildNewsDigest(options?: { tickers?: Set<string>; pauseMs?: number }): Promise<DigestRunResult> {
  const db = getDb();
  const nowISO = new Date().toISOString();
  const held = (await trackedEquityTickers()).filter(({ ticker }) => !options?.tickers || options.tickers.has(ticker));

  // 1. Collect novel items per ticker (no classification yet).
  const collected: Collected[] = [];
  for (const { ticker, companyName } of held) {
    if (collected.length && options?.pauseMs) {
      await new Promise((resolve) => setTimeout(resolve, options.pauseMs));
    }
    const state = (await db.select().from(newsFetchState).where(eq(newsFetchState.ticker, ticker)).limit(1))[0];
    const floor = isoDaysAgo(MAX_LOOKBACK_DAYS);
    const since = state?.lastFetchedAt && state.lastFetchedAt > floor ? state.lastFetchedAt : floor;

    const entry: Collected = {
      ticker,
      companyName,
      prevPointer: state?.lastFetchedAt ?? null,
      advance: true,
      novel: [],
      error: null,
    };

    try {
      const result = await fetchRecentNews(ticker, companyName ?? undefined);
      if (result.source === "none") {
        entry.advance = false; // total failure — keep pointer, retry next run
        entry.error = result.warning ?? "no news source available";
      } else {
        if (result.warning) entry.error = result.warning;
        const fresh = result.items.filter((it) => isAfter(it.publishedAt, since));
        const existing = new Set(
          (await db.select({ url: newsItems.url }).from(newsItems).where(eq(newsItems.ticker, ticker))).map((r) => r.url)
        );
        entry.novel = fresh
          .filter((it) => it.url && !existing.has(it.url))
          .map((it) => ({ title: it.title, url: it.url!, publishedAt: it.publishedAt, summary: it.summary }));
      }
    } catch (e) {
      entry.advance = false;
      entry.error = (e as Error).message?.slice(0, 200) ?? "fetch error";
    }
    collected.push(entry);
  }

  // 2. Classify all novel items across all holdings in ONE call.
  const flat: ClassifyInput[] = collected.flatMap((c) =>
    c.novel.map((it) => ({ ticker: c.ticker, companyName: c.companyName, title: it.title, summary: it.summary, publishedAt: it.publishedAt }))
  );
  const previouslyUnclassified = held.length ? await db.select().from(newsItems).where(and(
    inArray(newsItems.ticker, held.map(({ ticker }) => ticker)),
    isNull(newsItems.sentiment),
    gte(newsItems.fetchedAt, isoDaysAgo(MAX_LOOKBACK_DAYS)),
  )).orderBy(desc(newsItems.fetchedAt)).limit(30) : [];
  const batch = [...flat, ...previouslyUnclassified.map((item) => ({
    ticker: item.ticker,
    companyName: held.find(({ ticker }) => ticker === item.ticker)?.companyName ?? null,
    title: item.title,
    summary: item.summary ?? undefined,
    publishedAt: item.publishedAt ?? undefined,
  }))];
  let classifications: (NewsClassification | null)[] = [];
  let classified = false;
  let classifyError: string | null = null;
  if (batch.length && classifierAvailable()) {
    const thesisByTicker: Record<string, string> = {};
    for (const ticker of new Set(batch.map((item) => item.ticker))) thesisByTicker[ticker] = await getThesisContext(ticker);
    try {
      classifications = await classifyNews(batch, thesisByTicker);
      classified = true;
    } catch (e) {
      classifyError = (e as Error).message?.slice(0, 150) ?? "classify failed";
    }
  } else if (batch.length) {
    classifyError = "No news classifier is available (Claude CLI not found)";
  }
  // Record the outcome whenever classification was needed, so the News page and
  // Refresh Status can say that items are sitting unrated, and why.
  if (batch.length) {
    await db.insert(newsFetchState)
      .values({ ticker: CLASSIFIER_STATE, lastFetchedAt: classified ? nowISO : null, lastError: classifyError, updatedAt: nowISO })
      .onConflictDoUpdate({
        target: newsFetchState.ticker,
        set: { ...(classified ? { lastFetchedAt: nowISO } : {}), lastError: classifyError, updatedAt: nowISO },
      });
  }

  if (classified && previouslyUnclassified.length) {
    db.transaction(() => {
      for (const [index, item] of previouslyUnclassified.entries()) {
        const classification = classifications[flat.length + index];
        if (classification) db.update(newsItems).set(classification)
          .where(and(eq(newsItems.id, item.id), isNull(newsItems.sentiment))).run();
      }
    });
  }

  // 3. Store items (unclassified items keep null fields for a future reclassify) + advance pointers.
  let added = 0;
  let flatIdx = 0;
  const results: RefreshResult[] = [];
  for (const c of collected) {
    if (c.novel.length) {
      const rows = c.novel.map((it) => {
        const cls = classifications[flatIdx++];
        return {
          ticker: c.ticker,
          title: it.title,
          url: it.url,
          publishedAt: it.publishedAt ?? null,
          summary: it.summary ?? null,
          sentiment: cls?.sentiment ?? null,
          impact: cls?.impact ?? null,
          thesisFlag: cls?.thesisFlag ?? false,
          thesisNote: cls?.thesisNote ?? null,
          aiSummary: cls?.aiSummary || null,
          fetchedAt: nowISO,
        };
      });
      await db.insert(newsItems).values(rows).onConflictDoNothing();
      added += rows.length;
    }

    const classificationNeeded = c.novel.length || previouslyUnclassified.some((item) => item.ticker === c.ticker);
    const err = [c.error, classificationNeeded && !classified ? classifyError ?? "News classifier unavailable" : null]
      .filter(Boolean).join(" · ") || null;
    const pointer = c.advance ? nowISO : c.prevPointer;
    await db.insert(newsFetchState)
      .values({ ticker: c.ticker, lastFetchedAt: pointer, lastError: err, updatedAt: nowISO })
      .onConflictDoUpdate({
        target: newsFetchState.ticker,
        set: { lastFetchedAt: pointer, lastError: err, updatedAt: nowISO },
      });
    results.push({ ticker: c.ticker, added: c.novel.length, error: err, retryNeeded: !c.advance });
  }

  const unclassified = (await unclassifiedRows((await trackedEquityTickers()).map(({ ticker }) => ticker))).length;
  return { refreshed: held.length, added, classified, classifyError, unclassified, results };
}

export type DigestItem = {
  id: number;
  title: string;
  url: string | null;
  publishedAt: string | null;
  sentiment: string | null;
  impact: string | null;
  thesisFlag: boolean;
  thesisNote: string | null;
  aiSummary: string | null;
  seen: boolean;
};

export type DigestGroup = {
  ticker: string;
  companyName: string | null;
  items: DigestItem[];
  highImpactCount: number;
  unseenCount: number;
  worstSentiment: "positive" | "neutral" | "negative";
  thesisFlagged: boolean;
};

/** Read the cached digest for held equities: recent items grouped by ticker, ranked by impact. */
export async function getPortfolioNewsDigest(opts?: { days?: number; maxPerTicker?: number }): Promise<DigestGroup[]> {
  const db = getDb();
  const days = opts?.days ?? DIGEST_WINDOW_DAYS;
  const maxPerTicker = opts?.maxPerTicker ?? 5;
  const cutoff = isoDaysAgo(days);

  const held = await trackedEquityTickers();
  if (!held.length) return [];
  const nameByTicker = new Map(held.map((h) => [h.ticker, h.companyName]));
  const tickers = held.map((h) => h.ticker);

  const rows = (await db
    .select()
    .from(newsItems)
    .where(inArray(newsItems.ticker, tickers))
    .orderBy(desc(newsItems.publishedAt)))
    .filter((r) => {
      // Only ISO dates can be compared to the cutoff; relative ("1 month ago") or
      // undated items fall back to fetch time so they aren't wrongly excluded.
      const iso = r.publishedAt && /^\d{4}-\d{2}-\d{2}/.test(r.publishedAt) ? r.publishedAt : null;
      if (iso) return iso >= cutoff;
      return (r.fetchedAt ?? "") >= cutoff;
    });

  const byTicker = new Map<string, DigestItem[]>();
  for (const r of rows) {
    const list = byTicker.get(r.ticker) ?? [];
    list.push({
      id: r.id,
      title: r.title,
      url: r.url,
      publishedAt: r.publishedAt,
      sentiment: r.sentiment,
      impact: r.impact,
      thesisFlag: !!r.thesisFlag,
      thesisNote: r.thesisNote,
      aiSummary: r.aiSummary,
      seen: !!r.seen,
    });
    byTicker.set(r.ticker, list);
  }

  const groups: DigestGroup[] = [];
  for (const [ticker, items] of byTicker) {
    items.sort((a, b) => {
      const ir = (IMPACT_RANK[b.impact ?? "low"] ?? 1) - (IMPACT_RANK[a.impact ?? "low"] ?? 1);
      if (ir !== 0) return ir;
      return (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "");
    });
    const worstSentiment = items.some((i) => i.sentiment === "negative")
      ? "negative"
      : items.some((i) => i.sentiment === "positive")
        ? "positive"
        : "neutral";
    groups.push({
      ticker,
      companyName: nameByTicker.get(ticker) ?? null,
      items: items.slice(0, maxPerTicker),
      highImpactCount: items.filter((i) => i.impact === "high").length,
      unseenCount: items.filter((i) => !i.seen).length,
      worstSentiment,
      thesisFlagged: items.some((i) => i.thesisFlag),
    });
  }

  // Rank holdings: thesis-flagged first, then most high-impact, then most items.
  groups.sort((a, b) => {
    if (a.thesisFlagged !== b.thesisFlagged) return a.thesisFlagged ? -1 : 1;
    if (a.highImpactCount !== b.highImpactCount) return b.highImpactCount - a.highImpactCount;
    return b.items.length - a.items.length;
  });
  return groups;
}

/** Mark news items as seen (all held, or a specific ticker). */
export async function markNewsSeen(ticker?: string): Promise<number> {
  const db = getDb();
  const q = db.update(newsItems).set({ seen: true });
  const res = ticker ? await q.where(eq(newsItems.ticker, ticker)) : await q.where(eq(newsItems.seen, false));
  return res.changes ?? 0;
}

export type MaterialAnnouncement = {
  id: number;
  ticker: string;
  companyName: string | null;
  title: string;
  url: string | null;
  publishedAt: string | null;
  impact: string | null;
  sentiment: string | null;
  thesisFlag: boolean;
  thesisNote: string | null;
  aiSummary: string | null;
};

/**
 * Material announcement alerts: high-impact or thesis-flagged news for held
 * equities that hasn't been acknowledged (seen). These are the price-sensitive
 * items (results, guidance, M&A, dividends…) worth surfacing in Action Alerts.
 */
export async function getMaterialAnnouncements(opts?: { days?: number }): Promise<MaterialAnnouncement[]> {
  const db = getDb();
  const cutoff = isoDaysAgo(opts?.days ?? DIGEST_WINDOW_DAYS);
  const held = await trackedEquityTickers();
  if (!held.length) return [];
  const nameByTicker = new Map(held.map((h) => [h.ticker, h.companyName]));

  return (await db
    .select()
    .from(newsItems)
    .where(inArray(newsItems.ticker, held.map((h) => h.ticker)))
    .orderBy(desc(newsItems.publishedAt)))
    .filter((r) => {
      if (r.seen) return false;
      if (r.impact !== "high" && !r.thesisFlag) return false;
      const iso = r.publishedAt && /^\d{4}-\d{2}-\d{2}/.test(r.publishedAt) ? r.publishedAt : null;
      return iso ? iso >= cutoff : (r.fetchedAt ?? "") >= cutoff;
    })
    .map((r) => ({
      id: r.id,
      ticker: r.ticker,
      companyName: nameByTicker.get(r.ticker) ?? null,
      title: r.title,
      url: r.url,
      publishedAt: r.publishedAt,
      impact: r.impact,
      sentiment: r.sentiment,
      thesisFlag: !!r.thesisFlag,
      thesisNote: r.thesisNote,
      aiSummary: r.aiSummary,
    }));
}

/** Acknowledge (dismiss) a single announcement alert by news item id. */
export async function dismissNewsItem(id: number): Promise<number> {
  const db = getDb();
  return (await db.update(newsItems).set({ seen: true }).where(eq(newsItems.id, id))).changes ?? 0;
}
