import { NextRequest, NextResponse } from "next/server";
import { desc, eq, and } from "drizzle-orm";
import { getDb } from "@/db";
import { metalTransactions } from "@/db/schema";
import { assertMetalTransactionAllowed, MetalLedgerError, recomputeMetalLedger } from "@/lib/metals";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const db = getDb();
  const { searchParams } = new URL(req.url);
  const account = searchParams.get("account");
  const metal = searchParams.get("metal");

  const conditions = [];
  if (account) conditions.push(eq(metalTransactions.account, account));
  if (metal) conditions.push(eq(metalTransactions.metal, metal.toLowerCase()));

  const items = conditions.length
    ? await db.select().from(metalTransactions).where(and(...conditions)).orderBy(desc(metalTransactions.date), desc(metalTransactions.id))
    : await db.select().from(metalTransactions).orderBy(desc(metalTransactions.date), desc(metalTransactions.id));

  return NextResponse.json(items);
}

export async function POST(req: NextRequest) {
  const db = getDb();
  const body = await req.json();

  const { metal, type, date, ounces, pricePerOzAud, feeAud, totalAud, account, source, orderId, notes } = body;
  if (!metal || !type || !date || ounces == null) {
    return NextResponse.json({ error: "metal, type, date and ounces are required" }, { status: 400 });
  }
  if (type !== "buy" && type !== "sell") {
    return NextResponse.json({ error: "type must be 'buy' or 'sell'" }, { status: 400 });
  }

  const metalLower = metal.toLowerCase();
  const acct = account ?? "personal";
  const unsignedOunces = Math.abs(Number(ounces));
  const price = pricePerOzAud != null ? Number(pricePerOzAud) : null;
  const fee = feeAud != null ? Number(feeAud) : 0;
  const signedOunces = type === "sell" ? -unsignedOunces : unsignedOunces;
  const computedTotal = price != null
    ? (type === "buy" ? -(unsignedOunces * price + fee) : unsignedOunces * price - fee)
    : null;
  if (!Number.isFinite(unsignedOunces) || unsignedOunces <= 0) {
    return NextResponse.json({ error: "ounces must be a number greater than 0" }, { status: 400 });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });
  // A sale larger than the holding on its date would create a negative position.
  try {
    assertMetalTransactionAllowed(db, acct, metalLower, date, signedOunces);
  } catch (err) {
    if (err instanceof MetalLedgerError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }

  const result = (await db.insert(metalTransactions).values({
    metal: metalLower,
    type,
    date,
    ounces: signedOunces,
    pricePerOzAud: price,
    feeAud: fee,
    totalAud: totalAud != null ? Number(totalAud) : computedTotal,
    account: acct,
    source: source ?? "Manual entry",
    orderId: orderId ?? null,
    notes: notes ?? null,
  }).returning())[0];

  recomputeMetalLedger(db, acct, metalLower);

  return NextResponse.json(result, { status: 201 });
}
