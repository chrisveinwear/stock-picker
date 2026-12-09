import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { deleteMetalTransaction, MetalLedgerError, updateMetalTransaction, type MetalTransactionPatch } from "@/lib/metals";

export const dynamic = "force-dynamic";

function failure(err: unknown) {
  if (err instanceof MetalLedgerError) return NextResponse.json({ error: err.message }, { status: err.status });
  return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
}

function parseId(raw: string) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Correct a mistaken transaction. A Maxwell transaction's personal mirror row is corrected with it. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = parseId((await params).id);
  if (id == null) return NextResponse.json({ error: "Invalid transaction id" }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ error: "A JSON body is required" }, { status: 400 });
  const patch: MetalTransactionPatch = {};
  if (body.type != null) patch.type = String(body.type);
  if (body.date != null) patch.date = String(body.date);
  if (body.ounces != null) patch.ounces = Number(body.ounces);
  if (body.pricePerOzAud !== undefined) patch.pricePerOzAud = body.pricePerOzAud == null || body.pricePerOzAud === "" ? null : Number(body.pricePerOzAud);
  if (body.feeAud != null) patch.feeAud = Number(body.feeAud);
  if (body.notes !== undefined) patch.notes = body.notes == null || body.notes === "" ? null : String(body.notes).slice(0, 500);
  try {
    return NextResponse.json({ ok: true, ...updateMetalTransaction(getDb(), id, patch) });
  } catch (err) {
    return failure(err);
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = parseId((await params).id);
  if (id == null) return NextResponse.json({ error: "Invalid transaction id" }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, ...deleteMetalTransaction(getDb(), id) });
  } catch (err) {
    return failure(err);
  }
}
