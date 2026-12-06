/**
 * Offline migration test for dcf-v2 report snapshots. The legacy sidecar retained
 * normalized price-currency EPS but omitted the raw quote, sector, and P/Es.
 * Keep those fields missing. The revised model evaluates the same frozen facts
 * as a screening exercise and flags the missing vintages.
 * Usage: node --import tsx scripts/verify-equity-cohort.ts 2026-11-30 [reports-directory] [--live-db /path/to/isolated-publication.db]
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import Database from "better-sqlite3";
import { parseArgs } from "node:util";
import { revisionHashes } from "../src/db/report-archive";
import path from "node:path";
import type { FxRate } from "../src/lib/fx";
import type { FinancialYear } from "../src/lib/yahoo-finance";
import { filingsAsOf } from "../src/lib/valuation/filings";
import type { EquityObservations, Provenanced } from "../src/lib/valuation/inputs";
import { resolveAssumptionsFromRows } from "../src/lib/valuation/assumptions";
import { valueEquitySnapshot } from "../src/lib/valuation";
import { renderVerifiedReport, validReportModel } from "../src/lib/verified-report";
import { equityAbstention } from "../src/lib/valuation/abstention";
import matter from "gray-matter";

type LegacyEquity = {
  model: { ticker: string; kind?: string; modelVersion: string; price: number; codeFairValue: number; currency: string;
    baseOwnerEarnings:number; baseBasis:string; methods:{dcf:number};
    runAt: string; analystTargetMean: number|null; history: FinancialYear[]; inputsProvenance: Record<string, Provenanced> };
  market: { symbol: string; price: number; currency: string; asOf: string; instrument: "equity" };
  fx: FxRate;
  statementRates?: Record<string,FxRate|null>;
};
const {values,positionals} = parseArgs({allowPositionals:true,options:{"live-db":{type:"string"}}});
const day = positionals[0] ?? "2026-11-30";
const root = path.resolve(positionals[1] ?? "reports");
if (positionals.length > 2) throw Error("Unexpected positional argument");
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error("Expected YYYY-MM-DD");

function snapshotFromArchive(data: LegacyEquity): EquityObservations {
  const { model, market } = data;
  assert.equal(model.ticker, market.symbol);
  const inputs = model.inputsProvenance;
  const number = (key: string) => typeof inputs[key]?.value === "number" ? inputs[key].value as number : null;
  const reference = inputs.fxFinToPrice?.source.match(/([A-Z]{3})\/([A-Z]{3}) (\d{4}-\d{2}-\d{2})$/);
  if (inputs.fxFinToPrice && !reference) throw Error("Unknown archived statement FX convention");
  const fx = reference ? {base:reference[1],quote:reference[2],date:reference[3],rate:number("fxFinToPrice")!}
    : {base:model.currency,quote:model.currency,date:market.asOf.slice(0,10),rate:1};
  const rawBeta = inputs.beta?.source.match(/^yahoo ([+-]?[\d.]+) clamped$/);
  const rev = number("revenueTTM");
  return { ticker:model.ticker,asOf:model.runAt,fx,history:model.history,
    filings:filingsAsOf(model.ticker, model.runAt), source:"legacy-sidecar",
    fundamentals:{ ticker:model.ticker, price:market.price, priceAsOf:market.asOf, priceCurrency:market.currency,
      financialCurrency:fx.base, sharesOutstanding:number("sharesOutstanding"),
      beta:rawBeta ? Number(rawBeta[1]) : inputs.beta?.source === "yahoo" ? number("beta") : null,
      totalRevenue:rev == null ? null : rev/fx.rate, profitMarginsPct:number("profitMarginsPct"),
      returnOnEquityPct:number("returnOnEquityPct"), targetMeanPrice:model.analystTargetMean },
    legacyEps:{trailing:number("epsTrailing"),forward:number("epsForward")},
  };
}

type Revised = ReturnType<typeof valueEquitySnapshot>;
type Assumptions = Parameters<typeof valueEquitySnapshot>[1];
type Live = { id:string; snapshot:EquityObservations; assumptions:Assumptions; model:Revised };

function readLiveRuns(file: string | undefined): Map<string, Live> {
  const live = new Map<string, Live>();
  if (!file) return live;
  const db = new Database(file,{readonly:true,fileMustExist:true});
  try {
    type Row = {id:string;ticker:string;replay_json:string;markdown:string;sidecar_json:string|null;input_hash:string;content_hash:string};
    const records = db.prepare(`SELECT id,ticker,replay_json,markdown,sidecar_json,input_hash,content_hash
      FROM valuation_runs WHERE replay_json IS NOT NULL ORDER BY created_at DESC,id DESC`).all() as Row[];
    for (const r of records) {
      if (live.has(r.ticker)) continue;
      const replay: Omit<Live,"id"> = JSON.parse(r.replay_json);
      if (replay.model?.kind !== "equity") continue;
      assert.deepEqual(revisionHashes(r.markdown,r.sidecar_json,r.replay_json),{inputHash:r.input_hash,contentHash:r.content_hash});
      assert.equal(r.ticker,replay.snapshot.ticker);
      assert.equal(r.ticker,replay.model.ticker);
      live.set(r.ticker,{...replay,id:r.id});
    }
  } finally {db.close();}
  return live;
}

type Level = { fairValue:number|null; currency:string; status:"screen"|"abstained" };
function level(value:number|null, currency:string): Level {
  return {fairValue:value,currency,status:value == null ? "abstained" : "screen"};
}
function revisedLevel(model: Revised): Level {
  return level(validReportModel(model) ? model.codeFairValue : null,model.currency);
}
function effect(from: Level, to: Level) {
  const comparable = from.currency === to.currency && from.fairValue != null && to.fairValue != null;
  const delta = comparable ? to.fairValue! - from.fairValue! : null;
  return {from,to,changePerShare:delta,changePct:delta != null && from.fairValue ? 100 * delta / from.fairValue : null};
}

function compareLive(expected: Revised, assumptions: Assumptions, live: Live | undefined) {
  if (!live) return {status:"No saved live comparison"};
  if (live.model.modelVersion !== expected.modelVersion || live.snapshot.asOf < expected.runAt)
    return {status:"Live run has an earlier vintage or a different model version",runId:live.id};
  const original = valueEquitySnapshot(live.snapshot,live.assumptions);
  assert.deepEqual(JSON.parse(JSON.stringify(original)),live.model,"Live model cannot be reproduced by this build");
  const fixed = valueEquitySnapshot(live.snapshot,assumptions);
  const keys = Object.keys(live.assumptions) as (keyof Assumptions)[];
  return {status:"Compared",runId:live.id,asOf:live.snapshot.asOf,
    liveObservations:effect(revisedLevel(expected),revisedLevel(fixed)),
    liveAssumptions:effect(revisedLevel(fixed),revisedLevel(live.model)),
    changedAssumptions:keys.filter(k => assumptions[k].value !== live.assumptions[k].value),
    reasons:live.model.eligibility.reasons};
}

function filedCorrections(before: Revised, after: Revised, snapshot: EquityObservations) {
  const rows: {period:string;archivePeriod:string;metric:string;before:number|null;after:number|null;filing:string}[] = [];
  for (const year of after.history) {
    if (!year.filing) continue;
    const file = snapshot.filings.find(f => f.url === year.filing?.url && f.publishedAt === year.filing.publishedAt);
    const period = file?.periods.find(p => p.end === year.date);
    const prior = before.history.find(p => p.date === year.date || p.date === period?.vendorEnd);
    if (!file || !period) continue;
    for (const key of ["totalRevenue","netIncome","operatingCashFlow","capitalExpenditure"] as const) {
      if (period.facts[key] == null) continue;
      const from = prior?.[key] ?? null;
      const to = year[key];
      if (from !== to || prior?.date !== year.date)
        rows.push({period:year.date,archivePeriod:prior?.date ?? "",metric:key,before:from,after:to,filing:file.url});
    }
  }
  return rows;
}

const live = readLiveRuns(values["live-db"]);
const rows = [];
for (const entry of fs.readdirSync(root,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
  // Accept the application's report tree or a directory of frozen TICKER.json copies.
  const file = entry.isDirectory() ? path.join(root,entry.name,day+".valuation.json") : path.join(root,entry.name);
  if (!file.endsWith(".json") || !fs.existsSync(file)) continue;
  const side: LegacyEquity = JSON.parse(fs.readFileSync(file,"utf8"));
  if (side.model?.kind !== "equity" || side.model.modelVersion !== "dcf-v2" || side.model.runAt.slice(0,10) !== day) continue;
  const snapshot = snapshotFromArchive(side);
  const assumptions = resolveAssumptionsFromRows(snapshot.ticker, snapshot.fundamentals?.sector, []);
  const withoutFilings = valueEquitySnapshot({...snapshot,filings:[]},assumptions);
  const model = valueEquitySnapshot(snapshot,assumptions);
  const replay = valueEquitySnapshot(JSON.parse(JSON.stringify(snapshot)),JSON.parse(JSON.stringify(assumptions)));
  assert.deepEqual(JSON.parse(JSON.stringify(model)), JSON.parse(JSON.stringify(replay)));
  const report = validReportModel(model)
    ? renderVerifiedReport({ticker:snapshot.ticker,date:day,model,market:side.market,fx:side.fx,financialCurrency:snapshot.fx?.base,
      statementRates:side.statementRates,filings:snapshot.filings})
    : equityAbstention(model,day,side.market,side.fx,null);
  for (const heading of ["Raw and applied valuation drivers","Market beta cross-check","Analyst earnings inputs","Cash base selection"]) {
    assert.ok(report.content.includes("### " + heading), snapshot.ticker + " missing report section " + heading);
  }
  const fm=matter(report.content).data;
  assert.equal(fm.modelBuyBelow,null); assert.equal(fm.modelSellAbove,null);
  if (fm.modelFairValue != null) {
    // MOS is rounded to 1dp from the 2dp published fair value and price.
    assert.ok(Math.abs(fm.marginOfSafety - 100*(1-fm.observedPriceAUD/fm.modelFairValue))<=0.05+1e-9);
    assert.ok(fm.modelIntrinsicValueLow<=fm.modelFairValue && fm.modelIntrinsicValueHigh>=fm.modelFairValue);
  } else { assert.equal(fm.marginOfSafety,null); assert.ok(fm.thresholdWithheldReason); }
  const published = level(side.model.codeFairValue,side.model.currency);
  const oldDcf = level(side.model.methods.dcf,side.model.currency);
  const untreated = revisedLevel(withoutFilings);
  const filed = revisedLevel(model);
  const fresh = live.get(snapshot.ticker);
  rows.push({ticker:snapshot.ticker,oldFair:side.model.codeFairValue,newFair:fm.modelFairValue,filings:snapshot.filings.length,
    threshold:fm.modelBuyBelow,reason:fm.thresholdWithheldReason,
    attribution:{
      removeLegacyMethodBlend:effect(published,oldDcf),
      revisedEconomicsAndInputRules:effect(oldDcf,untreated),
      verifiedFilings:effect(untreated,filed),
      filingAdjustedFacts:filedCorrections(withoutFilings,model,snapshot),
      financialCurrency:snapshot.fundamentals?.financialCurrency,
      cashBase:{currency:model.currency,archived:side.model.baseOwnerEarnings,revisedNoFilings:withoutFilings.baseOwnerEarnings,
        revisedFiled:model.baseOwnerEarnings,archivedBasis:side.model.baseBasis,revisedNoFilingsBasis:withoutFilings.baseBasis,
        revisedFiledBasis:model.baseBasis},
      addedReasonsFromFilings:model.eligibility.reasons.filter((r:string) => !withoutFilings.eligibility.reasons.includes(r)),
      resolvedReasonsFromFilings:withoutFilings.eligibility.reasons.filter((r:string) => !model.eligibility.reasons.includes(r)),
      fresh:compareLive(model,assumptions,fresh),
    }});
}
if (!rows.length) throw Error("No matching frozen dcf-v2 equity snapshots");
if (process.env.EXPECTED_EQUITIES) assert.equal(rows.length, Number(process.env.EXPECTED_EQUITIES));
console.log(JSON.stringify({date:day,coverage:rows.length,
  units:"Attribution levels and differences are per share in listing currency. newFair is reported in AUD. Filed fact corrections are total amounts in financialCurrency.",
  interpretation:"Each consecutive comparison changes one input set. Revised economics and input rules include the new model, assumptions and gaps in reconstructing the saved vendor inputs. Fresh observations jointly include changes in quote, statements, issuer filings and newly available metadata. A withheld value has no numerical change.",
  rows},null,2));
