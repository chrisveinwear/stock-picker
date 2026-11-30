import type { Tagged } from "./assumptions";

/** F2 is the RBA's published daily Australian Government Securities series. */
export const RBA_BOND_SOURCE = "https://www.rba.gov.au/statistics/tables/csv/f2-data.csv";
const SERIES = "FCMYGBAG10D";
const DAY = 86_400_000;
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
type Benchmark = { series: string; currency: string; observed: string; released: string; rate: number; url: string };

function rbaDate(value: string | undefined) {
  const parts = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(value?.trim() ?? "");
  if (!parts) return null;
  const month = months.indexOf(parts[2]) + 1;
  const iso = [parts[3], String(month).padStart(2, "0"), parts[1]].join("-");
  return month && Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso) ? iso : null;
}

export function readRbaBenchmark(csv: string, asOf: string): Benchmark | null {
  const day = asOf.slice(0,10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const lines = csv.split(/\r?\n/);
  const column = lines.find(line => line.startsWith("Series ID,"))?.split(",").findIndex(series => series.trim() === SERIES);
  if (column == null || column < 1) return null;
  const released = rbaDate(lines.find(line => line.startsWith("Publication date,"))?.split(",")[column]);
  // A date-only release cannot establish intraday availability on release day.
  if (!released || released >= day) return null;
  let latest: Benchmark | null = null;
  for (const line of lines) {
    if (!/^\d{2}-/.test(line)) continue;
    const values = line.split(",");
    const observed = rbaDate(values[0]);
    const value = values[column]?.trim();
    if (!observed || observed > released || !value || !/^-?\d+(\.\d+)?$/.test(value)) continue;
    const rate = Number(value) / 100;
    if (rate < -0.05 || rate > 0.5 || Date.parse(day) - Date.parse(observed) > 14 * DAY) continue;
    if (!latest || latest.observed < observed) latest = {series: SERIES, currency:"AUD", observed, released, rate, url:RBA_BOND_SOURCE};
  }
  return latest;
}

let daily: { date: string; expires: number; pending: Promise<Benchmark | null> } | undefined;
async function getBenchmark(asOf: string) {
  const date = asOf.slice(0,10);
  if (daily && daily.date === date && daily.expires > Date.now()) return daily.pending;
  const pending = (async () => {
    const res = await fetch(RBA_BOND_SOURCE, {cache:"no-store", signal:AbortSignal.timeout(6000)});
    return res.ok ? readRbaBenchmark(await res.text(), asOf) : null;
  })().catch(() => null);
  daily = {date, expires:Date.now() + 15 * 60_000, pending};
  return pending;
}

/** Freeze the benchmark in the effective policy. Explicit database overrides win. */
export async function applyMarketBenchmark<T extends {riskFreeRate: Tagged; equityRiskPremium: Tagged}>(
  policy: T, currency: string | null | undefined, asOf: string,
): Promise<Omit<T,"riskFreeRate"|"equityRiskPremium"> & {riskFreeRate:Tagged;equityRiskPremium:Tagged}> {
  if (policy.riskFreeRate.source !== "default" || policy.riskFreeRate.note?.includes("override")) return policy;
  const benchmark = currency === "AUD" ? await getBenchmark(asOf) : null;
  const riskFreeRate = benchmark
    ? { value:benchmark.rate, source:"derived" as const, benchmark, note:`RBA ${SERIES}, observed ${benchmark.observed}, published ${benchmark.released}` }
    : {...policy.riskFreeRate, note:`Policy fallback; dated ${currency ?? "unknown currency"} government yield unavailable`};
  const equityRiskPremium = policy.equityRiskPremium.note ? policy.equityRiskPremium : {
    ...policy.equityRiskPremium, note:"Long-run model policy assumption, frozen at capture",
  };
  return {...policy, riskFreeRate, equityRiskPremium};
}
