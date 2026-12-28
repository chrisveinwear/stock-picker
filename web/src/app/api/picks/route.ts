import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { stockPicks } from "@/db/schema";
import { and, desc, eq, ne } from "drizzle-orm";
import { isUniqueViolation, parseNewPick, readJson } from "@/lib/list-input";

export async function GET() {
  const db = getDb();
  const items = await db.select().from(stockPicks).orderBy(desc(stockPicks.createdAt));
  return NextResponse.json(items);
}

export async function POST(req: NextRequest) {
  const parsed = parseNewPick(await readJson(req));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { ticker } = parsed.values;
  const db = getDb();
  // A sold pick is history, so the same ticker can be picked again afterwards.
  const open = (await db.select({ id: stockPicks.id }).from(stockPicks)
    .where(and(eq(stockPicks.ticker, ticker), ne(stockPicks.status, "sold"))).limit(1))[0];
  if (open) return NextResponse.json({ error: `${ticker} is already in your picks` }, { status: 409 });
  try {
    await db.insert(stockPicks).values(parsed.values);
  } catch (error) {
    if (isUniqueViolation(error)) return NextResponse.json({ error: `${ticker} is already in your picks` }, { status: 409 });
    throw error;
  }
  return NextResponse.json({ ok: true });
}
