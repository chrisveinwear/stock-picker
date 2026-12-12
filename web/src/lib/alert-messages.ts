/**
 * Plain-English wording for an inbox entry. Shared by /inbox and /digest, and
 * free of server imports so client pages can use it.
 */
type Entry = {
  alertType: string | null;
  triggerPrice: number | null;
  targetPrice: number | null;
  marginOfSafety: number | null;
  detail: string | null;
};

export const alertMoney = (v: number | null) =>
  v == null ? "—" : `A$${v.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const alertKindLabel: Record<string, string> = {
  buy_zone: "Entered buy zone",
  sell_zone: "Entered sell zone",
  zone_exit: "Left zone",
  fv_change: "Fair value changed",
  verdict_change: "Verdict changed",
};

function describeExit(e: Entry): string {
  const zone = e.detail === "sell" ? "sell" : "buy";
  const price = `Price ${alertMoney(e.triggerPrice)}`;
  if (e.targetPrice == null) {
    // The threshold was withdrawn (for gold and silver, the sell level no longer exists),
    // so the price did not cross anything.
    return `${price}. The ${zone} threshold has been withdrawn, so this is no longer counted as in the ${zone} zone.`;
  }
  return `${price} moved back ${zone === "sell" ? "below the sell" : "above the buy"} threshold of ${alertMoney(e.targetPrice)}. It is no longer in the ${zone} zone.`;
}

export function describeAlert(e: Entry): string {
  switch (e.alertType) {
    case "buy_zone":
      return `Price ${alertMoney(e.triggerPrice)} is at or below the buy threshold of ${alertMoney(e.targetPrice)}` +
        (e.marginOfSafety != null ? `, a ${e.marginOfSafety.toFixed(1)}% discount to fair value.` : ".");
    case "sell_zone":
      return `Price ${alertMoney(e.triggerPrice)} is at or above the sell threshold of ${alertMoney(e.targetPrice)}.`;
    case "zone_exit":
      return describeExit(e);
    case "fv_change":
      return `Fair value moved from ${alertMoney(e.targetPrice)} to ${alertMoney(e.triggerPrice)}` +
        (e.marginOfSafety != null ? ` (${e.marginOfSafety >= 0 ? "+" : ""}${e.marginOfSafety.toFixed(1)}%).` : ".");
    case "verdict_change":
      return (e.detail ?? "The report verdict changed") + (e.triggerPrice != null ? `. Fair value is now ${alertMoney(e.triggerPrice)}.` : ".");
    default:
      return e.detail ?? "Alert recorded.";
  }
}
