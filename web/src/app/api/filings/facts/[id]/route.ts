import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { readJson } from "@/lib/list-input";
import { setFactStatus, type FactStatus } from "@/lib/filings/store";

const STATUSES: FactStatus[] = ["auto", "confirmed", "rejected"];

/** Confirm, reject or reset one figure read from a company report. Body: { status }. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const factId = Number(id);
  if (!Number.isSafeInteger(factId) || factId < 1) return NextResponse.json({ error: "Invalid figure id" }, { status: 400 });
  const body = await readJson(req) as { status?: unknown } | null;
  const status = body?.status;
  if (typeof status !== "string" || !STATUSES.includes(status as FactStatus)) {
    return NextResponse.json({ error: `status must be one of ${STATUSES.join(", ")}` }, { status: 400 });
  }
  if (!setFactStatus(getDb().$client, factId, status as FactStatus)) return NextResponse.json({ error: "No such figure" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
