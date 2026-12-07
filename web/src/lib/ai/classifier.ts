/**
 * News classifier: one batched call per refresh for all new headlines across
 * all holdings, through the shared AI gateway (role "newsClassifier").
 * Headlines and theses go in as untrusted data; the reply is checked against a
 * strict shape, and any item that fails stays unclassified for a later batch.
 */
import { complete } from "./gateway";
import { AiError } from "./errors";
import { ladderFor } from "./models";
import { claudeAvailable } from "./transports/claude-cli";

export type NewsClassification = {
  sentiment: "positive" | "neutral" | "negative";
  impact: "high" | "medium" | "low";
  thesisFlag: boolean;
  thesisNote: string | null;
  aiSummary: string;
};

export type ClassifyInput = {
  ticker: string;
  companyName: string | null;
  title: string;
  summary?: string;
  publishedAt?: string;
};

/** Larger batches are cut here; the rest stay unclassified and go in the next batch. */
export const MAX_BATCH = 60;
const SENTIMENTS = new Set(["positive", "neutral", "negative"]);
const IMPACTS = new Set(["high", "medium", "low"]);

export function classifierAvailable(): boolean {
  return ladderFor("newsClassifier").some(p => p.transport !== "claude-cli" || claudeAvailable());
}

/** Pull the first JSON array/object out of a response, tolerating prose and fences. */
export function extractJson(text: string): string {
  const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.search(/[[{]/);
  if (start === -1) return body.trim();
  const open = body[start];
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  for (let i = start; i < body.length; i++) {
    if (body[i] === open) depth++;
    else if (body[i] === close && --depth === 0) return body.slice(start, i + 1);
  }
  return body.slice(start).trim();
}

const clip = (value: string, max: number) => value.trim().replace(/\s+/g, " ").slice(0, max);

/** Check one reply item; null when it does not match the expected shape. */
function checkItem(raw: unknown): (NewsClassification & { index: number }) | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (!Number.isInteger(c.index)) return null;
  if (typeof c.sentiment !== "string" || !SENTIMENTS.has(c.sentiment)) return null;
  if (typeof c.impact !== "string" || !IMPACTS.has(c.impact)) return null;
  if (typeof c.thesisFlag !== "boolean") return null;
  if (c.thesisNote !== null && c.thesisNote !== undefined && typeof c.thesisNote !== "string") return null;
  if (typeof c.aiSummary !== "string") return null;
  return {
    index: c.index as number,
    sentiment: c.sentiment as NewsClassification["sentiment"],
    impact: c.impact as NewsClassification["impact"],
    thesisFlag: c.thesisFlag,
    thesisNote: typeof c.thesisNote === "string" && c.thesisNote.trim() ? clip(c.thesisNote, 300) : null,
    aiSummary: clip(c.aiSummary, 400),
  };
}

/**
 * Parse a reply into one classification per input (null where the reply has no
 * valid entry). Throws bad_output when nothing usable came back.
 */
export function parseClassifications(text: string, count: number): (NewsClassification | null)[] {
  let parsed: unknown;
  try { parsed = JSON.parse(extractJson(text)); } catch {
    throw new AiError("bad_output", "classifier reply was not JSON", undefined, text.slice(0, 1500));
  }
  if (!Array.isArray(parsed)) throw new AiError("bad_output", "classifier reply was not a JSON array", undefined, text.slice(0, 1500));
  const byIndex = new Map<number, NewsClassification>();
  for (const item of parsed) {
    const checked = checkItem(item);
    if (checked && checked.index >= 0 && checked.index < count && !byIndex.has(checked.index)) {
      const { index, ...classification } = checked;
      byIndex.set(index, classification);
    }
  }
  if (count && !byIndex.size) throw new AiError("bad_output", "classifier reply had no valid items", undefined, text.slice(0, 1500));
  return Array.from({ length: count }, (_, i) => byIndex.get(i) ?? null);
}

const INSTRUCTION =
  "You are classifying ASX equity news for a long-term value investor (Buffett/Graham style). " +
  "For each news item, judge its sentiment for shareholders, its likely impact on the investment case, " +
  "and whether it materially supports or challenges that holding's investment thesis. " +
  "Be conservative: most routine news is neutral and low impact. Reserve \"high\" impact for earnings results, " +
  "guidance changes, M&A, management or board changes, regulatory or legal actions, capital raisings, or dividend changes.\n\n" +
  "Respond with ONLY a JSON array (no prose, no code fence), one object per news item, using the item's number as index:\n" +
  '[{"index": <number>, "sentiment": "positive"|"neutral"|"negative", "impact": "high"|"medium"|"low", ' +
  '"thesisFlag": <boolean>, "thesisNote": <short string or null>, "aiSummary": <one concise sentence on why it matters to a holder>}]';

/**
 * Classify news items (across holdings) in one call. Returns one entry per
 * input, in order; null entries stay unclassified. Throws when no model works,
 * so the caller can store everything unclassified and report why.
 */
export async function classifyNews(
  items: ClassifyInput[],
  thesisByTicker: Record<string, string>,
): Promise<(NewsClassification | null)[]> {
  if (!items.length) return [];
  const batch = items.slice(0, MAX_BATCH);
  const news = batch.map((it, i) => {
    const date = it.publishedAt ? ` [${it.publishedAt.slice(0, 10)}]` : "";
    const snip = it.summary ? ` — ${it.summary.slice(0, 240)}` : "";
    return `${i}. (${it.ticker}, ${it.companyName ?? it.ticker})${date} ${it.title}${snip}`;
  }).join("\n");
  const theses = Object.entries(thesisByTicker).filter(([, v]) => v).map(([t, v]) => `- ${t}: ${v}`).join("\n");

  let parsed: (NewsClassification | null)[] = [];
  const result = await complete({
    role: "newsClassifier",
    instruction: INSTRUCTION,
    untrusted: [
      { label: "investment theses on file", text: theses || "(no prior theses on file)" },
      { label: "news items", text: news },
    ],
    timeoutMs: 120_000,
    maxOutputTokens: 200 * batch.length + 200,
    parse: text => { parsed = parseClassifications(text, batch.length); return text; },
  });
  if (!result.ok) throw new Error(result.hint ? `${result.hint} (${result.error})` : result.error);
  return items.map((_, i) => (i < batch.length ? parsed[i] : null));
}
