import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { valuationAssumptions } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { getReferenceRate, FX_SOURCE } from "@/lib/fx";
import { canonicalAssumptionKey, DEFAULTS, InvalidAssumption, resolveAssumptionsFromRows, type AssumptionRow } from "@/lib/valuation/assumptions";
import { COMMODITY_DEFAULTS } from "@/lib/valuation/commodity";

export const dynamic = "force-dynamic";

function validateScope(scope:unknown): asserts scope is string {
  if (typeof scope !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 .&_-]{0,79}$/.test(scope) || scope !== scope.trim())
    throw new InvalidAssumption("Use global, a sector name or a ticker as the override scope.");
}

function validateEdit(scope:string, rows:AssumptionRow[]) {
  if (Object.hasOwn(COMMODITY_DEFAULTS,scope)) {
    const inputs = {...COMMODITY_DEFAULTS[scope]};
    const numeric = ["aisc50","aisc90","incentivePrice","overvaluedBand","mos"] as const;
    for (const row of rows.filter(r => r.scope === scope)) {
      const key = numeric.find(k => row.key === k);
      if (!key || !Number.isFinite(row.value)) throw new InvalidAssumption("Unknown commodity assumption or invalid amount.");
      inputs[key] = row.value;
    }
    if (!(inputs.aisc50 > 0 && inputs.aisc50 <= inputs.aisc90 && inputs.aisc90 <= inputs.incentivePrice &&
      inputs.mos >= 0 && inputs.mos < 1 && inputs.overvaluedBand > 0))
      throw new InvalidAssumption("Use positive, ordered AISC and incentive prices, a margin below 1 and a positive overvaluation band.");
  } else {
    const scopes = scope === "global" ? new Set(["global",...rows.filter(r => !Object.hasOwn(COMMODITY_DEFAULTS,r.scope)).map(r => r.scope)]) : [scope];
    for (const item of scopes) resolveAssumptionsFromRows("",item === "global" ? null : item,rows);
  }
}

/** GET — file defaults (equity + commodity) + all DB overrides. */
export async function GET() {
  try {
    const db = getDb();
    const overrides = db.select().from(valuationAssumptions).all();
    return NextResponse.json({ fx: await getReferenceRate("USD"), fxSource: FX_SOURCE, defaults: DEFAULTS, commodityDefaults: COMMODITY_DEFAULTS, overrides });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: err instanceof InvalidAssumption ? 400 : 500 });
  }
}

/**
 * PUT — upsert an assumption override.
 * Body: { scope: "global"|sector|ticker, key, value, note? }
 */
export async function PUT(req: NextRequest) {
  try {
    const body = await req.json().catch(() => { throw new InvalidAssumption("A JSON override is required."); });
    const {scope,value,note} = body ?? {};
    validateScope(scope);
    if (typeof body.key !== "string" || !Number.isFinite(value) || (note != null && (typeof note !== "string" || note.length > 2000)))
      throw new InvalidAssumption("A recognized key, a finite number and an optional text note are required.");
    const key = Object.hasOwn(COMMODITY_DEFAULTS,scope) ? body.key : canonicalAssumptionKey(body.key);
    const db = getDb();
    const now = new Date().toISOString();
    db.transaction(tx => {
      const observed = tx.select().from(valuationAssumptions).all();
      const entry = {scope,key,value,note:note ?? null,updatedAt:now};
      validateEdit(scope,[...observed.filter(r => r.scope !== scope || r.key !== key),entry]);
      tx.insert(valuationAssumptions).values(entry).onConflictDoUpdate({
        target:[valuationAssumptions.scope,valuationAssumptions.key],set:{value,note:entry.note,updatedAt:now},
      }).run();
    },{behavior:"immediate"});
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: err instanceof InvalidAssumption ? 400 : 500 });
  }
}

/** DELETE — remove an override. Body: { scope, key } */
export async function DELETE(req: NextRequest) {
  try {
    const { scope, key } = (await req.json()) as { scope: string; key: string };
    validateScope(scope);
    if (typeof key !== "string" || !key) throw new InvalidAssumption("An override key is required.");
    getDb().transaction(tx => {
      const observed = tx.select().from(valuationAssumptions).all();
      validateEdit(scope,observed.filter(r => r.scope !== scope || r.key !== key));
      tx.delete(valuationAssumptions).where(and(eq(valuationAssumptions.scope,scope),eq(valuationAssumptions.key,key))).run();
    },{behavior:"immediate"});
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: err instanceof InvalidAssumption ? 400 : 500 });
  }
}
