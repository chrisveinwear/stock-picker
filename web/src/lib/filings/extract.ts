/**
 * Read KPI figures out of a report's page text with the AI gateway, then keep only figures
 * that can be traced: the quoted line must appear on the cited page and must contain the
 * number. Anything else is rejected with a reason and never stored.
 */
import { complete, type GatewayDeps } from "../ai/gateway";
import { metricsFor, type MetricDef } from "./kpi-schema";
import type { SectorSchema } from "./sources";

export type ExtractedFact = {
  metric: string;
  label: string;
  period: string;
  periodEnd: string | null;
  periodType: "annual" | "half" | "quarter" | "point" | "guidance";
  value: number;
  unit: string;
  scale: number;
  page: number;
  quote: string;
};

export type RejectedFact = { fact: unknown; reason: string };

const PERIOD_TYPES = ["annual", "half", "quarter", "point", "guidance"] as const;
const SCALES = [1, 1e3, 1e6, 1e9];
/** Characters of page text sent in one extraction call. */
export const PAGE_BUDGET_CHARS = 90_000;

/** Unicode dashes, quotes and spaces read differently by PDF libraries and models. */
export function normaliseText(s: string): string {
  return s.normalize("NFKC")
    .replace(/[‐-―−]/g, "-").replace(/[‘’′]/g, "'").replace(/[“”]/g, "\"")
    .replace(/[  -​ ]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Every number written in a line: "10,982" → 10982, "(76)" → -76, "2.05%" → 2.05, "$5.05" → 5.05. */
export function numbersIn(line: string): number[] {
  const out: number[] = [];
  const re = /(\()?-?\s?[$€£]?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(\))?/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    const n = Number(m[2].replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    const negative = (m[1] && m[3]) || /^-/.test(m[0].replace(/\(/, ""));
    out.push(negative ? -n : n);
  }
  return out;
}

const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** The quote holds the value as printed, allowing for a sign written as parentheses or a dash. */
export function quoteContainsValue(quote: string, value: number): boolean {
  return numbersIn(quote).some(n => same(Math.abs(n), Math.abs(value)));
}

const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s).toISOString().slice(0, 10) === s;

export function validateFacts(raw: unknown[], pages: string[], metrics: MetricDef[], sentPages?: Set<number>):
  { accepted: ExtractedFact[]; rejected: RejectedFact[] } {
  const accepted: ExtractedFact[] = [], rejected: RejectedFact[] = [];
  const byKey = new Map(metrics.map(m => [m.key, m]));
  const seen = new Set<string>();
  const pageText = pages.map(normaliseText);
  for (const fact of raw) {
    const f = fact as Partial<ExtractedFact>;
    const reject = (reason: string) => rejected.push({ fact, reason });
    const def = typeof f?.metric === "string" ? byKey.get(f.metric) : undefined;
    if (!def) { reject(`unknown metric ${String(f?.metric)}`); continue; }
    const label = typeof f.label === "string" ? f.label.trim().slice(0, 80) : "";
    if (def.perLabel && !label) { reject(`${def.key} needs a label (asset, commodity or segment)`); continue; }
    if (typeof f.value !== "number" || !Number.isFinite(f.value)) { reject("value is not a number"); continue; }
    if (!Number.isInteger(f.page) || f.page! < 1 || f.page! > pages.length) { reject(`page ${String(f.page)} is not in the document`); continue; }
    if (sentPages && !sentPages.has(f.page!)) { reject(`page ${f.page} was not among the pages provided`); continue; }
    const quote = typeof f.quote === "string" ? f.quote.trim() : "";
    if (!quote || quote.length > 400) { reject("quote is missing or too long"); continue; }
    if (!pageText[f.page! - 1].includes(normaliseText(quote))) { reject(`quote does not appear on page ${f.page}`); continue; }
    if (!quoteContainsValue(quote, f.value)) { reject(`quote does not contain the number ${f.value}`); continue; }
    if (typeof f.period !== "string" || !f.period.trim()) { reject("period is missing"); continue; }
    if (f.periodEnd != null && !isDate(f.periodEnd)) { reject(`period end ${String(f.periodEnd)} is not an ISO date`); continue; }
    if (!PERIOD_TYPES.includes(f.periodType as typeof PERIOD_TYPES[number])) { reject(`period type ${String(f.periodType)} is not one of ${PERIOD_TYPES.join(", ")}`); continue; }
    const unit = typeof f.unit === "string" ? f.unit.trim() : "";
    if (!unit || unit.length > 16) { reject("unit is missing"); continue; }
    if (!SCALES.includes(f.scale as number)) { reject(`scale ${String(f.scale)} is not 1, 1e3, 1e6 or 1e9`); continue; }
    if (def.unit === "percent" && (unit !== "%" || f.scale !== 1)) { reject(`${def.key} must be in % with scale 1`); continue; }
    if (def.unit === "date" && !(Number.isInteger(f.value) && f.value >= 1990 && f.value <= 2200)) { reject(`${def.key} must be a year`); continue; }
    const key = `${def.key}|${label.toLowerCase()}|${f.period.trim().toLowerCase()}`;
    if (seen.has(key)) { reject("duplicate of an earlier figure"); continue; }
    seen.add(key);
    accepted.push({ metric: def.key, label, period: f.period.trim(), periodEnd: f.periodEnd ?? null, periodType: f.periodType as ExtractedFact["periodType"],
      value: f.value, unit, scale: f.scale as number, page: f.page!, quote });
  }
  return { accepted, rejected };
}

/** Pages most likely to hold the metrics, by distinct keyword hits, kept in page order within the budget. */
export function selectPages(pages: string[], metrics: MetricDef[], budget = PAGE_BUDGET_CHARS): number[] {
  const keywords = [...new Set(metrics.flatMap(m => m.keywords.map(k => k.toLowerCase())))];
  const scored = pages.map((text, i) => {
    const lower = text.toLowerCase();
    const hits = keywords.filter(k => lower.includes(k)).length;
    const numbers = (text.match(/\d/g) ?? []).length;
    return { page: i + 1, score: hits + (i < 3 ? 100 : 0) + (numbers > 20 ? 0.5 : 0), size: text.length + 20 };
  }).filter(p => p.score > 0.5 && pages[p.page - 1].trim());
  scored.sort((a, b) => b.score - a.score || a.page - b.page);
  const chosen: number[] = [];
  let used = 0;
  for (const p of scored) {
    if (used + p.size > budget) continue;
    chosen.push(p.page);
    used += p.size;
  }
  return chosen.sort((a, b) => a - b);
}

export function buildInstruction(p: { ticker: string; issuer: string; title: string; documentType: string; metrics: MetricDef[] }): string {
  const list = p.metrics.map(m => `- ${m.key} (${m.label}; ${m.unit}${m.perLabel ? "; one entry per label" : ""}): ${m.hint}`).join("\n");
  return [
    `You read figures out of a company report for a personal investment database.`,
    `Company: ${p.issuer} (${p.ticker}). Document: "${p.title}" (${p.documentType}).`,
    `The document's pages are given below, each headed "=== PAGE n ===", one printed line per line.`,
    ``,
    `Find these figures:`,
    list,
    ``,
    `Rules:`,
    `- Report a figure only if it is printed in the pages. Never calculate, convert or estimate. If a figure is not there, leave it out.`,
    `- "quote" must be one complete line copied character for character from the cited page, and it must contain the number exactly as printed.`,
    `- "value" is the number as printed in that line, without thousands separators (e.g. "10,982" → 10982; "(76)" → -76; "2.05%" → 2.05; "$5.05" → 5.05; "505c" → 505).`,
    `- "unit": an ISO currency code for money (e.g. "AUD", "USD"); for per-share amounts the currency, or "AUc"/"USc" when printed in cents; "%" for percentages; "x" for multiples; "years"; "year" for dates; "shares" for counts of shares or securities; physical units such as "kt", "Mt", "koz", "MMboe", "USD/t" as printed.`,
    `- "scale": 1, 1000, 1000000 or 1000000000 — what the printed number must be multiplied by (e.g. a table headed "$m" → 1000000; "$bn" → 1000000000). Percentages and per-share amounts use 1.`,
    `- "period": the period label as the document states it (e.g. "FY26", "1H26", "Sep-26 quarter", "30 June 2026", "FY27 guidance"). "periodEnd": the ISO date the period ends or the balance is measured (null if not determinable). "periodType": annual, half, quarter, point (an as-at balance or ratio) or guidance.`,
    `- Prefer the current reporting period. Include the prior-period comparative only for the statutory figures (revenue, netProfit, operatingCashFlow, capex, netDebt, sharesOnIssue).`,
    `- "label": "" for a company-wide figure; otherwise the asset, commodity, segment or dividend name.`,
    `- "page": the page number from the "=== PAGE n ===" header.`,
    ``,
    `Reply with JSON only, no commentary: {"facts":[{"metric":"…","label":"…","period":"…","periodEnd":"YYYY-MM-DD"|null,"periodType":"…","value":0,"unit":"…","scale":1,"page":1,"quote":"…"}]}`,
  ].join("\n");
}

export function parseFactsJson(text: string): unknown[] {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = trimmed.indexOf("{"), end = trimmed.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("no JSON object in the reply");
  const parsed = JSON.parse(trimmed.slice(start, end + 1));
  if (!Array.isArray(parsed?.facts)) throw new Error("reply has no facts array");
  return parsed.facts;
}

export type ExtractionResult = {
  accepted: ExtractedFact[]; rejected: RejectedFact[]; pagesSent: number[]; model: string | null; error?: string;
};

export async function extractFacts(p: {
  ticker: string; issuer: string; title: string; documentType: string; schema: SectorSchema; pages: string[];
}, deps?: GatewayDeps): Promise<ExtractionResult> {
  const metrics = metricsFor(p.schema);
  const pagesSent = selectPages(p.pages, metrics);
  if (!pagesSent.length) return { accepted: [], rejected: [], pagesSent, model: null, error: "no page text (a scanned PDF?)" };
  const text = pagesSent.map(n => `=== PAGE ${n} ===\n${p.pages[n - 1]}`).join("\n\n");
  let raw: unknown[] = [];
  const result = await complete({
    role: "filingsExtractor", ticker: p.ticker,
    instruction: buildInstruction({ ...p, metrics }),
    untrusted: [{ label: `${p.title} (${p.ticker})`, text }],
    maxOutputTokens: 8000, timeoutMs: 10 * 60_000,
    parse: reply => { raw = parseFactsJson(reply); return reply; },
  }, deps);
  if (!result.ok) return { accepted: [], rejected: [], pagesSent, model: null, error: result.hint ? `${result.hint} (${result.error})` : result.error };
  const { accepted, rejected } = validateFacts(raw, p.pages, metrics, new Set(pagesSent));
  return { accepted, rejected, pagesSent, model: result.model };
}
