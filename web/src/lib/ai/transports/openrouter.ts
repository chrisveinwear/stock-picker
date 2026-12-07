/** OpenRouter chat completions, streamed. Needs OPENROUTER_API_KEY. */
import { AiError, seconds } from "../errors";
import { stripThinking } from "./thinking";
import type { TransportFn } from "./types";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
/** Free endpoints write a full report slowly; abort only when the stream stalls or at the hard cap. */
const IDLE_MS = 180_000;
const HARD_CAP_MS = 840_000;

export const openrouter: TransportFn = async (profile, request) => {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw new AiError("unavailable", "OPENROUTER_API_KEY is not set.", "Add OPENROUTER_API_KEY to web/.env.local to use OpenRouter models.");
  }
  const hardCap = request.timeoutMs ?? HARD_CAP_MS;
  const controller = new AbortController();
  const hardTimer = setTimeout(() => controller.abort(new AiError("timeout", `no completion within ${seconds(hardCap)}`)), hardCap);
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const bumpIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(new AiError("timeout", `stream stalled for ${seconds(IDLE_MS)}`)), IDLE_MS);
  };
  const clearTimers = () => { clearTimeout(hardTimer); clearTimeout(idleTimer); };
  bumpIdle();

  let res: Response;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-Title": "Stock Picker" },
      body: JSON.stringify({
        model: profile.model, stream: true, stream_options: { include_usage: true },
        messages: [{ role: "user", content: request.prompt }],
        ...(request.maxOutputTokens ? { max_tokens: request.maxOutputTokens } : {}),
      }),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimers();
    if (controller.signal.reason instanceof AiError) throw controller.signal.reason;
    throw new AiError("unavailable", `OpenRouter request failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!res.ok || !res.body) {
    clearTimers();
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    if (res.status === 401 || res.status === 403) {
      throw new AiError("unavailable", `OpenRouter HTTP ${res.status}: ${detail}`, "OpenRouter rejected the key. Check OPENROUTER_API_KEY in web/.env.local.");
    }
    if (res.status === 404) {
      throw new AiError("unavailable", `OpenRouter HTTP 404: ${detail}`,
        `Model "${profile.model}" was not found, or free endpoints are disabled in your OpenRouter privacy settings.`);
    }
    if (res.status === 429) {
      throw new AiError("rate_limited", `OpenRouter HTTP 429: ${detail}`, "OpenRouter free tier allows 20 requests a minute and 50 a day.");
    }
    throw new AiError(res.status >= 500 ? "server_error" : "bad_output", `OpenRouter HTTP ${res.status}: ${detail}`);
  }

  let text = "";
  let usage: { input: number; output: number } | undefined;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bumpIdle();
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === "[DONE]") continue;
        let event;
        try { event = JSON.parse(payload); } catch { continue; }
        // Mid-stream errors (provider overloaded) arrive as an error field.
        if (event.error?.message) throw new AiError("server_error", `OpenRouter stream error: ${event.error.message}`);
        const delta = event.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta) { text += delta; request.emit?.(delta); }
        if (event.usage) usage = { input: event.usage.prompt_tokens ?? 0, output: event.usage.completion_tokens ?? 0 };
      }
    }
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (controller.signal.reason instanceof AiError) throw controller.signal.reason;
    throw new AiError("server_error", `OpenRouter stream aborted: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    clearTimers();
  }

  // Some hosts leak chain-of-thought as <think> blocks; never part of the answer.
  const answer = stripThinking(text);
  if (answer.length < Math.max(1, request.minChars ?? 1)) {
    throw new AiError("bad_output", `OpenRouter returned ${answer ? "too little" : "no"} text (${answer.length} chars)`, undefined, text.slice(-1500));
  }
  return { text: answer, model: profile.model, usage };
};
