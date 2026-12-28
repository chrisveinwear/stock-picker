import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { watchlist } from "@/db/schema";
import { getResearchAlerts } from "@/lib/research-alerts";
import { desc, eq } from "drizzle-orm";
import { isUniqueViolation, parseNewWatchlistEntry, readJson } from "@/lib/list-input";

export async function GET() {
  const db = getDb();
  const items = await db.select().from(watchlist).orderBy(desc(watchlist.addedAt));

  const alerts = new Map((await getResearchAlerts()).map(row => [row.ticker, row]));
  const enriched = items.map(w => ({
    ...w,
    intrinsicValue: alerts.get(w.ticker)?.fairValue ?? null,
    fairValueBasis: alerts.get(w.ticker)?.fairValueBasis ?? null,
    thresholdWithheldReason: alerts.get(w.ticker)?.thresholdWithheldReason ?? null,
    buyBelow: alerts.get(w.ticker)?.buyBelow ?? null,
    sellAbove: alerts.get(w.ticker)?.sellAbove ?? null,
  }));
  return NextResponse.json(enriched);
}

export async function POST(req: NextRequest) {
  const parsed = parseNewWatchlistEntry(await readJson(req));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { ticker } = parsed.values;
  const duplicate = () => NextResponse.json({ error: `${ticker} is already on the watchlist` }, { status: 409 });
  const db = getDb();
  if ((await db.select({ id: watchlist.id }).from(watchlist).where(eq(watchlist.ticker, ticker)).limit(1))[0]) return duplicate();
  try {
    await db.insert(watchlist).values(parsed.values);
  } catch (error) {
    if (isUniqueViolation(error)) return duplicate();
    throw error;
  }
  return NextResponse.json({ ok: true });
}
