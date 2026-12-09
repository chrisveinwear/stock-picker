/**
 * Research commentary: a one-paragraph valuation summary for reports, and the
 * four-paragraph GOLD thesis. Model choice comes from the live catalogue
 * (local Ollama models plus OpenCode models); calls go through the AI gateway.
 */
import { AiError } from "./errors";
import { complete } from "./gateway";
import type { ModelProfile } from "./models";
import { OLLAMA_URL, OPENCODE_URL, fetchJson } from "./transports/http";
import { freeQuotaUntil, runOpenCode } from "./transports/opencode";
import type {
  CommentaryModel, CommentaryOptions, CommentaryResult, ModelCatalog, ModelTestAttempt, ModelTestResult,
} from "@/app/research/model-options";

export { openCodeHint, resetOpenCodeState } from "./transports/opencode";
export { stripThinking } from "./transports/thinking";

const preferredLocalModel = "ollama/qwen3:4b";
const preferredFreeModel = "opencode/deepseek-v4.1-flash-free";
const MAX_OUTPUT = 768;
const NO_MODEL_HINT = "Start Ollama with a local chat model, or check the OpenCode CLI, then click Refresh models.";

interface CloudModel {
  id: string; name: string; type: string; recommended_api?: string;
  cost?: { text?: { input?: { price?: number; cache?: Record<string, number> }; output?: { price?: number } }; multipliers?: unknown };
}

async function cloudModels(): Promise<CommentaryModel[]> {
  const key = process.env.OPENCODE_API_KEY;
  const [catalog, listings] = await Promise.all([
    fetchJson(OPENCODE_URL + "/v1/models", { headers: key ? { Authorization: "Bearer " + key } : {} }),
    runOpenCode(["models"]),
  ]);
  const listed = new Set(listings.stdout.trim().split(/\s+/));
  return (catalog.data as CloudModel[]).flatMap(m => {
    if (m.type !== "chat" || !/^[a-z0-9._-]+$/.test(m.id) || !m.cost?.text || m.cost.multipliers) return [];
    const { input, output } = m.cost.text;
    if (typeof input?.price !== "number" || typeof output?.price !== "number") return [];
    const rate = Math.max(input.price, ...Object.values(input.cache ?? {}));
    if (![rate, output.price].every(n => Number.isFinite(n) && n >= 0)) return [];
    const id = "opencode/" + m.id;
    const free = !rate && !output.price;
    if (free && (freeQuotaUntil() > Date.now() || !listed.has(id))) return [];
    // Only expose low-cost text endpoints with simple, single-tier pricing.
    if (!free && (!key || m.recommended_api !== "chat-completions" || rate > 1 || output.price > 2)) return [];
    if (Object.keys(m.cost).some(field => field !== "text")) return [];
    if (Object.keys(input).some(field => field !== "price" && field !== "cache")) return [];
    if (Object.keys(output).some(field => field !== "price")) return [];
    return [{ id, label: m.name || m.id, input: rate, output: output.price }];
  }).sort((a, b) => Number(b.id === preferredFreeModel) - Number(a.id === preferredFreeModel)
    || (a.input + a.output) - (b.input + b.output) || a.label.localeCompare(b.label));
}

async function localModels(): Promise<CommentaryModel[]> {
  const tags = await fetchJson(OLLAMA_URL + "/api/tags");
  const models = await Promise.all((tags.models as { name: string }[]).map(async ({ name }) => {
    const info = await fetchJson(OLLAMA_URL + "/api/show", { method: "POST", body: JSON.stringify({ model: name }) }).catch(() => null);
    if (!info?.capabilities?.includes("completion") || info.remote_model || info.remote_host || /:.*cloud/i.test(name)) return [];
    const thinking = info.capabilities.includes("thinking");
    return [{ id: "ollama/" + name, label: name, input: 0, output: 0, ...(thinking ? { thinking } : {}) }];
  }));
  const preferred = (m: CommentaryModel) => m.id === preferredLocalModel;
  return models.flat().sort((a, b) => Number(preferred(b)) - Number(preferred(a)) || a.label.localeCompare(b.label));
}

export async function modelCatalog(): Promise<ModelCatalog> {
  const [ollama, opencode] = await Promise.allSettled([localModels(), cloudModels()]);
  const models = [...(ollama.status === "fulfilled" ? ollama.value : []), ...(opencode.status === "fulfilled" ? opencode.value : [])];
  const status = [];
  if (ollama.status === "rejected") status.push("Ollama offline.");
  else if (!ollama.value.length) status.push("Waiting for a local Ollama chat model.");
  if (freeQuotaUntil() > Date.now()) status.push("OpenCode free quota reached. Try again after " + new Date(freeQuotaUntil()).toISOString() + ".");
  else if (opencode.status === "rejected" || !opencode.value.length) status.push("OpenCode unavailable. Check the CLI connection and refresh.");
  if (!process.env.OPENCODE_API_KEY) status.push("For paid models, set OPENCODE_API_KEY in web/.env.local.");
  return { models, status };
}

/** A catalogue entry as a gateway model profile. */
export function profileFromCatalogue(m: CommentaryModel): ModelProfile {
  const paid = m.input > 0 || m.output > 0;
  return {
    id: m.id,
    transport: m.id.startsWith("ollama/") ? "ollama" : paid ? "opencode-http" : "opencode-cli",
    model: m.id.startsWith("ollama/") ? m.id.slice("ollama/".length) : m.id,
    label: m.label,
    price: { input: m.input, output: m.output },
    local: m.id.startsWith("ollama/"),
    ...(m.thinking ? { thinking: true } : {}),
  };
}

/** Up to three candidates: Auto and Auto-online use free models only. */
async function candidates(options: CommentaryOptions): Promise<ModelProfile[]> {
  const onlineOnly = options.model === "auto-online";
  const models = onlineOnly ? await cloudModels().catch(() => []) : (await modelCatalog()).models;
  const chosen = onlineOnly || options.model === "auto"
    ? models.filter(m => !m.input && !m.output)
    : models.filter(m => m.id === options.model);
  return chosen.slice(0, 3).map(profileFromCatalogue);
}

/** Numbers in the prose must already appear in the evidence. */
export function unsupportedNumbers(prose: string, evidence: string): string[] {
  const numbers = (value: string) => value.replace(/(?<=\d),(?=\d{3}\b)/g, "").match(/-?\d+(?:\.\d+)?/g) ?? [];
  const observed = new Set(numbers(evidence).map(Number));
  return numbers(prose).filter(n => !observed.has(Number(n)));
}

const thesisSections = ["valuation", "marketEvidence", "changes", "outlook"] as const;
const thesisFormat = {
  type: "object", additionalProperties: false, required: thesisSections,
  properties: Object.fromEntries(thesisSections.map(name => [name, { type: "string", maxLength: 1500 }])),
};

const GOLD_INSTRUCTION = "Write a GOLD investment thesis in four substantive plain-text paragraphs. First assess the futures price versus the cost anchor and explain the limits of that anchor. Then weigh mine supply, central-bank and ETF demand, real yields, the dollar and positioning where observations exist. Next reconcile the prior thesis with changes in market evidence, underlying USD assumptions and the model verdict. End with what would strengthen or weaken the monetary thesis and the implications for the AUD Perth Mint holding. Refer to the supplied sources by name. Leave numerical detail to the evidence tables. Never introduce a new figure, target, forecast or trading instruction. Distinguish missing observations and historical claims from current evidence. A single positioning reading cannot explain a price change. An empty news search does not establish an absence of market events. Keep the model median separate from the source weighted average, and distinguish price risk from counterparty risk.";
const SUMMARY_INSTRUCTION = "Write one short plain-text paragraph explaining the valuation assumptions and main uncertainty. When the market research contains relevant dated evidence, explain how it bears on that uncertainty. Use only the report as evidence. Do not invent figures or give trading instructions; only use numbers that appear in the report.";

/** Local models return the gold thesis as JSON fields; join them into paragraphs. */
function parseGold(text: string, profile: ModelProfile): string {
  if (profile.transport !== "ollama") return text;
  let fields: Record<string, unknown>;
  try { fields = JSON.parse(text); } catch { throw new AiError("bad_output", "thesis reply was not JSON", undefined, text.slice(0, 1500)); }
  if (!thesisSections.every(key => typeof fields?.[key] === "string" && (fields[key] as string).trim())) {
    throw new AiError("bad_output", "thesis reply was missing sections");
  }
  return thesisSections.map(key => (fields[key] as string).trim()).join("\n\n");
}

const MAX_COMMENTARY_CHARS = 6000;

/** True when any paragraph ends without sentence punctuation, the sign of a cut-off reply. */
export function unfinishedParagraphs(text: string): boolean {
  return text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean).some(p => !/[.!?…)"'”’]$/.test(p));
}

export async function commentary(options: CommentaryOptions, source: string, kind: "gold" | "summary" = "summary"): Promise<CommentaryResult> {
  const profiles = await candidates(options);
  if (!profiles.length) return { status: "No eligible commentary model is available.", hint: NO_MODEL_HINT };
  const evidence = kind === "gold" ? source : source.slice(0, 16000);
  const result = await complete({
    role: kind === "gold" ? "goldThesis" : "commentary",
    instruction: kind === "gold" ? GOLD_INSTRUCTION : SUMMARY_INSTRUCTION,
    untrusted: [{ label: kind === "gold" ? "gold evidence" : "research report", text: evidence }],
    profiles,
    maxOutputTokens: MAX_OUTPUT,
    ...(kind === "gold" ? { jsonSchema: thesisFormat, parse: parseGold } : {}),
    validate: text => {
      const problems: string[] = [];
      const extra = unsupportedNumbers(text, evidence);
      if (extra.length) problems.push(`figures not in the evidence: ${extra.slice(0, 5).join(", ")}`);
      if ((kind === "gold" || text.length >= 200) && unfinishedParagraphs(text)) problems.push("a paragraph stops mid-sentence (output was cut off)");
      if (text.length > MAX_COMMENTARY_CHARS) problems.push(`longer than ${MAX_COMMENTARY_CHARS} characters`);
      return problems;
    },
    paid: { allow: options.allowPaid === true, perCallCapUsd: options.capUsd },
  });
  if (result.ok) return { model: result.profile.id, text: result.text };
  if (result.attempts.length && result.attempts.every(a => a.failureClass === "skipped")) {
    return { status: "Paid commentary skipped. Enable paid models and set a sufficient per-report cap." };
  }
  return result.hint
    ? { status: `Commentary failed. ${result.hint} Details: ${result.error}`, hint: result.hint }
    : { status: result.error };
}

/** One tiny prompt against the selected model(s), returning raw errors for the settings panel. */
export async function testCommentaryModel(options: CommentaryOptions): Promise<ModelTestResult> {
  if (options.model === "off") return { ok: false, attempts: [], status: "Commentary is off." };
  const profiles = await candidates(options);
  if (!profiles.length) return { ok: false, attempts: [], status: "No eligible commentary model is available.", hint: NO_MODEL_HINT };
  const result = await complete({
    role: "commentary", instruction: "Reply with the single word OK.", profiles, maxOutputTokens: 16,
    paid: { allow: options.allowPaid === true, perCallCapUsd: options.capUsd },
    retry: { classes: [], attempts: 1 },
  });
  const attempts: ModelTestAttempt[] = result.attempts.map(a => ({
    model: a.profile.id, label: a.profile.label, ok: a.ok, ms: a.latencyMs,
    ...(a.ok && result.ok ? { text: result.text.slice(0, 200) } : {}),
    ...(a.ok ? {} : { error: a.failureClass === "skipped" ? "paid model skipped" : a.error, hint: a.hint, raw: a.raw }),
  }));
  return { ok: result.ok, attempts, ...(result.ok ? {} : { hint: result.hint }) };
}
