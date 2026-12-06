/** Model/provider choices shared by the report-generation UI. Mirrors
 *  ReportProvider in lib/ai/report-providers (kept apart — this is imported by
 *  client components, that module pulls in node builtins). */
export type ReportProvider = "auto" | "claude" | "nemotron";

export const MODEL_OPTIONS: { value: ReportProvider; label: string; detail: string }[] = [
  { value: "auto", label: "Auto", detail: "Claude, falls back to Nemotron if unavailable" },
  { value: "claude", label: "Claude", detail: "Claude Code CLI (uses your CLI's default model)" },
  { value: "nemotron", label: "Nemotron (free)", detail: "Nemotron 3 Ultra via OpenRouter" },
];

export function providerRunningLabel(provider: ReportProvider): string {
  return provider === "claude"
    ? "Claude Code CLI"
    : provider === "nemotron"
    ? "nemotron-3-ultra (free)"
    : "auto (claude → nemotron)";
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
