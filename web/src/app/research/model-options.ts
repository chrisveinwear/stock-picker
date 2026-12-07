/** Model/provider choices shared by the report-generation UI. Labels come from
 *  the model list in lib/ai/models (safe for client components). */
import { PROFILES } from "@/lib/ai/models";

export type ReportProvider = "auto" | "claude" | "nemotron";

const claude = PROFILES["claude-cli-default"];
const nemotron = PROFILES["nemotron-ultra-free"];

export const MODEL_OPTIONS: { value: ReportProvider; label: string; detail: string }[] = [
  { value: "auto", label: "Auto", detail: `${claude.label}, then ${nemotron.label} if it fails` },
  { value: "claude", label: "Claude", detail: claude.label },
  { value: "nemotron", label: "Nemotron (free)", detail: nemotron.label },
];

export function providerRunningLabel(provider: ReportProvider): string {
  return provider === "claude"
    ? claude.label
    : provider === "nemotron"
    ? nemotron.label
    : "auto (model ladder)";
}

export type CommentaryOptions = { model: string; allowPaid: boolean; capUsd: number };
/** `thinking` marks Ollama models that report the "thinking" capability. */
export type CommentaryModel = { id: string; label: string; input: number; output: number; thinking?: boolean };
export type ModelCatalog = { models: CommentaryModel[]; status: string[] };
/** Commentary outcome stored in report frontmatter. `hint` is one actionable
 *  instruction (e.g. a command to run) derived from the failures. */
export type CommentaryResult = { model: string; text: string } | { status: string; hint?: string };
/** One model's result from the "Test model" check in the settings panel. */
export type ModelTestAttempt = { model: string; label: string; ok: boolean; ms: number; text?: string; error?: string; hint?: string; raw?: string };
export type ModelTestResult = { ok: boolean; attempts: ModelTestAttempt[]; status?: string; hint?: string };

export const defaults: CommentaryOptions = { model: "auto", allowPaid: false, capUsd: 0 };
export const preferenceKey = "research-commentary-v1";
export function readOptions(): CommentaryOptions {
  try {
    const value = JSON.parse(localStorage.getItem(preferenceKey) ?? "null");
    if (typeof value?.model === "string") return {
      model: value.model, allowPaid: value.allowPaid === true,
      capUsd: Number.isFinite(value.capUsd) ? value.capUsd : 0,
    };
  } catch { /* Storage may be unavailable. */ }
  return defaults;
}
