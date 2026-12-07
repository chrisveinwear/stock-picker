/**
 * Claude Code CLI transport (the user's subscription; signed in once with
 * `claude login`, no API key). Every run starts in a fresh temporary directory
 * with all tools switched off, so project files, skills and CLAUDE.md never
 * load and text in a prompt cannot make the CLI fetch, read or write anything.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AiError, seconds } from "../errors";
import type { TransportFn } from "./types";

type EnvLike = Record<string, string | undefined>;

/**
 * Locate the CLI without baking in a home directory:
 * CLAUDE_BINARY, then `claude` on PATH, then ~/.local/bin/claude, then the
 * newest bundle under the Claude desktop app's data directory.
 */
export function resolveClaudeBinary(env: EnvLike = process.env, home: string = os.homedir()): string {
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
  return symlink;
}

export const CLAUDE_BINARY = resolveClaudeBinary();
export const claudeAvailable = () => fs.existsSync(CLAUDE_BINARY);

/** Default cap on one CLI run; a healthy tool-less report finishes well inside it. */
export const CLAUDE_TIMEOUT_MS = Number(process.env.CLAUDE_REPORT_TIMEOUT_MS) || 10 * 60_000;
const KILL_GRACE_MS = 5_000;

export type CliRunResult = {
  output: string;
  model: string | null;
  code: number | null;
  timedOut: boolean;
  spawnError?: string;
  stderr?: string;
};

/** Model id from a stream-json event: `system` init carries `model`, `assistant` carries `message.model`. */
export function modelFromStreamEvent(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const e = event as { type?: unknown; model?: unknown; message?: { model?: unknown } };
  if (e.type === "system" && typeof e.model === "string" && e.model) return e.model;
  if (e.type === "assistant" && typeof e.message?.model === "string" && e.message.model) return e.message.model;
  return null;
}

/** Signal the detached child's whole process group, falling back to the child alone. */
function killTree(child: ChildProcess, signal: NodeJS.Signals) {
  if (child.pid == null) return;
  try { process.kill(-child.pid, signal); } catch {
    try { child.kill(signal); } catch { /* already gone */ }
  }
}

/**
 * Spawn a CLI that writes Claude Code stream-json, forwarding text to `emit`.
 * On timeout the process group gets SIGTERM, then SIGKILL after the grace period.
 */
export function runCliStream(
  binary: string,
  args: string[],
  opts: { emit: (text: string) => void; timeoutMs?: number; killGraceMs?: number; cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<CliRunResult> {
  const { emit, timeoutMs = CLAUDE_TIMEOUT_MS, killGraceMs = KILL_GRACE_MS } = opts;
  return new Promise((resolve) => {
    let output = "", stderr = "", model: string | null = null, timedOut = false, settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const child = spawn(binary, args, { cwd: opts.cwd, env: opts.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
      resolve({ output, model, timedOut, stderr, ...r });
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
              if (block.type === "text" && block.text) { output += block.text; emit(block.text); }
            }
          }
          if (event.type === "result" && event.result && output.trim() === "") { output = event.result; emit(event.result); }
        } catch { /* not JSON */ }
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => { if (stderr.length < 64_000) stderr += chunk.toString(); });
    child.on("error", (err) => finish({ code: null, spawnError: err.message }));
    // After a timeout, resolve on exit: a surviving grandchild could hold the pipes open.
    child.on("exit", (code) => { if (timedOut) finish({ code }); });
    child.on("close", (code) => finish({ code }));
  });
}

const LOGIN_HINT = `Sign in to Claude Code once in a terminal: "${CLAUDE_BINARY}" login`;

/** Map a finished CLI run to text, or throw a classified AiError. */
export function classifyClaudeRun(run: CliRunResult, timeoutMs: number, minChars = 1): { text: string; model: string | null } {
  const text = run.output.trim();
  const all = `${run.output}\n${run.stderr ?? ""}`;
  if (run.spawnError) {
    throw new AiError("unavailable", `could not start the Claude CLI (${run.spawnError})`, "Install Claude Code or set CLAUDE_BINARY in web/.env.local.");
  }
  // A timed-out run is never used, even with partial output.
  if (run.timedOut) {
    throw new AiError("timeout", `Claude CLI timed out after ${seconds(timeoutMs)} and was killed; ${text.length} chars of partial output discarded.`);
  }
  if (/not logged in|please run \/login|not authenticated|failed to authenticate|auth login/i.test(all) && text.length < 2000) {
    throw new AiError("unavailable", "Claude CLI is not signed in.", LOGIN_HINT);
  }
  // Only short outputs are limit notices; a full report can mention "rate limit" in its body.
  if (text.length < 2000 && /hit your (usage|session) limit|usage limit reached|rate limit/i.test(all)) {
    const reset = all.match(/resets?[^\n]*/i)?.[0].trim();
    throw new AiError("quota", `Claude usage limit reached${reset ? ` (${reset})` : ""}.`);
  }
  if (run.code !== 0 && !text) {
    throw new AiError("server_error", `Claude CLI exited with code ${run.code}`, undefined, run.stderr?.slice(-1500));
  }
  if (text.length < minChars) {
    throw new AiError("bad_output", `Claude CLI exited ${run.code ?? 0} with too little output (${text.length} chars)`, undefined, text.slice(-1500));
  }
  return { text: run.output, model: run.model };
}

/**
 * A bare text completion: no built-in tools, no MCP servers, no user/project
 * settings (so no personal hooks or plugins), no skills. Sign-in still comes
 * from the user's Claude Code login. (`--bare` is not used: it ignores OAuth.)
 */
export function claudeArgs(model: string | null, prompt: string): string[] {
  return [
    "--print", "--output-format", "stream-json", "--verbose",
    "--tools", "",
    "--strict-mcp-config",
    "--setting-sources", "",
    "--disable-slash-commands",
    ...(model ? ["--model", model] : []),
    prompt,
  ];
}

export const claudeCli: TransportFn = async (profile, request) => {
  if (!claudeAvailable()) {
    throw new AiError("unavailable", `Claude CLI not found at ${CLAUDE_BINARY}`, "Install Claude Code or set CLAUDE_BINARY in web/.env.local.");
  }
  const timeoutMs = request.timeoutMs ?? CLAUDE_TIMEOUT_MS;
  const dir = await mkdtemp(path.join(os.tmpdir(), "stock-picker-claude-"));
  try {
    const run = await runCliStream(CLAUDE_BINARY, claudeArgs(profile.model, request.prompt), {
      emit: request.emit ?? (() => {}),
      timeoutMs,
      cwd: dir,
      env: { ...process.env, HOME: process.env.HOME ?? os.homedir() },
    });
    return classifyClaudeRun(run, timeoutMs, request.minChars);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
