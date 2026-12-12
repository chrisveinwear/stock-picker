"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type Result = { ok: true; stocks: string[]; forecasts: string[]; screened: number; research: number; skipped: string[] } | { error: string };

/**
 * Landing page for the Morningstar extractor's hand-off. Morningstar's pages
 * cannot call this app directly, so the extractor navigates here with the
 * capture in the URL hash (never sent to any server but this one), and this
 * page posts it to /api/morningstar/capture.
 */
export default function MorningstarReceivePage() {
  const [result, setResult] = useState<Result | null>(null);
  const [state, setState] = useState<"waiting" | "saving" | "done" | "empty">("waiting");
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const gz = new URLSearchParams(window.location.hash.slice(1)).get("gz");
    // Clear the hash so a reload does not import the same capture twice.
    window.history.replaceState(null, "", window.location.pathname);
    if (!gz) { setState("empty"); return; }
    setState("saving");
    fetch("/api/morningstar/capture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gz }) })
      .then(r => r.json() as Promise<Result>)
      .then(setResult, e => setResult({ error: String(e) }))
      .finally(() => setState("done"));
  }, []);

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <h1 className="text-2xl font-semibold">Morningstar capture</h1>
      {state === "empty" && <p className="text-muted-foreground">Nothing to import. This page receives captures sent from Morningstar Investor in the browser pane.</p>}
      {state === "saving" && <p>Saving…</p>}
      {result && "error" in result && <p className="text-red-600" data-testid="capture-error">{result.error}</p>}
      {result && "ok" in result && (
        <div className="space-y-2" data-testid="capture-summary">
          <p>Saved {result.stocks.length} stock page{result.stocks.length === 1 ? "" : "s"}, {result.forecasts.length} forecast{result.forecasts.length === 1 ? "" : "s"}, {result.screened} screener rows and {result.research} new research note{result.research === 1 ? "" : "s"}.</p>
          {result.stocks.length > 0 && <p className="text-sm text-muted-foreground">Stocks: {result.stocks.join(", ")}</p>}
          {result.skipped.length > 0 && (
            <ul className="list-disc pl-5 text-sm text-amber-700">{result.skipped.map(s => <li key={s}>{s}</li>)}</ul>
          )}
        </div>
      )}
      {state === "done" && <Link className="underline" href="/morningstar">Open the Morningstar overview</Link>}
    </div>
  );
}
