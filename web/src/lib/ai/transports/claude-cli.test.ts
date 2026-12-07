import { describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  claudeArgs,
  classifyClaudeRun,
  modelFromStreamEvent,
  resolveClaudeBinary,
  runCliStream,
  type CliRunResult,
} from "./claude-cli";
import { AiError } from "../errors";
import { generatedByLabel, referenceDoc, reportProfiles } from "../report-writer";
import { PROFILES } from "../models";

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

describe("classifyClaudeRun", () => {
  const base: CliRunResult = { output: "x".repeat(600), model: null, code: 0, timedOut: false };
  const failureOf = (run: CliRunResult, minChars = 1) => {
    try { classifyClaudeRun(run, 600_000, minChars); } catch (e) { return e as AiError; }
    throw new Error("expected a failure");
  };

  it("classifies a timeout and discards partial output", () => {
    const e = failureOf({ ...base, timedOut: true, code: null });
    expect(e.failureClass).toBe("timeout");
    expect(e.message).toMatch(/timed out after 10 minutes and was killed/);
    expect(e.message).toMatch(/600 chars of partial output discarded/);
  });

  it("returns text and the model the CLI reported", () => {
    expect(classifyClaudeRun({ ...base, model: "claude-opus-5-5" }, 1000)).toMatchObject({ model: "claude-opus-5-5" });
  });

  it("classifies sign-in, usage limits and short output", () => {
    expect(failureOf({ ...base, output: "Not logged in · Please run /login" }).failureClass).toBe("unavailable");
    expect(failureOf({ ...base, output: "You've hit your usage limit · resets 3pm" })).toMatchObject({ failureClass: "quota" });
    expect(failureOf({ ...base, output: "short" }, 500).failureClass).toBe("bad_output");
    expect(failureOf({ ...base, output: "", code: 1 }).failureClass).toBe("server_error");
    expect(failureOf({ ...base, spawnError: "ENOENT" }).failureClass).toBe("unavailable");
  });

  it("does not mistake a long report that mentions rate limits for a limit notice", () => {
    const report = "The RBA policy rate limit discussion…\n" + "x".repeat(3000);
    expect(classifyClaudeRun({ ...base, output: report }, 1000).text).toBe(report);
  });
});

describe("claudeArgs", () => {
  it("runs with no tools, MCP servers, personal settings or skills, prompt last", () => {
    const args = claudeArgs("haiku", "Do X");
    expect(args).toEqual(expect.arrayContaining(["--tools", "", "--strict-mcp-config", "--setting-sources", "--disable-slash-commands"]));
    expect(args.slice(-3)).toEqual(["--model", "haiku", "Do X"]);
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(claudeArgs(null, "p")).not.toContain("--model");
  });
});

describe("report writer", () => {
  it("labels reports by the model that wrote them", () => {
    expect(generatedByLabel(PROFILES["claude-cli-default"], "claude-opus-5-5")).toBe("claude-code:claude-opus-5-5");
    expect(generatedByLabel(PROFILES["claude-cli-default"], null)).toBe("claude-code:cli-default");
    expect(generatedByLabel(PROFILES["nemotron-ultra-free"], "nvidia/x:free")).toBe("openrouter:nvidia/x:free");
  });

  it("maps the UI provider choice to model profiles", () => {
    expect(reportProfiles("claude").map(p => p.id)).toEqual(["claude-cli-default"]);
    expect(reportProfiles("nemotron").map(p => p.id)).toEqual(["nemotron-ultra-free"]);
    expect(reportProfiles("auto").map(p => p.id)).toEqual(["claude-cli-default", "nemotron-ultra-free"]);
  });

  it("inlines the reference document, and returns nothing when it is missing", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ref-doc-"));
    fs.writeFileSync(path.join(root, "COMMODITIES.md"), "# Playbook");
    expect(referenceDoc("COMMODITIES.md", root)).toContain("# Playbook");
    expect(referenceDoc("MISSING.md", root)).toBe("");
    fs.rmSync(root, { recursive: true, force: true });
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
