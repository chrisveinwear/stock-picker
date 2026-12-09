/**
 * Validate real publication using the equities saved on a cohort date. Only the
 * table definitions, configured valuation overrides and previous dated reports
 * are copied into a disposable workspace. No job calls the running app.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import matter from "gray-matter";
import { roundPrice } from "../src/lib/report-format";

const cwd=process.cwd();
function prepare(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error("Usage: node --import tsx scripts/validate-equity-publication.ts YYYY-MM-DD");
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"stock-picker-dcf-validation-"));
  const root=path.join(cwd,"reports");
  const tickers=new Set<string>();
  for (const entry of fs.readdirSync(root,{withFileTypes:true})) {
    if (!entry.isDirectory()) continue;
    const report=path.join(root,entry.name,date+".md");
    if (!fs.existsSync(report)) continue;
    const fm=matter(fs.readFileSync(report,"utf8")).data;
    if (fm.priceInstrument!=="equity" || !/^dcf-v/.test(String(fm.modelVersion)) || !/^[A-Z\d.-]+$/.test(fm.ticker)) continue;
    const dest=path.join(dir,"reports",fm.ticker);
    fs.mkdirSync(dest,{recursive:true});
    fs.copyFileSync(report,path.join(dest,date+".md"));
    const sidecar=report.replace(/\.md$/,".valuation.json");
    if (fs.existsSync(sidecar)) fs.copyFileSync(sidecar,path.join(dest,date+".valuation.json"));
    tickers.add(fm.ticker);
  }
  if (!tickers.size) throw Error("No dated equity reports with an identified model");
  if (process.env.EXPECTED_EQUITIES) assert.equal(tickers.size,Number(process.env.EXPECTED_EQUITIES),"Incomplete equity cohort");
  for (const name of ["src","node_modules","filings","scripts","package.json","package-lock.json","tsconfig.json","valuation-build.ts"]) {
    fs.symlinkSync(path.join(cwd,name),path.join(dir,name));
  }
  fs.mkdirSync(path.join(dir,"data"));
  const source=new Database(path.join(cwd,"data","stock-picker.db"),{readonly:true,fileMustExist:true});
  const copy=new Database(path.join(dir,"data","stock-picker.db"));
  try {
    const tables=source.prepare("SELECT sql FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type='index'").pluck().all() as string[];
    for (const sql of tables) copy.exec(sql);
    const rows=source.prepare("SELECT scope,key,value,note,updated_at FROM valuation_assumptions").all() as Record<string,unknown>[];
    const insert=copy.prepare("INSERT INTO valuation_assumptions(scope,key,value,note,updated_at) VALUES(@scope,@key,@value,@note,@updated_at)");
    for (const row of rows) insert.run(row);
  } finally {copy.close();source.close();}
  fs.writeFileSync(path.join(dir,"validation-cohort.json"),JSON.stringify([...tickers].sort()));
  // A separate process fixes all cwd-relative DB and export paths before module initialization.
  const child=spawnSync(process.execPath,["--import","tsx",path.resolve("scripts/validate-equity-publication.ts"),"--worker"],
    {cwd:dir,stdio:"inherit",env:{...process.env,DCF_VALIDATION_WORKSPACE:dir}});
  console.log("Validation workspace",dir);
  process.exitCode=child.status ?? 1;
}

async function validate() {
  assert.equal(fs.realpathSync(process.env.DCF_VALIDATION_WORKSPACE ?? ""),fs.realpathSync(cwd));
  assert.ok(path.basename(cwd).startsWith("stock-picker-dcf-validation-"));
  const tickers: string[]=JSON.parse(fs.readFileSync("validation-cohort.json","utf8"));
  const { POST }=await import("../src/app/api/research/generate/route");
  const { valueEquitySnapshot }=await import("../src/lib/valuation");
  const { revisionHashes }=await import("../src/db/report-archive");
  const { getFairValueSeries }=await import("../src/lib/report-history");
  const { reportThresholdDecision }=await import("../src/lib/verified-report");
  const db=new Database("data/stock-picker.db",{readonly:true,fileMustExist:true});
  type RunRow={id:string; ticker:string; report_date:string; file_path:string; generated_by:string; fair_value:number|null;
    margin_of_safety:number|null; buy_below:number|null; sell_above:number|null; input_hash:string;content_hash:string;
    markdown:string;sidecar_json:string|null;replay_json:string; };
  const rows=[];
  for (const ticker of tickers) {
    try {
      const req=new Request("http://localhost/api/research/generate",{method:"POST",body:JSON.stringify({ticker,type:"stock"})});
      const response=await POST(req as Parameters<typeof POST>[0]);
      const message=await response.text();
      assert.equal(response.status,200,message);
      const r=db.prepare(`SELECT v.id,v.markdown,v.sidecar_json,v.replay_json,v.input_hash,v.content_hash,r.* FROM research_reports r
        JOIN valuation_runs v ON r.valuation_run_id=v.id WHERE r.ticker=? ORDER BY r.report_date DESC LIMIT 1`).get(ticker) as RunRow;
      assert.ok(r?.replay_json,"Missing frozen replay");
      const {snapshot,assumptions,model}=JSON.parse(r.replay_json);
      const fresh=valueEquitySnapshot(snapshot,assumptions);
      assert.deepEqual(JSON.parse(JSON.stringify(fresh)),model,"Offline replay differs");
      assert.deepEqual(revisionHashes(r.markdown,r.sidecar_json,r.replay_json),{inputHash:r.input_hash,contentHash:r.content_hash});
      const latestFile = snapshot.filings.at(-1) as import("../src/lib/valuation/filings").IssuerFiling | undefined;
      const filedAnnual = latestFile?.periods.filter(p=>!p.periodType || p.periodType==="annual").at(-1);
      if (latestFile && filedAnnual && latestFile.currency === snapshot.fundamentals?.financialCurrency) {
        const accepted = fresh.history.find(y=>y.date===filedAnnual.end);
        assert.ok(accepted,"Latest filed period missing");
        for (const key of ["totalRevenue","netIncome","operatingCashFlow","capitalExpenditure"] as const) {
          const fact: number | undefined = filedAnnual.facts[key];
          if (fact!=null) assert.equal(accepted[key],fact*latestFile.scale,key+" does not match the issuer filing");
        }
      }
      const file=fs.readFileSync(r.file_path,"utf8"); assert.equal(file,r.markdown);
      const fm=matter(file).data; const id=fm.valuationRunId;
      assert.ok(id && id===db.prepare("SELECT valuation_run_id FROM research_reports WHERE ticker=?").pluck().get(ticker));
      assert.equal(fm.ticker,ticker); assert.equal(fm.modelFairValue,r.fair_value);
      assert.equal(r.fair_value,db.prepare("SELECT intrinsic_value FROM watchlist WHERE ticker=?").pluck().get(ticker));
      const history=await getFairValueSeries(ticker); assert.equal(history.at(-1)?.fairValue,r.fair_value);
      const decision=reportThresholdDecision({ticker,reportDate:r.report_date,generatedBy:r.generated_by,
        fairValue:r.fair_value,valuationRunId:id,buyBelow:r.buy_below,sellAbove:r.sell_above},fm as import("../src/lib/report-store").ReportFrontmatter);
      assert.equal(decision.thresholds?.buyBelow ?? null,r.buy_below);
      assert.equal(decision.thresholds?.sellAbove ?? null,r.sell_above);
      if (r.fair_value!=null) {
        const side=JSON.parse(fs.readFileSync(r.file_path.replace(/\.md$/,".valuation.json"),"utf8"));
        assert.equal(side.valuationRunId,id); assert.deepEqual(side.model,model);
        // Published values are display-rounded (report-format.ts); the sidecar keeps full precision.
        assert.equal(roundPrice(side.model.codeFairValue*side.fx.rate),r.fair_value);
        assert.ok(Math.abs(fm.marginOfSafety-100*(1-fm.observedPriceAUD/r.fair_value))<=0.05+1e-9);
        // Reconstruct the PV from the saved schedule and economic assumptions independently of the DCF function.
        const schedule = fresh.forecast!.schedule;
        const explicit = schedule.reduce((sum,y)=>sum+(y.netIncome-y.reinvestment)*y.remainingFraction*y.discountFactor,0);
        const last = schedule.at(-1)!;
        const growth = fresh.assumptions.terminalGrowth.value;
        const terminalCash = last.netIncome*(1+growth)*(1-Math.max(0,growth)/fresh.assumptions.terminalRoe.value);
        // dcf-v6: each year's factor is mid-period, so the terminal value at the horizon is half a year further out.
        const terminal = terminalCash/(fresh.discountRate-growth)*last.discountFactor/Math.sqrt(1+fresh.discountRate);
        const shares = Number(fresh.inputsProvenance.sharesOutstanding.value);
        // Cash earned since the balance date (pvStub) and net cash are added at face value.
        const independent = Math.max(0,(explicit+terminal+fresh.forecast!.pvStub+fresh.forecast!.excessCash)/shares)*side.fx.rate;
        assert.ok(Math.abs(independent/(side.model.codeFairValue*side.fx.rate)-1)<1e-10,"Independent schedule PV differs from the sidecar fair value");
        assert.equal(roundPrice(independent),r.fair_value,"Independent schedule PV differs from published fair value");
      } else {
        assert.ok(fm.thresholdWithheldReason);assert.equal(fm.marginOfSafety,null);assert.equal(r.buy_below,null);
        assert.equal(fs.existsSync(r.file_path.replace(/\.md$/,".valuation.json")),false);
      }
      assert.ok(file.includes("Raw") && file.includes("Applied"),"Raw and applied driver disclosure missing");
      const row={ticker,status:r.fair_value==null?"abstained":"screen", fairValue:r.fair_value,
        quote:fm.observedPriceAUD,marginOfSafety:fm.marginOfSafety,runId:id,model:model.modelVersion,
        filings:snapshot.filings.length,reasons:model.eligibility.reasons,checks:"passed"};
      rows.push(row); console.log(ticker,row.status,r.fair_value ?? "",id);
    } catch(error) {
      const message=error instanceof Error ? error.message : String(error);
      rows.push({ticker,status:"failed",error:message});console.error(ticker,message);
    }
  }
  db.close();
  fs.writeFileSync("publication-results.json",JSON.stringify(rows,null,2));
  const failures=rows.filter(r=>r.status==="failed").length;
  console.log(`${rows.length-failures}/${rows.length} publications verified.`);
  if (failures) process.exitCode=1;
}
if (process.argv[2]==="--worker") validate().catch(error=>{console.error(error);process.exitCode=1;});
else prepare(process.argv[2] ?? "");
