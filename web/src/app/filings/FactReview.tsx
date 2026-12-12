"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

type Status = "auto" | "confirmed" | "rejected";

/** Confirm / reject buttons for one figure. Only confirmed figures reach valuations. */
export function FactReview({ id, status }: { id: number; status: Status }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function set(next: Status) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/filings/facts/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: next }),
      });
      if (!res.ok) setError((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
      else router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const button = "rounded border px-2 py-0.5 text-xs disabled:opacity-50";
  return (
    <div className="flex flex-wrap items-center gap-1">
      {status !== "confirmed" && (
        <button type="button" disabled={busy} onClick={() => set("confirmed")} className={`${button} border-emerald-600/50 text-emerald-300 hover:bg-emerald-950`}>Confirm</button>
      )}
      {status !== "rejected" && (
        <button type="button" disabled={busy} onClick={() => set("rejected")} className={`${button} border-red-600/50 text-red-300 hover:bg-red-950`}>Reject</button>
      )}
      {status !== "auto" && (
        <button type="button" disabled={busy} onClick={() => set("auto")} className={`${button} border-zinc-600 text-zinc-400 hover:bg-zinc-800`}>Undo</button>
      )}
      {error && <span className="text-xs text-red-300">{error}</span>}
    </div>
  );
}
