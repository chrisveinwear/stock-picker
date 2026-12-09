import { describe, expect, it } from "vitest";
import { emptyFinancialYear } from "../yahoo-finance";
import { resolveAssumptionsFromRows, type AssumptionRow, type Tagged } from "./assumptions";
import { equityDriverDiagnostics } from "./driver-diagnostics";
import { normaliseEquityObservations, type EquityObservations } from "./inputs";
import { type IssuerFiling } from "./filings";

const history = [
  emptyFinancialYear("2022-06-30"),
  { ...emptyFinancialYear("2023-06-30"), totalRevenue: 90, netIncome: 9, capitalExpenditure: -5, depreciationAndAmortization: 1 },
  { ...emptyFinancialYear("2024-06-30"), totalRevenue: 100, netIncome: 10, operatingCashFlow: 0, capitalExpenditure: -5, freeCashFlow: 20 },
  { ...emptyFinancialYear("2025-06-30"), totalRevenue: 120, netIncome: 12, operatingCashFlow: 40, capitalExpenditure: -10, freeCashFlow: 40 },
];
const snapshot: EquityObservations = {
  ticker: "TEST.AX", asOf: "2025-11-30T12:00:00Z", history, filings: [],
  fx: { base: "USD", quote: "AUD", rate: 1.5, date: "2025-11-28" },
  fundamentals: { ticker:"TEST.AX", priceCurrency:"AUD", financialCurrency:"USD", price: 30, priceAsOf:"2025-11-28T05:00:00Z",
    sharesOutstanding:10, beta:-0.1, epsTrailing:2, epsForward:4, trailingPE:10, forwardPE:5 },
};
function diagnostics(data: EquityObservations, rawGrowth: number | null, rows: AssumptionRow[] = []) {
  const policy = resolveAssumptionsFromRows(data.ticker, null, rows);
  const inputs = normaliseEquityObservations(data, policy);
  const capm = policy.riskFreeRate.value + policy.equityRiskPremium.value * inputs.beta;
  const discountRate = Math.min(policy.discountRateCeiling.value, Math.max(policy.discountRateFloor.value, capm));
  const stage: Tagged = rawGrowth != null && policy.stage1Growth.source === "default"
    ? {source:"derived",value:Math.min(policy.stage1GrowthMax.value,Math.max(policy.stage1GrowthMin.value,rawGrowth))}
    : policy.stage1Growth;
  return equityDriverDiagnostics({ snapshot:data, inputs, policy, applied:{...policy,stage1Growth:stage}, capm, discountRate, historicalGrowth:rawGrowth });
}

describe("economic driver diagnostics", () => {
  it("separates observed, beta-adjusted and constrained CAPM and the revenue and EPS growth bases", () => {
    const d = diagnostics(snapshot, 0.18);
    // No regression evidence: the provider beta is Blume-adjusted (2/3 x -0.1 + 1/3) before the policy floor.
    expect(d.beta).toMatchObject({ raw:-0.1, beforeBounds:expect.closeTo(0.2667,4), applied:0.6, clamped:true, isFallback:false, basis:"provider" });
    expect(d.discountRate.rawCapm).toBeCloseTo(0.0375);
    expect(d.discountRate.capmAfterBetaPolicy).toBeCloseTo(0.076);
    expect(d.discountRate.applied).toBe(0.08);
    expect(d.growth).toMatchObject({rawRevenueGrowth:0.18,applied:0.12,source:"derived"});
    expect(d.analystEps).toMatchObject({rawForward:4,reconciledForward:6,rawTrailing:2,reconciledTrailing:3,
      reconciledCurrency:"AUD",impliedGrowth:1,usedForForecast:false});
  });

  it("distinguishes true zero, missing provider data, rejected FCF, excluded bases and negative included cash", () => {
    const d = diagnostics(snapshot, 0.18);
    expect(d.cashBase.currency).toBe("AUD");
    expect(d.cashBase.amount).toBe(18.75); // Median(-5, 30) in USD, converted at 1.5.
    expect(d.cashBase.periods).toHaveLength(4);
    expect(d.cashBase.periods[0]).toMatchObject({basis:"unavailable",selected:false,signedCashFlow:null});
    expect(d.cashBase.periods[1]).toMatchObject({basis:"earnings proxy",selected:false,signedCashFlow:5});
    expect(d.cashBase.periods[2]).toMatchObject({providerOperatingCashFlow:0,providerFreeCashFlow:20,
      signedCashFlow:-5,selected:true,statementCurrency:"USD"});
    expect(d.cashBase.periods[3]).toMatchObject({providerFreeCashFlow:40,operatingCashFlow:40,capex:-10,signedCashFlow:30,selected:true});
  });

  it("shows fallback and explicit override even when a raw driver is missing or disagrees", () => {
    const f = { ...snapshot, fundamentals:{...snapshot.fundamentals,beta:null,epsForward:null} };
    const d = diagnostics(f, null, [{scope:"global",key:"stage1Growth",value:0.03}]);
    expect(d.beta).toMatchObject({raw:null,beforeBounds:1,applied:1,isFallback:true});
    expect(d.discountRate.rawCapm).toBeNull();
    expect(d.growth).toMatchObject({source:"global",applied:0.03,rawRevenueGrowth:null});
    expect(d.growth.reason).toContain("explicit");
    expect(d.analystEps.impliedGrowth).toBeNull();
    expect(diagnostics({...f,history:[]}, null).cashBase.amount).toBeNull();
  });

  it("keeps raw vendor CFO alternatives and identifies the accepted line", () => {
    const y = { ...history[3], operatingCashFlow: null, operatingCashFlowDirect: 40,
      operatingCashFlowContinuing: 41, operatingCashFlowDiscontinued: -1, freeCashFlow: 30,
      fieldCurrencies: { operatingCashFlowDirect: "USD", operatingCashFlowContinuing: "USD", operatingCashFlowDiscontinued: "USD" } };
    const period = diagnostics({ ...snapshot, history: [y] }, null).cashBase.periods[0];
    expect(period).toMatchObject({ providerOperatingCashFlow: null, providerOperatingCashFlowDirect: 40,
      providerOperatingCashFlowContinuing: 41, providerOperatingCashFlowDiscontinued: -1, operatingCashFlow: 40,
      operatingCashFlowSource: "Yahoo Finance annualCashFlowsfromusedinOperatingActivitiesDirect" });
  });

  it("links an issuer fiscal date to the original vendor period and retains original fields", () => {
    const filing: IssuerFiling = {ticker:"TEST.AX",issuer:"Test",currency:"USD",scale:1,publishedAt:"2025-08-30",
      url:"https://example.com/annual-report.pdf",reference:"Cash flow",periods:[{
        start:"2024-06-30",end:"2025-06-28",vendorEnd:"2025-06-30",facts:{operatingCashFlow:35,capitalExpenditure:-7} }]};
    const d = diagnostics({...snapshot,filings:[filing]},0.05);
    expect(d.cashBase.periods.at(-1)).toMatchObject({date:"2025-06-28",providerPeriodEnd:"2025-06-30",providerOperatingCashFlow:40,
      providerCapex:-10,operatingCashFlow:35,capex:-7,signedCashFlow:28,selected:true,sourceUrl:filing.url});
    expect(d.cashBase.periods.filter(p => p.providerPeriodEnd === "2025-06-30")).toHaveLength(1);
  });
});
