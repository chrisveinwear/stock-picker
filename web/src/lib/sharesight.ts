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
}

export interface SharesightPerformance {
  holdings: SharesightHolding[];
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
    if (!h.symbol || !h.market || !Number.isFinite(h.value) || (h.quantity !== 0 && !Number.isFinite(h.capital_gain_percent))) {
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

export function calcAvgCost(holding: SharesightHolding): number {
  const { value, capital_gain_percent, quantity } = holding;
  if (quantity === 0) return 0;
  const divisor = 1 + capital_gain_percent / 100;
  if (divisor === 0) return 0;
  const costBasis = value / divisor;
  return costBasis / quantity;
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
