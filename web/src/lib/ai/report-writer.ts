/**
 * Commodity research report writer (role "reportWriter"). The full report is
 * written by a model through the AI gateway. The model never reads files:
 * COMMODITIES.md is inlined, and fetched news and earlier reports go in as
 * untrusted-data blocks.
 */
import fs from "node:fs";
import path from "node:path";
import { complete, type Attempt } from "./gateway";
import { PROFILES, ladderFor, type ModelProfile } from "./models";
import { claudeAvailable } from "./transports/claude-cli";
import type { ReportProvider } from "@/app/research/model-options";

const PROJECT_ROOT = path.join(process.cwd(), "..");

/** Candidates for a provider choice from the UI. */
export function reportProfiles(provider: ReportProvider): ModelProfile[] {
  if (provider === "claude") return [PROFILES["claude-cli-default"]];
  if (provider === "nemotron") return [PROFILES["nemotron-ultra-free"]];
  return ladderFor("reportWriter");
}

/** Why a single-provider choice cannot run at all, or null. */
export function providerUnavailable(provider: ReportProvider): string | null {
  if (provider === "claude" && !claudeAvailable()) {
    return "Claude CLI not found. Install or sign in to the Claude Code CLI, or pick another model.";
  }
  if (provider === "nemotron" && !process.env.OPENROUTER_API_KEY) {
    return "OPENROUTER_API_KEY is not set in web/.env.local. Add it to use the Nemotron model.";
  }
  return null;
}

export function referenceDoc(file = "COMMODITIES.md", root = PROJECT_ROOT): string {
  try {
    const content = fs.readFileSync(path.join(root, file), "utf-8");
    return `## Reference document: ${file}\n\nFollow this document's analysis format and philosophy exactly:\n\n${content}`;
  } catch {
    return "";
  }
}

/** How a report's frontmatter names the model that wrote it. */
export function generatedByLabel(profile: ModelProfile, model: string | null): string {
  if (profile.transport === "claude-cli") return `claude-code:${model ?? "cli-default"}`;
  return `${profile.transport}:${model ?? profile.model ?? profile.id}`;
}

export type WriteResult =
  | { ok: true; output: string; generatedBy: string; aiCallId: number | null }
  | { ok: false; error: string };

export async function writeReport(opts: {
  instruction: string;
  news: string;
  history: string;
  provider: ReportProvider;
  ticker: string;
  emit: (text: string) => void;
}): Promise<WriteResult> {
  const profiles = reportProfiles(opts.provider);
  const result = await complete({
    role: "reportWriter",
    instruction: [opts.instruction, referenceDoc()].filter(Boolean).join("\n\n"),
    untrusted: [
      { label: "recent news and price commentary", text: opts.news },
      { label: "previous reports for this commodity", text: opts.history },
    ],
    profiles,
    emit: opts.emit,
    minChars: 500,
    ticker: opts.ticker,
    // Free endpoints fail transiently; retry those as well as throttles.
    retry: { classes: ["rate_limited", "server_error"], attempts: 3 },
    onAttemptFailed: (attempt: Attempt, next: ModelProfile | null) => {
      const line = `\n\n⚠ ${attempt.profile.label}: ${attempt.error}${attempt.hint ? ` ${attempt.hint}` : ""}`;
      opts.emit(next ? `${line}\n→ Trying ${next.label}…\n\n` : `${line}\n\n`);
    },
  });
  if (!result.ok) return { ok: false, error: result.hint ? `${result.hint} (${result.error})` : result.error };
  return { ok: true, output: result.text, generatedBy: generatedByLabel(result.profile, result.model), aiCallId: result.callId };
}
