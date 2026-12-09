/**
 * Failure classes for every model call. The gateway decides what to do next
 * from the class alone:
 *  - unavailable   not installed / not signed in / key missing / model gone → next model
 *  - rate_limited  short-lived throttle → retry the same model with backoff
 *  - quota         free tier or usage limit used up → skip this transport, next model
 *  - timeout       no answer in time → next model (never resent to the same one)
 *  - server_error  provider 5xx, crash, bad exit → next model
 *  - bad_output    empty, unfinished, unparseable or failed validation → next model
 *  - skipped       not attempted (budget, paid models off) → next model
 */
export type FailureClass =
  | "unavailable" | "rate_limited" | "quota" | "timeout" | "server_error" | "bad_output" | "skipped";

export class AiError extends Error {
  constructor(
    readonly failureClass: FailureClass,
    message: string,
    /** One actionable instruction for the user, if there is one. */
    readonly hint?: string,
    /** Raw provider output for the model test panel. */
    readonly raw?: string,
  ) {
    super(message);
    this.name = "AiError";
  }
}

export function asAiError(error: unknown): AiError {
  if (error instanceof AiError) return error;
  const e = error as Error & { name?: string; cause?: { code?: string } };
  const message = e instanceof Error ? e.message : String(error);
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return new AiError("timeout", message);
  if (e?.cause?.code === "ECONNREFUSED" || /fetch failed|ECONNREFUSED|ENOTFOUND/i.test(message)) {
    return new AiError("unavailable", message);
  }
  return new AiError("server_error", message);
}

export const seconds = (ms: number) => ms >= 60_000 && ms % 60_000 === 0
  ? `${ms / 60_000} minute${ms === 60_000 ? "" : "s"}` : `${Math.round(ms / 1000)}s`;
