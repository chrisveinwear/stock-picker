import { getDb } from "@/db";
import { alertLog } from "@/db/schema";
import { eq, and, gte, desc } from "drizzle-orm";
import { getResearchAlerts, type ResearchAlert } from "./research-alerts";
import { marginOfSafetyPct } from "./mos";

export type Alert = {
  ticker: string;
  companyName: string | null;
  currentPrice: number;
  targetPrice: number;
  alertType: "buy_zone" | "sell_zone";
  /** Percent discount to the IV midpoint (lib/mos.ts convention), e.g. 12.5. */
  marginOfSafety: number | null;
  source: "manual" | "research";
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
};

function alreadyLoggedRecently(db: ReturnType<typeof getDb>, ticker: string, alertType: string): boolean {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ");
  const existing = db
    .select({ id: alertLog.id })
    .from(alertLog)
    .where(
      and(
        eq(alertLog.ticker, ticker),
        eq(alertLog.alertType, alertType),
        gte(alertLog.triggeredAt, cutoff)
      )
    )
    .get();
  return !!existing;
}

export async function checkAlerts(snapshot?: ResearchAlert[]): Promise<Alert[]> {
  const rows = snapshot ?? await getResearchAlerts();
  const db = getDb();
  const triggered: Alert[] = [];
  db.transaction(tx => {
    for (const r of rows) {
      if (!r.alertEnabled || r.currentPrice == null || (r.zone !== "buy" && r.zone !== "sell")) continue;
      const targetPrice = r.zone === "buy" ? r.buyBelow : r.sellAbove;
      if (targetPrice == null) continue;
      const alert: Alert = {
        ticker: r.ticker, companyName: r.companyName ?? null, currentPrice: r.currentPrice, targetPrice,
        alertType: r.zone === "buy" ? "buy_zone" : "sell_zone",
        source: r.zone === "sell" ? "research" : r.source,
        marginOfSafety: r.zone === "buy" ? marginOfSafetyPct(r.intrinsicValueLow, r.intrinsicValueHigh, r.currentPrice) : null,
      };
      triggered.push(alert);
      if (!alreadyLoggedRecently(db, r.ticker, alert.alertType)) {
        tx.insert(alertLog).values({ ticker: r.ticker, alertType: alert.alertType, triggerPrice: r.currentPrice,
          targetPrice, marginOfSafety: alert.marginOfSafety }).run();
      }
    }
  }, { behavior: "immediate" });
  return triggered;
}

export function getAlertLog(): AlertLogEntry[] {
  const db = getDb();
  return db
    .select()
    .from(alertLog)
    .orderBy(desc(alertLog.triggeredAt))
    .all() as AlertLogEntry[];
}

export function dismissAlert(id: number): void {
  const db = getDb();
  db.update(alertLog).set({ dismissed: true }).where(eq(alertLog.id, id)).run();
}
