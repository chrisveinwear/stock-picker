import { eq, and, asc } from "drizzle-orm";
import type { Db } from "@/db";
import { metalTransactions } from "@/db/schema";

/** A database or an open transaction on it. */
type Queryable = Pick<Db, "select" | "insert" | "update" | "delete">;

/**
 * Recompute the moving weighted-average cost basis and realized gains for
 * every metal_transactions row belonging to (account, metal), in
 * chronological order, writing avgCostAudAfter/realizedGainAud back onto
 * each row. Must be re-run for an account+metal any time a transaction is
 * inserted, edited, or deleted there — including backdated inserts — since a
 * change anywhere in the timeline shifts every value computed after it.
 *
 * Returns the resulting net position (there is no separate holdings table —
 * current position is always derived from the ledger, see getMetalPositions).
 */
export function recomputeMetalLedger(db: Queryable,account: string, metal: string) {
  const rows = db.select().from(metalTransactions)
    .where(and(eq(metalTransactions.account, account), eq(metalTransactions.metal, metal)))
    .orderBy(asc(metalTransactions.date), asc(metalTransactions.id))
    .all();

  let totalOunces = 0;
  let totalCost = 0;

  for (const row of rows) {
    const isBuy = row.ounces > 0;
    let realizedGainAud: number | null = null;

    if (isBuy) {
      totalCost += row.ounces * (row.pricePerOzAud ?? 0) + (row.feeAud ?? 0);
      totalOunces += row.ounces;
    } else {
      const sellOunces = -row.ounces;
      const avgCostBefore = totalOunces > 0 ? totalCost / totalOunces : 0;
      realizedGainAud = ((row.pricePerOzAud ?? 0) - avgCostBefore) * sellOunces - (row.feeAud ?? 0);
      totalCost -= avgCostBefore * sellOunces;
      totalOunces -= sellOunces;
    }
    const avgCostAudAfter = totalOunces > 1e-9 ? totalCost / totalOunces : 0;

    db.update(metalTransactions)
      .set({
        avgCostAudAfter: Number(avgCostAudAfter.toFixed(2)),
        realizedGainAud: realizedGainAud != null ? Number(realizedGainAud.toFixed(2)) : null,
      })
      .where(eq(metalTransactions.id, row.id))
      .run();
  }

  return {
    ounces: Number(totalOunces.toFixed(5)),
    avgCostAud: totalOunces > 1e-9 ? Number((totalCost / totalOunces).toFixed(2)) : null,
  };
}

/** A change the ledger cannot accept. `status` is the HTTP status the API should answer with. */
export class MetalLedgerError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
    this.name = "MetalLedgerError";
  }
}

type MetalTx = typeof metalTransactions.$inferSelect;
type LedgerChange = { exclude?: number[]; add?: { date: string; ounces: number; id?: number }[] };
const MIRROR_SOURCE = "Internal transfer to Maxwell";
const fmtOz = (n: number) => Number(n.toFixed(5)).toString();

/**
 * Replays the (account, metal) ledger with a proposed change and reports the
 * first date on which more would have been sold than was held. A backdated
 * sale is checked against the balance on its own date, not today's.
 */
export function oversoldOn(db: Queryable, account: string, metal: string, change: LedgerChange = {}) {
  return replay(db, account, metal, change).short;
}

function replay(db: Queryable, account: string, metal: string, change: LedgerChange) {
  const exclude = new Set(change.exclude ?? []);
  const rows = db.select().from(metalTransactions)
    .where(and(eq(metalTransactions.account, account), eq(metalTransactions.metal, metal))).all()
    .filter(r => !exclude.has(r.id))
    .map(r => ({ date: r.date, ounces: r.ounces, id: r.id }));
  for (const a of change.add ?? []) rows.push({ date: a.date, ounces: a.ounces, id: a.id ?? Number.MAX_SAFE_INTEGER });
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  let balance = 0;
  let short: { date: string; held: number; selling: number } | null = null;
  for (const row of rows) {
    const before = balance;
    balance += row.ounces;
    if (balance < -1e-6 && !short) short = { date: row.date, held: Math.max(before, 0), selling: -row.ounces };
  }
  return { short, balance };
}

function assertNotOversold(db: Queryable, account: string, metal: string, change: LedgerChange) {
  const after = replay(db, account, metal, change);
  if (!after.short) return;
  // Imported history that already dips below zero must not block every later
  // entry. In that case only refuse a change that leaves the holding negative.
  if (replay(db, account, metal, {}).short && after.balance >= -1e-6) return;
  const short = after.short;
  const who = account === "maxwell" ? "Maxwell's" : "the personal";
  throw new MetalLedgerError(
    `This would sell ${fmtOz(short.selling)} oz of ${metal} on ${short.date}, but ${who} holding was only ${fmtOz(short.held)} oz on that date.`);
}

/** Rejects a new buy or sell that would take the holding below zero on any date. */
export function assertMetalTransactionAllowed(db: Queryable,account: string, metal: string, date: string, signedOunces: number) {
  assertNotOversold(db, account, metal, { add: [{ date, ounces: signedOunces }] });
}

/**
 * Maxwell's metal is carved out of the personal balance, so each of his
 * transactions has an opposite row in the personal account. The pair is found
 * by its matching date, quantity and price.
 */
export function findMirror(db: Queryable,tx: MetalTx): MetalTx | null {
  const account = tx.account ?? "personal";
  const isMirrorRow = account === "personal" && tx.source === MIRROR_SOURCE;
  if (account !== "maxwell" && !isMirrorRow) return null;
  const candidates = db.select().from(metalTransactions)
    .where(and(eq(metalTransactions.account, isMirrorRow ? "maxwell" : "personal"), eq(metalTransactions.metal, tx.metal),
      eq(metalTransactions.date, tx.date))).all()
    .filter(r => Math.abs(r.ounces + tx.ounces) < 1e-6 && (r.pricePerOzAud ?? null) === (tx.pricePerOzAud ?? null) &&
      (isMirrorRow || r.source === MIRROR_SOURCE));
  candidates.sort((a, b) => Math.abs(a.id - tx.id) - Math.abs(b.id - tx.id));
  return candidates[0] ?? null;
}

function cashEffect(ounces: number, price: number | null, fee: number) {
  if (price == null) return null;
  return ounces >= 0 ? -(ounces * price + fee) : -ounces * price - fee;
}

function loadEditable(db: Queryable,id: number) {
  const tx = db.select().from(metalTransactions).where(eq(metalTransactions.id, id)).get();
  if (!tx) throw new MetalLedgerError("Transaction not found.", 404);
  const mirror = findMirror(db, tx);
  if (mirror && (tx.account ?? "personal") === "personal") {
    throw new MetalLedgerError(`This row mirrors Maxwell's ${mirror.type} on ${mirror.date}. Edit or delete Maxwell's transaction and this one follows.`);
  }
  return { tx, mirror };
}

export type MetalTransactionPatch = { type?: string; date?: string; ounces?: number; pricePerOzAud?: number | null; feeAud?: number; notes?: string | null };

/** Corrects a mistaken transaction (and its mirror, if it has one), then recomputes cost and gains. */
export function updateMetalTransaction(database: Db, id: number, patch: MetalTransactionPatch) {
  return database.transaction(db => {
    const { tx, mirror } = loadEditable(db, id);
    const type = patch.type ?? tx.type;
    if (type !== "buy" && type !== "sell") throw new MetalLedgerError("type must be 'buy' or 'sell'", 400);
    const date = patch.date ?? tx.date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new MetalLedgerError("date must be YYYY-MM-DD", 400);
    const size = patch.ounces != null ? Math.abs(patch.ounces) : Math.abs(tx.ounces);
    if (!Number.isFinite(size) || size <= 0) throw new MetalLedgerError("ounces must be greater than 0", 400);
    const price = patch.pricePerOzAud !== undefined ? patch.pricePerOzAud : tx.pricePerOzAud;
    if (price != null && (!Number.isFinite(price) || price <= 0)) throw new MetalLedgerError("pricePerOzAud must be greater than 0", 400);
    const fee = patch.feeAud ?? tx.feeAud ?? 0;
    if (!Number.isFinite(fee) || fee < 0) throw new MetalLedgerError("feeAud must be 0 or more", 400);
    const ounces = type === "sell" ? -size : size;
    const account = tx.account ?? "personal";

    assertNotOversold(db, account, tx.metal, { exclude: [tx.id], add: [{ date, ounces, id: tx.id }] });
    if (mirror) {
      assertNotOversold(db, mirror.account ?? "personal", mirror.metal, { exclude: [mirror.id], add: [{ date, ounces: -ounces, id: mirror.id }] });
    }
    db.update(metalTransactions).set({ type, date, ounces, pricePerOzAud: price, feeAud: fee,
      totalAud: cashEffect(ounces, price, fee), notes: patch.notes !== undefined ? patch.notes : tx.notes })
      .where(eq(metalTransactions.id, tx.id)).run();
    if (mirror) {
      db.update(metalTransactions).set({ type: type === "buy" ? "sell" : "buy", date, ounces: -ounces, pricePerOzAud: price,
        totalAud: price != null ? -(cashEffect(ounces, price, fee) ?? 0) : null, notes: `Mirror of Maxwell's ${type} on ${date}` })
        .where(eq(metalTransactions.id, mirror.id)).run();
      recomputeMetalLedger(db, mirror.account ?? "personal", mirror.metal);
    }
    recomputeMetalLedger(db, account, tx.metal);
    return { id: tx.id, mirrorId: mirror?.id ?? null };
  }, { behavior: "immediate" });
}

/** Removes a mistaken transaction (and its mirror), unless later sales depend on it. */
export function deleteMetalTransaction(database: Db, id: number) {
  return database.transaction(db => {
    const { tx, mirror } = loadEditable(db, id);
    const account = tx.account ?? "personal";
    assertNotOversold(db, account, tx.metal, { exclude: [tx.id] });
    if (mirror) assertNotOversold(db, mirror.account ?? "personal", mirror.metal, { exclude: [mirror.id] });
    db.delete(metalTransactions).where(eq(metalTransactions.id, tx.id)).run();
    if (mirror) {
      db.delete(metalTransactions).where(eq(metalTransactions.id, mirror.id)).run();
      recomputeMetalLedger(db, mirror.account ?? "personal", mirror.metal);
    }
    recomputeMetalLedger(db, account, tx.metal);
    return { id: tx.id, mirrorId: mirror?.id ?? null };
  }, { behavior: "immediate" });
}

export type MetalPosition = {
  id: string; // `${account}:${metal}` — synthetic, no backing table row
  metal: string;
  account: string;
  label: string;
  location: string;
  storageType: string;
  ounces: number;
  avgCostAud: number | null;
  purchaseDate: string | null; // date of the earliest transaction
  updatedAt: string | null; // date of the most recent transaction
};

const DEFAULT_LABELS: Record<string, string> = {
  gold: "Perth Mint — Unallocated Gold",
  silver: "Perth Mint — Unallocated Silver",
  platinum: "Perth Mint — Unallocated Platinum",
  palladium: "Perth Mint — Unallocated Palladium",
};

/**
 * Current holdings, derived entirely from metal_transactions — one row per
 * (account, metal) with a nonzero net position. This replaces the old
 * metal_holdings snapshot table; there's nothing to keep in sync anymore
 * since it's computed fresh from the ledger on every read.
 */
export async function getMetalPositions(db: Db): Promise<MetalPosition[]> {
  const rows = await db.select().from(metalTransactions)
    .orderBy(asc(metalTransactions.date), asc(metalTransactions.id));

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const acct = row.account ?? "personal";
    const key = `${acct}:${row.metal}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }

  const positions: MetalPosition[] = [];
  for (const [key, txs] of groups) {
    const [account, metal] = key.split(":");
    const ounces = Number(txs.reduce((s, t) => s + t.ounces, 0).toFixed(5));
    if (Math.abs(ounces) < 1e-6) continue; // fully disposed — nothing to show
    const last = txs[txs.length - 1];
    const baseLabel = DEFAULT_LABELS[metal] ?? metal;
    positions.push({
      id: key,
      metal,
      account,
      label: account === "maxwell" ? `${baseLabel} (virtual sub-portfolio)` : baseLabel,
      location: "Perth Mint",
      storageType: "unallocated",
      ounces,
      avgCostAud: last.avgCostAudAfter,
      purchaseDate: txs[0].date,
      updatedAt: last.date,
    });
  }
  return positions;
}
