import type { SectorModelKind } from "./sector-route";

// bank-ri-v1 / insurer-ri-v1 / reit-cash-v1 / infra-dist-v1 (2026-12-12): first sector models.
// bank-ri-v2 (2026-12-12): the CAPM beta is capped at BANK_BETA_CAP (owner decision after the
// Morningstar cost-of-equity comparison in docs/cost-of-equity-review-2026-12-12.md).
// Change a version whenever its formula, inputs or eligibility policy changes.
export const SECTOR_MODEL_VERSIONS = {
  bank: "bank-ri-v2",
  insurer: "insurer-ri-v1",
  reit: "reit-cash-v1",
  infrastructure: "infra-dist-v1",
} as const satisfies Record<SectorModelKind, string>;
export const SECTOR_MODEL_VERSION_LIST: readonly string[] = Object.values(SECTOR_MODEL_VERSIONS);
