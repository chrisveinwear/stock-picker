import type { ValuationResult } from "./index";

const escapeCell = (s:string) => s.replace(/[\r\n]/g," ").replace(/[&<>]/g,c => c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;")
  .replace(/[\[\]*_`|\\]/g,"\\$&");

export function equityDriverReport(model: ValuationResult): string {
  const d = model.driverDiagnostics;
  if (!d) return "";
  const fmt = (v:number|null|undefined,percent=false) => v == null || !Number.isFinite(v)
    ? "Unavailable" : (percent ? 100*v : v).toLocaleString("en-AU",{maximumFractionDigits:4}) + (percent ? "%" : "");
  const span = (lo:number|null,hi:number|null,pct=false) => fmt(lo,pct) + " to " + fmt(hi,pct);
  const {beta,discountRate,growth,analystEps:eps,cashBase:cash} = d;
  const drivers = [
    ["Beta",fmt(beta.raw),span(beta.lower,beta.upper),fmt(beta.applied),beta.reason],
    ["Cost of equity",fmt(discountRate.rawCapm,true),span(discountRate.lower,discountRate.upper,true),fmt(discountRate.applied,true),
      `Risk-free rate ${fmt(discountRate.riskFreeRate,true)}, equity premium ${fmt(discountRate.equityRiskPremium,true)}. CAPM after applying the beta policy is ${fmt(discountRate.capmAfterBetaPolicy,true)}. ${discountRate.reason}`],
    ["Initial revenue growth",fmt(growth.rawRevenueGrowth,true),span(growth.lower,growth.upper,true),fmt(growth.applied,true),`Configured ${fmt(growth.configured,true)}. ${growth.reason}`],
  ];
  const perShare = escapeCell(model.currency) + "/share";
  const financials = cash.periods.map(p => {
    const evidence = p.sourceUrl && /^https:\/\//.test(p.sourceUrl) ? ` [Filing](<${new URL(p.sourceUrl).href}>)` : "";
    const vendor = (value:number|null,ccy:string|undefined) => value == null ? fmt(null) : fmt(value) + " " + escapeCell(ccy ?? "(currency unrecorded)");
    return `| ${p.date}${p.providerPeriodEnd && p.providerPeriodEnd !== p.date ? " (vendor " + p.providerPeriodEnd + ")" : ""} | ${escapeCell(p.statementCurrency)} | ${vendor(p.providerOperatingCashFlow,p.providerFieldCurrencies.operatingCashFlow)} | ${vendor(p.providerCapex,p.providerFieldCurrencies.capitalExpenditure)} | ${vendor(p.providerFreeCashFlow,p.providerFieldCurrencies.freeCashFlow)} | ${fmt(p.netIncome)} | ${fmt(p.depreciationAndAmortization)} | ${fmt(p.operatingCashFlow)} | ${fmt(p.capex)} | ${fmt(p.signedCashFlow)} | ${p.selected ? "Included" : "Excluded"} · ${escapeCell(p.basis)} · ${escapeCell(p.reason)}${evidence} |`;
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
    `Growth implied by the two reconciled EPS estimates is ${fmt(eps.impliedGrowth,true)}. ${escapeCell(eps.reason)}`,
    "### Cash base selection",
    `The cash base is ${fmt(cash.amount)} ${escapeCell(cash.currency)}. ${escapeCell(cash.basis)}. ${escapeCell(cash.reason)} Statement currency ${escapeCell(cash.statementCurrency)} at ${fmt(cash.fxFinToPrice)} ${escapeCell(cash.currency)} per ${escapeCell(cash.statementCurrency)}.`,
    financials.length ? ["| Fiscal end | Currency | Provider operating cash | Provider capex | Provider FCF | Net income | D&A | Accepted operating cash | Signed capex | Reconciled cash | Selection and source |",
      "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|",...financials].join("\n") : "No annual cash observations were available.",
  ].filter(Boolean).join("\n\n");
}
