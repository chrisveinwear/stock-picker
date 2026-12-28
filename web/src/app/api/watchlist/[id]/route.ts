import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { watchlist, alertLog } from "@/db/schema";
import { eq } from "drizzle-orm";

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  const watchId = parseInt(id);

  // Look up the ticker first so we can also clear its action alerts.
  // The research report is intentionally left intact.
  const row = (await db.select({ ticker: watchlist.ticker }).from(watchlist).where(eq(watchlist.id, watchId)).limit(1))[0];

  await db.delete(watchlist).where(eq(watchlist.id, watchId));

  if (row?.ticker) {
    await db.delete(alertLog).where(eq(alertLog.ticker, row.ticker));
  }

  return NextResponse.json({ ok: true });
}
