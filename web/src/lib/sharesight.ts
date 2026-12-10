/**
 * Sharesight API client with persistent token storage.
 * Tokens are persisted to web/data/sharesight-tokens.json so they survive server restarts.
 */

import fs from "fs";
import path from "path";

const TOKEN_URL = "https://api.sharesight.com/oauth2/token";
const API_BASE = "https://api.sharesight.com/api/v2";
const TOKEN_FILE = path.join(process.cwd(), "data", "sharesight-tokens.json");

interface TokenStore {
  access_token: string;
  refresh_token: string;
  expires_at: number; // unix seconds
}

function loadTokens(): TokenStore | null {
  try {
    const raw = fs.readFileSync(TOKEN_FILE, "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveTokens(store: TokenStore) {
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  const temporaryFile = `${TOKEN_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(temporaryFile, TOKEN_FILE);
}

export async function getAccessToken(): Promise<string> {
  const store = loadTokens();
  const now = Date.now() / 1000;
  if (store && store.access_token && now < store.expires_at - 60) {
    return store.access_token;
  }
  return refreshAccessToken();
}

export async function refreshAccessToken(): Promise<string> {
  const clientId = process.env.SHARESIGHT_CLIENT_ID;
  const clientSecret = process.env.SHARESIGHT_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error("SHARESIGHT_CLIENT_ID / SHARESIGHT_CLIENT_SECRET not set in .env.local");
  }

  // Use persisted refresh token first, fall back to env var
  const store = loadTokens();
  const refreshToken = store?.refresh_token ?? process.env.SHARESIGHT_REFRESH_TOKEN;

  if (!refreshToken) {
    throw new Error("No Sharesight refresh token available — re-authorise the app");
  }

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    signal: AbortSignal.timeout(30_000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const reason = body?.error === "invalid_grant" ? "invalid_grant — reconnect Sharesight" : "OAuth request rejected";
    throw new Error(`Token refresh failed (${res.status}): ${reason}`);
  }

  const data = await res.json();
  if (!data.access_token) {
    throw new Error("Token refresh returned no access token");
  }

  const expiresAt = (data.created_at ?? Math.floor(Date.now() / 1000)) + (data.expires_in ?? 1800);
  saveTokens({
    access_token: data.access_token,
    refresh_token: data.refresh_token ?? refreshToken,
    expires_at: expiresAt,
  });

  return data.access_token;
}

/** Seed the token store from env vars (call once after first OAuth2 exchange) */
export function seedTokensFromEnv(accessToken: string, refreshToken: string, expiresIn = 1800) {
  saveTokens({
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
  });
}

export interface SharesightHolding {
  id: number;
  symbol: string;
  market: string;
  name: string;
  quantity: number;
  value: number;
  capital_gain: number;
  capital_gain_percent: number;
  payout_gain: number;
  /** Present for foreign holdings: the part of the gain that came from the exchange rate. */
  currency_gain?: number;
  total_gain?: number;
}

export interface SharesightPerformance {
  holdings: SharesightHolding[];
  /** Report date (Brisbane) the values were struck at. */
  end_date?: string;
}

type SnapshotPosition = Pick<SharesightHolding, "id" | "quantity">;
type PositionSnapshot = { portfolio_id: string | number; holdings: SnapshotPosition[] };

export function validateSnapshot(id: string, perf: PositionSnapshot & SharesightPerformance, valuation: PositionSnapshot) {
  if ([perf, valuation].some(r => String(r.portfolio_id) !== id || !Array.isArray(r.holdings))) {
    throw new Error("Incomplete or mismatched Sharesight portfolio snapshot");
  }
  const quantities = (rows: SnapshotPosition[]) => {
    const map = new Map<number, number>();
    for (const h of rows) {
      if (h.id == null || !Number.isFinite(h.quantity) || map.has(h.id)) throw new Error("Invalid Sharesight position");
      if (h.quantity !== 0) map.set(h.id, h.quantity);
    }
    return map;
  };
  const positions = quantities(perf.holdings), confirmed = quantities(valuation.holdings);
  if (positions.size !== confirmed.size || [...positions].some(([key, qty]) => confirmed.get(key) !== qty)) {
    throw new Error("Performance and valuation holdings differ. Retry the sync.");
  }
  for (const h of perf.holdings) {
    if (!h.symbol || !h.market || !Number.isFinite(h.value) ||
        (h.quantity !== 0 && !Number.isFinite(h.capital_gain) && !Number.isFinite(h.capital_gain_percent))) {
      throw new Error("Incomplete Sharesight holding");
    }
  }
}

export async function fetchPortfolioPerformance(portfolioId: string): Promise<SharesightPerformance> {
  const token = await getAccessToken();
  const get = async (suffix: string) => {
    const res = await fetch(`${API_BASE}/portfolios/${portfolioId}${suffix}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Sharesight portfolio fetch failed: ${res.status}`);
    return res.json();
  };
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Australia/Brisbane" }).format(new Date());
  const [portfolio, perf, valuation] = await Promise.all([
    get(".json"), get(`/performance.json?include_sales=false&end_date=${date}`),
    get(`/valuation.json?include_sales=false&balance_date=${date}`),
  ]);
  if (String(portfolio.id) !== portfolioId || portfolio.currency_code !== "AUD") {
    throw new Error("An AUD-base Sharesight portfolio is required for AUD cost bases.");
  }
  if (perf.end_date !== date || valuation.balance_date !== date || perf.include_sales !== false) {
    throw new Error("Sharesight returned inconsistent report dates or filters");
  }
  validateSnapshot(portfolioId, perf, valuation);
  return perf;
}

export type CostBase = {
  costBaseAud: number;
  avgCost: number;
  /** dollar_fields is exact. percent_fallback is only used when the dollar fields are missing. */
  method: "dollar_fields" | "percent_fallback";
  /** What the old percentage formula gives, kept so the two can be compared. */
  percentCostBaseAud: number | null;
};

/**
 * Cost base of an open holding in AUD.
 *
 * Market value = cost + capital gain + currency gain, so cost is taken from the
 * dollar fields. Sharesight's capital_gain_percent can be an annualised rate for
 * holdings older than a year, which makes value / (1 + pct) wrong; that formula
 * is kept only as a labelled fallback.
 */
export function costBase(holding: SharesightHolding): CostBase {
  const { value, capital_gain, capital_gain_percent, quantity } = holding;
  if (quantity === 0) return { costBaseAud: 0, avgCost: 0, method: "dollar_fields", percentCostBaseAud: null };
  const divisor = 1 + capital_gain_percent / 100;
  const fromPercent = Number.isFinite(divisor) && divisor > 0 ? value / divisor : null;
  const currencyGain = holding.currency_gain == null ? 0 : holding.currency_gain;
  const fromDollars = value - capital_gain - currencyGain;
  if (Number.isFinite(fromDollars) && fromDollars > 0) {
    return { costBaseAud: fromDollars, avgCost: fromDollars / quantity, method: "dollar_fields", percentCostBaseAud: fromPercent };
  }
  const fallback = fromPercent ?? 0;
  return { costBaseAud: fallback, avgCost: fallback / quantity, method: "percent_fallback", percentCostBaseAud: fromPercent };
}

export function calcAvgCost(holding: SharesightHolding): number {
  return costBase(holding).avgCost;
}

// ── Trades and payouts ─────────────────────────────────────────────────────

export type SharesightCashFlow = {
  externalId: string;
  symbol: string;
  market: string;
  date: string;
  kind: "buy" | "sell" | "payout";
  /** Signed from the investor's side: negative = invested, positive = received. */
  amountAud: number;
  frankingCreditAud: number | null;
  quantity: number | null;
};

const BUY_TYPES = new Set(["BUY", "OPENING_BALANCE", "MERGE_BUY", "CAPITAL_CALL"]);
const SELL_TYPES = new Set(["SELL", "MERGE_SELL", "CAPITAL_RETURN", "CANCEL"]);
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v);
const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/** Tolerant: a row that cannot be read is skipped and counted, never guessed. */
export function parseTrades(rows: unknown): { flows: SharesightCashFlow[]; skipped: number } {
  const flows: SharesightCashFlow[] = [];
  let skipped = 0;
  for (const t of Array.isArray(rows) ? rows as Record<string, unknown>[] : []) {
    const type = String(t.transaction_type ?? "").toUpperCase();
    const kind = BUY_TYPES.has(type) ? "buy" : SELL_TYPES.has(type) ? "sell" : null;
    if (!kind) continue; // splits, bonus issues and cost adjustments move no cash
    if (t.state != null && t.state !== "confirmed") continue;
    const quantity = num(t.quantity), price = num(t.price), rate = num(t.exchange_rate) ?? 1;
    const brokerage = num(t.brokerage) ?? 0;
    let amount = num(t.value);
    if (amount == null && quantity != null && price != null && rate > 0) {
      const gross = Math.abs(quantity * price) / rate;
      amount = kind === "buy" ? gross + brokerage : gross - brokerage;
    }
    if (t.id == null || typeof t.symbol !== "string" || typeof t.market !== "string" || !isDate(t.transaction_date) || amount == null) {
      skipped++;
      continue;
    }
    flows.push({ externalId: `trade:${t.id}`, symbol: t.symbol, market: t.market, date: t.transaction_date.slice(0, 10), kind,
      amountAud: kind === "buy" ? -Math.abs(amount) : Math.abs(amount), frankingCreditAud: null, quantity });
  }
  return { flows, skipped };
}

export function parsePayouts(rows: unknown): { flows: SharesightCashFlow[]; skipped: number } {
  const flows: SharesightCashFlow[] = [];
  let skipped = 0;
  for (const p of Array.isArray(rows) ? rows as Record<string, unknown>[] : []) {
    if (p.state != null && p.state !== "confirmed") continue;
    const rate = num(p.exchange_rate) ?? 1;
    const amount = num(p.amount);
    if (p.id == null || typeof p.symbol !== "string" || typeof p.market !== "string" || !isDate(p.paid_on) || amount == null || !(rate > 0)) {
      skipped++;
      continue;
    }
    const franked = num(p.franked_amount);
    flows.push({ externalId: `payout:${p.id}`, symbol: p.symbol, market: p.market, date: p.paid_on.slice(0, 10), kind: "payout",
      amountAud: amount / rate,
      // Estimated at the 30% company rate; base-rate (25%) payers are slightly overstated.
      frankingCreditAud: franked != null && franked > 0 ? franked / rate * (0.3 / 0.7) : null, quantity: null });
  }
  return { flows, skipped };
}

export type SharesightActivity = { flows: SharesightCashFlow[]; skipped: number };

/** Trades and payouts for the whole life of the portfolio, closed positions included. */
export async function fetchPortfolioActivity(portfolioId: string): Promise<SharesightActivity> {
  const token = await getAccessToken();
  const get = async (suffix: string) => {
    const res = await fetch(`${API_BASE}/portfolios/${portfolioId}${suffix}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Sharesight activity fetch failed: ${res.status}`);
    return res.json();
  };
  const [trades, payouts] = await Promise.all([get("/trades.json"), get("/payouts.json")]);
  const t = parseTrades(trades?.trades), p = parsePayouts(payouts?.payouts);
  return { flows: [...t.flows, ...p.flows], skipped: t.skipped + p.skipped };
}

/** Returns true if the symbol is an APIR code (managed fund) — e.g. FSF0581AU */
export function isApirCode(symbol: string): boolean {
  return /^[A-Z]{3}\d{4}[A-Z]{2}$/.test(symbol);
}

/** Normalise a Sharesight symbol to our portfolio ticker format */
export function normaliseTicker(symbol: string, market: string): string {
  if (isApirCode(symbol)) return symbol;
  const suffixes: Record<string, string> = { ASX: ".AX", NZX: ".NZ", NASDAQ: "", NYSE: "", AMEX: "", LSE: ".L" };
  if (!Object.hasOwn(suffixes, market)) throw new Error(`Unsupported market ${market} for ${symbol}`);
  return symbol + suffixes[market];
}
