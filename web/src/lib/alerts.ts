import { getDb } from "@/db";
import { alertLog } from "@/db/schema";
import { eq, and, gte, desc, inArray, or, isNull, sql } from "drizzle-orm";
import { getResearchAlerts, isMonetaryMetal, type ResearchAlert } from "./research-alerts";
import { marginOfSafetyPct } from "./mos";
import type { MaterialChange } from "./report-history";

/**
 * In-app alert inbox. Entries are written when something changes, not while it stays true:
 *  - buy_zone / sell_zone: the price entered the zone
 *  - zone_exit: the price left the zone it was in (detail holds "buy" or "sell")
 *  - fv_change / verdict_change: a new report moved the fair value or the verdict
 * Nothing here leaves the app.
 */
export type ZoneAlertType = "buy_zone" | "sell_zone" | "zone_exit";
export type AlertType = ZoneAlertType | MaterialChange["kind"];
const ZONE_TYPES: ZoneAlertType[] = ["buy_zone", "sell_zone", "zone_exit"];

export type Alert = {
  ticker: string;
  companyName: string | null;
  currentPrice: number;
  targetPrice: number;
  alertType: "buy_zone" | "sell_zone";
  /** Percent discount to the fair value used by the model or the manual entry. */
  marginOfSafety: number | null;
  source: "manual" | "research";
  confidence: ResearchAlert["thresholdConfidence"];
  /** True when this check recorded the entry; false while the name stays in the zone. */
  isNew: boolean;
};

export type AlertLogEntry = {
  id: number;
  ticker: string;
  alertType: string | null;
  triggerPrice: number | null;
  targetPrice: number | null;
  marginOfSafety: number | null;
  triggeredAt: string | null;
  dismissed: boolean;
  read: boolean;
  confidence: string | null;
  detail: string | null;
};

type Db = ReturnType<typeof getDb>;
type Writer = Pick<Db, "insert" | "select">;

/** A database created before the inbox lacks its columns. Add them once per connection. */
const prepared = new WeakSet<object>();
export function ensureAlertColumns(db: Db) {
  const client = db.$client;
  if (prepared.has(client)) return;
  const names = new Set((client.prepare("PRAGMA table_info(alert_log)").all() as { name: string }[]).map(c => c.name));
  if (names.size) {
    if (!names.has("read")) client.exec("ALTER TABLE alert_log ADD COLUMN read INTEGER DEFAULT 0");
    if (!names.has("confidence")) client.exec("ALTER TABLE alert_log ADD COLUMN confidence TEXT");
    if (!names.has("detail")) client.exec("ALTER TABLE alert_log ADD COLUMN detail TEXT");
  }
  prepared.add(client);
}

/** SQLite `datetime('now')` format: UTC with a space, so stored and compared values sort together. */
export function sqliteTimestamp(date = new Date()): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

function lastZoneEvent(db: Writer, ticker: string): ZoneAlertType | null {
  const row = db.select({ alertType: alertLog.alertType }).from(alertLog)
    .where(and(eq(alertLog.ticker, ticker), inArray(alertLog.alertType, ZONE_TYPES)))
    .orderBy(desc(alertLog.id)).limit(1).get();
  return (row?.alertType as ZoneAlertType | undefined) ?? null;
}

/**
 * Compare each instrument's zone with the last zone event in the log and record only the
 * transitions. A name that sits in a zone produces one entry, not one a day. An unknown
 * zone (no price or no thresholds) records nothing, so a data outage is not read as an exit.
 * Returns every instrument currently in a buy or sell zone.
 */
export async function checkAlerts(snapshot?: ResearchAlert[]): Promise<Alert[]> {
  const rows = snapshot ?? await getResearchAlerts();
  const db = getDb();
  ensureAlertColumns(db);
  const triggered: Alert[] = [];
  db.transaction(tx => {
    for (const r of rows) {
      if (!r.alertEnabled || r.currentPrice == null || r.zone === "unknown") continue;
      const last = lastZoneEvent(tx, r.ticker);
      const state = last === "buy_zone" ? "buy" : last === "sell_zone" ? "sell" : "hold";
      const base = { ticker: r.ticker, triggerPrice: r.currentPrice, confidence: r.thresholdConfidence, triggeredAt: sqliteTimestamp() };
      // Gold and silver have no sell level (monetary thesis): never log entering or
      // leaving a sell zone for them, including one recorded before the level was withdrawn.
      const noSellSignal = isMonetaryMetal(r.ticker);
      if (r.zone === "hold") {
        if (state === "buy" || (state === "sell" && !noSellSignal)) {
          tx.insert(alertLog).values({ ...base, alertType: "zone_exit", detail: state,
            targetPrice: state === "buy" ? r.buyBelow : r.sellAbove }).run();
        }
        continue;
      }
      if (r.zone === "sell" && noSellSignal) continue;
      const targetPrice = r.zone === "buy" ? r.buyBelow : r.sellAbove;
      if (targetPrice == null) continue;
      const alert: Alert = {
        ticker: r.ticker, companyName: r.companyName ?? null, currentPrice: r.currentPrice, targetPrice,
        alertType: r.zone === "buy" ? "buy_zone" : "sell_zone",
        source: r.zone === "sell" ? "research" : r.source,
        marginOfSafety: r.zone === "buy" ? marginOfSafetyPct(r.fairValue, r.currentPrice) : null,
        confidence: r.thresholdConfidence, isNew: state !== r.zone,
      };
      triggered.push(alert);
      if (alert.isNew) tx.insert(alertLog).values({ ...base, alertType: alert.alertType, targetPrice,
        marginOfSafety: alert.marginOfSafety }).run();
    }
  }, { behavior: "immediate" });
  return triggered;
}

/** Record fair-value and verdict changes from a new report, once per ticker and type per day. */
export function recordMaterialChanges(db: Db, ticker: string, changes: MaterialChange[]): MaterialChange[] {
  ensureAlertColumns(db);
  const cutoff = sqliteTimestamp(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const recorded: MaterialChange[] = [];
  for (const change of changes) {
    const duplicate = db.select({ id: alertLog.id }).from(alertLog).where(and(
      eq(alertLog.ticker, ticker), eq(alertLog.alertType, change.kind), gte(alertLog.triggeredAt, cutoff),
    )).get();
    if (duplicate) continue;
    db.insert(alertLog).values({
      ticker, alertType: change.kind, triggerPrice: change.newFairValue, targetPrice: change.previousFairValue,
      marginOfSafety: change.changePct, detail: change.detail, triggeredAt: sqliteTimestamp(),
    }).run();
    recorded.push(change);
  }
  return recorded;
}

const notDismissed = or(eq(alertLog.dismissed, false), isNull(alertLog.dismissed));
const unreadOnly = and(notDismissed, or(eq(alertLog.read, false), isNull(alertLog.read)));

/** Inbox entries, newest first. Dismissed entries are left out unless asked for. */
export async function getAlertLog(opts?: { includeDismissed?: boolean }): Promise<AlertLogEntry[]> {
  const db = getDb();
  ensureAlertColumns(db);
  const rows = await db.select().from(alertLog).where(opts?.includeDismissed ? undefined : notDismissed)
    .orderBy(desc(alertLog.triggeredAt), desc(alertLog.id));
  return rows.map(r => ({ ...r, dismissed: !!r.dismissed, read: !!r.read }));
}

export async function unreadAlertCount(): Promise<number> {
  const db = getDb();
  ensureAlertColumns(db);
  return (await db.select({ n: sql<number>`count(*)` }).from(alertLog).where(unreadOnly).limit(1))[0]?.n ?? 0;
}

/** Mark one entry, or every entry when no id is given. */
export async function markAlertRead(id?: number): Promise<void> {
  const db = getDb();
  ensureAlertColumns(db);
  await db.update(alertLog).set({ read: true }).where(id == null ? unreadOnly : eq(alertLog.id, id));
}

export async function dismissAlert(id?: number): Promise<void> {
  const db = getDb();
  ensureAlertColumns(db);
  await db.update(alertLog).set({ dismissed: true, read: true }).where(id == null ? notDismissed : eq(alertLog.id, id));
}
