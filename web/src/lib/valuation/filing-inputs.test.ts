import { describe, expect, it } from "vitest";
import { emptyFinancialYear, parseYahooAnnualStatements, type FinancialYear } from "../yahoo-finance";
import { DEFAULTS, type AssumptionKey, type Tagged } from "./assumptions";
import { filedConsolidatedCashFlow, filedEquityCashFlow, filingsAsOf, validateFilings } from "./filings";
import { normaliseEquityObservations, reconcileEps, type EquityObservations } from "./inputs";

const asOf = "2026-11-30T05:30:00.000Z";
const defaults = Object.fromEntries(Object.entries(DEFAULTS).map(([k,value]) => [k,{value,source:"default"}])) as Record<AssumptionKey,Tagged>;
// Compact provider cases matching the defects in the November 2026 audit.
// No tests depend on mutable report files, the local SQLite DB or live queries.
const records: Record<string, Partial<FinancialYear>[]> = {
  "BXB.AX": [{date:"2025-06-30",ordinarySharesNumber:1390000000},
    {date:"2026-06-30",totalRevenue:7042900000,netIncome:954000000}],
  "ING.AX": [{date:"2026-06-30",freeCashFlow:313700000,totalRevenue:3227400000,netIncome:34600000}],
  "EBO.AX": [{date:"2025-06-30",totalRevenue:13208676644.7723},
    {date:"2026-06-30",totalRevenue:16407158150.8515,netIncome:273950121.6545}],
  "SKC.AX": [{date:"2024-06-30",netIncome:-143348000,depreciationAndAmortization:92021000,capitalExpenditure:-310736000},
    {date:"2025-06-30",netIncome:29234000,depreciationAndAmortization:94213000,capitalExpenditure:-163845000},
    {date:"2026-06-30",netIncome:18233000,depreciationAndAmortization:105059000,capitalExpenditure:-113627000}],
};
function archived(ticker: string, financialCurrency: string): EquityObservations {
  return { ticker,asOf,source:"legacy-sidecar",
    history:records[ticker].map(v => ({...emptyFinancialYear(v.date!),...v})),filings:filingsAsOf(ticker,asOf),
    fundamentals:{ ticker,priceCurrency:"AUD",financialCurrency,price:10,priceAsOf:asOf,sharesOutstanding:100000000,beta:1 },
    fx:{base:financialCurrency,quote:"AUD",date:"2026-11-27",rate:financialCurrency==="USD" ? 1.4996 : financialCurrency==="NZD" ? 0.82196 : 1} };
}

describe("annual observations and point-in-time filing reconciliation", () => {
  it("preserves a zero and per-fact currency, matches periods by field dates and excludes other instruments", () => {
    const series = [{
      meta:{symbol:["T.AX"]},timestamp:[0,1], annualOperatingCashFlow:[
        null,{asOfDate:"2025-06-30",periodType:"12M",currencyCode:"USD",reportedValue:{raw:0}},
      ],
    },{
      meta:{symbol:["T.AX"]},annualTotalRevenue:[{asOfDate:"2026-06-30",currencyCode:"AUD",reportedValue:{raw:800}}]
    },{
      meta:{symbol:["OTHER.AX"]},annualCapitalExpenditure:[{asOfDate:"2025-06-30",reportedValue:{raw:-20}}]
    }];
    const rows = parseYahooAnnualStatements("T.AX",series,asOf);
    expect(rows.map(r => [r.date,r.operatingCashFlow,r.capitalExpenditure,r.fieldCurrencies])).toEqual([
      ["2025-06-30",0,null,{operatingCashFlow:"USD"}],["2026-06-30",null,null,{totalRevenue:"AUD"}],
    ]);
  });

  it("captures direct and split OCF with their field currency and rejects partial periods", () => {
    const field = (periodType:string, value:number) => [{asOfDate:"2026-06-30",periodType,currencyCode:"AUD",reportedValue:{raw:value}}];
    const [row] = parseYahooAnnualStatements("X.AX",[{
      meta:{symbol:["X.AX"]}, annualCashFlowsfromusedinOperatingActivitiesDirect:field("12M",95),
      annualCashFlowFromContinuingOperatingActivities:field("12M",100),
      annualCashFromDiscontinuedOperatingActivities:field("6M",-5),
    }],asOf);
    expect(row).toMatchObject({operatingCashFlow:null,operatingCashFlowDirect:95,operatingCashFlowContinuing:100,
      fieldCurrencies:{operatingCashFlowDirect:"AUD",operatingCashFlowContinuing:"AUD"}});
    expect(row.operatingCashFlowDiscontinued).toBeUndefined();
  });

  it("uses only compatible observed OCF totals or complete signed components for the same date and currency", () => {
    const inputs = archived("SKC.AX","NZD");
    inputs.filings = [];
    const evaluate = (fields:Partial<FinancialYear>) => normaliseEquityObservations({...inputs,history:[{
      ...emptyFinancialYear("2026-06-30"), capitalExpenditure:-20, freeCashFlow:75,
      fieldCurrencies:{operatingCashFlowDirect:"NZD",operatingCashFlowContinuing:"NZD",operatingCashFlowDiscontinued:"NZD"},
      ...fields,
    }]},defaults);
    const direct = evaluate({operatingCashFlowDirect:95});
    expect(direct.history[0]).toMatchObject({operatingCashFlow:95,freeCashFlow:75,
      operatingCashFlowSource:"Yahoo Finance annualCashFlowsfromusedinOperatingActivitiesDirect"});
    expect(evaluate({operatingCashFlowContinuing:100,operatingCashFlowDiscontinued:-5}).history[0].operatingCashFlow).toBe(95);
    expect(evaluate({operatingCashFlowContinuing:95,operatingCashFlowDiscontinued:0}).history[0].operatingCashFlow).toBe(95);
    expect(evaluate({operatingCashFlowContinuing:95}).history[0].operatingCashFlow).toBeNull();
    expect(evaluate({operatingCashFlowDirect:95,fieldCurrencies:{operatingCashFlowDirect:"AUD"}}).history[0].operatingCashFlow).toBeNull();
    expect(evaluate({operatingCashFlow:95,operatingCashFlowDirect:80}).warnings.join(" ")).toContain("conflicting provider OCF");
    expect(evaluate({operatingCashFlow:95,operatingCashFlowDirect:80}).history[0].operatingCashFlow).toBeNull();
    expect(evaluate({operatingCashFlowDirect:95,operatingCashFlowContinuing:100,operatingCashFlowDiscontinued:35}).history[0].operatingCashFlow).toBeNull();
    expect(evaluate({operatingCashFlowDirect:95,freeCashFlow:25}).history[0].operatingCashFlow).toBeNull();
    expect(evaluate({operatingCashFlowDirect:95,capitalExpenditure:null}).history[0].freeCashFlow).toBeNull();
    expect(evaluate({operatingCashFlow:95,operatingCashFlowDirect:95.1}).history[0].operatingCashFlowSource).toBe("Yahoo Finance annualOperatingCashFlow");
  });

  it("restores the missing Brambles comparative and the signed financing bridge from the issuer", () => {
    const s = archived("BXB.AX","USD");
    const before = JSON.stringify(s);
    const inputs = normaliseEquityObservations(s,defaults);
    const row = inputs.history.find(y => y.date === "2025-06-30")!;
    expect(row).toMatchObject({totalRevenue:6669700000,netIncome:896000000,operatingCashFlow:1833000000,
      capitalExpenditure:-957200000,freeCashFlow:875800000,filing:{publishedAt:"2026-08-20"}});
    // Filed equity cash 630.9m excluding net debt repaid of 262.1m: net borrowing is not owner cash.
    expect(inputs.cashFlowBridge.at(-1)?.cashFlow).toBeCloseTo(893000000,-1);
    expect(JSON.stringify(s)).toBe(before);
  });

  it("maps Inghams actual fiscal dates and distinguishes signed equity cash from OCF and FCF", () => {
    const r = normaliseEquityObservations(archived("ING.AX","AUD"),defaults);
    expect(r.history.some(y => y.date === "2026-06-30")).toBe(false);
    expect(r.history.at(-1)).toMatchObject({date:"2026-06-27",freeCashFlow:236300000,operatingCashFlow:313700000});
    expect(r.cashFlowBridge.at(-1)).toMatchObject({cashFlow:82900000,financingAdjustments:-162100000,basis:"filed equity cash flow"});
  });

  it("uses EBOS filed AUD facts and rejects incompatible vendor amounts within that fiscal year", () => {
    const r = normaliseEquityObservations(archived("EBO.AX","AUD"),defaults);
    expect(r.history.at(-1)).toMatchObject({totalRevenue:13486684000,netIncome:225187000,freeCashFlow:202608000,stockholdersEquity:2748345000});
    expect(r.warnings.join(" ")).toContain("vendor revenue disagrees");
    expect(r.eligibilityReasons.join(" ")).toContain("changes sign");
  });

  it("preserves losses, withholds a negative base, and never substitutes forward income", () => {
    const r = normaliseEquityObservations({...archived("SKC.AX","NZD"),filings:[]},defaults);
    expect(r.baseOwnerEarnings).toBeLessThan(0);
    expect(r.ok).toBe(false);
    expect(r.eligibilityReasons.join(" ")).toContain("negative");
  });

  it("ties both issuer years to independent cash-reconciliation totals and isolates EBOS minority claims", () => {
    const expected = { "BXB.AX":[1400800000,630900000], "ING.AX":[67000000,140300000], "EBO.AX":[-147979000,188382000] };
    for (const [ticker, values] of Object.entries(expected)) {
      const [f] = filingsAsOf(ticker,asOf);
      for (const [i,period] of f.periods.entries()) {
        expect(filedConsolidatedCashFlow(f,period)).toBeCloseTo(values[i],-1);
        if (ticker === "EBO.AX") {
          expect(filedEquityCashFlow(f,period)).toBeNull();
          expect(filedEquityCashFlow(f,{...period, facts:{...period.facts,nonCommonEquityAdjustment:-1000}}))
            .toBeCloseTo(values[i]-1000000,-1);
        } else expect(filedEquityCashFlow(f,period)).toBeCloseTo(values[i],-1);
      }
    }
  });

  it("uses only annual flows, withholds signals for an interim or subsequent material event, and respects release dates", () => {
    const s = archived("BXB.AX","USD");
    s.asOf = "2027-03-01T06:00:00Z";
    const filing = structuredClone(s.filings[0]);
    filing.publishedAt = "2027-02-25";
    filing.periods = [{...filing.periods[1],start:"2026-07-01",end:"2026-12-31",periodType:"interim"}];
    filing.materialEvents = [{effectiveDate:"2026-11-15",description:"Acquisition completed"}];
    s.history.push({...emptyFinancialYear("2026-12-31"),netIncome:999999,ordinarySharesNumber:12000});
    s.filings.push(filing);
    const r = normaliseEquityObservations(s,defaults);
    expect(r.basePeriod).toBe("2026-06-30");
    expect(r.eligibilityReasons.join(" ")).toContain("interim filing");
    expect(r.eligibilityReasons.join(" ")).toContain("Acquisition completed");
    expect(filedEquityCashFlow(filing,filing.periods[0])).toBeNull();
    delete filing.periods[0].periodType;
    expect(() => validateFilings([filing])).toThrow("Mark interim or stub explicitly");
  });

  it("uses the post-split share count and rejects a stale balance-sheet count when the updated number is missing", () => {
    const s = archived("BXB.AX","USD");
    s.history.at(-1)!.ordinarySharesNumber = 50000000;
    s.fundamentals = {...s.fundamentals,sharesOutstanding:100000000,lastSplitDate:"2026-10-01"};
    expect(normaliseEquityObservations(s,defaults).sharesOutstanding).toBe(100000000);
    s.fundamentals.sharesOutstanding = null;
    const r = normaliseEquityObservations(s,defaults);
    expect(r.sharesOutstanding).toBe(0);
    expect(r.ok).toBe(false);
    expect(r.eligibilityReasons.join(" ")).toContain("post-split");
  });

  it("requires all signed adjustments, enforces release cutoffs and rejects implausible definitions", () => {
    expect(filingsAsOf("EBO.AX","2026-08-19T04:00:00Z")).toEqual([]);
    const [f] = filingsAsOf("EBO.AX",asOf);
    const period = structuredClone(f.periods[1]);
    delete period.facts.leasePrincipal;
    expect(filedEquityCashFlow(f,period)).toBeNull();
    period.facts.capitalExpenditure = 1;
    expect(() => validateFilings([{...f,periods:[period]}])).toThrow("signed filing fact");
  });

  it("respects effective beta bounds, detects capitalisation and interior date conflicts", () => {
    const s = {...archived("SKC.AX","NZD"),filings:[]};
    s.history = ["2023-06-30","2026-06-30"].map(date => ({...emptyFinancialYear(date),
      operatingCashFlow:150,capitalExpenditure:-20,freeCashFlow:150}));
    s.fundamentals = {...s.fundamentals,beta:0.1,marketCap:1};
    const r = normaliseEquityObservations(s,{...defaults,betaFloor:{value:0.8,source:"ticker"}});
    expect(r.beta).toBe(0.8);
    expect(r.history.at(-1)?.freeCashFlow).toBe(130);
    expect(r.eligibilityReasons.join(" ")).toContain("nonconsecutive");
    expect(r.eligibilityReasons.join(" ")).toContain("capitalisation");
    expect(reconcileEps({eps:1,price:12.5,pe:10,fxFinToPrice:1.25}).value).toBe(1.25);
  });
});
