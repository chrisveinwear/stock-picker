import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { holdingFacts, portfolioHoldings } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { ensurePortfolioSchema } from "@/lib/portfolio-schema";
import { brisbaneDate } from "@/lib/sharesight-sync";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json();
  // Only the manual unit price is editable here; units/cost go through POST
  // (validated, add-vs-replace) so the cost base can't be clobbered.
  const manualPrice = Number(body.manualPrice);
  if (!Number.isFinite(manualPrice) || manualPrice <= 0) {
    return NextResponse.json({ error: "manualPrice must be a number greater than 0." }, { status: 400 });
  }
  // The date the price applies to. Defaults to today; a statement price can be backdated.
  const today = brisbaneDate();
  const priceDate = body.priceDate == null || body.priceDate === "" ? today : String(body.priceDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(priceDate) || Number.isNaN(Date.parse(priceDate)) || priceDate > today) {
    return NextResponse.json({ error: "priceDate must be a date (YYYY-MM-DD) that is not in the future." }, { status: 400 });
  }
  const db = getDb();
  ensurePortfolioSchema(db);
  const holding = (await db.select().from(portfolioHoldings).where(eq(portfolioHoldings.id, parseInt(id))).limit(1))[0];
  if (!holding) return NextResponse.json({ error: "Holding not found." }, { status: 404 });
  db.transaction(tx => {
    tx.update(portfolioHoldings)
      .set({ manualPrice, updatedAt: new Date().toISOString() })
      .where(eq(portfolioHoldings.id, holding.id))
      .run();
    const fact = { ticker: holding.ticker, account: holding.account ?? "personal", priceDate, priceSource: "manual", unitPriceAud: manualPrice };
    tx.insert(holdingFacts).values(fact).onConflictDoUpdate({
      target: [holdingFacts.ticker, holdingFacts.account],
      set: { priceDate, priceSource: "manual", unitPriceAud: manualPrice },
    }).run();
  });
  return NextResponse.json({ ok: true, priceDate });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  ensurePortfolioSchema(db);
  const holding = (await db.select().from(portfolioHoldings).where(eq(portfolioHoldings.id, parseInt(id))).limit(1))[0];
  if (holding) {
    await db.delete(holdingFacts).where(and(eq(holdingFacts.ticker, holding.ticker), eq(holdingFacts.account, holding.account ?? "personal")));
  }
  await db.delete(portfolioHoldings).where(eq(portfolioHoldings.id, parseInt(id)));
  return NextResponse.json({ ok: true });
}
