import type { ValuationResult } from "./index";
import { fmtRate } from "../report-format";

type CashPeriod = NonNullable<ValuationResult["driverDiagnostics"]>["cashBase"]["periods"][number];

/** The vendor operating-cash field the reconciliation could actually observe. Yahoo
 * often omits the headline field but reports the direct-method or continuing and
 * discontinued components, which the input reconciliation then accepts. */
export function providerOperatingCash(p: CashPeriod): { value: number | null; label: string | null } {
  if (p.providerOperatingCashFlow != null) return { value: p.providerOperatingCashFlow, label: null };
  if (p.providerOperatingCashFlowDirect != null) return { value: p.providerOperatingCashFlowDirect, label: "direct method" };
  if (p.providerOperatingCashFlowContinuing != null) {
    const discontinued = p.providerOperatingCashFlowDiscontinued;
    return discontinued != null
      ? { value: p.providerOperatingCashFlowContinuing + discontinued, label: "continuing + discontinued" }
      : { value: p.providerOperatingCashFlowContinuing, label: "continuing only" };
  }
  return { value: null, label: null };
}

const escapeCell = (s:string) => s.replace(/[\r\n]/g," ").replace(/[&<>]/g,c => c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;")
  .replace(/[\[\]*_`|\\]/g,"\\$&");

export function equityDriverReport(model: ValuationResult): string {
  const d = model.driverDiagnostics;
  if (!d) return "";
  const fmt = (v:number|null|undefined,percent=false) => v == null || !Number.isFinite(v)
    ? "Unavailable" : percent ? fmtRate(v) : v.toLocaleString("en-AU",{maximumFractionDigits:Math.abs(v) >= 1000 ? 0 : 2});
  const span = (lo:number|null,hi:number|null,pct=false) => fmt(lo,pct) + " to " + fmt(hi,pct);
  const {beta,discountRate,growth,analystEps:eps,cashBase:cash} = d;
  const sector = model.sectorModel;
  const drivers = [
    ["Beta",fmt(beta.raw),span(beta.lower,beta.upper),fmt(beta.applied),beta.reason],
    ["Cost of equity",fmt(discountRate.rawCapm,true),span(discountRate.lower,discountRate.upper,true),fmt(discountRate.applied,true),
      `Risk-free rate ${fmt(discountRate.riskFreeRate,true)}, equity premium ${fmt(discountRate.equityRiskPremium,true)}. CAPM after applying the beta policy is ${fmt(discountRate.capmAfterBetaPolicy,true)}. ${discountRate.reason}`],
    sector
      ? ["Long-run growth (g)","Not observed","Policy terminal growth",fmt(sector.growth,true),model.assumptions.terminalGrowth?.note ?? "Policy terminal growth"]
      : ["Initial revenue growth",fmt(growth.rawRevenueGrowth,true),span(growth.lower,growth.upper,true),fmt(growth.applied,true),`Configured ${fmt(growth.configured,true)}. ${growth.reason}`],
  ];
  const perShare = escapeCell(model.currency) + "/share";
  const financials = cash.periods.map(p => {
    const evidence = p.sourceUrl && /^https:\/\//.test(p.sourceUrl) ? ` [Filing](<${new URL(p.sourceUrl).href}>)` : "";
    const vendor = (value:number|null,ccy:string|undefined) => value == null ? fmt(null) : fmt(value) + " " + escapeCell(ccy ?? "(currency unrecorded)");
    const providerCash = providerOperatingCash(p);
    const providerCashCell = vendor(providerCash.value,p.providerFieldCurrencies.operatingCashFlow ?? p.statementCurrency) +
      (providerCash.label ? ` (${providerCash.label})` : "");
    const source = p.operatingCashFlowSource;
    const accepted = !source ? "" : source.startsWith("Yahoo Finance")
      ? ` Accepted operating cash is the Yahoo Finance ${providerCash.label ?? "headline"} figure.`
      : ` Accepted operating cash from ${source}.`;
    return `| ${p.date}${p.providerPeriodEnd && p.providerPeriodEnd !== p.date ? " (vendor " + p.providerPeriodEnd + ")" : ""} | ${escapeCell(p.statementCurrency)} | ${escapeCell(providerCashCell)} | ${vendor(p.providerCapex,p.providerFieldCurrencies.capitalExpenditure)} | ${vendor(p.providerFreeCashFlow,p.providerFieldCurrencies.freeCashFlow)} | ${fmt(p.netIncome)} | ${fmt(p.depreciationAndAmortization)} | ${fmt(p.operatingCashFlow)} | ${fmt(p.capex)} | ${fmt(p.signedCashFlow)} | ${p.selected ? "Included" : "Excluded"} · ${escapeCell(p.basis)} · ${escapeCell(p.reason)}${escapeCell(accepted)}${evidence} |`;
  });
  const epsTable = [
    "| Estimate | Provider raw | Reconciled (" + perShare + ") | Use in this model |",
    "|---|---:|---:|---|",
    `| Trailing EPS | ${fmt(eps.rawTrailing)} | ${fmt(eps.reconciledTrailing)} | ${model.methods.graham == null ? "No usable Graham cross-check" : "Used in the Graham cross-check"}. ${escapeCell(eps.trailingSource)} |`,
    `| Forward EPS | ${fmt(eps.rawForward)} | ${fmt(eps.reconciledForward)} | Analyst earnings diagnostic only. ${escapeCell(eps.forwardSource)} |`,
  ];
  const market = model.marketBetaCheck;
  const regression = market && [
    "### Market beta cross-check",
    `Monthly returns from Yahoo Finance adjusted closing prices use ${escapeCell(market.benchmark)}${market.benchmark === "STW.AX" ? ", an exchange-traded fund tracking the S&P/ASX 200" : ""} as the market proxy. This regression checks the provider beta. The discount rate uses the applied beta shown above.`,
    ["| Return currency | First return | Last return | Paired months (n) | Beta slope | Slope standard error | R² |",
      "|---|---|---|---:|---:|---:|---:|",
      `| ${escapeCell(market.currency ?? "Unavailable")} | ${market.from ?? "Unavailable"} | ${market.through ?? "Unavailable"} | ${market.observations} | ${fmt(market.beta)} | ${fmt(market.standardError)} | ${fmt(market.rSquared)} |`,
    ].join("\n"),
    market.beta == null ? "A slope requires at least 36 paired monthly returns, a recent final observation and variation in both return series." : "",
    `[Issuer adjusted prices](https://finance.yahoo.com/quote/${encodeURIComponent(model.ticker)}/history/) · [Market proxy adjusted prices](https://finance.yahoo.com/quote/${encodeURIComponent(market.benchmark)}/history/)`,
  ].filter(Boolean).join("\n\n");
  return [
    "### Raw and applied valuation drivers",
    ["| Driver | Raw observation | Effective policy bounds | Applied | Basis |","|---|---:|---|---:|---|",
      ...drivers.map(row => "| " + row.map(escapeCell).join(" | ") + " |")].join("\n"),
    regression,
    "### Analyst earnings inputs", epsTable.join("\n"),
    sector ? `Growth implied by the two reconciled EPS estimates is ${fmt(eps.impliedGrowth,true)}. This is a diagnostic: the ${escapeCell(model.modelVersion)} model does not forecast earnings.`
      : `Growth implied by the two reconciled EPS estimates is ${fmt(eps.impliedGrowth,true)}. ${escapeCell(eps.reason)}`,
    ...(sector ? [sectorWorkingsReport(model)] : cashBaseReport(model, fmt, financials)),
  ].filter(Boolean).join("\n\n");
}

function cashBaseReport(model: ValuationResult, fmt: (v:number|null|undefined,percent?:boolean)=>string, financials: string[]) {
  const cash = model.driverDiagnostics.cashBase;
  return [
    "### Cash base selection",
    `The cash base is ${fmt(cash.amount)} ${escapeCell(cash.currency)}. ${escapeCell(cash.basis)}. ${escapeCell(cash.reason)} Statement currency ${escapeCell(cash.statementCurrency)} at ${fmt(cash.fxFinToPrice)} ${escapeCell(cash.currency)} per ${escapeCell(cash.statementCurrency)}.`,
    financials.length ? ["| Fiscal end | Currency | Provider operating cash | Provider capex | Provider FCF | Net income | D&A | Accepted operating cash | Signed capex | Reconciled cash | Selection and source |",
      "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|",...financials].join("\n") : "No annual cash observations were available.",
  ];
}

/** Workings for a sector model: formula, inputs, the annual record behind the normalised driver, and cross-checks. */
export function sectorWorkingsReport(model: ValuationResult): string {
  const s = model.sectorModel;
  if (!s) return "";
  const ccy = escapeCell(model.currency);
  const show = (value: number | null, unit: "rate" | "perShare" | "ratio" | "amount") => value == null || !Number.isFinite(value) ? "Unavailable"
    : unit === "rate" ? fmtRate(value) : unit === "ratio" ? value.toFixed(2) + "×" : unit === "perShare" ? `${ccy} ${value.toFixed(2)}`
    : value.toLocaleString("en-AU", { maximumFractionDigits: 0 });
  const amount = (v: number | null) => v == null ? "—" : v.toLocaleString("en-AU", { maximumFractionDigits: 0 });
  const financial = s.kind === "bank" || s.kind === "insurer";
  const cashLabel = s.kind === "reit" ? "AFFO proxy per security (statement currency)" : "Operating cash per security (statement currency)";
  return [
    `### Sector model: ${escapeCell(s.method)}`,
    `${escapeCell(s.formula)}. Route: ${escapeCell(s.routeBasis.replace(/\.+$/, ""))}.`,
    ["| Input | Value | Basis |", "|---|---:|---|",
      ...s.workings.map(w => `| ${escapeCell(w.label)} | ${show(w.value, w.unit)} | ${escapeCell(w.note)} |`)].join("\n"),
    s.years.length ? [
      financial ? "| Fiscal end | Net income | Common equity | Return on average equity |" : `| Fiscal end | Operating cash | Capex | ${cashLabel} | Return on average equity |`,
      financial ? "|---|---:|---:|---:|" : "|---|---:|---:|---:|---:|",
      ...s.years.map(y => financial
        ? `| ${y.date} | ${amount(y.netIncome)} | ${amount(y.equity)} | ${fmtRate(y.returnOnEquity, "—")} |`
        : `| ${y.date} | ${amount(y.operatingCashFlow)} | ${amount(y.capex)} | ${y.cashPerShare == null ? "—" : y.cashPerShare.toFixed(3)} | ${fmtRate(y.returnOnEquity, "—")} |`),
    ].join("\n") : "No annual observations were available.",
    "### Cross-checks",
    ["| Method | Value | Basis |", "|---|---:|---|",
      ...s.crossChecks.map(c => `| ${escapeCell(c.method)} | ${show(c.perShare, "perShare")} | ${escapeCell(c.note)} |`)].join("\n"),
    "Cross-checks are reported beside the model value. They do not set fair value or the alert thresholds.",
    "### Data supplied and approximated",
    s.dataNotes.map(n => `- ${escapeCell(n)}`).join("\n"),
  ].join("\n\n");
}
