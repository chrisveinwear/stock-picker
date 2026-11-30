// ASX listing identities used when scheduling research, news and quotes.
// CMX (ChemX) is suspended. Centrex and the Australian URW CDIs were delisted.
// Keep historical report identifiers intact for archive lookups.
const inactive = new Set(["CMX", "CMX.AX", "CXM", "CXM.AX", "URW", "URW.AX"]);

export function trackedSymbol(raw: string): string | null {
  const ticker = raw.trim().toUpperCase();
  if (inactive.has(ticker)) return null;
  return ticker === "NIB" || ticker === "NIB.AX" ? "NHF.AX" : ticker;
}
