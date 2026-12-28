/**
 * Valuation assumptions — git-versioned file defaults, optionally overridden by
 * rows in the `valuation_assumptions` DB table. The resolver merges
 * defaults <- sector <- ticker (most specific wins) and tags every value with its
 * source for provenance/audit. Assumptions are INPUTS to the model template; they
 * are not the model structure (see model-template.ts).
 */
import { getDb } from "@/db";
import { valuationAssumptions } from "@/db/schema";

export type AssumptionSource = "default" | "global" | "sector" | "ticker" | "derived";

export type Tagged = { value: number; source: AssumptionSource; note?: string; scope?:string; updatedAt?:string };

/** Standing macro + model defaults (the audit baseline). Edit here = git commit. */
export const DEFAULTS = {
  riskFreeRate: 0.043,        // AU 10yr government bond ~4.3%
  equityRiskPremium: 0.055,   // long-run market premium
  requiredReturn: 0.10,       // Investor's entry-price hurdle, separate from CAPM
  terminalRoe: 0.12,          // Return on retained terminal equity
  roeFallback: 0.12,          // Model assumption when a sustainable ROE is unavailable
  targetNetMargin: 0.10,      // Used as a target only when explicitly overridden
  terminalGrowth: 0.025,      // ~GDP/inflation
  taxRate: 0.30,              // AU corporate rate (fallback if not derivable)
  costOfDebtFallback: 0.06,
  stage1Growth: 0.04,         // Initial operating growth assumption
  exitMultiple: 12,           // Diagnostic equity valuation multiple
  marginOfSafety: 0.30,       // standing 30% MOS (CLAUDE.md)
  discountRateFloor: 0.08,    // cost-of-equity floor (risk-free + minimum company premium)
  discountRateCeiling: 0.16,
  betaFloor: 0.6,             // Yahoo betas can be negative/near-zero on commodity names — never discount below this
  betaCap: 2.5,
  stage1GrowthMin: -0.05,     // derived analyst growth is clamped into this band
  stage1GrowthMax: 0.12,
  exitMultipleMin: 7,         // tier-derived terminal multiple clamp
  exitMultipleMax: 22,        // at 15 the "wide" (22x) and "solid" (17x) tiers both clamped to the same multiple
} as const;

export type AssumptionKey = keyof typeof DEFAULTS;

/** Owner-earnings multiple by quality tier (from buffett 06-valuation-capital). */
export const QUALITY_MULTIPLES: Record<string, number> = {
  wide: 22,      // wide moat + growth + asset-light (20-25x)
  solid: 17,     // solid moat, moderate growth (15-20x)
  average: 12.5, // average moat, low growth (10-15x)
  narrow: 10,    // narrow moat / competitive threats (8-12x)
  cyclical: 7,   // cyclical / declining (<8x)
};

export type ResolvedAssumptions = Record<AssumptionKey,Tagged>;
export type AssumptionRow = {scope:string;key:string;value:number;note?:string|null;updatedAt?:string|null};
export class InvalidAssumption extends Error {}

export function isExplicit(tag: Tagged) {
  return tag.source === "ticker" || tag.source === "sector" || tag.source === "global" ||
    (tag.source === "default" && !!tag.note?.includes("db override"));
}

const policyBounds: Record<AssumptionKey,[number,number]> = {
  riskFreeRate:[-0.1,1],equityRiskPremium:[0,1],requiredReturn:[0.0001,1],taxRate:[0,1],costOfDebtFallback:[0,1],
  terminalGrowth:[-0.99,1],terminalRoe:[0.0001,10],roeFallback:[0.0001,10],targetNetMargin:[0.000001,1],
  stage1Growth:[-0.99,10],stage1GrowthMin:[-0.99,10],stage1GrowthMax:[-0.99,10],
  exitMultiple:[0.001,1000],exitMultipleMin:[0.001,1000],exitMultipleMax:[0.001,1000],
  marginOfSafety:[0,0.9999],discountRateFloor:[0.0001,1],discountRateCeiling:[0.0001,1],
  betaFloor:[-10,10],betaCap:[-10,10],
};

export function canonicalAssumptionKey(key:string): AssumptionKey {
  const canonical = key === "exitMultipleEbit" ? "exitMultiple" : key;
  if (!Object.hasOwn(DEFAULTS,canonical)) throw new InvalidAssumption("Unknown equity assumption " + key);
  return canonical as AssumptionKey;
}

export function validateEquityPolicy(policy:ResolvedAssumptions) {
  for (const key of Object.keys(DEFAULTS) as AssumptionKey[]) {
    const v = policy[key]?.value;
    const [min,max] = policyBounds[key];
    if (!Number.isFinite(v) || v < min || v > max) throw new InvalidAssumption(`${key} must be between ${min} and ${max}.`);
  }
  const ordered = (low:AssumptionKey,high:AssumptionKey) => {
    if (policy[low].value > policy[high].value) throw new InvalidAssumption(`${low} must not exceed ${high}.`);
  };
  ordered("betaFloor","betaCap");
  ordered("discountRateFloor","discountRateCeiling");
  ordered("stage1GrowthMin","stage1Growth");
  ordered("stage1Growth","stage1GrowthMax");
  ordered("exitMultipleMin","exitMultiple");
  ordered("exitMultiple","exitMultipleMax");
  if (policy.terminalGrowth.value >= Math.min(policy.terminalRoe.value,policy.discountRateFloor.value))
    throw new InvalidAssumption("Terminal growth must be below terminal ROE and the discount-rate floor.");
}

export function resolveAssumptionsFromRows(ticker:string,sector:string|null|undefined,rows:readonly AssumptionRow[]):ResolvedAssumptions {
  const out = {} as ResolvedAssumptions;
  for (const key of Object.keys(DEFAULTS) as AssumptionKey[]) out[key]={value:DEFAULTS[key],source:"default"};
  const scopes: [string,AssumptionSource][] = [["global","global"]];
  if (sector) scopes.push([sector,"sector"]);
  if (ticker) scopes.push([ticker.toUpperCase(),"ticker"]);
  for (const [scope,source] of scopes) {
    const local = rows.filter(r => r.scope === scope);
    for (const r of local) {
      const key = canonicalAssumptionKey(r.key);
      // An explicitly saved canonical key supersedes its older alias at the same scope.
      if (r.key !== key && local.some(other => other.key === key)) continue;
      out[key] = {value:r.value,source,scope,note:r.note || `Database override (${scope})`,
        ...(r.updatedAt ? {updatedAt:r.updatedAt} : {})};
    }
  }
  validateEquityPolicy(out);
  return out;
}

/** A database failure must abort the run. Otherwise a retry could silently value
 * the same security under different assumptions. */
export async function resolveAssumptions(ticker:string,sector?:string|null):Promise<ResolvedAssumptions> {
  return resolveAssumptionsFromRows(ticker,sector,await getDb().select().from(valuationAssumptions));
}
