/**
 * LLM providers for research report generation.
 *
 * Two backends produce the same artefact (a raw markdown report as text):
 *  - "claude"   — the Claude Code CLI subprocess (existing path; authenticated
 *                 via the one-time `claude login`, no API key involved)
 *  - "nemotron" — OpenRouter's OpenAI-compatible chat/completions API, default
 *                 model is the free Nemotron 3 Ultra endpoint; requires
 *                 OPENROUTER_API_KEY in web/.env.local
 *
 * "auto" tries Claude first and falls back to Nemotron when Claude is
 * unavailable (binary missing, not logged in, usage/session limit reached,
 * timed out).
 */
import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

export type ReportProvider = "auto" | "claude" | "nemotron";

export type GenerationResult =
  | { ok: true; output: string; generatedBy: string }
  /** `unavailable` marks failures where trying the next provider makes sense
   *  (no credits, not logged in, no binary) vs. a hard request error. */
  | { ok: false; error: string; unavailable: boolean };

export const OPENROUTER_MODEL =
  process.env.REPORT_FALLBACK_MODEL ?? "nvidia/nemotron-3-ultra-550b-a55b:free";

const PROJECT_ROOT = path.join(process.cwd(), "..");

/**
 * Locate the Claude Code CLI without baking in a user's home directory:
 *  1. CLAUDE_BINARY env override
 *  2. `claude` on PATH
 *  3. ~/.local/bin/claude (the installer's symlink; launchd and Next may run
 *     with a minimal PATH that omits it)
 *  4. the newest versioned bundle under the Claude desktop app's data directory
 */
type EnvLike = Record<string, string | undefined>;

export function resolveClaudeBinary(
  env: EnvLike = process.env,
  home: string = os.homedir(),
): string {
  if (env.CLAUDE_BINARY) return env.CLAUDE_BINARY;

  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, "claude");
    if (fs.existsSync(candidate)) return candidate;
  }

  const symlink = path.join(home, ".local", "bin", "claude");
  if (fs.existsSync(symlink)) return symlink;

  const base = path.join(home, "Library", "Application Support", "Claude", "claude-code");
  if (fs.existsSync(base)) {
    const versions = fs.readdirSync(base).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    for (const v of versions.reverse()) {
      const candidate = path.join(base, v, "claude.app", "Contents", "MacOS", "claude");
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  return symlink; // will fail gracefully with "not found" error below
}

export const CLAUDE_BINARY = resolveClaudeBinary();

export function claudeAvailable(): boolean {
  return fs.existsSync(CLAUDE_BINARY);
}

/** Hard cap on one CLI generation. A healthy tool-less run finishes well inside
 *  this; past it the process is hung, and the route's 15-minute maxDuration
 *  would otherwise kill the request with no explanation. */
export const CLAUDE_TIMEOUT_MS = Number(process.env.CLAUDE_REPORT_TIMEOUT_MS) || 10 * 60_000;
/** Time between SIGTERM and SIGKILL once the timeout fires. */
const KILL_GRACE_MS = 5_000;

export type CliRunResult = {
  output: string;
  /** Model reported by the CLI's stream-json events, if any. */
  model: string | null;
  code: number | null;
  timedOut: boolean;
  spawnError?: string;
};

/** Model id from a stream-json event: the `system`/`init` event carries
 *  `model`, and each `assistant` message carries `message.model`. */
export function modelFromStreamEvent(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const e = event as { type?: unknown; model?: unknown; message?: { model?: unknown } };
  if (e.type === "system" && typeof e.model === "string" && e.model) return e.model;
  if (e.type === "assistant" && typeof e.message?.model === "string" && e.message.model) return e.message.model;
  return null;
}

/** Signal the child's whole process group (it is spawned detached, so it leads
 *  one), falling back to the child alone. This reaches MCP/tool grandchildren
 *  too, which would otherwise hold stdout open. */
function killTree(child: ChildProcess, signal: NodeJS.Signals) {
  if (child.pid == null) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try { child.kill(signal); } catch { /* already gone */ }
  }
}

/**
 * Spawn a CLI that writes Claude Code stream-json to stdout, forwarding text
 * blocks to `emit`. Enforces `timeoutMs`: on expiry the process group gets
 * SIGTERM, then SIGKILL after `killGraceMs`, and the promise resolves with
 * `timedOut: true` as soon as the child exits.
 */
export function runCliStream(
  binary: string,
  args: string[],
  opts: {
    emit: (text: string) => void;
    timeoutMs?: number;
    killGraceMs?: number;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
  },
): Promise<CliRunResult> {
  const { emit, timeoutMs = CLAUDE_TIMEOUT_MS, killGraceMs = KILL_GRACE_MS } = opts;
  return new Promise((resolve) => {
    let output = "";
    let model: string | null = null;
    let timedOut = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const child = spawn(binary, args, { cwd: opts.cwd, env: opts.env, detached: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child, "SIGTERM");
      killTimer = setTimeout(() => killTree(child, "SIGKILL"), killGraceMs);
    }, timeoutMs);

    const finish = (r: { code: number | null; spawnError?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({ output, model, timedOut, ...r });
    };

    let jsonBuf = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      jsonBuf += chunk.toString();
      const lines = jsonBuf.split("\n");
      jsonBuf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line);
          model = modelFromStreamEvent(event) ?? model;
          if (event.type === "assistant") {
            for (const block of event.message?.content ?? []) {
              if (block.type === "text" && block.text) {
                output += block.text;
                emit(block.text);
              }
            }
          }
          if (event.type === "result" && event.result && output.trim() === "") {
            output = event.result;
            emit(event.result);
          }
        } catch {
          // not valid JSON, skip
        }
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      console.error("[claude stderr]", chunk.toString());
    });

    child.on("error", (err) => finish({ code: null, spawnError: err.message }));
    // After a timeout, resolve on exit: a surviving grandchild could hold the
    // pipes open and delay `close` indefinitely.
    child.on("exit", (code) => { if (timedOut) finish({ code }); });
    child.on("close", (code) => finish({ code }));
  });
}

/**
 * The CLI prompt tells Claude Code to follow the format "in CLAUDE.md" /
 * "from COMMODITIES.md", which it reads from disk agentically. An API model has
 * no file access, so the referenced document is appended to the prompt instead.
 */
export function inlineReferenceDoc(prompt: string, type: "stock" | "metal" | "commodity"): string {
  const file = type === "stock" ? "CLAUDE.md" : "COMMODITIES.md";
  try {
    const content = fs.readFileSync(path.join(PROJECT_ROOT, file), "utf-8");
    return `${prompt}\n\n## Reference Document — ${file}\n\nYou cannot read files; the document referenced above is reproduced here in full. Follow its analysis format and philosophy exactly:\n\n${content}`;
  } catch {
    return prompt;
  }
}

export async function generateWithClaudeCli(
  prompt: string,
  emit: (text: string) => void,
  timeoutMs: number = CLAUDE_TIMEOUT_MS,
): Promise<GenerationResult> {
  if (!claudeAvailable()) {
    return {
      ok: false,
      error: `Claude CLI not found at ${CLAUDE_BINARY} (set CLAUDE_BINARY to override)`,
      unavailable: true,
    };
  }

  const run = await runCliStream(
    CLAUDE_BINARY,
    [
      "--output-format", "stream-json",
      "--verbose",
      "--dangerously-skip-permissions",
      // Reports are print-to-stdout only. Read stays allowed (COMMODITIES.md
      // reference), but mutating tools are blocked — observed runs otherwise
      // wander off editing report files themselves (source of reportDate
      // drift and 20-minute generations).
      // Network and sub-agent tools are blocked too: the prompt embeds fetched
      // news text, so a tool-enabled run would let injected text in an
      // article trigger fetches. Live context is supplied in the prompt.
      "--disallowedTools", "Write,Edit,NotebookEdit,Bash,WebFetch,WebSearch,Task,Agent",
      "--print",
      prompt,
    ],
    {
      emit,
      timeoutMs,
      cwd: PROJECT_ROOT,
      env: { ...process.env, HOME: process.env.HOME ?? os.homedir() },
    },
  );
  return interpretClaudeRun(run, timeoutMs);
}

/** Map a finished CLI run to a GenerationResult. */
export function interpretClaudeRun(run: CliRunResult, timeoutMs: number): GenerationResult {
  const fullOutput = run.output;

  if (run.spawnError) {
    return { ok: false, error: `Failed to start Claude CLI: ${run.spawnError}`, unavailable: true };
  }

  // A timed-out run is never saved, even with partial output: a truncated
  // report could pass the frontmatter checks and publish half an analysis.
  if (run.timedOut) {
    const limit = timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60_000)} minutes` : `${Math.round(timeoutMs / 1000)}s`;
    return {
      ok: false,
      error: `Claude CLI timed out after ${limit} and was killed; ${fullOutput.trim().length} chars of partial output discarded.`,
      unavailable: true,
    };
  }

  // Detect auth failure
  if (fullOutput.includes("Not logged in") || fullOutput.includes("Please run /login")) {
    return {
      ok: false,
      error: `Claude CLI is not authenticated. Run this once in your terminal:\n\n"${CLAUDE_BINARY}" login`,
      unavailable: true,
    };
  }

  // Detect rate/session limit — otherwise the limit message gets saved as a "report"
  // Only treat short outputs as a limit notice — a full commodity report can
  // legitimately mention "rate limit" (e.g. policy-rate limits) in its body.
  if (fullOutput.trim().length < 2000 && /hit your (usage|session) limit|usage limit reached|rate limit/i.test(fullOutput)) {
    const resetMatch = fullOutput.match(/resets?[^\n]*/i);
    const resetHint = resetMatch ? ` (${resetMatch[0].trim()})` : "";
    return { ok: false, error: `Claude CLI usage limit reached${resetHint}.`, unavailable: true };
  }

  if (run.code !== 0 && fullOutput.trim() === "") {
    return { ok: false, error: `Claude CLI exited with code ${run.code}`, unavailable: true };
  }

  // A clean exit with (near-)empty output is still a failure — observed
  // overnight: exit 0 with ~nothing on stdout produced a 17-byte stub
  // report. Report unavailable so "auto" falls through to Nemotron.
  if (fullOutput.trim().length < 500) {
    return {
      ok: false,
      error: `Claude CLI exited ${run.code ?? 0} but produced no report (${fullOutput.trim().length} chars)`,
      unavailable: true,
    };
  }

  // Record the model the CLI actually used. When the stream reported none, the
  // run used whatever the CLI's configured default was at the time.
  return { ok: true, output: fullOutput, generatedBy: `claude-code:${run.model ?? "cli-default"}` };
}

/** Error for when Claude failed and the OpenRouter fallback can't run because
 *  OPENROUTER_API_KEY isn't set. Returns null when the key is present. */
export function missingFallbackKeyError(claudeError: string, env: EnvLike = process.env): string | null {
  if (env.OPENROUTER_API_KEY) return null;
  return `Claude CLI failed (${claudeError}) and the Nemotron fallback could not run because OPENROUTER_API_KEY is not set. Add OPENROUTER_API_KEY to web/.env.local, or fix the Claude CLI error and retry.`;
}


/**
 * The free Nemotron endpoint fails transiently a few percent of the time
 * ("Upstream idle timeout exceeded", stalls, provider overload). Retry the
 * whole generation up to 3 attempts with a short backoff; only config errors
 * (missing/invalid key, unknown model) fail immediately.
 */
export async function generateWithOpenRouter(
  prompt: string,
  emit: (text: string) => void
): Promise<GenerationResult> {
  const MAX_ATTEMPTS = 3;
  let last: GenerationResult = { ok: false, error: "not attempted", unavailable: true };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    last = await attemptOpenRouter(prompt, emit);
    if (last.ok) return last;
    const fatal = /OPENROUTER_API_KEY|API key invalid|not found or free-endpoint/.test(last.error);
    if (fatal || attempt === MAX_ATTEMPTS) return last;
    const waitMs = attempt * 15_000;
    console.error(`[openrouter] attempt ${attempt} failed, retrying in ${waitMs / 1000}s:`, last.error);
    emit(`\n\n⚠ ${last.error}\n→ Retrying (attempt ${attempt + 1}/${MAX_ATTEMPTS}) in ${waitMs / 1000}s…\n\n`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
  return last;
}

async function attemptOpenRouter(
  prompt: string,
  emit: (text: string) => void
): Promise<GenerationResult> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      error: "OPENROUTER_API_KEY is not set in web/.env.local — cannot use the Nemotron fallback.",
      unavailable: true,
    };
  }

  // The free endpoint writes a full report slowly (5–10 min is normal), so a
  // short total timeout truncates healthy runs. Abort only when the stream
  // stalls (no bytes for IDLE_MS) or at a hard cap matching the route's
  // maxDuration. Every received chunk pushes the idle deadline out.
  const IDLE_MS = 180_000;
  const HARD_CAP_MS = 840_000;
  const controller = new AbortController();
  const hardTimer = setTimeout(
    () => controller.abort(new Error(`no completion within ${HARD_CAP_MS / 60_000} minutes`)),
    HARD_CAP_MS
  );
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const bumpIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(
      () => controller.abort(new Error(`stream stalled for ${IDLE_MS / 60_000} minutes`)),
      IDLE_MS
    );
  };
  const clearTimers = () => {
    clearTimeout(hardTimer);
    clearTimeout(idleTimer);
  };
  bumpIdle();

  let res: Response;
  try {
    res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost:3000",
        "X-Title": "Stock Picker",
      },
      body: JSON.stringify({
        model: OPENROUTER_MODEL,
        stream: true,
        messages: [{ role: "user", content: prompt }],
      }),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimers();
    return {
      ok: false,
      error: `OpenRouter request failed: ${err instanceof Error ? err.message : String(err)}`,
      unavailable: true,
    };
  }

  if (!res.ok || !res.body) {
    clearTimers();
    const detail = await res.text().catch(() => "");
    const hint =
      res.status === 401
        ? " (API key invalid — check OPENROUTER_API_KEY)"
        : res.status === 429
        ? " (free-tier rate limit: 20 req/min, 50/day — or 1,000/day after a one-time $10 credit purchase)"
        : res.status === 404
        ? ` (model "${OPENROUTER_MODEL}" not found or free-endpoint privacy setting disabled in OpenRouter account settings)`
        : "";
    return {
      ok: false,
      error: `OpenRouter HTTP ${res.status}${hint}: ${detail.slice(0, 300)}`,
      unavailable: res.status === 429,
    };
  }

  // Parse the OpenAI-style SSE stream: `data: {json}` lines, terminated by `data: [DONE]`.
  let fullOutput = "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bumpIdle();
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const event = JSON.parse(payload);
          const delta = event.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta) {
            fullOutput += delta;
            emit(delta);
          }
          // Mid-stream errors (e.g. provider overloaded) arrive as an error field
          if (event.error?.message) {
            return { ok: false, error: `OpenRouter stream error: ${event.error.message}`, unavailable: true };
          }
        } catch {
          // partial/non-JSON line, skip
        }
      }
    }
  } catch (err) {
    // Surface the abort reason (stall/hard-cap message) instead of the generic
    // "This operation was aborted" the reader throws.
    const reason = controller.signal.aborted && controller.signal.reason instanceof Error
      ? controller.signal.reason.message
      : err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: `OpenRouter stream aborted: ${reason}`,
      unavailable: false,
    };
  } finally {
    clearTimers();
  }

  // Some hosts leak chain-of-thought as <think> blocks in content — never part of the report.
  fullOutput = fullOutput.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

  if (!fullOutput) {
    return { ok: false, error: "OpenRouter returned an empty response.", unavailable: false };
  }

  return { ok: true, output: fullOutput, generatedBy: `openrouter:${OPENROUTER_MODEL}` };
}
