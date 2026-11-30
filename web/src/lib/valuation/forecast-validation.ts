import type { FxRate } from "../fx";
import { availableFiling, filedEquityCashFlow, isAnnualPeriod, type FilingPeriod, type IssuerFiling } from "./filings";

type ForecastYear = { year: number; periodEnd: string; revenue: number; netIncome: number; cashFlow: number };
export type ForecastVintage = {
  id: string; ticker: string; version: string; createdAt: string;
  snapshot: { ticker: string; asOf: string; fx: FxRate | null; filings: IssuerFiling[];
    fundamentals: { sector?: string | null; financialCurrency?: string | null; priceAsOf?: string | null } | null };
  model: { kind: string; ticker: string; modelVersion: string; runAt: string; ok: boolean; currency: string;
    eligibility: { eligible: boolean }; reverseGrowth?: {status: string};
    driverDiagnostics?: {
      beta: {raw:number|null;clamped:boolean};
      discountRate: {capmAfterBetaPolicy:number;clamped:boolean};
      growth: {rawRevenueGrowth:number|null;source:string;applied:number};
    };
    forecast: { schedule: ForecastYear[] } | null;
    scenarios?: {bear:{schedule:ForecastYear[]}|null;bull:{schedule:ForecastYear[]}|null} | null };
};

const measures = ["revenue", "netIncome", "netMargin", "cashFlow"] as const;
type Measure = typeof measures[number];
type Filed = { filing: IssuerFiling; period: FilingPeriod };
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const avg = (values: number[]) => values.length ? values.reduce((x,y) => x + y, 0) / values.length : null;
const percent = (numerator: number, denominator: number) => denominator ? numerator / denominator * 100 : null;

function filedValue({filing, period}: Filed, metric: Measure): number | null {
  const f = period.facts;
  if (metric === "cashFlow") return filedEquityCashFlow(filing, period);
  if (metric === "netMargin") return finite(f.netIncome) && finite(f.totalRevenue) && f.totalRevenue > 0 ? f.netIncome / f.totalRevenue : null;
  const value = metric === "revenue" ? f.totalRevenue : f.netIncome;
  return finite(value) ? value * filing.scale : null;
}

function forecastValue(y: ForecastYear, metric: Measure, fx: number | null) {
  if (metric === "netMargin") return finite(y.netIncome) && finite(y.revenue) && y.revenue > 0 ? y.netIncome / y.revenue : null;
  return fx && finite(y[metric]) ? y[metric] / fx : null;
}

// A 52/53-week financial year ends on a fixed weekday. The calendar anniversary in
// a stored projection can drift by a few days from the subsequently filed end.
function matchesTarget(actual: FilingPeriod, target: string, prior?: FilingPeriod) {
  if (actual.end === target || actual.vendorEnd === target) return true;
  if (!prior) return false;
  const days = (Date.parse(prior.end) - Date.parse(prior.start)) / 86400000 + 1;
  return (days === 364 || days === 371) && new Date(prior.end).getUTCDay() === new Date(actual.end).getUTCDay() &&
    Math.abs(Date.parse(actual.end) - Date.parse(target)) <= 7 * 86400000;
}

function originFx(run: ForecastVintage, currency: string) {
  if (run.model.currency === currency) return 1;
  const fx = run.snapshot.fx;
  const priceDay = (run.snapshot.fundamentals?.priceAsOf ?? run.snapshot.asOf).slice(0,10);
  const age = fx && Date.parse(priceDay) - Date.parse(fx.date);
  return fx?.base === currency && fx.quote === run.model.currency && finite(fx.rate) && fx.rate > 0 &&
    age != null && age >= 0 && age <= 7 * 86400000 ? fx.rate : null;
}

// sMAPE uses a common scale across currencies and signed cash flows. Margins use percentage points.
function error(prediction: number, actual: number, metric: Measure) {
  if (metric === "netMargin") return 100 * (prediction - actual);
  const denominator = Math.abs(prediction) + Math.abs(actual);
  return denominator ? 200 * (prediction - actual) / denominator : 0;
}

function clampCount() { return {evaluated:0,clamped:0}; }
function countClamp(count: ReturnType<typeof clampCount>, wasClamped: boolean) {
  count.evaluated++;
  if (wasClamped) count.clamped++;
}
function runCounts() {
  return { runs:0, abstained:0, alertsWithheld:0, reverseEvaluated:0, reverseOutside:0,
    betaBounds:clampCount(), discountRateBounds:clampCount(), historicalGrowthBounds:clampCount() };
}
function sampleGroup() {
  return { expected: 0, awaitingPeriodEnd: 0, missingFiling: 0, incomparable: 0,
    errors: [] as number[], pairedErrors: [] as number[], baselineErrors: [] as number[], intervals: 0, covered: 0 };
}

function periods(filings: IssuerFiling[], ticker: string, asOf: string) {
  return filings.filter(f => f.ticker === ticker && availableFiling(f, asOf))
    .flatMap(filing => filing.periods.map(period => ({filing,period}))).filter(p => isAnnualPeriod(p.period));
}

// Multiple records from the same date must agree. Taking the first one arbitrarily could hide a conflict.
function vintageValue(periods: Filed[], metric: Measure, currency: string) {
  const observations = periods.map(p => p.filing.currency === currency ? filedValue(p, metric) : null);
  const value = observations[0];
  return finite(value) && observations.every(v => v === value) ? value : null;
}

export type ForecastComparison = { runId:string; ticker:string; horizon:number; periodEnd:string; filedEnd:string;
  metric:Measure; currency:string|null; forecast:number; actual:number; trailing:number|null; publishedAt:string; source:string };

export function validateForecasts(runs: ForecastVintage[], knownFilings: IssuerFiling[], asOf: string, includeComparisons = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || !Number.isFinite(Date.parse(asOf)) ||
      new Date(asOf).toISOString().slice(0,10) !== asOf) throw Error("Expected a valid YYYY-MM-DD cutoff.");
  const statuses = new Map<string, ReturnType<typeof runCounts>>();
  const groups = new Map<string, ReturnType<typeof sampleGroup>>();
  const firstTargets = new Set<string>();
  const comparisons: ForecastComparison[] = [];
  let duplicateTargets = 0;
  const ordered = [...runs].sort((a,b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
  const visible = ordered.filter(r => r.createdAt.slice(0, 10) <= asOf);
  const filedByTicker = new Map<string, IssuerFiling[]>();
  const seenFilings = new Set<string>();
  for (const filing of [...knownFilings, ...visible.flatMap(r => r.snapshot.filings)]) {
    const identity = JSON.stringify(filing);
    if (seenFilings.has(identity)) continue;
    seenFilings.add(identity);
    const list = filedByTicker.get(filing.ticker) ?? [];
    list.push(filing);
    filedByTicker.set(filing.ticker,list);
  }
  for (const run of visible) {
    const {model,snapshot} = run;
    if (run.ticker !== snapshot.ticker || run.ticker !== model.ticker || model.modelVersion !== run.version ||
        model.kind !== "equity" || !Array.isArray(snapshot.filings) || typeof model.ok !== "boolean" ||
        typeof model.eligibility?.eligible !== "boolean" || model.runAt !== snapshot.asOf ||
        !Number.isFinite(Date.parse(snapshot.asOf)) || !Number.isFinite(Date.parse(run.createdAt)) ||
        Date.parse(run.createdAt) < Date.parse(snapshot.asOf)) throw Error("Invalid saved equity forecast " + run.id);
    const sector = snapshot.fundamentals?.sector || "Unclassified";
    const key = JSON.stringify([run.version,sector]);
    const counts = statuses.get(key) ?? runCounts();
    statuses.set(key, counts);
    counts.runs++;
    if (!model.eligibility.eligible) counts.alertsWithheld++;
    if (!model.ok) { counts.abstained++; continue; }
    const drivers = model.driverDiagnostics;
    if (drivers) {
      if (finite(drivers.beta.raw)) countClamp(counts.betaBounds,drivers.beta.clamped);
      if (finite(drivers.discountRate.capmAfterBetaPolicy)) countClamp(counts.discountRateBounds,drivers.discountRate.clamped);
      if (drivers.growth.source === "derived" && finite(drivers.growth.rawRevenueGrowth)) {
        countClamp(counts.historicalGrowthBounds,drivers.growth.applied !== drivers.growth.rawRevenueGrowth);
      }
    }
    if (["outside-range","solved","ambiguous"].includes(model.reverseGrowth?.status ?? "")) counts.reverseEvaluated++;
    if (model.reverseGrowth?.status === "outside-range") counts.reverseOutside++;
    if (!model.forecast?.schedule.length) throw Error("Missing schedule for published forecast " + run.id);
    const origin = run.createdAt.slice(0,10);
    const currency = snapshot.fundamentals?.financialCurrency ?? "";
    const fx = originFx(run,currency);
    const trailing = periods(snapshot.filings,run.ticker,snapshot.asOf)
      .sort((a,b) => b.period.end.localeCompare(a.period.end) || b.filing.publishedAt.localeCompare(a.filing.publishedAt));
    const latest = trailing.filter(p => p.period.end === trailing[0].period.end && p.filing.publishedAt === trailing[0].filing.publishedAt);
    // A later annual report's comparative column can contain restatements.
    // Only the reporting year's original annual result qualifies as a held-out outcome.
    const actuals = periods(filedByTicker.get(run.ticker) ?? [],run.ticker,asOf).filter(p =>
      p.filing.publishedAt > origin && p.filing.periods.every(other => other.end <= p.period.end))
      .sort((a,b) => a.filing.publishedAt.localeCompare(b.filing.publishedAt));
    const seen = new Set<number>();
    for (const year of model.forecast.schedule) {
      if (!Number.isSafeInteger(year.year) || year.year < 1 || seen.has(year.year) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(year.periodEnd)) throw Error("Invalid schedule in forecast " + run.id);
      seen.add(year.year);
      if (year.periodEnd <= origin) continue;
      const target = JSON.stringify([run.version,run.ticker,year.periodEnd,year.year]);
      if (firstTargets.has(target)) { duplicateTargets++; continue; }
      firstTargets.add(target);
      const matches = actuals.filter(p => p.period.end > origin && matchesTarget(p.period,year.periodEnd,latest[0]?.period));
      const first = matches.filter(p => p.filing.publishedAt === matches[0].filing.publishedAt);
      for (const metric of measures) {
        const groupKey = JSON.stringify([run.version,sector,year.year,metric]);
        const group = groups.get(groupKey) ?? sampleGroup();
        groups.set(groupKey,group);
        group.expected++;
        if (year.periodEnd >= asOf) { group.awaitingPeriodEnd++; continue; }
        if (!first.length) { group.missingFiling++; continue; }
        const actual = vintageValue(first,metric,currency);
        const predicted = forecastValue(year,metric,fx);
        if (!finite(actual) || !finite(predicted)) { group.incomparable++; continue; }
        const e = error(predicted,actual,metric);
        group.errors.push(e);
        const baseline = vintageValue(latest,metric,currency);
        if (includeComparisons) comparisons.push({runId:run.id,ticker:run.ticker,horizon:year.year,periodEnd:year.periodEnd,
          filedEnd:first[0].period.end,metric,currency:metric === "netMargin" ? null : currency,forecast:predicted,
          actual,trailing:baseline,publishedAt:first[0].filing.publishedAt,source:first[0].filing.url});
        if (finite(baseline)) {
          group.pairedErrors.push(e);
          group.baselineErrors.push(error(baseline,actual,metric));
        }
        const scenarios = [model.scenarios?.bear,model.scenarios?.bull].map(s => s?.schedule.find(y => y.periodEnd === year.periodEnd))
          .map(y => y && forecastValue(y,metric,fx));
        if (scenarios.length >= 2 && scenarios.every(finite)) {
          group.intervals++;
          if (actual >= Math.min(...scenarios,predicted) && actual <= Math.max(...scenarios,predicted)) group.covered++;
        }
      }
    }
  }
  const scores = [...groups].map(([key,g]) => {
    const [modelVersion,sector,horizon,metric] = JSON.parse(key) as [string,string,number,Measure];
    return { modelVersion,sector,horizon,metric, unit: metric === "netMargin" ? "percentage points" : "symmetric %",
      forecasts:g.expected, scored:g.errors.length, awaitingPeriodEnd:g.awaitingPeriodEnd, missingFiling:g.missingFiling,
      incomparable:g.incomparable, scoredPct:percent(g.errors.length,g.expected), bias:avg(g.errors),
      meanAbsoluteError:avg(g.errors.map(Math.abs)), baselineComparisons:g.baselineErrors.length,
      pairedModelMAE:avg(g.pairedErrors.map(Math.abs)), pairedTrailingMAE:avg(g.baselineErrors.map(Math.abs)),
      scenarioIntervals:g.intervals, scenarioCoveragePct:percent(g.covered,g.intervals) };
  });
  return { asOf, runs:visible.length, uniqueForecastTargets:firstTargets.size, duplicateTargets,
    scoredObservations:scores.reduce((total,s) => total + s.scored,0),
    bySector:[...statuses].map(([key,c]) => {
      const [modelVersion,sector] = JSON.parse(key) as [string,string];
      return {modelVersion,sector,...c, abstentionPct:percent(c.abstained,c.runs),
        betaClampPct:percent(c.betaBounds.clamped,c.betaBounds.evaluated),
        discountRateClampPct:percent(c.discountRateBounds.clamped,c.discountRateBounds.evaluated),
        historicalGrowthClampPct:percent(c.historicalGrowthBounds.clamped,c.historicalGrowthBounds.evaluated),
        reverseOutsidePct:percent(c.reverseOutside,c.reverseEvaluated)};
    }), scores, ...(includeComparisons ? {comparisons} : {}) };
}
