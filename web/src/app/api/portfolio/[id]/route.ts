import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { portfolioHoldings } from "@/db/schema";
import { eq } from "drizzle-orm";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json();
  // Only the manual unit price is editable here; units/cost go through POST
  // (validated, add-vs-replace) so the cost base can't be clobbered.
  const manualPrice = Number(body.manualPrice);
  if (!Number.isFinite(manualPrice) || manualPrice <= 0) {
    return NextResponse.json({ error: "manualPrice must be a number greater than 0." }, { status: 400 });
  }
  const db = getDb();
  db.update(portfolioHoldings)
    .set({ manualPrice, updatedAt: new Date().toISOString() })
    .where(eq(portfolioHoldings.id, parseInt(id)))
    .run();
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  db.delete(portfolioHoldings).where(eq(portfolioHoldings.id, parseInt(id))).run();
  return NextResponse.json({ ok: true });
}
