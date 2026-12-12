/**
 * Confirmed sector KPIs from company reports, set beside a sector model's own proxies as notes and
 * cross-checks. Nothing here changes a fair value, a formula or a verdict: these only tell the
 * reader how the model's approximations compare with what the company reports.
 */
import type { FilingFact } from "./facts";

/** Metrics that sector models show. Others stay on /filings. */
export const SECTOR_CHECK_METRICS = new Set([
  "cet1Ratio", "ntaPerShare", "ffoPerSecurity", "affoPerSecurity", "ntaPerSecurity", "gearing", "concessionEnd",
]);

export function sectorFilingFacts(latest: FilingFact[]): FilingFact[] {
  return latest.filter(f => f.status === "confirmed" && SECTOR_CHECK_METRICS.has(f.metric) && f.periodType !== "guidance");
}

type Model = "bank" | "insurer" | "reit" | "infrastructure";
export type SectorFilingContext = {
  priceCurrency: string;
  asOf: string;
  /** Book value per share in the price currency, the model's NTA proxy. */
  book: number | null;
  /** The model's per-share cash driver in the price currency (REIT AFFO proxy). */
  cashDriver: number | null;
  fair: number | null;
};

const cite = (f: FilingFact) => `${f.source.title}, p.${f.source.page}`;
const asAt = (f: FilingFact) => f.periodEnd ? ` at ${f.periodEnd}` : ` (${f.period})`;
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

/** A per-share figure in the price currency, or null when the units do not allow it. */
export function perShareIn(f: FilingFact, currency: string): number | null {
  const unit = f.unit.trim();
  if (unit === currency) return f.value * f.scale;
  if (unit === `${currency.slice(0, 2)}c` || unit === `${currency} cents` || (unit === "c" && currency === "AUD")) return f.value * f.scale / 100;
  return null;
}

/** Older than two years against the snapshot date: shown nowhere, it would mislead. */
const stale = (f: FilingFact, asOf: string) => !!f.periodEnd && Date.parse(asOf) - Date.parse(f.periodEnd) > 730 * 86_400_000;

function compare(name: string, reported: number, model: number, modelName: string) {
  const gap = model / reported - 1;
  return `${name} ${reported.toFixed(2)} vs the model's ${modelName} ${model.toFixed(2)} (${pct(Math.abs(gap))} ${gap >= 0 ? "higher" : "lower"})`;
}

export function sectorFilingChecks(model: Model, facts: FilingFact[] | undefined, c: SectorFilingContext):
  { notes: string[]; crossChecks: { method: string; perShare: number | null; note: string }[] } {
  const notes: string[] = [], crossChecks: { method: string; perShare: number | null; note: string }[] = [];
  const usable = (facts ?? []).filter(f => !stale(f, c.asOf));
  const get = (metric: string) => usable.find(f => f.metric === metric && !f.label) ?? usable.find(f => f.metric === metric);

  if (model === "bank") {
    const cet1 = get("cet1Ratio");
    if (cet1) notes.push(`Reported CET1 ratio ${cet1.value}%${asAt(cet1)} (${cite(cet1)}). The model does not test capital adequacy; check it against APRA's minimum and the bank's target range.`);
    const nta = get("ntaPerShare");
    const ntaValue = nta ? perShareIn(nta, c.priceCurrency) : null;
    if (nta && ntaValue != null) {
      crossChecks.push({ method: "Reported NTA per share (company filing)", perShare: ntaValue, note: `${cite(nta)}${asAt(nta)}` });
      if (c.book != null && c.book > 0) notes.push(`${compare("Reported NTA per share", ntaValue, c.book, "book value per share")}. Residual income runs on book value, which includes goodwill and intangibles.`);
    }
  }

  if (model === "reit") {
    const affo = get("affoPerSecurity"), ffo = get("ffoPerSecurity");
    for (const f of [affo, ffo]) {
      const v = f ? perShareIn(f, c.priceCurrency) : null;
      if (!f || v == null) continue;
      const name = f.metric === "affoPerSecurity" ? "Reported AFFO per security" : "Reported FFO per security";
      notes.push(c.cashDriver != null && c.cashDriver > 0
        ? `${compare(name, v, c.cashDriver, "AFFO proxy")}, ${f.period} (${cite(f)}).`
        : `${name} ${v.toFixed(2)}, ${f.period} (${cite(f)}).`);
    }
    const nta = get("ntaPerSecurity");
    const ntaValue = nta ? perShareIn(nta, c.priceCurrency) : null;
    if (nta && ntaValue != null) {
      crossChecks.push({ method: "Reported NTA per security (company filing)", perShare: ntaValue, note: `${cite(nta)}${asAt(nta)}` });
      if (c.fair != null && c.fair > 0) notes.push(`${compare("Reported NTA per security", ntaValue, c.fair, "cash value")}.`);
    }
    const gearing = get("gearing");
    if (gearing) notes.push(`Reported gearing ${gearing.value}%${gearing.label ? ` (${gearing.label})` : ""}${asAt(gearing)} (${cite(gearing)}).`);
  }

  if (model === "infrastructure") {
    const ends = usable.filter(f => f.metric === "concessionEnd" && f.label).sort((a, b) => a.value - b.value);
    if (ends.length) {
      const year = new Date(c.asOf).getUTCFullYear();
      notes.push(`Reported concession end dates: ${ends.map(f => `${f.label} ${f.value}`).join(", ")} (${[...new Set(ends.map(cite))].join("; ")}).`);
      const first = ends[0];
      if (first.value - year < 40) notes.push(`The distribution model capitalises cash in perpetuity, but ${first.label}'s concession ends in ${first.value} (${first.value - year} years). Assets that revert to the grantor are worth less than a perpetuity.`);
    }
  }
  return { notes, crossChecks };
}
