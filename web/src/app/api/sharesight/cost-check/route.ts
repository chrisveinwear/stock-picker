import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { holdingFacts, portfolioHoldings } from "@/db/schema";
import { ensurePortfolioSchema } from "@/lib/portfolio-schema";

export const dynamic = "force-dynamic";

/**
 * GET /api/sharesight/cost-check?ticker=A2M
 * Shows the stored cost base beside the figure the old percentage formula
 * gives, so either can be compared with Sharesight's own "Cost base" for the
 * holding. Reads only what the last sync stored; it does not call Sharesight.
 */
export async function GET(req: NextRequest) {
  const wanted = req.nextUrl.searchParams.get("ticker")?.trim().toUpperCase() ?? null;
  const db = getDb();
  ensurePortfolioSchema(db);
  const facts = new Map((await db.select().from(holdingFacts)).map(f => [`${f.ticker}|${f.account}`, f]));
  const round = (n: number | null | undefined) => n == null ? null : Math.round(n * 100) / 100;
  const rows = (await db.select().from(portfolioHoldings))
    .filter(h => h.source !== "manual" && (!wanted || h.ticker === wanted || h.ticker === `${wanted}.AX`))
    .map(h => {
      const f = facts.get(`${h.ticker}|${h.account}`);
      const stored = h.avgCost * h.shares;
      const differencePct = f?.percentCostBaseAud != null && stored > 0 ? (f.percentCostBaseAud - stored) / stored * 100 : null;
      return {
        ticker: h.ticker, account: h.account, units: h.shares,
        storedAvgCost: round(h.avgCost), storedCostBaseAud: round(stored),
        method: f?.costMethod ?? "not synced since the cost-base fix",
        oldPercentFormulaCostBaseAud: round(f?.percentCostBaseAud), differencePct: round(differencePct),
        sharesightValueAud: round(f?.valueAud), capitalGainAud: round(f?.capitalGainAud), currencyGainAud: round(f?.currencyGainAud),
        syncedAt: f?.syncedAt ?? null,
      };
    });
  return NextResponse.json({
    howToCheck: "Open the holding in Sharesight and compare its cost base with storedCostBaseAud. They should match to the dollar. " +
      "oldPercentFormulaCostBaseAud is what the app stored before this fix; where it differs from storedCostBaseAud, Sharesight's percentage was annualised for that holding. " +
      "A holding that has been partly sold can differ: Sharesight's capital gain then includes the gain already realised.",
    holdings: rows,
  });
}
