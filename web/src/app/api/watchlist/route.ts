import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { watchlist } from "@/db/schema";
import { getResearchAlerts } from "@/lib/research-alerts";
import { desc } from "drizzle-orm";

export async function GET() {
  const db = getDb();
  const items = db.select().from(watchlist).orderBy(desc(watchlist.addedAt)).all();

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
  const db = getDb();
  const body = await req.json();
  const ticker = body.ticker?.trim().toUpperCase();
  if (!ticker) return NextResponse.json({ error: "ticker required" }, { status: 400 });
  const normTicker = ticker.includes(".") ? ticker : `${ticker}.AX`;
  db.insert(watchlist).values({ ...body, ticker: normTicker }).run();
  return NextResponse.json({ ok: true });
}
