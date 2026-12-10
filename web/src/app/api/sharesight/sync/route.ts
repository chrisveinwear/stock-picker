import { NextRequest, NextResponse } from "next/server";
import { populateSectors, reconcileHoldings, recordActivity, SyncRefusedError } from "@/lib/sharesight-sync";
import { getDb } from "@/db";

import { fetchPortfolioActivity, fetchPortfolioPerformance } from "@/lib/sharesight";
import { getEquityFundamentals } from "@/lib/yahoo-finance";

export const dynamic = "force-dynamic";

type SyncResult = {
  holdings: ReturnType<typeof reconcileHoldings>;
  activity: { stored: number; skipped: number } | { error: string };
  sectors: { filled: number; stillMissing: number } | { error: string };
};
const syncing = new Map<string, Promise<SyncResult>>();

async function sectorOf(ticker: string): Promise<string | null> {
  const f = await getEquityFundamentals(ticker);
  return f?.sector ?? (f?.quoteType === "ETF" ? "ETF" : null);
}

async function runSync(portfolioId: string, account: string, force: boolean): Promise<SyncResult> {
  const perf = await fetchPortfolioPerformance(portfolioId);
  const holdings = reconcileHoldings(getDb(), account, perf.holdings, { asOf: perf.end_date, force });
  // Holdings are the part that must be right. Trades, payouts and sectors add
  // reporting detail, so a failure there is reported but does not undo the sync.
  const message = (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) });
  const activity = await fetchPortfolioActivity(portfolioId).then(a => recordActivity(getDb(), account, a)).catch(message);
  const sectors = await populateSectors(getDb(), sectorOf).catch(message);
  return { holdings, activity, sectors };
}

/**
 * POST/GET /api/sharesight/sync
 * Query params:
 *   portfolioId  — Sharesight portfolio ID (default: 515525 = personal)
 *   account      — "personal" | "maxwell" | "super" (default: derived from portfolioId)
 *   force=1      — accept a response that removes most or all synced holdings
 */
export async function POST(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const portfolioId = searchParams.get("portfolioId") ?? process.env.SHARESIGHT_PORTFOLIO_ID ?? "515525";
  const owner = portfolioId === (process.env.SHARESIGHT_PORTFOLIO_ID ?? "515525") ? "personal"
    : portfolioId === (process.env.SHARESIGHT_MAXWELL_PORTFOLIO_ID ?? "1280686") ? "maxwell" : null;
  const account = searchParams.get("account") ?? owner;
  if (!account || account !== owner) return NextResponse.json({ error: "Portfolio/account mismatch" }, { status: 400 });
  const force = searchParams.get("force") === "1";
  try {
    const key = `${portfolioId}|${force}`;
    let pending = syncing.get(key);
    if (!pending) {
      pending = runSync(portfolioId, account, force).finally(() => syncing.delete(key));
      syncing.set(key, pending);
    }
    const { holdings, activity, sectors } = await pending;
    return NextResponse.json({
      ok: true, account, portfolioId,
      synced: holdings.filter(r => r.action === "upserted").length,
      closed: holdings.filter(r => r.action === "closed").map(r => r.ticker),
      percentFallback: holdings.filter(r => r.costMethod === "percent_fallback").map(r => r.ticker),
      holdings, activity, sectors,
    });
  } catch (err) {
    if (err instanceof SyncRefusedError) {
      return NextResponse.json({ ok: false, refused: true, error: err.message, closing: err.closing }, { status: 409 });
    }
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return POST(req);
}
