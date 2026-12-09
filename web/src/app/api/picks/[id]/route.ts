import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { stockPicks } from "@/db/schema";
import { eq } from "drizzle-orm";
import { parsePickUpdate, readJson } from "@/lib/list-input";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const pickId = Number(id);
  if (!Number.isSafeInteger(pickId)) return NextResponse.json({ error: "Invalid pick id" }, { status: 400 });
  const parsed = parsePickUpdate(await readJson(req));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const db = getDb();
  db.update(stockPicks).set({ ...parsed.values, updatedAt: new Date().toISOString() }).where(eq(stockPicks.id, pickId)).run();
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  db.delete(stockPicks).where(eq(stockPicks.id, parseInt(id))).run();
  return NextResponse.json({ ok: true });
}
