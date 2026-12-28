/**
 * Morningstar Investor captures: parse what scripts/morningstar-extractor.browser.js
 * read from the signed-in pages, store it, and answer questions about it.
 *
 * The extractor sends raw page text and table cells. All interpretation happens
 * here so it can be tested. A field the page did not show is stored as null,
 * never guessed.
 */
import { gunzipSync } from "node:zlib";
import { and, desc, eq } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import {
  morningstarData, morningstarForecasts, morningstarResearch, morningstarScreen, morningstarStocks,
} from "@/db/schema";
import { createTableSql } from "@/lib/portfolio-schema";
import { getTableColumns, getTableName, type Table } from "drizzle-orm";

type Rows = string[][];
export type StockItem = {
  kind: "stock"; exchange: string | null; ticker: string; url: string; capturedAt: string; name?: string;
  starsLabel?: string | null; summaryText?: string; overviewText?: string; ratingPanel?: [string, string][];
  sections?: Record<string, { opened?: boolean; text?: string | null; tables?: Rows[]; views?: Record<string, Rows[]> }>;
};
export type ForecastItem = { kind: "forecast"; exchange: string | null; ticker: string; url: string; capturedAt: string; asOfText?: string | null; tables: Rows[] };
export type ScreenerItem = { kind: "screener"; ticker: string; url: string; capturedAt: string; views: Record<string, { header: string[] | null; rows: Rows }> };
export type ResearchItem = { kind: "research"; ticker: string; url: string; capturedAt: string; header: string[] | null; rows: Rows };
export type CaptureItem = StockItem | ForecastItem | ScreenerItem | ResearchItem;
export type CapturePayload = { version: number; source?: string; sentAt?: string; items: CaptureItem[] };

/* ── decoding ─────────────────────────────────────────────────────────── */

/** The extractor gzips the JSON and sends it as base64url. */
export function decodePayload(b64url: string): CapturePayload {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const json = gunzipSync(Buffer.from(b64, "base64")).toString("utf8");
  const payload = JSON.parse(json) as CapturePayload;
  if (!payload || !Array.isArray(payload.items)) throw new Error("Capture payload has no items.");
  return payload;
}

/* ── small parsers ────────────────────────────────────────────────────── */

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

/** "—", "", "n/a" → null. Strips %, commas, currency marks and comparison signs. */
export function num(cell: string | null | undefined): number | null {
  if (cell == null) return null;
  const s = cell.replace(/[,\s]|A\$|AUD|[<>]/g, "").replace(/%$/, "");
  if (!s || /^[—–-]$/.test(s) || /^n\/?a$/i.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}
/** A percentage cell as a fraction. */
export function pct(cell: string | null | undefined): number | null {
  const v = num(cell);
  return v == null ? null : v / 100;
}
/** "Nov 11, 2026" | "11 Nov 2026" | "11/12/2026" (day first) → "2026-11-11". */
export function isoDate(text: string | null | undefined): string | null {
  if (!text) return null;
  let m = text.match(/([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4})/);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, "0")}`;
  m = text.match(/(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})/);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}`;
  m = text.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}
export function stars(label: string | null | undefined): number | null {
  const m = label?.match(/rating of (\d) out of 5 stars/i);
  return m ? Number(m[1]) : null;
}
/** Morningstar codes are bare ("CBA"); the app uses Yahoo's ".AX" form for ASX listings. */
export function appTicker(code: string, exchange: string | null = "ASX"): string {
  const c = code.trim().toUpperCase();
  if (!exchange || exchange.toUpperCase() === "ASX") return c.endsWith(".AX") ? c : `${c}.AX`;
  return c;
}
/** Sydney calendar date of a capture timestamp. */
export function sydneyDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/* ── analysis text ────────────────────────────────────────────────────── */

export const ANALYSIS_KINDS = [
  "Analyst Note", "Business Strategy and Outlook", "Bulls Say/Bears Say", "Economic Moat",
  "Fair Value and Profit Drivers", "Risk and Uncertainty", "Capital Allocation",
] as const;
export type AnalysisBlock = { kind: string; title: string; author: string | null; date: string | null; rating: string | null; text: string };

/**
 * Split the "Morningstar's Analysis" section text into its dated blocks.
 * Layout per block: [title] kind [rating] author, "Published on <date>", paragraphs.
 * The analyst note and strategy blocks carry their own headline above the kind line.
 */
export function parseAnalysis(text: string | null | undefined): AnalysisBlock[] {
  if (!text) return [];
  const lines = text.split("\n").map(l => l.trim()).filter(Boolean);
  const published = (i: number) => /^Published on /.test(lines[i] ?? "");
  const starts: { k: number; start: number; kind: string }[] = [];
  lines.forEach((line, k) => {
    if (!(ANALYSIS_KINDS as readonly string[]).includes(line)) return;
    const hasDate = [1, 2, 3].some(d => published(k + d));
    if (!hasDate && line !== "Bulls Say/Bears Say") return;
    const headed = line === "Analyst Note" || line === "Business Strategy and Outlook";
    starts.push({ k, start: headed ? k - 1 : k, kind: line });
  });
  return starts.map((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].start : lines.length;
    const p = [1, 2, 3].map(d => s.k + d).find(published);
    const title = s.start < s.k ? lines[s.start] : s.kind;
    if (p == null) return { kind: s.kind, title, author: null, date: null, rating: null, text: lines.slice(s.k + 1, end).join("\n") };
    const author = lines[p - 1]?.replace(/,$/, "") ?? null;
    const rating = p - 1 > s.k + 1 ? lines.slice(s.k + 1, p - 1).join(" ") : null;
    return { kind: s.kind, title, author, date: isoDate(lines[p]), rating, text: lines.slice(p + 1, end).join("\n") };
  });
}

/** The cost of equity (or WACC) the analyst states in the fair value text, as a fraction. */
export function statedCostOfEquity(text: string | null | undefined): number | null {
  if (!text) return null;
  const patterns = [
    /(\d{1,2}(?:\.\d+)?)\s*%\s*cost of (?:equity|capital)/i,
    /cost of (?:equity|capital)\s*(?:of|is|at|to)?\s*(\d{1,2}(?:\.\d+)?)\s*%/i,
    /(\d{1,2}(?:\.\d+)?)\s*%\s*(?:weighted average cost of capital|WACC)/i,
    /(?:weighted average cost of capital|WACC)\s*(?:of|is|at)?\s*(\d{1,2}(?:\.\d+)?)\s*%/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return Number(m[1]) / 100;
  }
  return null;
}

/* ── stock page ───────────────────────────────────────────────────────── */

/** Every table across the Key Metrics views, keyed by its title cell, first seen wins. */
export function tablesByTitle(groups: Rows[][]): Record<string, Rows> {
  const out: Record<string, Rows> = {};
  for (const tables of groups) for (const t of tables) {
    const title = t[0]?.[0]?.trim();
    if (title && !out[title] && t.length > 1) out[title] = t;
  }
  return out;
}

export function parseStock(item: StockItem) {
  const panel = Object.fromEntries((item.ratingPanel ?? []).map(([k, v]) => [k, v]));
  const analysis = parseAnalysis(item.sections?.Analysis?.text);
  const note = analysis.find(a => a.kind === "Analyst Note");
  const fvText = analysis.find(a => a.kind === "Fair Value and Profit Drivers")?.text;
  const closeDate = isoDate(item.summaryText?.match(/Close Price\s*[\d.,]+\s*([A-Z][a-z]{2} \d{1,2}, \d{4})/)?.[1]);
  const km = item.sections?.["Key Metrics"];
  return {
    ticker: appTicker(item.ticker, item.exchange),
    asOf: sydneyDate(item.capturedAt),
    capturedAt: item.capturedAt,
    name: item.name || null,
    fairValue: num(panel["Fair Value"]),
    closePrice: num(panel["Close Price"]),
    closeDate,
    assessment: panel["Valuation"] ?? item.summaryText?.match(/Fair Value Assessment\s*\|?\s*([^|]+?)\s*\|?\s*Fair Value/)?.[1]?.trim() ?? null,
    stars: stars(item.starsLabel),
    uncertainty: panel["Uncertainty"] || null,
    moat: panel["Economic Moat"] || null,
    capitalAllocation: panel["Capital Allocation"] || null,
    oneStarPrice: num(panel["1-Star Price"]),
    fiveStarPrice: num(panel["5-Star Price"]),
    costOfEquity: statedCostOfEquity(fvText),
    analyst: note?.author ?? analysis.find(a => a.author)?.author ?? null,
    latestNoteTitle: note?.title ?? null,
    latestNoteDate: note?.date ?? null,
    analysis,
    keyMetrics: km?.views ? tablesByTitle(Object.values(km.views)) : tablesByTitle([km?.tables ?? []]),
    valuation: item.sections?.Valuation?.tables ?? [],
    dividends: { tables: item.sections?.Dividends?.tables ?? [], text: item.sections?.Dividends?.text ?? null },
  };
}

/* ── screener and research ───────────────────────────────────────────── */

type ScreenFields = Partial<Omit<typeof morningstarScreen.$inferInsert, "id" | "ticker" | "asOf">>;
const SCREEN_COLUMNS: Record<string, (v: string) => ScreenFields> = {
  "Morningstar rating": v => ({ stars: stars(v) }),
  "Price/Fair value": v => ({ priceToFairValue: num(v) }),
  "Price/Earnings": v => ({ pe: num(v) }),
  "Price/Cashflow": v => ({ priceToCashFlow: num(v) }),
  "Price/Book value": v => ({ pb: num(v) }),
  "Economic moat": v => ({ moat: v && v !== "—" ? v : null }),
  "Return on equity": v => ({ roe: pct(v) }),
  "Return on assets": v => ({ roa: pct(v) }),
  "Net margin": v => ({ netMargin: pct(v) }),
  "Fair value uncertainty": v => ({ uncertainty: v && v !== "—" ? v : null }),
  "Debt/Equity": v => ({ debtToEquity: num(v) }),
  "Interest coverage": v => ({ interestCoverage: num(v) }),
  "Quick ratio": v => ({ quickRatio: num(v) }),
  "Dividend yield": v => ({ dividendYield: pct(v) }),
  "Payout ratio": v => ({ payoutRatio: pct(v) }),
  "Franking %": v => ({ frankingPct: pct(v) }),
  "Revenue growth 3 years": v => ({ revenueGrowth3y: pct(v) }),
  "EPS growth 3 years": v => ({ epsGrowth3y: pct(v) }),
  "1 year annualised": v => ({ return1y: pct(v) }),
  "5 years annualised": v => ({ return5y: pct(v) }),
  "10 years annualised": v => ({ return10y: pct(v) }),
};

/** "Abacus Group ABG" → { name: "Abacus Group", code: "ABG" }. */
export function splitNameCell(cell: string): { name: string; code: string } | null {
  const m = cell.trim().match(/^(.*\S)\s+([A-Z0-9]{2,6})$/);
  return m ? { name: m[1], code: m[2] } : null;
}

export function parseScreener(item: ScreenerItem) {
  const asOf = sydneyDate(item.capturedAt);
  const byTicker = new Map<string, { ticker: string; asOf: string; name: string } & ScreenFields>();
  for (const view of Object.values(item.views)) {
    const header = view.header ?? [];
    for (const row of view.rows) {
      const id = splitNameCell(row[0] ?? "");
      if (!id) continue;
      const ticker = appTicker(id.code);
      const rec = byTicker.get(ticker) ?? { ticker, asOf, name: id.name };
      header.forEach((h, i) => {
        const map = SCREEN_COLUMNS[h?.trim()];
        if (map && i > 0) Object.assign(rec, map(row[i] ?? ""));
      });
      byTicker.set(ticker, rec);
    }
  }
  return [...byTicker.values()];
}

export function parseResearch(item: ResearchItem) {
  return item.rows.flatMap(row => {
    const [code, details, date] = row;
    const parts = (details ?? "").split("\n").map(s => s.trim()).filter(Boolean);
    const iso = isoDate(date);
    if (!code || !iso || parts.length < 2) return [];
    const [companyName, title, exchange, analyst, noteType] = parts;
    return [{ ticker: appTicker(code, exchange ?? "ASX"), date: iso, title, companyName, exchange: exchange ?? null, analyst: analyst ?? null, noteType: noteType ?? null, capturedAt: item.capturedAt }];
  });
}

export function parseForecast(item: ForecastItem) {
  return {
    ticker: appTicker(item.ticker, item.exchange), asOf: sydneyDate(item.capturedAt), capturedAt: item.capturedAt,
    estimatesAsOf: isoDate(item.asOfText ?? null), tables: item.tables,
  };
}

/* ── storage ──────────────────────────────────────────────────────────── */

const TABLES: { table: Table; unique: string }[] = [
  { table: morningstarStocks, unique: "ticker, as_of" },
  { table: morningstarForecasts, unique: "ticker, as_of" },
  { table: morningstarScreen, unique: "ticker, as_of" },
  { table: morningstarResearch, unique: "ticker, date, title" },
];
const ready = new WeakSet<object>();
export function ensureMorningstarSchema(db: Db) {
  const client = db.$client;
  if (ready.has(client)) return;
  for (const { table, unique } of TABLES) {
    client.exec(createTableSql(table, unique));
    const existing = new Set((client.prepare(`PRAGMA table_info(${getTableName(table)})`).all() as { name: string }[]).map(c => c.name));
    for (const c of Object.values(getTableColumns(table))) {
      if (!existing.has(c.name)) client.exec(`ALTER TABLE ${getTableName(table)} ADD COLUMN ${c.name} ${c.getSQLType()}`);
    }
  }
  ready.add(client);
}

export type CaptureSummary = { stocks: string[]; forecasts: string[]; screened: number; research: number; skipped: string[] };

export function saveCapture(payload: CapturePayload, db: Db = getDb()): CaptureSummary {
  ensureMorningstarSchema(db);
  const summary: CaptureSummary = { stocks: [], forecasts: [], screened: 0, research: 0, skipped: [] };
  const stockByTicker = new Map<string, ReturnType<typeof parseStock>>();
  db.transaction(tx => {
    for (const item of payload.items) {
      if (item.kind === "stock") {
        const s = parseStock(item);
        if (s.fairValue == null && !s.analysis.length && !Object.keys(s.keyMetrics).length) { summary.skipped.push(`${s.ticker}: page had no readable data`); continue; }
        const { analysis, keyMetrics, valuation, dividends, ...cols } = s;
        const values = { ...cols, analysisJson: JSON.stringify(analysis), keyMetricsJson: JSON.stringify(keyMetrics), valuationJson: JSON.stringify(valuation), dividendsJson: JSON.stringify(dividends) };
        tx.insert(morningstarStocks).values(values).onConflictDoUpdate({ target: [morningstarStocks.ticker, morningstarStocks.asOf], set: values }).run();
        stockByTicker.set(s.ticker, s);
        summary.stocks.push(s.ticker);
      } else if (item.kind === "forecast") {
        const f = parseForecast(item);
        if (!f.tables.length) { summary.skipped.push(`${f.ticker}: forecast page had no tables`); continue; }
        const values = { ticker: f.ticker, asOf: f.asOf, capturedAt: f.capturedAt, estimatesAsOf: f.estimatesAsOf, tablesJson: JSON.stringify(f.tables) };
        tx.insert(morningstarForecasts).values(values).onConflictDoUpdate({ target: [morningstarForecasts.ticker, morningstarForecasts.asOf], set: values }).run();
        summary.forecasts.push(f.ticker);
      } else if (item.kind === "screener") {
        for (const r of parseScreener(item)) {
          tx.insert(morningstarScreen).values(r).onConflictDoUpdate({ target: [morningstarScreen.ticker, morningstarScreen.asOf], set: r }).run();
          summary.screened++;
        }
      } else if (item.kind === "research") {
        for (const r of parseResearch(item)) {
          const done = tx.insert(morningstarResearch).values(r).onConflictDoNothing().run();
          summary.research += done.changes;
        }
      }
    }
    mirrorIntoMorningstarData(tx as unknown as Db, payload, stockByTicker);
  });
  return summary;
}

/**
 * Keep the older morningstar_data table (read by the screener and entry pages)
 * current: one row per ticker per capture date, preferring the stock page's
 * fields and filling the rest from the screener.
 */
function mirrorIntoMorningstarData(db: Db, payload: CapturePayload, stocks: Map<string, ReturnType<typeof parseStock>>) {
  const screened = payload.items.filter((i): i is ScreenerItem => i.kind === "screener").flatMap(parseScreener);
  const tickers = new Set([...screened.map(s => s.ticker), ...stocks.keys()]);
  for (const ticker of tickers) {
    const sc = screened.find(s => s.ticker === ticker);
    const st = stocks.get(ticker);
    const asOf = st?.asOf ?? sc!.asOf;
    const pfv = st?.fairValue && st.closePrice ? st.closePrice / st.fairValue : sc?.priceToFairValue ?? null;
    const values = {
      ticker, holdingName: st?.name ?? sc?.name ?? null,
      economicMoat: st?.moat ?? sc?.moat ?? null,
      priceToFairValue: pfv,
      starRating: st?.stars ?? sc?.stars ?? null,
      uncertainty: st?.uncertainty ?? sc?.uncertainty ?? null,
      capitalAllocation: st?.capitalAllocation ?? null,
      fairValueType: "analyst",
      asOfDate: asOf,
      importedAt: new Date().toISOString(),
    };
    db.insert(morningstarData).values(values).onConflictDoUpdate({ target: [morningstarData.ticker, morningstarData.asOfDate], set: values }).run();
  }
}

/* ── reading ─────────────────────────────────────────────────────────── */

export type MorningstarStockView = Omit<typeof morningstarStocks.$inferSelect, "analysisJson" | "keyMetricsJson" | "valuationJson" | "dividendsJson"> & {
  analysis: AnalysisBlock[]; keyMetrics: Record<string, Rows>; valuation: Rows[];
};

export async function latestMorningstarStock(ticker: string, db: Db = getDb()): Promise<MorningstarStockView | null> {
  ensureMorningstarSchema(db);
  const row = (await db.select().from(morningstarStocks).where(eq(morningstarStocks.ticker, ticker)).orderBy(desc(morningstarStocks.asOf)).limit(1))[0];
  if (!row) return null;
  const { analysisJson, keyMetricsJson, valuationJson, ...withDividends } = row;
  const rest: Omit<typeof withDividends, "dividendsJson"> = { ...withDividends };
  delete (rest as { dividendsJson?: unknown }).dividendsJson;
  return { ...rest, analysis: JSON.parse(analysisJson ?? "[]"), keyMetrics: JSON.parse(keyMetricsJson ?? "{}"), valuation: JSON.parse(valuationJson ?? "[]") };
}

export async function latestMorningstarForecast(ticker: string, db: Db = getDb()) {
  ensureMorningstarSchema(db);
  const row = (await db.select().from(morningstarForecasts).where(eq(morningstarForecasts.ticker, ticker)).orderBy(desc(morningstarForecasts.asOf)).limit(1))[0];
  return row ? { ...row, tables: JSON.parse(row.tablesJson) as Rows[] } : null;
}

export async function latestScreen(db: Db = getDb()) {
  ensureMorningstarSchema(db);
  const latest = (await db.select({ asOf: morningstarScreen.asOf }).from(morningstarScreen).orderBy(desc(morningstarScreen.asOf)).limit(1))[0];
  if (!latest) return { asOf: null as string | null, rows: [] as (typeof morningstarScreen.$inferSelect)[] };
  return { asOf: latest.asOf, rows: await db.select().from(morningstarScreen).where(eq(morningstarScreen.asOf, latest.asOf)) };
}

export async function recentResearch(limit = 40, ticker?: string, db: Db = getDb()) {
  ensureMorningstarSchema(db);
  const q = db.select().from(morningstarResearch);
  const rows = ticker ? q.where(eq(morningstarResearch.ticker, ticker)) : q;
  return await rows.orderBy(desc(morningstarResearch.date), desc(morningstarResearch.id)).limit(limit);
}

/** Latest stock-page capture per ticker, for comparisons across the tracked list. */
export async function latestStocksByTicker(db: Db = getDb()) {
  ensureMorningstarSchema(db);
  const rows = await db.select({
    ticker: morningstarStocks.ticker, asOf: morningstarStocks.asOf, fairValue: morningstarStocks.fairValue,
    stars: morningstarStocks.stars, moat: morningstarStocks.moat, uncertainty: morningstarStocks.uncertainty,
    capitalAllocation: morningstarStocks.capitalAllocation, costOfEquity: morningstarStocks.costOfEquity,
    latestNoteTitle: morningstarStocks.latestNoteTitle, latestNoteDate: morningstarStocks.latestNoteDate,
  }).from(morningstarStocks).orderBy(desc(morningstarStocks.asOf));
  const out = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!out.has(r.ticker)) out.set(r.ticker, r);
  return out;
}

/** Our model and Morningstar disagree by more than this share of Morningstar's value. */
export const FAIR_VALUE_GAP_FLAG = 0.3;
export function fairValueGap(ours: number | null | undefined, theirs: number | null | undefined): number | null {
  if (ours == null || theirs == null || !(theirs > 0)) return null;
  return ours / theirs - 1;
}

export async function hasResearchSince(ticker: string, date: string, db: Db = getDb()) {
  ensureMorningstarSchema(db);
  return !!(await db.select({ id: morningstarResearch.id }).from(morningstarResearch)
    .where(and(eq(morningstarResearch.ticker, ticker), eq(morningstarResearch.date, date))).limit(1))[0];
}
