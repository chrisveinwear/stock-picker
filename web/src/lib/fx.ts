// Daily reference rates, expressed as units of quote per one unit of base.
export type FxRate = { base: string; quote: string; date: string; rate: number };
export const FX_SOURCE = "ECB via Frankfurter";
const cache = new Map<string, { expires: number; result: Promise<FxRate | null> }>();

export async function getReferenceRate(base: string, quote = "AUD", date?: string): Promise<FxRate | null> {
  const day = date ?? new Date().toISOString().slice(0, 10);
  if (!/^[A-Z]{3}$/.test(base) || !/^[A-Z]{3}$/.test(quote) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  if (base === quote) return { base, quote, rate: 1, date: day };
  const key = [base, quote, date ?? "latest"].join("/");
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.result;

  const result = (async () => {
    const url = new URL(`https://api.frankfurter.dev/v2/providers/ecb/rate/${base}/${quote}`);
    if (date) url.searchParams.set("date", date);
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const fx: FxRate = await res.json();
    const age = Date.parse(day) - Date.parse(fx.date);
    if (fx.base !== base || fx.quote !== quote || !(fx.rate > 0) || !Number.isFinite(fx.rate) ||
        !(age >= 0 && age <= 7 * 86400000)) return null;
    return fx;
  })().catch(() => null);
  cache.set(key, { expires: Date.now() + (date ? 86400000 : 900000), result });
  if (!await result) cache.delete(key);
  return result;
}

export function converted(amount: number | null | undefined, rate: number | null): number | null {
  return amount != null && Number.isFinite(amount) && rate != null ? amount * rate : null;
}

// Fetch one series for a chart and use only observations known on each price date.
export async function historyInAud<T extends { date: string; close: number }>(points: T[], base: string): Promise<T[]> {
  if (!points.length || base === "AUD") return points;
  const dates = points.map(p => p.date).sort();
  const from = new Date(Date.parse(dates[0]) - 7 * 86400000).toISOString().slice(0, 10);
  const params = new URLSearchParams({ base, quotes: "AUD", from, to: dates[dates.length - 1] });
  const res = await fetch(`https://api.frankfurter.dev/v2/providers/ecb/rates?${params}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error("Historical AUD conversion unavailable");
  const rates: FxRate[] = await res.json();
  const usable = rates.filter(r => r.base === base && r.quote === "AUD" && Number.isFinite(r.rate) && r.rate > 0)
    .sort((a,b) => a.date.localeCompare(b.date));
  let i = 0;
  let fx: FxRate | undefined;
  return [...points].sort((a,b) => a.date.localeCompare(b.date)).flatMap(p => {
    while (i < usable.length && usable[i].date <= p.date) fx = usable[i++];
    return fx && Date.parse(p.date) - Date.parse(fx.date) <= 7 * 86400000 ? [{ ...p, close: p.close * fx.rate }] : [];
  });
}
