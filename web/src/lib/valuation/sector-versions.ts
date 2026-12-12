import type { SectorModelKind } from "./sector-route";

// bank-ri-v1 / insurer-ri-v1 / reit-cash-v1 / infra-dist-v1 (2026-12-12): first sector models.
// Change a version whenever its formula, inputs or eligibility policy changes.
export const SECTOR_MODEL_VERSIONS = {
  bank: "bank-ri-v1",
  insurer: "insurer-ri-v1",
  reit: "reit-cash-v1",
  infrastructure: "infra-dist-v1",
} as const satisfies Record<SectorModelKind, string>;
export const SECTOR_MODEL_VERSION_LIST: readonly string[] = Object.values(SECTOR_MODEL_VERSIONS);
