// Run from web: node --import tsx scripts/review-assumption-bounds.ts --db <archive.db> --date YYYY-MM-DD [--v2-dir <sidecars>] [--output <review.md>]
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import Database from "better-sqlite3";
import { revisionHashes } from "../src/db/report-archive";
import type { EquityObservations, Provenanced } from "../src/lib/valuation/inputs";
import type { FinancialYear } from "../src/lib/yahoo-finance";
import type { ResolvedAssumptions } from "../src/lib/valuation/assumptions";
import type { equityDriverDiagnostics } from "../src/lib/valuation/driver-diagnostics";

type Model = {
  kind: string; ticker: string; modelVersion: string; currency: string; price: number; runAt: string;
  discountRate: number; stage1Growth: number; assumptions: ResolvedAssumptions;
  baseOwnerEarnings: number; baseBasis: string; history: FinancialYear[];
  inputsProvenance: Record<string, Provenanced>; eligibility?: { eligible: boolean; reasons: string[] };
  driverDiagnostics?: ReturnType<typeof equityDriverDiagnostics>;
  marketBetaCheck?: { benchmark: string; currency: string; from: string; through: string; beta: number|null;
    rSquared: number|null; standardError: number|null; observations: number } | null;
  cashFlowBridge?: { basis: string; cashFlow: number|null; date: string }[]; ok: boolean;
};
type Archive = {id:string; ticker:string; model_version:string; build_hash:string; input_hash:string; content_hash:string;
  replay_json:string|null; sidecar_json:string|null; markdown:string};
type Entry = { snapshot: EquityObservations; assumptions: ResolvedAssumptions; model: Model };
const {values} = parseArgs({options:{db:{type:"string"},date:{type:"string"},"v2-dir":{type:"string"},output:{type:"string"}}});
const date = values.date;
if (!values.db || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error("Supply --db and --date YYYY-MM-DD");
const db = new Database(values.db, {readonly:true,fileMustExist:true});
let records: Archive[];
try {
  records = db.prepare(`SELECT * FROM valuation_runs WHERE report_date=? AND model_version IN ('dcf-v2','dcf-v3')
    ORDER BY ticker,created_at DESC,id DESC`).all(date) as Archive[];
} finally { db.close(); }
const old = new Map<string,Model>(), fresh = new Map<string,{record:Archive; data:Entry}>();
for (const r of records) {
  if (r.model_version === "dcf-v2" && !old.has(r.ticker) && r.sidecar_json) {
    const model:Model = JSON.parse(r.sidecar_json).model;
    if (model?.kind !== "equity") continue;
    assert.deepEqual(revisionHashes(r.markdown,r.sidecar_json,r.replay_json),{inputHash:r.input_hash,contentHash:r.content_hash});
    assert.equal(model.ticker,r.ticker); assert.equal(model.modelVersion,"dcf-v2"); old.set(r.ticker,model);
  }
  if (r.model_version !== "dcf-v3" || fresh.has(r.ticker) || !r.replay_json) continue;
  const data:Entry = JSON.parse(r.replay_json);
  if (data.model?.kind !== "equity") continue;
  assert.deepEqual(revisionHashes(r.markdown,r.sidecar_json,r.replay_json),{inputHash:r.input_hash,contentHash:r.content_hash});
  assert.equal(data.snapshot.ticker,r.ticker); assert.equal(data.model.ticker,r.ticker); assert.equal(data.model.modelVersion,"dcf-v3");
  fresh.set(r.ticker,{record:r,data});
}
if (values["v2-dir"]) for (const name of fs.readdirSync(values["v2-dir"]).filter(x => x.endsWith(".json"))) {
  const m:Model = JSON.parse(fs.readFileSync(path.join(values["v2-dir"],name),"utf8")).model;
  if (m?.kind !== "equity" || m.modelVersion !== "dcf-v2" || m.runAt.slice(0,10)!==date) continue;
  if (old.has(m.ticker)) assert.deepEqual(old.get(m.ticker),m,`Archived v2 differs from original copy for ${m.ticker}`);
  old.set(m.ticker,m);
}
assert.ok(old.size>0,"The chosen archive has no v2 equities for this date");
assert.deepEqual([...old.keys()].sort(),[...fresh.keys()].sort(),"The two dated cohorts differ. A partial comparison cannot be published.");
const finite = (v:unknown): v is number => typeof v === "number" && Number.isFinite(v);
function provenance(model: Model,key: string) { const n = model.inputsProvenance[key]?.value; return finite(n) ? n : null; }
function archivedBeta(m: Model) {
  const src = m.inputsProvenance.beta?.source ?? "";
  const match = src.match(/^yahoo ([+-]?[\d.]+) clamped$/);
  if (match && finite(Number(match[1]))) return Number(match[1]);
  if (src === "yahoo") return provenance(m,"beta");
  if (/fallback|default|missing/i.test(src)) return null;
  throw Error("Unrecognised archived beta provenance: "+src);
}
const close = (x:number,y:number) => Math.abs(x-y) < 1e-9;
function rates(m: Model,raw:number|null) {
  const a = m.assumptions, appliedBeta = provenance(m,"beta");
  assert.ok(finite(appliedBeta));
  const capm = (beta:number) => a.riskFreeRate.value + beta*a.equityRiskPremium.value;
  const preFloor = capm(appliedBeta);
  assert.ok(close(m.discountRate,Math.max(a.discountRateFloor.value,Math.min(a.discountRateCeiling.value,preFloor))),"Cost of equity did not reconcile");
  return {raw,beta:appliedBeta,rawCapm:raw==null ? null : capm(raw),preFloor,applied:m.discountRate,
    floor:preFloor < a.discountRateFloor.value, ceiling:preFloor > a.discountRateCeiling.value};
}
function median(xs:number[]) {
  const ordered=[...xs].sort((a,b)=>a-b), i=Math.floor(xs.length/2);
  return xs.length ? (xs.length%2 ? ordered[i] : (ordered[i-1]+ordered[i])/2) : null;
}
const epsGrowth = (t:number|null|undefined,f:number|null|undefined) => finite(t)&&t>0&&finite(f)&&f>0 ? f/t-1 : null;
const num = (x:number|undefined|null,digits=3) => finite(x) ? x.toLocaleString("en-US",{maximumFractionDigits:digits,useGrouping:false}) : "—";
const pct = (x:number|undefined|null,digits=2) => finite(x) ? num(100*x,digits)+"%" : "—";
const money = (x:number|undefined|null) => finite(x) ? (x/1e6).toLocaleString("en-AU",{maximumFractionDigits:1}) : "—";
const table = (head:string[],rows:string[][]) => ["| "+head.join(" | ")+" |","| "+head.map(()=>"---").join(" | ")+" |",
  ...rows.map(r => "| "+r.map(v=>v.replaceAll("|","\\|").replaceAll("\n"," ")).join(" | ")+" |")].join("\n");
function observedGrowth(history:FinancialYear[],through:string|undefined) {
  const changes:number[]=[];
  for(let i=1;i<history.length;i++) {
    const prior=history[i-1],curr=history[i];
    const days=(Date.parse(curr.date)-Date.parse(prior.date))/86400000;
    if (through && curr.date<=through && days>=350 && days<=378 && finite(prior.totalRevenue) && prior.totalRevenue>0 && finite(curr.totalRevenue) && curr.totalRevenue>0) {
      changes.push(curr.totalRevenue/prior.totalRevenue-1);
    }
  }
  return changes;
}
function bound(raw:number|null,applied:number,m:Model) {
  const p=m.assumptions, source=p.stage1Growth.source;
  if (source==="default" || raw==null) return source;
  if (source!=="derived") return source;
  if (close(raw,applied)) return "observed";
  if (close(applied,p.stage1GrowthMax.value)) return "cap";
  if (close(applied,p.stage1GrowthMin.value)) return "floor";
  return source;
}
// The questions belong to this dated business review. Later cohorts still receive their data-derived flags.
const reviewQuestions:Record<string,string> = {
  A2M:"Separate volume, selling price and mix in infant nutrition. Reconcile working capital to cash.",
  AMC:"Separate acquired sales from organic packaging growth. Match earnings and equity units across changes in shares.",
  APA:"Test regulated pipeline revenue, allowed returns, interest and refinancing against cash distributable per security.",
  BXB:"Test pallet additions, disposal proceeds and net debt issuance through the cycle before extrapolating cash.",
  CKF:"Bridge restaurant-level trading and rent to group earnings and lease-adjusted cash.",
  CSL:"Assess the bridge from the reported loss to positive forward EPS, including exceptional charges and R&D.",
  DMP:"Separate restaurant closures and underlying store economics before using a loss-to-profit forecast.",
  DXS:"Use property NAV, like-for-like net operating income, AFFO, gearing and interest cover for an office REIT.",
  EBO:"Allocate consolidated cash to ordinary holders and separate acquisitions and working capital in distribution.",
  EDV:"Reconcile the low trailing EPS and retail margin recovery with store-level economics and financing costs.",
  GNG:"Verify engineering-contract exposure against the provider’s mining label. Order book conversion and project margins drive this business.",
  ING:"Test feed costs, working capital and lease payments against the filed 52-week cash series.",
  JHX:"Separate acquisition and housing-cycle effects and match outstanding shares to each earnings period.",
  NEM:"Use mine lives, production, sustained capital spending, gold prices and currency scenarios.",
  NHF:"Assess reserve adequacy and regulatory surplus available to equity before valuing insurance distributions.",
  ORA:"Bridge the statutory loss to continuing packaging earnings and cash after portfolio changes.",
  RDX:"Validate the negative provider beta against available trading history. Review inventory funding and distribution margins.",
  SKC:"Test casino capex, debt service and cash available after reinvestment across loss and recovery years.",
  SPK:"Reconcile the forecast EPS decline with recurring telecom earnings, network investment and NZD/AUD.",
  STO:"Model field lives, commodity price decks, sustaining capital and debt service. Test the negative beta.",
  TLS:"Separate network investment and lease obligations from cash available to ordinary shareholders.",
  WDS:"Test field-decline, commodity and development-capital scenarios, and the negative provider beta.",
};
function cashBasis(name:string) { return ({"filed equity cash flow":"Filed common cash","filed consolidated cash flow":"Filed group cash",
  "operating cash less capex":"OCF + capex","earnings proxy":"Earnings proxy","unavailable":"Unavailable"} as Record<string,string>)[name]??name; }
function issueFlags(m:Model) {
  const why=m.eligibility?.reasons.join(" ")??"", flags:string[]=[];
  if (/includes other owners/.test(why)) flags.push("minority allocation open");
  if (/changes sign/.test(why)) flags.push("cash sign reversal");
  if (/zero, negative or unavailable/.test(why)) flags.push("nonpositive base");
  if (/predate a material update/.test(why)) flags.push("newer financial period");
  if (/positive, same-period annual operating revenue and profit margin/.test(why)) flags.push("loss or missing margin");
  if (/market capitalisation differs/.test(why)) flags.push("share count conflict");
  if (/different lengths|nonconsecutive/.test(why)) flags.push("nonconsecutive cash periods");
  if (/property NAV/.test(why)) flags.push("property model required");
  if (/distributable-capital/.test(why)) flags.push("financial-sector model required");
  if (/asset-life/.test(why)) flags.push("resource route selected");
  if (/contract-margin/.test(why)) flags.push("contracting model required");
  return flags;
}
const rows=[...old].sort(([a],[b])=>a.localeCompare(b)).map(([ticker,v2])=>{
  const {record,data:{snapshot,model:v3}}=fresh.get(ticker)!;
  const f=snapshot.fundamentals; assert.ok(f);
  const oldTrailing=provenance(v2,"epsTrailing"),oldForward=provenance(v2,"epsForward");
  const oldGrowth=epsGrowth(oldTrailing,oldForward);
  const latest=v3.history.at(-1);
  const lastCash=v3.cashFlowBridge?.at(-1);
  const changes=observedGrowth(v3.history,lastCash?.cashFlow!=null ? lastCash.date : undefined);
  const growth=median(changes);
  const diag=v3.driverDiagnostics;
  if (diag) assert.equal(diag.growth.rawRevenueGrowth,growth);
  if (diag) {
    const selected=diag.cashBase.periods.filter(x=>x.selected);
    const cash=median(selected.flatMap(x=>finite(x.signedCashFlow)?[x.signedCashFlow]:[]));
    assert.ok(cash==null ? diag.cashBase.amount==null :
      finite(diag.cashBase.amount) && Math.abs(cash*diag.cashBase.fxFinToPrice-diag.cashBase.amount)<.01,
      "Constituent signed cash flows do not reconcile with the saved median");
  }
  const basis=lastCash?.cashFlow!=null ? lastCash.basis : "unavailable";
  const newTrailing=provenance(v3,"epsTrailing"),newForward=provenance(v3,"epsForward");
  return {ticker,short:ticker.replace(/\.AX$/,""),v2,v3,record,f,latest,snapshot,basis,
    oldTrailing,oldForward,oldGrowth,newTrailing,newForward,newEpsGrowth:epsGrowth(newTrailing,newForward),growth,changes,
    oldRate:rates(v2,archivedBeta(v2)),newRate:rates(v3,finite(f.beta)?f.beta:null),
    oldBound:bound(oldGrowth,v2.stage1Growth,v2),newBound:bound(growth,v3.stage1Growth,v3)};
});
const n=rows.length;
const builds=[...new Set(rows.map(r=>r.record.build_hash))].sort();
const rateText=(r:ReturnType<typeof rates>) => [pct(r.rawCapm,3),pct(r.preFloor,3),pct(r.applied,3)].join(" → ")+(r.floor?" (floor)":r.ceiling?" (cap)":"");
const betas=(r:ReturnType<typeof rates>) => num(r.raw)+" → "+num(r.beta)+(r.raw==null?" (fallback)":"");
const adjust=(x: {raw:number|null;beta:number})=>x.raw!=null&&!close(x.raw,x.beta);
const answer=(m:Model)=>m.eligibility?.eligible ? "Eligible" : m.ok ? "Screen" : "Withheld";
const betaChecks=rows.filter(r=>finite(r.v3.marketBetaCheck?.beta));
const missingChecks=rows.filter(r=>!finite(r.v3.marketBetaCheck?.beta));
const oppositeSigns=betaChecks.filter(r=>finite(r.newRate.raw) && r.newRate.raw*r.v3.marketBetaCheck!.beta!<0);
const extremeEps=[...rows].filter(r=>r.oldGrowth!=null).sort((a,b)=>b.oldGrowth!-a.oldGrowth!).slice(0,3);
const legacyDrivers=(basis:string,keys:string[]) => keys.map(key=>{
  const token=basis.split(" · ").flatMap(part=>part.split(" -> ")).find(part=>part.startsWith(key+"="));
  if (!token) return "—";
  const parsed=Number(token.slice(key.length+1).replaceAll(",",""));
  assert.ok(finite(parsed),"Unrecognised archived earnings component");
  return money(parsed);
}).join(" / ");
const directChecks=rows.flatMap(r=>r.v3.history.flatMap(y=>{
  if (!y.filing?.fields.includes("operatingCashFlow")||!finite(y.operatingCashFlow)) return [];
  const filing=r.snapshot.filings.find(f=>f.url===y.filing!.url&&f.publishedAt===y.filing!.publishedAt);
  const period=filing?.periods.find(p=>p.end===y.date);
  const raw=r.snapshot.history.find(p=>p.date===y.date||p.date===period?.vendorEnd);
  if (!raw || !finite(raw.operatingCashFlowDirect)) return [];
  const compatible=raw.fieldCurrencies?.operatingCashFlowDirect===filing?.currency;
  const delta=raw.operatingCashFlowDirect-y.operatingCashFlow;
  return [{ticker:r.short,date:y.date,compatible,delta,within:compatible&&Math.abs(delta)<=Math.max(1,0.01*Math.abs(y.operatingCashFlow))}];
}));
const latestCfoChecks=rows.flatMap(r=>{
  const accepted=r.latest?.operatingCashFlow, filing=r.latest?.filing;
  if (!filing?.fields.includes("operatingCashFlow") || !finite(accepted)) return [];
  const period=r.snapshot.filings.find(f=>f.url===filing.url && f.publishedAt===filing.publishedAt)?.periods.find(p=>p.end===r.latest?.date);
  const raw=r.snapshot.history.find(p=>p.date===r.latest?.date || (period?.vendorEnd && p.date===period.vendorEnd));
  const key=finite(raw?.operatingCashFlow) ? "operatingCashFlow":"operatingCashFlowDirect";
  const compatible = finite(raw?.[key]) && raw?.fieldCurrencies?.[key]===r.f.financialCurrency;
  return [{ticker:r.short,exact:compatible && finite(raw?.[key]) && Math.abs(raw[key]-accepted)<0.01}];
});
const notes=[
  `# Equity assumption review, ${date}`,
  `The ${n} archived models sourced beta from Yahoo Finance when available. In v2, ${rows.filter(r=>adjust(r.oldRate)).length} betas hit a policy bound, ${rows.filter(r=>r.oldRate.raw==null).length} were missing and ${rows.filter(r=>r.oldRate.floor).length} costs of equity were raised to the rate floor. ${rows.filter(r=>r.oldBound==="cap").length} EPS growth estimates hit the upper bound, ${rows.filter(r=>r.oldBound==="floor").length} hit the lower bound and ${rows.filter(r=>r.oldBound==="default").length} used the configured fallback. In v3, ${rows.filter(r=>r.newRate.floor).length} rates hit the rate floor and ${rows.filter(r=>r.newBound==="cap"||r.newBound==="floor").length} revenue growth rates hit a bound. ${rows.filter(r=>r.v3.eligibility?.eligible).length} models qualified for automatic thresholds. The revised reports published ${rows.filter(r=>r.v3.ok).length} research estimates and withheld ${rows.filter(r=>!r.v3.ok).length} fair values.`,
  ...[...new Set(rows.map(r=>r.newRate.applied))].map(rate=>{
    const group=rows.filter(r=>close(r.newRate.applied,rate)&&adjust(r.newRate));
    return group.length>1 ? `${group.length} revised models share the same ${pct(rate,3)} discount rate because their raw betas reached the same beta bound. Their common rate comes from policy. The company risks in the business table still need separate assessment.` : "";
  }).filter(Boolean),
  "## Risk and discount rate",
  "Each rate cell shows CAPM at the original vendor beta, CAPM after applying the beta policy and the final model rate. CAPM is the risk-free yield plus beta times the equity risk premium. Beta is dimensionless. In the regression, a beta of 0.163 corresponds to a fitted return change of 0.163% per 1% benchmark move. The captured values and transformation match that convention. The raw and applied columns identify every fallback or clamp.",
  ...[...new Set(rows.map(r=>`V2 used a risk-free rate of ${pct(r.v2.assumptions.riskFreeRate.value,3)} and a market premium of ${pct(r.v2.assumptions.equityRiskPremium.value,3)}. V3 used ${pct(r.v3.assumptions.riskFreeRate.value,3)} (${r.v3.assumptions.riskFreeRate.note??r.v3.assumptions.riskFreeRate.source}) and a premium of ${pct(r.v3.assumptions.equityRiskPremium.value,3)}. The v3 beta bounds were ${num(r.v3.assumptions.betaFloor.value)}–${num(r.v3.assumptions.betaCap.value)} and the discount-rate bounds were ${pct(r.v3.assumptions.discountRateFloor.value)}–${pct(r.v3.assumptions.discountRateCeiling.value)}.`))],
  ...(rows.some(r=>r.v3.assumptions.riskFreeRate.note?.includes("RBA FCMYGBAG10D")) ? ["The Australian government yield is a dated observation. The equity risk premium is a standing model assumption. [RBA government bond yields, table F2](https://www.rba.gov.au/statistics/tables/csv/f2-data.csv)"] : []),
  table(["Issuer","v2 Yahoo β → applied","v2 CAPM → after β → applied","v3 Yahoo β → applied","v3 CAPM → after β → applied"],rows.map(r=>[r.short,betas(r.oldRate),rateText(r.oldRate),betas(r.newRate),rateText(r.newRate)])),
  "The captured field is Yahoo Finance quoteSummary.summaryDetail.beta for the matched listing symbol. The provider did not supply the benchmark, sample dates, frequency, currency convention or standard error with this number. Repeated low betas are genuine provider observations here. Their suitability as company discount-rate inputs still requires evidence.",
  "## Market beta cross-check",
  `A separate AUD adjusted-return comparison with STW.AX is available for ${betaChecks.length} of ${n} listings. This checks the provider number using a different calculation on price data from the same vendor. STW is an investable Australian equity benchmark. A regression against it measures AUD listing sensitivity to that benchmark. Its differences from Yahoo’s beta can reflect methodology, sample window, benchmark, listing currency or data quality.`,
  ...(betaChecks.length ? [table(["Issuer","Yahoo β","Regression β","SE","R²","Months","Estimate window"],rows.map(r=>{ const b=r.v3.marketBetaCheck; return [r.short,num(r.newRate.raw),num(b?.beta),num(b?.standardError),pct(b?.rSquared),num(b?.observations),b?.from&&b?.through ? b.from+" to "+b.through : "—"]; })), "The standard error is the regression’s sampling uncertainty under its return-error assumptions. Low R² indicates limited explanatory power for this listing. The cost of equity uses the recorded policy beta."] : []),
  ...(missingChecks.length ? [`A market beta is unavailable for ${missingChecks.map(r=>r.short+" ("+num(r.v3.marketBetaCheck?.observations)+" paired months)").join(", ")}. The regression requires 36 valid paired returns and a recent observation. Each observation uses successive completed calendar months.`] : []),
  ...(oppositeSigns.length ? [`The two beta measures have different signs for ${oppositeSigns.map(r=>r.short+" (R² "+pct(r.v3.marketBetaCheck?.rSquared)+")").join(", ")}. The low explanatory power warrants testing a peer beta and an alternative benchmark before selecting an issuer rate. [STW adjusted-price history](https://finance.yahoo.com/quote/STW.AX/history/)`] : []),
  "## EPS and growth",
  "EPS is per share. The v2 sidecars preserve normalized quote-currency EPS and omit the original quote EPS and P/Es. The v2 growth column reconstructs forward/trailing − 1 for a positive pair. V3 retains the original provider fields and the reconciled listing-currency pair. P/E consistency is an internal check using the same provider. Use a filed EPS and independently dated consensus with the same period, earnings definition, share basis and currency to establish forecast quality.",
  table(["Issuer","v2 EPS trailing / forward","v2 EPS growth → applied","v3 raw EPS trailing / forward","v3 checked EPS trailing / forward","v3 EPS growth","v3 FY sales growth → applied (intervals)"],rows.map(r=>[r.short,num(r.oldTrailing,5)+" / "+num(r.oldForward,5),pct(r.oldGrowth)+" → "+pct(r.v2.stage1Growth)+" ("+r.oldBound+")",num(r.f.epsTrailing,5)+" / "+num(r.f.epsForward,5),num(r.newTrailing,5)+" / "+num(r.newForward,5),pct(r.newEpsGrowth),pct(r.growth)+" → "+pct(r.v3.stage1Growth)+" ("+r.newBound+", "+r.changes.length+")"])),
  "A dash denotes a missing or inapplicable value. A loss moving to positive EPS produces no percentage growth. V3 uses the median annual revenue growth across comparable successive fiscal periods in its operating model. A one-year earnings rebound, a small EPS denominator, an acquisition or a cut in finance costs can all produce an EPS growth figure that differs materially from recurring sales growth.",
  `The largest archived EPS growth figures were ${extremeEps.map(r=>r.short+" "+pct(r.oldGrowth)+" from "+num(r.oldTrailing)+" trailing EPS to "+num(r.oldForward)+" forward").join(", ")}. Each forecast needs a bridge from recurring trailing earnings into the analyst estimate. The captured fields omit the EPS estimate’s fiscal end, adjustments, dispersion and revision history.`,
  "## Cash base, profitability and business fit",
  `Amounts below are millions. Cash bases use the listing currency. Latest annual income shows original provider and accepted model amounts, each with its statement currency. The accepted income can be continuing attributable profit when discontinued operations make consolidated profit inconsistent with continuing sales. The v2 base mixed positive earnings and cash proxies, including forward earnings when available. V3 keeps signed amounts on a comparable basis. Across this cohort, ${rows.filter(r=>r.basis==="filed equity cash flow").length} bases reconcile to filing-backed common-holder cash, ${rows.filter(r=>r.basis==="filed consolidated cash flow").length} to filing-backed group cash, ${rows.filter(r=>r.basis==="operating cash less capex").length} to OCF plus signed capex, and ${rows.filter(r=>r.basis==="earnings proxy").length} to an earnings proxy. OCF plus capex omits financing, leases and non-common claims. The earnings proxy also omits working-capital cash movements.`,
  `Issuer filings support the latest annual OCF for ${latestCfoChecks.length}/${n} listings, profit for ${rows.filter(r=>r.latest?.filing?.fields.includes("netIncome")).length}/${n}, comparable sales for ${rows.filter(r=>r.latest?.filing?.fields.includes("totalRevenue")).length}/${n} and capex for ${rows.filter(r=>r.latest?.filing?.fields.includes("capitalExpenditure")).length}/${n}. The provider’s standardized or direct-method OCF matched the filed currency and exact latest total (within one cent) in ${latestCfoChecks.filter(r=>r.exact).length}/${latestCfoChecks.length} cases. The period counts below show where both the OCF and capex lines in the selected historical median were filing-backed. Vendor capex can omit separately classified intangible or property purchases. Net debt funding, business acquisitions, disposals and minority claims require separate reconciliation before treating residual cash as available to common holders.`,
  table(["Issuer / provider industry","v2 base → v3 base","Latest annual income, provider → accepted","Cash evidence","Output and observed issues","Company-specific check"],rows.map(r=>{
    const filing=r.latest?.filing, flags=issueFlags(r.v3), profile=r.snapshot.businessProfile;
    const period=filing && r.snapshot.filings.find(f=>f.url===filing.url && f.publishedAt===filing.publishedAt)?.periods.find(p=>p.end===r.latest?.date);
    const raw=r.snapshot.history.find(p=>p.date===r.latest?.date || (period?.vendorEnd && p.date===period.vendorEnd));
    const income = money(raw?.netIncome)+" "+(raw?.fieldCurrencies?.netIncome??"unlabelled")+" → "+money(r.latest?.netIncome)+" "+(r.f.financialCurrency??"")+" ("+(r.latest?.date??"unknown")+")";
    let evidence=cashBasis(r.basis);
    if (r.basis==="operating cash less capex") {
      const dates=r.v3.driverDiagnostics?.cashBase.periods.filter(p=>p.selected).map(p=>p.date)??[];
      const checked=dates.filter(date=>{
        const fields=r.v3.history.find(y=>y.date===date)?.filing?.fields??[];
        return fields.includes("operatingCashFlow") && fields.includes("capitalExpenditure");
      }).length;
      evidence+=dates.length ? " ("+checked+"/"+dates.length+" periods with filed OCF and capex)" : "";
      const source=r.latest?.operatingCashFlowSource??"";
      if (source.includes("ActivitiesDirect")) evidence+=" · latest direct-method total";
      else if (source.includes("ContinuingOperatingActivities")) evidence+=" · latest continuing + discontinued";
    }
    if (filing) evidence+=" [Filed facts]("+filing.url+")";
    return [r.short+" / "+(r.f.industry??"Unclassified"),money(r.v2.baseOwnerEarnings)+" → "+money(r.v3.baseOwnerEarnings)+" "+r.v3.currency,
      income,evidence,[answer(r.v3),...flags].join(", "),
      profile ? profile.reason+" [Issuer classification]("+profile.url+")" : ((date==="2026-11-30" ? reviewQuestions[r.short] : undefined)??"Reconcile issuer filings and cash available to the listed security.")];
  })),
  "A screen is a calculated value with an evidence or calibration gate still open. A withheld model has no published fair value. Source verification of cash at one or two dates establishes a historical input. Selecting a defensible required return, recurring growth and terminal economics still requires business-specific evidence and forecast validation.",
  ...(rows.every(r=>r.v3.driverDiagnostics) ? [
    "## Cash observations behind the base",
    "V2 captured the following four candidate components, rounded here to millions of listing currency. Its owner earnings and free-cash-flow medians could come from different sets of years. A dash denotes a component omitted from that issuer’s v2 base. The v3 column gives the signed observations actually included in the median, in millions of original statement currency. The valuation-date FX rate is in listing currency per unit of statement currency.",
    table(["Issuer","v2 forward net income / margin-based estimate","v2 historical owner earnings / FCF","v3 selected period and signed cash","Currency and FX"],rows.map(r=>{
      const d=r.v3.driverDiagnostics!.cashBase;
      return [r.short,legacyDrivers(r.v2.baseBasis,["forwardNI","marginNorm"]),legacyDrivers(r.v2.baseBasis,["histMedianOE","histMedianFCF"]),
        d.periods.filter(x=>x.selected).map(x=>x.date+" "+money(x.signedCashFlow)).join(" · ")||"—",
        d.statementCurrency+" × "+num(d.fxFinToPrice,5)+" "+d.currency+"/"+d.statementCurrency];
    })),
  ]:[]),
  ...(directChecks.length ? [`Of ${directChecks.length} issuer-periods with an independently filed OCF total and a provider direct-method total, ${directChecks.filter(d=>d.within).length} matched currency and agreed within 1%. ${directChecks.filter(d=>!d.compatible).length} had a different or unlabelled provider currency. ${directChecks.filter(d=>d.compatible&&!d.within).length} differed materially in the same currency. The model used the filed amounts.`,
    ...directChecks.filter(d=>!d.within).map(d=>`${d.ticker}, ${d.date} — ${d.compatible ? "direct-method provider total differs from filed OCF by "+money(d.delta)+" million in statement currency." : "the direct-method provider currency could not be matched to the filed currency."}`)] : []),
  "## Reproduction",
  `The comparison uses matching dated, hashed v2 and v3 archive records for each issuer. The saved v3 build hash${builds.length===1?" is":"es are"} ${builds.map(x=>"`"+x+"`").join(", ")}. V2 omitted its build fingerprint. Quotes and assumptions come from the frozen snapshots. No network call is made by the review script. Each model is evaluated at its own recorded capture time on ${date}.`,
  "From the web directory, supply a SQLite archive containing the dated valuation runs. The optional v2 directory cross-checks each original sidecar against its database copy.",
  `\`\`\`sh\nnode --import tsx scripts/review-assumption-bounds.ts --db /path/to/stock-picker.db --date ${date} --output ../docs/dcf-assumption-review-${date}.md\n\`\`\``,
];
const output=notes.join("\n\n")+"\n";
if (values.output) fs.writeFileSync(values.output,output); else process.stdout.write(output);
