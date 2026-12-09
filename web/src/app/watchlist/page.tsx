"use client";
import { useEffect, useState, useCallback } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { marginOfSafetyPct } from "@/lib/mos";

import Link from "next/link";
import type { ResearchAlert } from "@/lib/research-alerts";
import { alertCoverage } from "@/lib/alert-coverage";

const LAST_CHECK_KEY = "alertLastCheckedAt";

export default function ActionAlertsPage() {
  const [all, setAll] = useState<ResearchAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [lastChecked, setLastChecked] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/research/alerts");
      if (!res.ok) throw new Error("Could not load alerts");
      setAll(await res.json());
      setError(null);
    } catch { setError("Could not load alerts."); }
    finally { setLoading(false); }
  }, []);

  const runCheck = useCallback(async () => {
    setChecking(true);
    try {
      const res = await fetch("/api/alerts/check", { method: "POST" });
      if (!res.ok) throw new Error("Alert check failed");
      setAll((await res.json()).snapshot);
      setError(null);
      const now = new Date().toISOString();
      localStorage.setItem(LAST_CHECK_KEY, now);
      setLastChecked(now);
    } catch { setError("Alert check failed. Try again."); } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    const init = async () => {
      await load();
      setLastChecked(localStorage.getItem(LAST_CHECK_KEY));
    };
    void init();
  }, [load]);

  const fmtDate = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString("en-AU", { dateStyle: "short", timeStyle: "short" }) : "—";

  const fmt = (v: number | null, currency = "AU$") => v == null ? "—" :
    `${currency}${v >= 1000 ? (v / 1000).toFixed(1) + "k" : v % 1 === 0 ? v.toFixed(0) : v.toFixed(2)}`;

  // Only watch list items whose live price is currently in the buy or sell zone.
  const alerts = all.filter((a) => a.alertEnabled && (a.zone === "buy" || a.zone === "sell"));
  const unknown = all.filter((a) => a.alertEnabled && a.zone === "unknown");
  const coverage = alertCoverage(all);

  return (
    <div className="space-y-8 max-w-5xl">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Action Alerts</h1>
          <p className="text-zinc-400 text-sm mt-1">
            Watch list stocks whose live price is in the buy or sell zone
          </p>
        </div>
        <div className="flex items-center gap-3">
          {lastChecked && (
            <span className="text-xs text-zinc-500">Last checked {fmtDate(lastChecked)}</span>
          )}
          <Button
            onClick={runCheck}
            disabled={checking}
            variant="outline"
            className="border-zinc-700 text-zinc-300"
          >
            {checking ? "Checking…" : "Check Now"}
          </Button>
        </div>
      </div>

      {/* Alerts — live, in-zone only */}
      {!loading && !error && (
        <p className="text-xs text-zinc-400">
          {coverage.live} of {coverage.total} tracked {coverage.total === 1 ? "name has" : "names have"} live thresholds
          {coverage.provisional > 0 && ` (${coverage.provisional} provisional)`}.
          {coverage.provisional > 0 && " Provisional thresholds come from a model run that failed an eligibility check. Treat them as a prompt to review, not a signal to trade."}
        </p>
      )}
      {error ? <p role="alert" className="text-sm text-red-400">{error}</p> : loading ? (
        <p className="text-zinc-500 text-sm">Loading…</p>
      ) : alerts.length === 0 ? (
        <p className="text-zinc-500 text-sm">
          No triggered alerts among evaluated positions.
        </p>
      ) : (
        <div className="space-y-2">
          {alerts.map((a) => {
            const isBuy = a.zone === "buy";
            const price = a.currentPrice ?? 0;
            const target = isBuy ? a.buyBelow : a.sellAbove;
            const mos =
              isBuy && !a.isCommodity
                ? marginOfSafetyPct(a.fairValue, price)
                : null;
            return (
              <div
                key={`${a.ticker}-${a.zone}`}
                className={`flex items-center justify-between p-4 rounded-lg border ${
                  isBuy ? "border-emerald-700 bg-emerald-950/30" : "border-red-900 bg-red-950/20"
                }`}
              >
                <div className="flex items-center gap-4">
                  <Badge className={isBuy ? "bg-emerald-900 text-emerald-300" : "bg-red-900 text-red-300"}>
                    {isBuy ? "Buy Zone" : "Sell Zone"}
                  </Badge>
                  {a.thresholdConfidence === "provisional" && (
                    <Badge className="border border-dashed border-amber-600 bg-transparent text-amber-300" title={a.thresholdNote ?? undefined}>
                      Provisional
                    </Badge>
                  )}
                  <div>
                    <p className="font-semibold">
                      <Link href={`/research/${encodeURIComponent(a.ticker)}`} className="hover:underline">{a.ticker}</Link>
                      {a.held && <span className="ml-2 text-xs font-normal text-zinc-400">Held</span>}
                    </p>
                    {a.companyName && <p className="text-xs text-zinc-400">{a.companyName}</p>}
                    {a.thresholdConfidence === "provisional" && a.thresholdNote && (
                      <p className="mt-1 max-w-md text-xs text-amber-200/80">{a.thresholdNote}</p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-6 text-sm">
                  <div className="text-right">
                    <p className="text-xs text-zinc-400">Price</p>
                    <p className="font-medium">{fmt(price, a.currency)}</p>
                    <p className="text-xs text-zinc-500">{a.isCommodity && "Futures proxy · "}{fmtDate(a.asOf)}{a.fxDate && ` · FX ${a.fxDate}`}</p>
                    {!a.isCommodity && a.changePercent != null && (
                      <p className={`text-xs ${a.changePercent >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                        {a.changePercent >= 0 ? "+" : ""}{a.changePercent.toFixed(2)}%
                      </p>
                    )}
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-zinc-400">{isBuy ? "Buy Below" : "Sell Above"}</p>
                    <p className="font-medium">{fmt(target, a.currency)}</p>
                  </div>
                  {mos != null && (
                    <div className="text-right">
                      <p className="text-xs text-zinc-400">MOS</p>
                      <p className={`font-medium ${mos >= 30 ? "text-emerald-400" : "text-amber-400"}`}>
                        {mos.toFixed(1)}%
                      </p>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Tracked names that cannot alert, and why */}
      {!loading && !error && unknown.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-300">Not alerting ({unknown.length})</h2>
          <ul className="divide-y divide-zinc-800 rounded-lg border border-zinc-800 bg-zinc-900">
            {unknown.map(a => (
              <li key={a.ticker} className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-baseline sm:gap-4">
                <Link href={`/research/${encodeURIComponent(a.ticker)}`} className="w-28 shrink-0 font-medium hover:underline">{a.ticker}</Link>
                <span className="text-zinc-400">
                  {a.thresholdWithheldReason ?? (a.currentPrice == null ? "Price unavailable." : "No alert threshold set.")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
