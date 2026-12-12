/**
 * The one list of AI models and which jobs use them. Model ids live here and
 * nowhere else. A job ("role") has a ladder: profiles tried in order, cheapest
 * first, until one returns usable output.
 *
 * Besides the named profiles below, a profile id can name a model directly:
 *   claude-cli:<model>     Claude Code CLI with --model <model>
 *   openrouter:<model>     OpenRouter chat completions
 *   ollama/<name>          local Ollama model
 *   opencode/<name>        OpenCode free model (CLI) — paid ones come from the catalogue
 *
 * A role's ladder can be overridden with AI_LADDER_<ROLE>, e.g.
 *   AI_LADDER_NEWSCLASSIFIER=claude-cli:sonnet
 *   AI_LADDER_REPORTWRITER=claude-cli-default,openrouter:some/model:free
 */

export type Transport = "claude-cli" | "openrouter" | "opencode-cli" | "opencode-http" | "ollama";
export type Role = "reportWriter" | "commentary" | "goldThesis" | "newsClassifier" | "filingsExtractor";

export type ModelProfile = {
  id: string;
  transport: Transport;
  /** Provider model id; null means the CLI's own default. */
  model: string | null;
  label: string;
  /** USD per million tokens; 0 for free or local. */
  price: { input: number; output: number };
  local: boolean;
  /** Reasoning model that may spend its budget thinking. */
  thinking?: boolean;
};

const free = { input: 0, output: 0 };

export const PROFILES: Record<string, ModelProfile> = {
  "claude-cli-default": {
    id: "claude-cli-default", transport: "claude-cli", model: null,
    label: "Claude Code CLI (your CLI's default model)", price: free, local: false,
  },
  "claude-haiku": {
    id: "claude-haiku", transport: "claude-cli", model: "haiku",
    label: "Claude Haiku via Claude Code CLI", price: free, local: false,
  },
  "nemotron-ultra-free": {
    id: "nemotron-ultra-free", transport: "openrouter", model: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Nemotron 3 Ultra (free, OpenRouter)", price: free, local: false,
  },
};

/** Ladders for roles with fixed models. Commentary roles build theirs from the live catalogue. */
export const LADDERS: Record<Role, string[]> = {
  reportWriter: ["claude-cli-default", "nemotron-ultra-free"],
  newsClassifier: ["claude-haiku"],
  // Reading figures out of reports: every value is checked against its quoted line afterwards.
  filingsExtractor: ["claude-cli-default"],
  commentary: [],
  goldThesis: [],
};

/** Resolve a profile id, including the direct `transport:model` forms. */
export function profileFor(id: string): ModelProfile | null {
  if (PROFILES[id]) return PROFILES[id];
  const direct = /^(claude-cli|openrouter):(.+)$/.exec(id);
  if (direct) {
    const [, transport, model] = direct;
    return {
      id, transport: transport as Transport, model, price: free, local: false,
      label: transport === "claude-cli" ? `Claude ${model} via Claude Code CLI` : `${model} (OpenRouter)`,
    };
  }
  if (id.startsWith("ollama/")) {
    const model = id.slice("ollama/".length);
    return { id, transport: "ollama", model, label: model, price: free, local: true };
  }
  if (id.startsWith("opencode/")) {
    return { id, transport: "opencode-cli", model: id, label: id.slice("opencode/".length), price: free, local: false };
  }
  return null;
}

export function ladderFor(role: Role, env: Record<string, string | undefined> = process.env): ModelProfile[] {
  const override = env[`AI_LADDER_${role.toUpperCase()}`];
  const ids = override ? override.split(",").map(s => s.trim()).filter(Boolean) : LADDERS[role];
  return ids.flatMap(id => {
    const profile = profileFor(id);
    if (!profile) console.error(`[ai] unknown model profile "${id}" in ladder for ${role}`);
    return profile ? [profile] : [];
  });
}

export const isPaid = (p: ModelProfile) => p.price.input > 0 || p.price.output > 0;

/** Rough token count when a transport does not report usage: ~4 characters per token. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export function costUsd(p: ModelProfile, inputTokens: number, outputTokens: number): number {
  return (inputTokens * p.price.input + outputTokens * p.price.output) / 1e6;
}
