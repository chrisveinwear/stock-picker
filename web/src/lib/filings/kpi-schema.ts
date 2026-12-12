/**
 * What to read from each company's reports. Every company gets the headline statutory figures
 * (a cross-check for Yahoo); each sector adds the KPIs its valuation model is missing.
 */
import type { SectorSchema } from "./sources";

export type UnitKind = "money" | "perShare" | "percent" | "ratio" | "years" | "date" | "quantity" | "count";

export type MetricDef = {
  key: string;
  label: string;
  unit: UnitKind;
  /** What the extractor must look for; included in the prompt. */
  hint: string;
  /** Words that mark pages worth sending to the extractor. */
  keywords: string[];
  /** The figure belongs to a named asset, commodity or segment (label required). */
  perLabel?: boolean;
};

export const STATUTORY: MetricDef[] = [
  { key: "revenue", label: "Revenue", unit: "money", keywords: ["total revenue", "revenue", "operating income", "net interest income"],
    hint: "Statutory total revenue (for banks, total operating income; for insurers, total income). The reported group total for the period." },
  { key: "netProfit", label: "Net profit after tax (statutory, attributable)", unit: "money", keywords: ["net profit", "statutory", "attributable", "npat"],
    hint: "Statutory net profit after tax attributable to ordinary shareholders/securityholders. Not cash, underlying or adjusted profit." },
  { key: "operatingCashFlow", label: "Net cash from operating activities", unit: "money", keywords: ["operating activities", "cash flow"],
    hint: "Net cash from (used in) operating activities from the cash flow statement." },
  { key: "capex", label: "Capital expenditure", unit: "money", keywords: ["capital expenditure", "property, plant", "capex", "payments for"],
    hint: "Payments for property, plant and equipment plus intangibles/development as reported. Report as a positive number exactly as printed; the sign is applied later." },
  { key: "netDebt", label: "Net debt", unit: "money", keywords: ["net debt", "borrowings", "gearing"],
    hint: "Net debt as the company defines it (not for banks or insurers)." },
  { key: "sharesOnIssue", label: "Ordinary shares/securities on issue", unit: "count", keywords: ["on issue", "shares", "securities", "number of"],
    hint: "Number of ordinary shares or stapled securities on issue at period end (not weighted average)." },
];

const BANK: MetricDef[] = [
  { key: "cet1Ratio", label: "CET1 ratio (APRA, Level 2)", unit: "percent", keywords: ["cet1", "common equity tier 1"],
    hint: "Common Equity Tier 1 capital ratio on the APRA basis (Level 2), as at period end. Not the internationally comparable ratio." },
  { key: "netInterestMargin", label: "Net interest margin", unit: "percent", keywords: ["net interest margin", "nim"],
    hint: "Group net interest margin for the period (the headline reported figure)." },
  { key: "creditImpairmentCharge", label: "Credit / loan impairment expense", unit: "money", keywords: ["impairment expense", "loan impairment", "credit impairment"],
    hint: "Loan or credit impairment expense (charge) for the period, group total." },
  { key: "ntaPerShare", label: "Net tangible assets per share", unit: "perShare", keywords: ["net tangible assets", "nta"],
    hint: "Net tangible assets per ordinary share at period end, in currency per share." },
  { key: "dividendPerShare", label: "Dividend per share (declared for the period)", unit: "perShare", keywords: ["dividend", "dps"],
    hint: "Total dividends per share for the period (interim, final, or full year as labelled). Use label 'interim', 'final' or 'full year'.", perLabel: true },
  { key: "frankingPercent", label: "Franking", unit: "percent", keywords: ["franked", "franking"],
    hint: "Franking percentage of the dividend (100 for fully franked)." },
];

const INSURER: MetricDef[] = [
  { key: "insuranceRevenue", label: "Insurance revenue", unit: "money", keywords: ["insurance revenue", "gross written premium", "net earned premium"],
    hint: "Insurance revenue under AASB 17 (or net earned premium where that is the reported measure; say which in the label)." },
  { key: "combinedRatio", label: "Combined operating ratio", unit: "percent", keywords: ["combined ratio", "combined operating ratio", "cor"],
    hint: "Combined (operating) ratio for the period, as reported." },
  { key: "investmentYield", label: "Investment yield", unit: "percent", keywords: ["investment yield", "investment income", "running yield"],
    hint: "Yield on investment funds (technical reserves or shareholders' funds; name which in the label).", perLabel: true },
  { key: "reserveReleases", label: "Prior-year reserve releases", unit: "money", keywords: ["reserve release", "prior year", "reserve releases"],
    hint: "Prior-period claims reserve releases (positive) or strengthening (negative as printed)." },
];

const REIT: MetricDef[] = [
  { key: "ffoPerSecurity", label: "FFO per security", unit: "perShare", keywords: ["ffo", "funds from operations"],
    hint: "Funds from operations per security for the period, in currency per security (cents are allowed: unit 'AUc')." },
  { key: "affoPerSecurity", label: "AFFO per security", unit: "perShare", keywords: ["affo", "adjusted funds from operations"],
    hint: "Adjusted FFO per security for the period." },
  { key: "ntaPerSecurity", label: "NTA per security", unit: "perShare", keywords: ["nta", "net tangible assets"],
    hint: "Net tangible assets per security at period end." },
  { key: "gearing", label: "Gearing (look-through where reported)", unit: "percent", keywords: ["gearing", "look-through", "debt to"],
    hint: "Gearing ratio at period end as the trust defines it (prefer look-through gearing)." },
  { key: "wale", label: "WALE", unit: "years", keywords: ["wale", "weighted average lease expiry"],
    hint: "Weighted average lease expiry in years, by income, portfolio total (or name the sector in the label).", perLabel: true },
  { key: "occupancy", label: "Occupancy", unit: "percent", keywords: ["occupancy"],
    hint: "Portfolio occupancy by income (or name the sector in the label).", perLabel: true },
  { key: "capRate", label: "Weighted average capitalisation rate", unit: "percent", keywords: ["capitalisation rate", "cap rate"],
    hint: "Weighted average capitalisation rate at period end (portfolio, or name the sector in the label).", perLabel: true },
  { key: "distributionGuidance", label: "Distribution guidance per security", unit: "perShare", keywords: ["guidance", "distribution"],
    hint: "Distribution per security guidance for the next period (period = the guided year).", },
  { key: "distributionPerSecurity", label: "Distribution per security", unit: "perShare", keywords: ["distribution", "dps"],
    hint: "Distribution per security declared for the period." },
];

const INFRA: MetricDef[] = [
  { key: "concessionEnd", label: "Concession end date", unit: "date", keywords: ["concession", "expiry", "concession end", "remaining"],
    hint: "End date (year or full date) of each asset's concession or lease; value = the year (e.g. 2060), label = the asset name.", perLabel: true },
  { key: "regulatedAssetBase", label: "Regulated asset base", unit: "money", keywords: ["regulated asset base", "rab", "regulatory asset base"],
    hint: "Regulated / regulatory asset base, total or per asset (label = asset).", perLabel: true },
  { key: "distributionGuidance", label: "Distribution guidance per security", unit: "perShare", keywords: ["guidance", "distribution"],
    hint: "Distribution per security guidance for the next period (period = the guided year)." },
  { key: "distributionPerSecurity", label: "Distribution per security", unit: "perShare", keywords: ["distribution"],
    hint: "Distribution per security declared for the period." },
];

const RESOURCES: MetricDef[] = [
  { key: "production", label: "Production", unit: "quantity", keywords: ["production", "produced", "kt", "mt", "koz", "mmboe"],
    hint: "Production for the period by commodity (label = commodity, e.g. 'copper', 'iron ore', 'gold', 'LNG'). Unit e.g. 'kt', 'Mt', 'koz', 'MMboe'.", perLabel: true },
  { key: "realisedPrice", label: "Average realised price", unit: "money", keywords: ["realised price", "average realised"],
    hint: "Average realised price by commodity (label = commodity), with the unit e.g. 'USD/t', 'USD/lb', 'USD/oz', 'USD/boe'.", perLabel: true },
  { key: "unitCost", label: "Unit cost (C1 / AISC / unit production cost)", unit: "money", keywords: ["unit cost", "c1", "aisc", "all-in sustaining", "cost per"],
    hint: "Unit cost by operation or commodity (label = operation and cost measure, e.g. 'WAIO C1', 'Escondida unit cost', 'AISC'). Unit e.g. 'USD/t'.", perLabel: true },
  { key: "reserves", label: "Ore / mineral / hydrocarbon reserves", unit: "quantity", keywords: ["ore reserve", "reserves", "proved and probable", "2p"],
    hint: "Reserves by commodity or asset (label), with unit e.g. 'Mt', 'Moz', 'MMboe'.", perLabel: true },
  { key: "mineLife", label: "Reserve / mine life", unit: "years", keywords: ["mine life", "reserve life"],
    hint: "Mine or reserve life in years (label = asset).", perLabel: true },
  { key: "productionGuidance", label: "Production guidance", unit: "quantity", keywords: ["guidance"],
    hint: "Production guidance for the next financial year by commodity (label = commodity and 'low'/'high'/'mid' when a range is given, e.g. 'copper low').", perLabel: true },
  { key: "costGuidance", label: "Unit cost guidance", unit: "money", keywords: ["guidance", "unit cost"],
    hint: "Unit cost guidance by operation (label = operation and 'low'/'high' when a range is given).", perLabel: true },
];

export const SECTOR_METRICS: Record<SectorSchema, MetricDef[]> = {
  bank: BANK, insurer: INSURER, reit: REIT, infrastructure: INFRA, resources: RESOURCES, general: [],
};

/** Statutory figures are not meaningful in this form for banks and insurers. */
export function metricsFor(schema: SectorSchema): MetricDef[] {
  const statutory = schema === "bank" || schema === "insurer" ? STATUTORY.filter(m => m.key !== "netDebt" && m.key !== "capex") : STATUTORY;
  return [...statutory, ...SECTOR_METRICS[schema]];
}

export const STATUTORY_KEYS = new Set(STATUTORY.map(m => m.key));
