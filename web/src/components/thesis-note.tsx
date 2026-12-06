/**
 * A thesis-relevant news note, coloured by the item's classified sentiment.
 * "Thesis-relevant" isn't the same as "bad news" — positive developments
 * (results ahead of expectations, buybacks) were previously shown as red ⚠
 * warnings, which made every flagged item look like a threat.
 */
const STYLES: Record<string, { icon: string; className: string; label: string }> = {
  positive: { icon: "▲", className: "text-emerald-300/90", label: "Supports thesis" },
  negative: { icon: "⚠", className: "text-red-300/90", label: "Challenges thesis" },
  neutral: { icon: "◆", className: "text-zinc-400", label: "Thesis-relevant" },
};

export function ThesisNote({ note, sentiment, className = "" }: { note: string; sentiment: string | null; className?: string }) {
  const s = STYLES[sentiment ?? "neutral"] ?? STYLES.neutral;
  return (
    <p className={`mt-0.5 ${s.className} ${className}`} title={s.label}>
      {s.icon} {note}
    </p>
  );
}

/** Badge colour for the "thesis" chip, matching the note's sentiment. */
export function thesisBadgeClass(sentiment: string | null): string {
  if (sentiment === "positive") return "border-emerald-500/40 text-emerald-300 bg-emerald-500/10";
  if (sentiment === "negative") return "border-red-500/40 text-red-300 bg-red-500/10";
  return "border-zinc-600 text-zinc-300 bg-zinc-800";
}
