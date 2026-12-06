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
export type CommentaryModel = { id: string; label: string; input: number; output: number };
export type ModelCatalog = { models: CommentaryModel[]; status: string[] };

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
