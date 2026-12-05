/**
 * Pure cross-check helpers used alongside the operating DCF (operating-dcf.ts).
 * No I/O: same inputs always produce the same output. The legacy dcf-v2
 * perpetuity/exit-average DCF was removed; archived v2 reports keep their stored values.
 */

/** CAPM cost of equity. Beta must already be sanitised by the caller. */
export function costOfEquity(p: {
  beta: number;
  riskFreeRate: number;
  equityRiskPremium: number;
}): number {
  return p.riskFreeRate + p.beta * p.equityRiskPremium;
}

/** Owner-earnings multiple method: IV/share = (owner earnings / shares) x multiple. */
export function ownerEarningsMultiple(baseOwnerEarnings: number, shares: number, multiple: number): number {
  return shares > 0 ? (baseOwnerEarnings / shares) * multiple : 0;
}

/**
 * Graham number: sqrt(22.5 x EPS x book value per share). The 22.5 constant is
 * 15x earnings x 1.5x book on ACTUAL net earnings — callers must pass real
 * trailing EPS, not owner earnings per share. Null if inputs invalid.
 */
export function grahamNumber(eps: number | null, bookValuePerShare: number | null): number | null {
  if (eps == null || bookValuePerShare == null || eps <= 0 || bookValuePerShare <= 0) return null;
  return Math.sqrt(22.5 * eps * bookValuePerShare);
}

/** Map fetched quality metrics to an owner-earnings multiple tier (deterministic). */
export function qualityTier(roePct: number | null, netMarginPct: number | null): string {
  const roe = roePct ?? 0;
  const nm = netMarginPct ?? 0;
  if (roe >= 15 && nm >= 12) return "wide";
  if (roe >= 12 && nm >= 8) return "solid";
  if (roe >= 8) return "average";
  if (roe >= 4) return "narrow";
  return "cyclical";
}
