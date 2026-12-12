/**
 * Which equity model values a listing. Most go to the operating DCF (dcf-v6). Banks, insurers,
 * property trusts and regulated or concession infrastructure go to a sector model. Anything the
 * app still has no sound model for abstains with a stated reason.
 *
 * The route reads the reviewed business profile first (filings/business-profiles.json), then the
 * Yahoo Finance sector and industry. Yahoo labels are matched on the whole industry string, so
 * a label Yahoo renames falls through to abstention or the DCF rather than to the wrong model.
 */
export type SectorModelKind = "bank" | "insurer" | "reit" | "infrastructure";
export type ModelRoute =
  | { kind: "operating-equity" }
  | { kind: "sector"; model: SectorModelKind; basis: string }
  | { kind: "abstain"; reason: string };

// Abstention wording is unchanged from dcf-v6, so withheld reports read the same as before.
export const ABSTAIN = {
  instrument: "The listed instrument requires a different valuation model.",
  financial: "Financial institutions require distributable-capital or residual-income valuation.",
  property: "Property businesses require a property NAV and AFFO valuation.",
  pipeline: "Pipeline valuation requires contracted volumes, regulated tariffs and financing assumptions.",
  resources: "Resource producers require asset-life and commodity-price scenarios.",
  energy: "This energy business requires a sector-specific operating model.",
} as const;

/** Why resources still abstain: shown beside the abstention so the gap is not mistaken for a data fault. */
export const RESOURCES_PENDING =
  "A through-cycle model at the incentive price needs each producer's commodity mix, its realised-to-benchmark price ratio " +
  "and fiscal-year average benchmark prices. None of these is in the captured snapshot (Yahoo has no reliable iron ore or LNG series), " +
  "so resource producers stay without a published value until those inputs are maintained.";

/**
 * Issuers whose Yahoo label does not describe the claim being valued.
 * Macquarie Group owns Macquarie Bank, an APRA-regulated deposit taker, and is capital-regulated as a
 * banking group, but Yahoo files it under Capital Markets with brokers and fund managers.
 */
const TICKER_ROUTES: Record<string, { model: SectorModelKind; basis: string }> = {
  "MQG.AX": { model: "bank", basis: "Macquarie Group is regulated as a banking group (Macquarie Bank is an APRA-regulated ADI); Yahoo labels it Capital Markets." },
};

/** Reviewed-profile model names that map to a sector model. Any other non-DCF name abstains with the profile's reason. */
const PROFILE_ROUTES: Record<string, SectorModelKind> = {
  "regulated-infrastructure": "infrastructure",
  "bank-residual-income": "bank",
  "insurer-residual-income": "insurer",
  "property-trust": "reit",
};

export function routeEquityModel(p: {
  ticker: string; sector: string | null | undefined; industry: string | null | undefined; quoteType: string | null | undefined;
  reviewed?: { model: string; reason: string; sector?: string; industry?: string } | null;
}): ModelRoute {
  if (p.quoteType && p.quoteType.toUpperCase() !== "EQUITY") return { kind: "abstain", reason: ABSTAIN.instrument };
  if (p.reviewed && p.reviewed.model !== "operating-equity") {
    const model = PROFILE_ROUTES[p.reviewed.model];
    return model ? { kind: "sector", model, basis: `Reviewed business profile: ${p.reviewed.reason}` }
      : { kind: "abstain", reason: p.reviewed.reason };
  }
  const ticker = TICKER_ROUTES[p.ticker.toUpperCase()];
  if (ticker) return { kind: "sector", ...ticker };
  const sector = (p.sector ?? "").toLowerCase(), industry = (p.industry ?? "").toLowerCase();
  const label = `Yahoo Finance classification ${p.sector ?? "unavailable"} / ${p.industry ?? "unavailable"}`;
  const profile = [sector, industry].join(" ");

  // Financials: deposit takers and underwriters have a sector model; brokers, fund managers,
  // lenders without deposits and exchanges still abstain.
  if (/^banks\b/.test(industry)) return { kind: "sector", model: "bank", basis: label };
  if (/^insurance - (property & casualty|diversified|specialty|life|reinsurance)$/.test(industry) || industry === "healthcare plans")
    return { kind: "sector", model: "insurer", basis: label };
  if (/financial services|insurance|banks|capital markets|credit services|mortgage finance/.test(profile))
    return { kind: "abstain", reason: ABSTAIN.financial };

  // Property: listed trusts that own and lease property. Developers and property services abstain.
  if (/^reit - /.test(industry)) return { kind: "sector", model: "reit", basis: label };
  if (/real estate|realty|\breit\b/.test(profile)) return { kind: "abstain", reason: ABSTAIN.property };

  // Infrastructure: regulated networks, pipelines, toll roads and airports. Yahoo files Transurban and
  // Atlas Arteria under "Infrastructure Operations", which the dcf-v6 exclusion did not match.
  if (/^utilities - regulated (gas|electric|water)$/.test(industry) || industry === "infrastructure operations" ||
      /midstream|pipelines|gas transmission|toll road|airport/.test(industry))
    return { kind: "sector", model: "infrastructure", basis: label };
  if (/midstream|pipelines|gas transmission|regulated|toll road|airport/.test(profile)) return { kind: "abstain", reason: ABSTAIN.pipeline };

  if (/oil & gas|thermal coal|coking coal|mining|gold|silver|uranium|copper|aluminum|other industrial metals/.test(profile))
    return { kind: "abstain", reason: ABSTAIN.resources };
  if (sector === "energy") return { kind: "abstain", reason: ABSTAIN.energy };
  return { kind: "operating-equity" };
}
