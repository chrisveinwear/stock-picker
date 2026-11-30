import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { initialiseReportArchive, revisionHashes } from "../../db/report-archive";
import { validateForecasts, type ForecastVintage } from "./forecast-validation";
import type { IssuerFiling } from "./filings";

const filing = (end:string,publishedAt:string,revenue:number,currency="USD"): IssuerFiling => ({
  commonEquity:"sole-claim", issuer:"Test Co", ticker:"T.AX", scale:1000, currency, publishedAt, reference:"Annual report",url:"https://example.com/annual",
  periods:[{start:end.slice(0,4) + "-01-01",end,facts:{totalRevenue:revenue,netIncome:revenue / 10,operatingCashFlow:2,
    capitalExpenditure:-1, borrowingProceeds:0,borrowingsRepaid:0,leasePrincipal:0,financingInterest:0,netBusinessInvestment:0,assetDisposalProceeds:0}}],
});

const trailing = filing("2023-12-31","2024-02-01",8);
const actual = filing("2024-12-31","2025-02-01",10);
function run(): ForecastVintage {
  const origin = "2024-03-15T05:00:00.000Z";
  const year = {year:1,periodEnd:"2024-12-31",revenue:20000,netIncome:4000,cashFlow:-2000};
  return {id:"first",ticker:"T.AX",version:"v3",createdAt:origin,snapshot:{ticker:"T.AX",asOf:origin,fx:{date:"2024-03-15",
    base:"USD",quote:"AUD",rate:2},filings:[trailing],fundamentals:{sector:"Industrials",financialCurrency:"USD"}},
  model:{kind:"equity",ticker:"T.AX",modelVersion:"v3",runAt:origin,eligibility:{eligible:false},reverseGrowth:{status:"outside-range"},
    ok:true,currency:"AUD",forecast:{schedule:[year]},scenarios:{bear:{schedule:[{...year,revenue:10000}]},bull:{schedule:[{...year,revenue:30000}]}}}};
}

describe("walk-forward issuer filing outcomes",() => {
  it("scores the first release with origin FX, signed forecasts, net margins, trailing baseline and operating scenarios",() => {
    const later = filing("2024-12-31","2025-04-01",20);
    const copy = {...run(),id:"rerun",createdAt:"2024-04-01T00:00:00Z"};
    const skipped = run();
    skipped.model.ok = false;
    const report = validateForecasts([run(),copy,{...skipped,id:"withheld"}],[later,actual],"2025-08-01");
    expect(report).toMatchObject({runs:3,uniqueForecastTargets:1,duplicateTargets:1,scoredObservations:4});
    expect(report.bySector[0]).toMatchObject({runs:3,abstained:1,alertsWithheld:3,reverseEvaluated:2,reverseOutside:2});
    const revenue = report.scores.find(s => s.metric === "revenue")!;
    expect(revenue).toMatchObject({scored:1,bias:0,meanAbsoluteError:0,pairedModelMAE:0,scenarioCoveragePct:100});
    expect(revenue.pairedTrailingMAE).toBeCloseTo(200 * 2 / 18);
    expect(report.scores.find(s => s.metric === "netMargin")?.bias).toBeCloseTo(10);
    expect(report.scores.find(s => s.metric === "cashFlow")?.bias).toBe(-200);
  });
  it("withholds future, same-release-day, wrong-currency and revised-only evidence",() => {
    const early = validateForecasts([run()],[actual],"2024-11-01");
    expect(early.scores[0]).toMatchObject({scored:0,awaitingPeriodEnd:1,bias:null});
    expect(validateForecasts([run()],[actual],actual.publishedAt).scores[0].missingFiling).toBe(1);
    const wrong = filing("2024-12-31","2025-01-01",10,"EUR");
    const revised = validateForecasts([run()],[wrong,actual],"2025-03-01");
    expect(revised.scores[0]).toMatchObject({incomparable:1,scored:0});
    const comparative = filing("2025-12-31","2026-03-01",20);
    comparative.periods.push(actual.periods[0]);
    expect(validateForecasts([run()],[comparative],"2026-05-01").scores[0].missingFiling).toBe(1);
    const disclosed = structuredClone(actual);
    delete disclosed.periods[0].facts.leasePrincipal;
    expect(validateForecasts([run()],[disclosed,filing("2024-12-31","2025-04-01",5)],"2025-06-01")
      .scores.find(s => s.metric === "cashFlow")).toMatchObject({incomparable:1,scored:0});
  });
  it("counts applied bounds on published screens with a comparable driver",() => {
    const observed = run();
    observed.model.driverDiagnostics = { beta:{raw:0.2,clamped:true},
      discountRate:{capmAfterBetaPolicy:0.1,clamped:false},growth:{source:"derived",rawRevenueGrowth:0.36,applied:0.15} };
    const override = structuredClone(observed);
    override.id = "override";
    override.model.driverDiagnostics!.beta.raw = null;
    override.model.driverDiagnostics!.growth.source = "ticker";
    const result = validateForecasts([observed,override,run()],[],"2024-05-01");
    expect(result.bySector[0]).toMatchObject({runs:3,betaBounds:{evaluated:1,clamped:1},betaClampPct:100,
      discountRateBounds:{evaluated:2,clamped:0},discountRateClampPct:0,
      historicalGrowthBounds:{evaluated:1,clamped:1},historicalGrowthClampPct:100});
  });
  it("matches a 52/53-week year on its filed weekday and excludes stub periods",() => {
    const vintage = run();
    const prior = structuredClone(trailing);
    prior.periods[0].start = "2023-01-01";
    prior.periods[0].end = "2023-12-30";
    vintage.snapshot.filings = [prior];
    const subsequent = structuredClone(actual);
    subsequent.periods[0].start = "2023-12-31";
    subsequent.periods[0].end = "2024-12-28";
    const result = validateForecasts([vintage],[subsequent],"2025-03-01",true);
    expect(result.comparisons?.[0]).toMatchObject({periodEnd:"2024-12-31",filedEnd:"2024-12-28",actual:10000,trailing:8000});
    subsequent.periods[0].start = "2024-07-01";
    expect(validateForecasts([vintage],[subsequent],"2025-03-01").scores[0].missingFiling).toBe(1);
  });
  it("validates a published SQLite replay and reports tampering through the offline CLI",() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),"forecast-validation-"));
    const filename = path.join(dir,"archive.db");
    const db = new Database(filename);
    try {
      initialiseReportArchive(db,dir);
      const vintage = run();
      const replay = JSON.stringify({snapshot:vintage.snapshot,assumptions:{},model:vintage.model});
      const {inputHash,contentHash} = revisionHashes("Report",null,replay);
      db.prepare(`INSERT INTO valuation_runs(id,ticker,report_date,created_at,model_version,build_hash,
        input_hash,content_hash,replay_json,markdown) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(vintage.id,vintage.ticker,
        vintage.createdAt.slice(0,10),vintage.createdAt,vintage.version,"build",inputHash,contentHash,replay,"Report");
      fs.writeFileSync(path.join(dir,"T.AX.json"),JSON.stringify([actual]));
      const execute = () => spawnSync(process.execPath,["--import","tsx","scripts/validate-forecasts.ts",
        "--as-of","2025-03-01","--db",filename,"--observations"],{encoding:"utf8",env:{...process.env,VALUATION_FILINGS_DIR:dir}});
      const result = execute();
      expect(result.status,result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({runs:1,scoredObservations:4,
        comparisons:expect.arrayContaining([expect.objectContaining({runId:vintage.id,metric:"revenue",actual:10000})])});
      db.prepare("UPDATE valuation_runs SET markdown=? WHERE id=?").run("Changed",vintage.id);
      const tampered = execute();
      expect(tampered.status).not.toBe(0);
      expect(tampered.stderr).toContain("checksum mismatch");
    } finally {
      db.close();
      fs.rmSync(dir,{recursive:true,force:true});
    }
  },20000);

  it("uses only origin baseline records, rejects ambiguous restatements and keeps abstentions visible",() => {
    const vintage = run();
    vintage.snapshot.filings = [actual];
    expect(validateForecasts([vintage],[actual,trailing],"2025-03-01").scores[0].baselineComparisons).toBe(0);
    const conflict = filing("2024-12-31",actual.publishedAt,100);
    expect(validateForecasts([run()],[conflict,actual],"2025-03-01").scores[0].incomparable).toBe(1);
    vintage.model.ok = false;
    const result = validateForecasts([vintage],[],"2025-03-01");
    expect(result).toMatchObject({scoredObservations:0,scores:[],bySector:[{abstentionPct:100}]});
    expect(validateForecasts([],[],"2025-03-01").scoredObservations).toBe(0);
  });
});
