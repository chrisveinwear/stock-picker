/**
 * Input checks for the picks and watchlist routes. Only the named fields are
 * ever written; anything else in the request body is dropped, so a request
 * cannot set ids, timestamps or columns the form does not offer.
 */

export type Parsed<T> = { ok: true; values: T } | { ok: false; error: string };

export type PickValues = {
  ticker?: string;
  companyName?: string | null;
  entryPrice?: number | null;
  targetPrice?: number | null;
  thesis?: string | null;
  moatType?: string | null;
  status?: "watching" | "bought" | "sold";
  boughtDate?: string | null;
  soldDate?: string | null;
  soldPrice?: number | null;
  notes?: string | null;
};

export type WatchlistValues = {
  ticker?: string;
  companyName?: string | null;
  sector?: string | null;
  intrinsicValue?: number | null;
  targetBuyPrice?: number | null;
  marginOfSafetyThreshold?: number;
  whyWatching?: string | null;
  alertEnabled?: boolean;
};

const TICKER = /^[A-Z0-9]{1,10}(\.[A-Z]{1,4})?$/;
const PICK_STATUSES = ["watching", "bought", "sold"] as const;

/** Upper-case, default to the ASX suffix; null when it is not a ticker. */
export function normaliseTicker(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const ticker = raw.trim().toUpperCase();
  if (!TICKER.test(ticker)) return null;
  return ticker.includes(".") ? ticker : `${ticker}.AX`;
}

type Field = (value: unknown, name: string) => unknown;
class FieldError extends Error {}

const text = (max: number): Field => (value, name) => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new FieldError(`${name} must be text`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new FieldError(`${name} must be at most ${max} characters`);
  return trimmed || null;
};

const price: Field = (value, name) => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new FieldError(`${name} must be a positive number`);
  }
  return value;
};

const isoDate: Field = (value, name) => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new FieldError(`${name} must be a date as YYYY-MM-DD`);
  }
  return value;
};

const PICK_FIELDS: Record<Exclude<keyof PickValues, "ticker">, Field> = {
  companyName: text(200),
  entryPrice: price,
  targetPrice: price,
  thesis: text(5_000),
  moatType: text(100),
  status: (value, name) => {
    if (!PICK_STATUSES.includes(value as (typeof PICK_STATUSES)[number])) {
      throw new FieldError(`${name} must be one of ${PICK_STATUSES.join(", ")}`);
    }
    return value;
  },
  boughtDate: isoDate,
  soldDate: isoDate,
  soldPrice: price,
  notes: text(5_000),
};

const WATCHLIST_FIELDS: Record<Exclude<keyof WatchlistValues, "ticker">, Field> = {
  companyName: text(200),
  sector: text(100),
  intrinsicValue: price,
  targetBuyPrice: price,
  marginOfSafetyThreshold: (value, name) => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value >= 1) {
      throw new FieldError(`${name} must be a fraction from 0 up to 1, e.g. 0.3 for 30%`);
    }
    return value;
  },
  whyWatching: text(2_000),
  alertEnabled: (value, name) => {
    if (typeof value !== "boolean") throw new FieldError(`${name} must be true or false`);
    return value;
  },
};

function parse<T>(body: unknown, fields: Record<string, Field>, requireTicker: boolean): Parsed<T> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const input = body as Record<string, unknown>;
  const values: Record<string, unknown> = {};
  if (requireTicker || "ticker" in input) {
    const ticker = normaliseTicker(input.ticker);
    if (!ticker) {
      return { ok: false, error: input.ticker ? "ticker is not a valid code (e.g. CBA or CBA.AX)" : "ticker required" };
    }
    values.ticker = ticker;
  }
  try {
    for (const [name, check] of Object.entries(fields)) {
      if (name in input) values[name] = check(input[name], name);
    }
  } catch (error) {
    if (error instanceof FieldError) return { ok: false, error: error.message };
    throw error;
  }
  return { ok: true, values: values as T };
}

/** A new pick: ticker required. */
export const parseNewPick = (body: unknown) =>
  parse<PickValues & { ticker: string }>(body, PICK_FIELDS, true);

/** A change to a pick: any subset of fields, at least one. */
export function parsePickUpdate(body: unknown): Parsed<PickValues> {
  const result = parse<PickValues>(body, PICK_FIELDS, false);
  if (result.ok && !Object.keys(result.values).length) return { ok: false, error: "No recognised fields to update" };
  return result;
}

/** A new watchlist entry: ticker required. */
export const parseNewWatchlistEntry = (body: unknown) =>
  parse<WatchlistValues & { ticker: string }>(body, WATCHLIST_FIELDS, true);

/** Read a JSON body; null when it is missing or malformed. */
export async function readJson(req: Request): Promise<unknown> {
  try { return await req.json(); } catch { return null; }
}

/** SQLite's message when an insert breaks a UNIQUE index. */
export function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("SQLITE_CONSTRAINT");
}
