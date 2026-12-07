"use client";
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

type Call = {
  id: number; ts: string; role: string; profileId: string; ticker: string | null;
  inputTokens: number; outputTokens: number; estimated: boolean; costUsd: number;
  latencyMs: number; outcome: "ok" | "failed"; failureClass: string | null; error: string | null;
};
type Usage = {
  todaySpendUsd: number;
  dailyCapUsd: number;
  calls: Call[];
  ladders: Record<string, { id: string; label: string }[]>;
  setup: { name: string; ok: boolean; detail: string }[];
};

const ROLE_LABELS: Record<string, string> = {
  reportWriter: "Commodity reports", newsClassifier: "News tagging", commentary: "Report commentary", goldThesis: "Gold thesis",
};
const usd = (n: number) => `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`;
const tokens = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

/** Settings panel: today's AI spend against the daily cap, model ladders, setup and the call log. */
export default function AiUsagePanel() {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/ai/usage", { cache: "no-store" });
      const body = await r.json();
      if (!r.ok) throw Error(body.error ?? "Could not load AI usage.");
      setUsage(body);
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <Card className="bg-zinc-900 border-zinc-800">
      <CardContent className="pt-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-zinc-400 uppercase tracking-wider font-medium">AI models and usage</p>
          <Button size="sm" variant="outline" onClick={load}>Refresh</Button>
        </div>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {usage && <>
          <p className="text-sm text-zinc-300">
            Paid spend today: <strong>{usd(usage.todaySpendUsd)}</strong> of the {usd(usage.dailyCapUsd)} daily cap
            <span className="text-zinc-500"> (set AI_DAILY_CAP_USD). Free and local models cost nothing.</span>
          </p>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <p className="text-[11px] uppercase tracking-wide text-zinc-500 mb-1">Models tried, in order</p>
              <ul className="space-y-1 text-sm">
                {Object.entries(usage.ladders).map(([role, ladder]) => (
                  <li key={role}>
                    <span className="text-zinc-300">{ROLE_LABELS[role] ?? role}:</span>{" "}
                    <span className="text-zinc-400">{ladder.length ? ladder.map(p => p.label).join(" → ") : "chosen on the Research page"}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-wide text-zinc-500 mb-1">Setup</p>
              <ul className="space-y-1 text-sm">
                {usage.setup.map(s => (
                  <li key={s.name}>
                    <span className={s.ok ? "text-emerald-400" : "text-amber-400"}>{s.ok ? "✓" : "!"}</span>{" "}
                    <span className="text-zinc-300">{s.name}</span>{" "}
                    <span className="text-zinc-500 break-all">{s.detail}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div>
            <p className="text-[11px] uppercase tracking-wide text-zinc-500 mb-1">Recent calls</p>
            {usage.calls.length === 0 ? <p className="text-sm text-zinc-500">No AI calls logged yet.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wide text-zinc-500 border-b border-zinc-800">
                      <th className="py-1.5 pr-3 font-medium">When</th>
                      <th className="py-1.5 pr-3 font-medium">Job</th>
                      <th className="py-1.5 pr-3 font-medium">Model</th>
                      <th className="py-1.5 pr-3 font-medium">Tokens in/out</th>
                      <th className="py-1.5 pr-3 font-medium">Cost</th>
                      <th className="py-1.5 pr-3 font-medium">Time</th>
                      <th className="py-1.5 font-medium">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.calls.map(c => (
                      <tr key={c.id} className="border-b border-zinc-800/60 align-top">
                        <td className="py-1.5 pr-3 text-zinc-400 whitespace-nowrap">{new Date(c.ts).toLocaleString("en-AU", { dateStyle: "short", timeStyle: "short" })}</td>
                        <td className="py-1.5 pr-3 text-zinc-300 whitespace-nowrap">{ROLE_LABELS[c.role] ?? c.role}{c.ticker ? ` · ${c.ticker}` : ""}</td>
                        <td className="py-1.5 pr-3 text-zinc-400 font-mono text-xs">{c.profileId}</td>
                        <td className="py-1.5 pr-3 text-zinc-400 whitespace-nowrap">{tokens(c.inputTokens)}/{tokens(c.outputTokens)}{c.estimated ? " (est.)" : ""}</td>
                        <td className="py-1.5 pr-3 text-zinc-400">{usd(c.costUsd)}</td>
                        <td className="py-1.5 pr-3 text-zinc-400 whitespace-nowrap">{(c.latencyMs / 1000).toFixed(1)}s</td>
                        <td className="py-1.5 text-xs">
                          {c.outcome === "ok" ? <span className="text-emerald-400">ok</span>
                            : <span className="text-red-300" title={c.error ?? undefined}>{c.failureClass ?? "failed"}{c.error ? `: ${c.error.slice(0, 80)}` : ""}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>}
      </CardContent>
    </Card>
  );
}
