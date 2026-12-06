import { describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  interpretClaudeRun,
  missingFallbackKeyError,
  modelFromStreamEvent,
  resolveClaudeBinary,
  runCliStream,
  type CliRunResult,
} from "./report-providers";

const node = process.execPath;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A child script that prints its pid as stream-json text, then hangs. */
function hangingScript(ignoreSigterm: boolean) {
  return [
    ignoreSigterm ? "process.on('SIGTERM', () => {});" : "",
    "const ev = { type: 'assistant', message: { model: 'claude-test-1', content: [{ type: 'text', text: 'pid=' + process.pid }] } };",
    "process.stdout.write(JSON.stringify(ev) + '\\n');",
    "setInterval(() => {}, 1000);",
  ].join("\n");
}

const pidFrom = (output: string) => Number(/pid=(\d+)/.exec(output)?.[1]);

describe("runCliStream — timeout", () => {
  it("kills a hung process at the timeout and reports timedOut", async () => {
    const started = Date.now();
    const run = await runCliStream(node, ["-e", hangingScript(false)], { emit: () => {}, timeoutMs: 300, killGraceMs: 2000 });
    expect(run.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
    const pid = pidFrom(run.output);
    expect(pid).toBeGreaterThan(0);
    expect(alive(pid)).toBe(false);
    expect(run.model).toBe("claude-test-1");
  });

  it("escalates to SIGKILL when the process ignores SIGTERM", async () => {
    const run = await runCliStream(node, ["-e", hangingScript(true)], { emit: () => {}, timeoutMs: 300, killGraceMs: 300 });
    expect(run.timedOut).toBe(true);
    expect(alive(pidFrom(run.output))).toBe(false);
  });

  it("does not time out a process that finishes in time", async () => {
    const script = "process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-init-model' }) + '\\n' + JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } }) + '\\n')";
    const emitted: string[] = [];
    const run = await runCliStream(node, ["-e", script], { emit: (t) => emitted.push(t), timeoutMs: 5000 });
    expect(run).toMatchObject({ timedOut: false, code: 0, output: "hello", model: "claude-init-model" });
    expect(emitted).toEqual(["hello"]);
  });

  it("reports a spawn failure instead of hanging", async () => {
    const run = await runCliStream("/nonexistent/claude-binary", [], { emit: () => {}, timeoutMs: 5000 });
    expect(run.spawnError).toBeTruthy();
    expect(run.timedOut).toBe(false);
  });
});

describe("interpretClaudeRun", () => {
  const base: CliRunResult = { output: "x".repeat(600), model: null, code: 0, timedOut: false };

  it("returns a clear, fall-through-able error on timeout and discards partial output", () => {
    const r = interpretClaudeRun({ ...base, timedOut: true, code: null }, 600_000);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.unavailable).toBe(true);
    expect(r.error).toMatch(/timed out after 10 minutes and was killed/);
    expect(r.error).toMatch(/600 chars of partial output discarded/);
  });

  it("records the model the CLI reported", () => {
    const r = interpretClaudeRun({ ...base, model: "claude-opus-5-5" }, 1000);
    expect(r).toMatchObject({ ok: true, generatedBy: "claude-code:claude-opus-5-5" });
  });

  it("records the CLI default when no model was reported", () => {
    expect(interpretClaudeRun(base, 1000)).toMatchObject({ ok: true, generatedBy: "claude-code:cli-default" });
  });

  it("still rejects near-empty output", () => {
    expect(interpretClaudeRun({ ...base, output: "short" }, 1000)).toMatchObject({ ok: false, unavailable: true });
  });
});

describe("modelFromStreamEvent", () => {
  it("reads system/init and assistant events only", () => {
    expect(modelFromStreamEvent({ type: "system", subtype: "init", model: "m1" })).toBe("m1");
    expect(modelFromStreamEvent({ type: "assistant", message: { model: "m2" } })).toBe("m2");
    expect(modelFromStreamEvent({ type: "result", model: "m3" })).toBeNull();
    expect(modelFromStreamEvent(null)).toBeNull();
  });
});

describe("missingFallbackKeyError", () => {
  it("names the missing key and keeps the Claude error", () => {
    const msg = missingFallbackKeyError("Claude CLI usage limit reached.", {});
    expect(msg).toContain("OPENROUTER_API_KEY is not set");
    expect(msg).toContain("Claude CLI usage limit reached.");
  });

  it("returns null when the key is present", () => {
    expect(missingFallbackKeyError("x", { OPENROUTER_API_KEY: "k" })).toBeNull();
  });
});

describe("resolveClaudeBinary", () => {
  it("prefers CLAUDE_BINARY, then PATH, then the home-relative symlink", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-bin-"));
    const binDir = path.join(tmp, "bin");
    fs.mkdirSync(binDir);
    fs.writeFileSync(path.join(binDir, "claude"), "");
    expect(resolveClaudeBinary({ CLAUDE_BINARY: "/custom/claude", PATH: binDir }, tmp)).toBe("/custom/claude");
    expect(resolveClaudeBinary({ PATH: binDir }, tmp)).toBe(path.join(binDir, "claude"));
    expect(resolveClaudeBinary({ PATH: "" }, tmp)).toBe(path.join(tmp, ".local", "bin", "claude"));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
