/** Local Ollama chat. Free; slow on a cold load. */
import { AiError } from "../errors";
import { OLLAMA_URL, fetchJson } from "./http";
import { stripThinking } from "./thinking";
import type { TransportFn } from "./types";

const DEFAULT_OUTPUT = 768;
/** Thinking models spend part of the budget reasoning even with think:false on some templates. */
const THINKING_OUTPUT = 2048;
const STRUCTURED_OUTPUT = 1024;
/** Covers a cold model load plus a long thesis on a laptop. */
const OLLAMA_TIMEOUT = 180_000;

export const ollama: TransportFn = async (profile, request) => {
  const name = profile.model!;
  const thinking = profile.thinking === true || /^qwen3/i.test(name);
  const structured = Boolean(request.jsonSchema);
  const asked = request.maxOutputTokens ?? DEFAULT_OUTPUT;
  const budget = structured ? Math.max(STRUCTURED_OUTPUT, asked) : thinking ? Math.max(THINKING_OUTPUT, asked) : asked;
  const timeoutMs = request.timeoutMs ?? OLLAMA_TIMEOUT;
  let reply: { message?: { content?: string; thinking?: string }; prompt_eval_count?: number; eval_count?: number };
  try {
    reply = await fetchJson(OLLAMA_URL + "/api/chat", {
      method: "POST", headers: { "Content-Type": "application/json" }, timeoutMs,
      body: JSON.stringify({
        model: name, stream: false,
        // Some thinking templates open a thinking block after a final user
        // message even with think:false; prefill a completed block.
        messages: structured ? [
          { role: "user", content: request.prompt + "\nReturn JSON matching the requested fields." },
          { role: "assistant", content: "<think>\n\n</think>\n\n" },
        ] : [{ role: "user", content: request.prompt }],
        options: { num_predict: budget, num_ctx: 8192, ...(structured ? { temperature: 0.2 } : {}) },
        ...(structured ? { format: request.jsonSchema } : {}),
        // Turn reasoning off where supported; gpt-oss only accepts levels.
        ...(thinking ? { think: /gpt-oss/i.test(name) ? "low" : false } : {}),
      }),
    });
  } catch (error) {
    if (error instanceof AiError && error.failureClass === "timeout") {
      throw new AiError("timeout", `timed out after ${Math.round(timeoutMs / 1000)}s`,
        `Ollama is too slow with ${name} (still loading or reasoning at length). Try a smaller non-thinking model, or run \`ollama run ${name}\` once to preload it.`);
    }
    if (error instanceof AiError && error.failureClass === "unavailable" && !error.hint) {
      throw new AiError("unavailable", "Ollama is not reachable", "Ollama is not running. Start the Ollama app or run `ollama serve`.");
    }
    throw error;
  }
  const content = reply.message?.content ?? "";
  const text = stripThinking(content);
  if (!text && (reply.message?.thinking || content.includes("<think>"))) {
    throw new AiError("bad_output", `spent its ${budget}-token budget thinking and returned no answer`,
      `${name} is a reasoning model that ignored the request to skip thinking. Pick a non-thinking local model.`,
      (reply.message?.thinking ?? content).slice(-1500));
  }
  if (!text) throw new AiError("bad_output", "returned an empty reply");
  return {
    text, model: name,
    usage: reply.prompt_eval_count != null ? { input: reply.prompt_eval_count, output: reply.eval_count ?? 0 } : undefined,
  };
};
