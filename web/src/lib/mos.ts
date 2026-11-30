/** The historical range-based convention, used to interpret legacy reports. */
export function midpointIv(
  ivLow: number | null | undefined,
  ivHigh: number | null | undefined
): number | null {
  if (ivLow != null && ivHigh != null) return (ivLow + ivHigh) / 2;
  return ivHigh ?? ivLow ?? null;
}

/** Percent discount to the chosen fair value in the same unit and currency. */
export function marginOfSafetyPct(
  fairValue: number | null | undefined,
  price: number | null | undefined
): number | null {
  if (fairValue == null || !Number.isFinite(fairValue) || fairValue <= 0 ||
      price == null || !Number.isFinite(price) || price <= 0) return null;
  return (1 - price / fairValue) * 100;
}
