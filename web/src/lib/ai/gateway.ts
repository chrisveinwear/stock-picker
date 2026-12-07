/**
 * The one entry point for model calls. A caller names its job (role), gives an
 * instruction and any fetched text as untrusted blocks, and optionally a parse
 * and validate step. The gateway walks the model ladder, retries only short
 * throttles, steps up on every other failure, enforces paid-model budgets and
 * logs each attempt to `ai_calls`.
 */
import { AiError, asAiError, type FailureClass } from "./errors";
import { costUsd, estimateTokens, isPaid, ladderFor, type ModelProfile, type Role, type Transport } from "./models";
import { appCallLog, startOfToday, type CallLog } from "./call-log";
import { buildPrompt, type UntrustedBlock } from "./untrusted";
import type { TransportFn, TransportRequest } from "./transports/types";

export type CompleteRequest = {
  role: Role;
  instruction: string;
  untrusted?: UntrustedBlock[];
  /** Candidates in order; defaults to the role's ladder. */
  profiles?: ModelProfile[];
  maxOutputTokens?: number;
  timeoutMs?: number;
  minChars?: number;
  jsonSchema?: object;
  emit?: (text: string) => void;
  /** Turn raw text into the final answer; throw AiError("bad_output") to step up. */
  parse?: (text: string, profile: ModelProfile) => string;
  /** Problems with the answer; any problem steps up to the next model. */
  validate?: (text: string, profile: ModelProfile) => string[];
  /** Paid models are skipped unless allowed and the worst-case cost fits the per-call cap. */
  paid?: { allow: boolean; perCallCapUsd: number };
  /** Failure classes retried on the same model before stepping up. Default: rate limits, 3 tries. */
  retry?: { classes: FailureClass[]; attempts: number };
  ticker?: string | null;
  onAttemptFailed?: (attempt: Attempt, next: ModelProfile | null) => void;
};

export type Attempt = {
  profile: ModelProfile;
  ok: boolean;
  failureClass?: FailureClass;
  error?: string;
  hint?: string;
  raw?: string;
  latencyMs: number;
};

export type CompleteResult =
  | { ok: true; text: string; profile: ModelProfile; model: string | null; attempts: Attempt[]; costUsd: number; callId: number | null }
  | { ok: false; attempts: Attempt[]; error: string; hint?: string };

export type GatewayDeps = {
  transports?: Partial<Record<Transport, TransportFn>>;
  log?: CallLog | null;
  sleep?: (ms: number) => Promise<void>;
  dailyCapUsd?: number;
};

async function defaultTransports(): Promise<Record<Transport, TransportFn>> {
  const [{ claudeCli }, { openrouter }, { ollama }, { openCodeCli, openCodeHttp }] = await Promise.all([
    import("./transports/claude-cli"), import("./transports/openrouter"),
    import("./transports/ollama"), import("./transports/opencode"),
  ]);
  return { "claude-cli": claudeCli, openrouter, ollama, "opencode-cli": openCodeCli, "opencode-http": openCodeHttp };
}

export const dailyCapUsd = () => {
  const value = Number(process.env.AI_DAILY_CAP_USD);
  return Number.isFinite(value) && value >= 0 ? value : 1;
};

const sleepMs = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export async function complete(request: CompleteRequest, deps: GatewayDeps = {}): Promise<CompleteResult> {
  const transports = { ...(await defaultTransports()), ...deps.transports };
  const log = deps.log === undefined ? await appCallLog() : deps.log;
  const sleep = deps.sleep ?? sleepMs;
  const cap = deps.dailyCapUsd ?? dailyCapUsd();
  const retry = request.retry ?? { classes: ["rate_limited"], attempts: 3 };
  const prompt = buildPrompt(request.instruction, request.untrusted);
  const profiles = request.profiles ?? ladderFor(request.role);
  const maxOut = request.maxOutputTokens ?? 1024;
  const attempts: Attempt[] = [];
  const exhausted = new Set<Transport>();

  const fail = (attempt: Attempt, index: number) => {
    attempts.push(attempt);
    console.error(`[ai] ${request.role} ${attempt.profile.id} ${attempt.failureClass}: ${attempt.error}`);
    request.onAttemptFailed?.(attempt, profiles[index + 1] ?? null);
  };

  for (const [index, profile] of profiles.entries()) {
    const transport = transports[profile.transport];
    if (exhausted.has(profile.transport)) continue;
    if (!transport) {
      fail({ profile, ok: false, failureClass: "unavailable", error: `no transport for ${profile.transport}`, latencyMs: 0 }, index);
      continue;
    }

    if (isPaid(profile)) {
      const worst = costUsd(profile, estimateTokens(prompt) + 256, maxOut);
      const reason = !request.paid?.allow ? "paid models are off"
        : !(request.paid.perCallCapUsd >= worst) ? `worst-case cost $${worst.toFixed(4)} exceeds the per-call cap`
        : log && log.spendSince(startOfToday()) + worst > cap ? `today's AI spend would pass the $${cap.toFixed(2)} daily cap`
        : null;
      if (reason) {
        fail({ profile, ok: false, failureClass: "skipped", error: reason,
          hint: "Enable paid models with a per-report cap, or raise AI_DAILY_CAP_USD.", latencyMs: 0 }, index);
        continue;
      }
    }

    for (let tryNo = 1; ; tryNo++) {
      const started = Date.now();
      const transportRequest: TransportRequest = {
        prompt, maxOutputTokens: request.maxOutputTokens, timeoutMs: request.timeoutMs,
        emit: request.emit, jsonSchema: request.jsonSchema, minChars: request.minChars,
      };
      let failure: AiError;
      try {
        const result = await transport(profile, transportRequest);
        const text = request.parse ? request.parse(result.text, profile) : result.text;
        const problems = request.validate?.(text, profile) ?? [];
        if (problems.length) throw new AiError("bad_output", `failed validation: ${problems.slice(0, 3).join("; ")}`, undefined, text.slice(0, 1500));
        const input = result.usage?.input ?? estimateTokens(prompt);
        const output = result.usage?.output ?? estimateTokens(result.text);
        const cost = costUsd(profile, input, output);
        const latencyMs = Date.now() - started;
        const callId = safeRecord(log, {
          role: request.role, profileId: profile.id, transport: profile.transport, ticker: request.ticker,
          inputTokens: input, outputTokens: output, estimated: !result.usage, costUsd: cost, latencyMs, outcome: "ok",
        });
        attempts.push({ profile, ok: true, latencyMs });
        return { ok: true, text, profile, model: result.model ?? profile.model, attempts, costUsd: cost, callId };
      } catch (error) {
        failure = asAiError(error);
      }
      const latencyMs = Date.now() - started;
      const input = estimateTokens(prompt);
      safeRecord(log, {
        role: request.role, profileId: profile.id, transport: profile.transport, ticker: request.ticker,
        inputTokens: input, outputTokens: 0, estimated: true, costUsd: costUsd(profile, input, 0), latencyMs,
        outcome: "failed", failureClass: failure.failureClass, error: failure.message,
      });
      if (retry.classes.includes(failure.failureClass) && tryNo < retry.attempts) {
        const wait = Math.min(30_000, 2 ** tryNo * 1000) + Math.floor(Math.random() * 500);
        console.error(`[ai] ${request.role} ${profile.id} ${failure.failureClass}, retry ${tryNo + 1}/${retry.attempts} in ${wait}ms`);
        await sleep(wait);
        continue;
      }
      if (failure.failureClass === "quota") exhausted.add(profile.transport);
      fail({ profile, ok: false, failureClass: failure.failureClass, error: failure.message, hint: failure.hint, raw: failure.raw, latencyMs }, index);
      break;
    }
  }

  const hint = attempts.map(a => a.hint).find(Boolean);
  const error = attempts.length
    ? attempts.map(a => `${a.profile.label}: ${a.error}`).join(" · ")
    : "No model is configured for this job.";
  return { ok: false, attempts, error, hint };
}

function safeRecord(log: CallLog | null, call: Parameters<CallLog["record"]>[0]): number | null {
  if (!log) return null;
  try { return log.record(call); } catch (error) {
    console.error("[ai] could not log call:", error instanceof Error ? error.message : error);
    return null;
  }
}
