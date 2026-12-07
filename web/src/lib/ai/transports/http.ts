import { AiError, asAiError } from "../errors";

export const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
export const OPENCODE_URL = "https://opencode.ai/inference";

/** Fetch JSON, mapping HTTP failures to classified AiErrors with hints. */
export async function fetchJson(url: string, options: RequestInit & { timeoutMs?: number } = {}) {
  const { timeoutMs = 6500, ...init } = options;
  let result: Response;
  try {
    result = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs), ...init });
  } catch (error) {
    throw asAiError(error);
  }
  if (!result.ok) {
    const body = await result.json().catch(() => null);
    const detail: string = typeof body?.error === "string" ? body.error
      : typeof body?.error?.message === "string" ? body.error.message : "";
    const message = `HTTP ${result.status}${detail ? ` (${detail.slice(0, 200)})` : ""}`;
    if (url.startsWith(OLLAMA_URL) && /requires.*(?:memory|GiB)/i.test(detail)) {
      throw new AiError("unavailable", detail.slice(0, 300), "Ollama does not have enough free memory for this model. Pick a smaller local model or close other apps.");
    }
    if (url.startsWith(OLLAMA_URL) && /not found/i.test(detail)) {
      throw new AiError("unavailable", detail.slice(0, 300), "That Ollama model is not installed. Refresh models, or run `ollama pull <model>`.");
    }
    if (result.status === 401 || result.status === 403) {
      throw new AiError("unavailable", message, url.startsWith(OPENCODE_URL) ? "OpenCode rejected the API key. Check OPENCODE_API_KEY in web/.env.local." : undefined);
    }
    if (result.status === 429) throw new AiError("rate_limited", message);
    throw new AiError(result.status >= 500 ? "server_error" : "bad_output", message);
  }
  return result.json();
}
