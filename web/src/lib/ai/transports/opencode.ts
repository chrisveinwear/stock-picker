/**
 * OpenCode models. Free models run through the `opencode run` CLI in a
 * temporary directory with every permission denied; paid models use the
 * OpenAI-compatible HTTP endpoint with OPENCODE_API_KEY.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { AiError, seconds } from "../errors";
import { OPENCODE_URL, fetchJson } from "./http";
import type { TransportFn } from "./types";

const bundledCli = join(homedir(), ".opencode/bin/opencode");
export const openCodeBinary = () => process.env.OPENCODE_BIN || (existsSync(bundledCli) ? bundledCli : "opencode");

const CLI_TIMEOUT = 90_000;
const HTTP_TIMEOUT = 60_000;
const DEFAULT_OUTPUT = 768;

/** When the free quota resets; free models are skipped until then. */
let freeQuotaReset = 0;
export const freeQuotaUntil = () => freeQuotaReset;

const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

export interface ProcessResult {
  stdout: string; stderr: string; code: number | null; timedOut: boolean; spawnError?: NodeJS.ErrnoException;
}

/**
 * Run the CLI with stdin closed. `opencode run` reads stdin to EOF when it is
 * not a TTY, so an open pipe blocks every request until the timeout.
 */
export function runOpenCode(args: string[], { cwd = tmpdir(), timeoutMs = 9000 } = {}): Promise<ProcessResult> {
  return new Promise(resolve => {
    let stdout = "", stderr = "", timedOut = false;
    const child = spawn(openCodeBinary(), args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1", CI: "1" } });
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    child.stdout.on("data", chunk => { if (stdout.length < 2_000_000) stdout += chunk; });
    child.stderr.on("data", chunk => { if (stderr.length < 64_000) stderr += chunk; });
    child.on("error", error => { clearTimeout(timer); resolve({ stdout, stderr, code: null, timedOut, spawnError: error }); });
    child.on("close", code => { clearTimeout(timer); resolve({ stdout, stderr: stripAnsi(stderr), code, timedOut }); });
  });
}

// `opencode run` flags and config schemas differ between builds: the bundled
// V2 build accepts --standalone/--archived and V2 `permissions`, Homebrew
// 1.19.x (V1) rejects both. Probe the help text once and match the build.
let runFlagSupport: Promise<{ standalone: boolean; archived: boolean }> | null = null;
function openCodeRunFlags() {
  runFlagSupport ??= runOpenCode(["run", "--help"])
    .then(({ stdout, stderr }) => `${stdout}\n${stderr}`)
    .then(help => ({ standalone: /--standalone\b/.test(help), archived: /--archived\b/.test(help) }));
  return runFlagSupport;
}
/** Test hook: forget the probed CLI build and any free-quota backoff. */
export function resetOpenCodeState() { runFlagSupport = null; freeQuotaReset = 0; }

/** Map CLI/provider error text to one actionable instruction. */
export function openCodeHint(text: string): string | undefined {
  if (/ENOENT|command not found|spawn .*opencode/i.test(text))
    return "OpenCode CLI not found. Install it (`brew install opencode`) or set OPENCODE_BIN in web/.env.local.";
  if (/ProviderAuthError|unauthori[sz]ed|\b401\b|not (?:signed|logged) in|no credentials|api key.*(?:missing|invalid|required)|invalid api key/i.test(text))
    return "OpenCode not signed in. Run `opencode auth login` in a terminal, then refresh models.";
  if (/ProviderModelNotFoundError|model not found|unknown model/i.test(text))
    return "OpenCode does not offer this model any more. Refresh models and pick another.";
  if (/Configuration is invalid|ConfigInvalidError|ConfigJsonError/i.test(text))
    return "OpenCode rejected its config. Update the CLI (`brew upgrade opencode`) or check ~/.config/opencode/opencode.json.";
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|fetch failed/i.test(text))
    return "OpenCode could not reach its servers. Check your internet connection.";
  return undefined;
}

type OpenCodeEvent = { type?: string; text?: string; part?: { text?: string };
  error?: { type?: string; name?: string; message?: string; retryAfterMs?: number; data?: { message?: string; retryAfterMs?: number } } };

export const openCodeCli: TransportFn = async (profile, request) => {
  const id = profile.model ?? profile.id;
  if (freeQuotaReset > Date.now()) {
    throw new AiError("quota", "OpenCode free quota reached.", "OpenCode's free quota is used up. Try again later, use a local Ollama model, or enable a paid model.");
  }
  const timeoutMs = request.timeoutMs ?? CLI_TIMEOUT;
  const dir = await mkdtemp(join(tmpdir(), "stock-picker-opencode-"));
  try {
    const flags = await openCodeRunFlags();
    await writeFile(join(dir, "opencode.json"), JSON.stringify(flags.standalone
      ? { model: id, small_model: id, snapshots: false,
          permissions: [{ action: "*", resource: "*", effect: "deny" }],
          policies: [{ action: "tool.use", resource: "*", effect: "deny" }] }
      : { model: id, small_model: id, snapshot: false, permission: { "*": "deny" } }));
    const args = ["run", ...(flags.standalone ? ["--standalone"] : []), "--model", id, "--format", "json",
      "--title", "Stock Picker", ...(flags.archived ? ["--archived"] : []), request.prompt];
    const result = await runOpenCode(args, { cwd: dir, timeoutMs });
    const raw = [result.stderr.trim() && "stderr: " + result.stderr.trim().slice(-1500),
      result.stdout.trim() && "stdout: " + result.stdout.trim().slice(-1500)].filter(Boolean).join("\n");
    if (result.spawnError) {
      throw new AiError("unavailable", `could not start the OpenCode CLI (${result.spawnError.code ?? result.spawnError.message})`,
        openCodeHint("ENOENT"), String(result.spawnError));
    }
    const events: OpenCodeEvent[] = result.stdout.split("\n").flatMap(line => {
      try { const event = JSON.parse(line); return event && typeof event === "object" ? [event] : []; } catch { return []; }
    });
    const failure = events.find(event => event.type === "error")?.error;
    const failureName = failure?.type ?? failure?.name ?? "";
    const failureMessage = failure?.data?.message ?? failure?.message ?? "";
    if (failureName === "provider.free-limit" || /free[- ](?:usage |tier )?(?:limit|quota)/i.test(failureMessage)) {
      const retry = failure?.retryAfterMs ?? failure?.data?.retryAfterMs;
      freeQuotaReset = Date.now() + (Number.isFinite(retry) ? Math.max(retry!, 1000) : 60000);
      throw new AiError("quota", "OpenCode free quota reached.", "OpenCode's free quota is used up. Try again later, use a local Ollama model, or enable a paid model.", raw);
    }
    const text = events.filter(e => e.type === "text").map(e => e.part?.text ?? e.text ?? "").join("\n").trim();
    if (result.timedOut) {
      throw new AiError("timeout", `OpenCode timed out after ${seconds(timeoutMs)}${text ? " mid-reply" : " with no output"}`,
        openCodeHint(result.stderr) ?? "OpenCode did not answer in time. Click Test model to see the raw CLI output.", raw);
    }
    if (failure || (result.code !== 0 && !text)) {
      const stderrLine = result.stderr.trim().split("\n").filter(Boolean).slice(-2).join(" ");
      const detail = [failureName, failureMessage].filter(Boolean).join(": ") || stderrLine || `exit code ${result.code}, no output`;
      const hint = openCodeHint(`${failureName} ${failureMessage} ${result.stderr}`);
      const cls = /not found|ENOENT|auth|401|unauthori|config/i.test(`${detail} ${hint ?? ""}`) ? "unavailable" : "server_error";
      throw new AiError(cls, `OpenCode request failed (${detail.slice(0, 240)})`, hint, raw);
    }
    if (!text) throw new AiError("bad_output", "OpenCode finished without any text", openCodeHint(result.stderr), raw);
    return { text, model: id };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

export const openCodeHttp: TransportFn = async (profile, request) => {
  const key = process.env.OPENCODE_API_KEY;
  if (!key) throw new AiError("unavailable", "OPENCODE_API_KEY is not set.", "For paid models, set OPENCODE_API_KEY in web/.env.local.");
  const name = (profile.model ?? profile.id).replace(/^opencode\//, "");
  const reply = await fetchJson(OPENCODE_URL + "/openai/v1/chat/completions", {
    method: "POST", timeoutMs: request.timeoutMs ?? HTTP_TIMEOUT,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({ model: name, messages: [{ role: "user", content: request.prompt }], max_tokens: request.maxOutputTokens ?? DEFAULT_OUTPUT }),
  });
  const text = reply.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw new AiError("bad_output", "returned no text");
  return {
    text, model: name,
    usage: reply.usage ? { input: reply.usage.prompt_tokens ?? 0, output: reply.usage.completion_tokens ?? 0 } : undefined,
  };
};
