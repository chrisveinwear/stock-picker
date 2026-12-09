"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AlertLogEntry } from "@/lib/alerts";

// The nav listens for this event to refresh its unread badge (components/Nav.tsx).
const INBOX_CHANGED_EVENT = "alert-inbox-changed";

const kinds: Record<string, { label: string; badge: string; border: string }> = {
  buy_zone: { label: "Entered buy zone", badge: "bg-emerald-900 text-emerald-300", border: "border-emerald-800" },
  sell_zone: { label: "Entered sell zone", badge: "bg-red-900 text-red-300", border: "border-red-900" },
  zone_exit: { label: "Left zone", badge: "bg-zinc-700 text-zinc-200", border: "border-zinc-700" },
  fv_change: { label: "Fair value changed", badge: "bg-blue-900 text-blue-300", border: "border-blue-900" },
  verdict_change: { label: "Verdict changed", badge: "bg-amber-900 text-amber-300", border: "border-amber-900" },
};

const money = (v: number | null) => v == null ? "—" : `A$${v.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// Stored as UTC in SQLite's "YYYY-MM-DD HH:MM:SS" format.
const when = (s: string | null) => s ? new Date(s.replace(" ", "T") + "Z").toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" }) : "—";

function describe(e: AlertLogEntry): string {
  switch (e.alertType) {
    case "buy_zone":
      return `Price ${money(e.triggerPrice)} is at or below the buy threshold of ${money(e.targetPrice)}` +
        (e.marginOfSafety != null ? `, a ${e.marginOfSafety.toFixed(1)}% discount to fair value.` : ".");
    case "sell_zone":
      return `Price ${money(e.triggerPrice)} is at or above the sell threshold of ${money(e.targetPrice)}.`;
    case "zone_exit":
      return `Price ${money(e.triggerPrice)} moved back ${e.detail === "sell" ? "below the sell" : "above the buy"} threshold of ${money(e.targetPrice)}. It is no longer in the ${e.detail === "sell" ? "sell" : "buy"} zone.`;
    case "fv_change":
      return `Fair value moved from ${money(e.targetPrice)} to ${money(e.triggerPrice)}` +
        (e.marginOfSafety != null ? ` (${e.marginOfSafety >= 0 ? "+" : ""}${e.marginOfSafety.toFixed(1)}%).` : ".");
    case "verdict_change":
      return (e.detail ?? "The report verdict changed") + (e.triggerPrice != null ? `. Fair value is now ${money(e.triggerPrice)}.` : ".");
    default:
      return e.detail ?? "Alert recorded.";
  }
}

export default function InboxPage() {
  const [entries, setEntries] = useState<AlertLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/alerts/log", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setEntries((await res.json()).entries);
      setError(null);
    } catch { setError("Could not load the inbox."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const change = useCallback(async (body: { action: "read" | "dismiss"; id?: number; all?: true }) => {
    try {
      const res = await fetch("/api/alerts/log", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error();
      window.dispatchEvent(new Event(INBOX_CHANGED_EVENT));
      await load();
    } catch { setError("Could not update the inbox. Try again."); }
  }, [load]);

  const unread = entries.filter(e => !e.read).length;
  const shown = unreadOnly ? entries.filter(e => !e.read) : entries;

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold">Inbox</h1>
          <p className="text-zinc-400 text-sm mt-1">
            Zone changes, fair-value changes and verdict changes. {loading ? "" : `${unread} unread of ${entries.length}.`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="border-zinc-700 text-zinc-300" onClick={() => setUnreadOnly(v => !v)}>
            {unreadOnly ? "Show all" : "Unread only"}
          </Button>
          <Button variant="outline" size="sm" className="border-zinc-700 text-zinc-300" disabled={unread === 0}
            onClick={() => change({ action: "read", all: true })}>
            Mark all read
          </Button>
          <Button variant="outline" size="sm" className="border-zinc-700 text-zinc-300" disabled={entries.length === 0}
            onClick={() => change({ action: "dismiss", all: true })}>
            Dismiss all
          </Button>
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {loading ? (
        <p className="text-zinc-500 text-sm">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="text-zinc-500 text-sm">
          {entries.length === 0
            ? "Nothing yet. An entry appears when a tracked name enters or leaves a buy or sell zone, or when a new report changes its fair value or verdict."
            : "No unread entries."}
        </p>
      ) : (
        <ul className="space-y-2">
          {shown.map(e => {
            const kind = kinds[e.alertType ?? ""] ?? { label: e.alertType ?? "Alert", badge: "bg-zinc-700 text-zinc-200", border: "border-zinc-700" };
            return (
              <li key={e.id} className={`flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-start sm:justify-between ${e.read ? "border-zinc-800 bg-zinc-900/50" : `${kind.border} bg-zinc-900`}`}>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {!e.read && <span className="h-2 w-2 shrink-0 rounded-full bg-sky-400" aria-label="Unread" />}
                    <Link href={`/research/${encodeURIComponent(e.ticker)}`} className={`hover:underline ${e.read ? "text-zinc-300" : "font-semibold text-zinc-100"}`}>
                      {e.ticker}
                    </Link>
                    <Badge className={`text-xs ${kind.badge}`}>{kind.label}</Badge>
                    {e.confidence === "provisional" && (
                      <Badge className="text-xs border border-dashed border-amber-600 bg-transparent text-amber-300"
                        title="The model did not pass every eligibility check, so these thresholds are provisional.">
                        Provisional
                      </Badge>
                    )}
                    {e.confidence === "manual" && <Badge className="text-xs bg-zinc-800 text-zinc-300">Manual target</Badge>}
                  </div>
                  <p className={`text-sm ${e.read ? "text-zinc-500" : "text-zinc-300"}`}>{describe(e)}</p>
                  <p className="text-xs text-zinc-500">{when(e.triggeredAt)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {!e.read && (
                    <Button variant="ghost" size="sm" className="h-8 text-xs text-zinc-300" onClick={() => change({ action: "read", id: e.id })}>
                      Mark read
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" className="h-8 text-xs text-zinc-500 hover:text-red-400" onClick={() => change({ action: "dismiss", id: e.id })}>
                    Dismiss
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
