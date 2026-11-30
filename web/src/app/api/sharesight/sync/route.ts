import { NextRequest, NextResponse } from "next/server";
import { reconcileHoldings } from "@/lib/sharesight-sync";
import { getDb } from "@/db";

import { fetchPortfolioPerformance } from "@/lib/sharesight";

export const dynamic = "force-dynamic";

const syncing = new Map<string, Promise<ReturnType<typeof reconcileHoldings>>>();

/**
 * POST/GET /api/sharesight/sync
 * Query params:
 *   portfolioId  — Sharesight portfolio ID (default: 515525 = personal)
 *   account      — "personal" | "maxwell" | "super" (default: derived from portfolioId)
 */
export async function POST(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const portfolioId = searchParams.get("portfolioId") ?? process.env.SHARESIGHT_PORTFOLIO_ID ?? "515525";
  const owner = portfolioId === (process.env.SHARESIGHT_PORTFOLIO_ID ?? "515525") ? "personal"
    : portfolioId === (process.env.SHARESIGHT_MAXWELL_PORTFOLIO_ID ?? "1280686") ? "maxwell" : null;
  const account = searchParams.get("account") ?? owner;
  if (!account || account !== owner) return NextResponse.json({ error: "Portfolio/account mismatch" }, { status: 400 });
  try {
    let pending = syncing.get(portfolioId);
    if (!pending) {
      pending = fetchPortfolioPerformance(portfolioId)
        .then(perf => reconcileHoldings(getDb(), account, perf.holdings))
        .finally(() => syncing.delete(portfolioId));
      syncing.set(portfolioId, pending);
    }
    const results = await pending;
    return NextResponse.json({ ok: true, account, portfolioId, synced: results.filter(r => r.action === "upserted").length, holdings: results });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return POST(req);
}
