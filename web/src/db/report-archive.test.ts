import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { commitRevision, initialiseReportArchive, recoverReportExports, repairMissingExports, type Revision } from "./report-archive";

let dir: string, db: Database.Database, target: string;
const ticker = "TEST.AX", date = "2026-11-30";
const old = "---\nticker: TEST.AX\nreportDate: '2026-11-30'\ngeneratedBy: sourced-model-v1\ncurrency: AUD\nmodelCurrency: AUD\nobservedPriceAUD: 12\nmodelFairValue: 10\n---\nPreviously published report";
const makeRevision = (id: string): Revision => ({
  id,ticker,date,created: date + "T08:00:00Z", version:"test-1", build:"test",
  replay: JSON.stringify({snapshot:{price:12},assumptions:{growth:0.02},model:{id}}),
  markdown: old+"\n"+id,sidecar:JSON.stringify({id}),
});
function publish(id: string) {
  commitRevision(db, dir, target, makeRevision(id), () => {
    db.prepare("UPDATE research_reports SET valuation_run_id=? WHERE ticker=?").run(id,ticker);
  });
}

beforeEach(() => {
  dir=fs.mkdtempSync(path.join(os.tmpdir(),"valuation-archive-"));
  db=new Database(path.join(dir,"archive.db")); db.pragma("foreign_keys=ON");
  target=path.join(dir,ticker,date+".md");
  fs.mkdirSync(path.dirname(target)); fs.writeFileSync(target,old);
  db.exec("CREATE TABLE research_reports(id INTEGER PRIMARY KEY,ticker TEXT,report_date TEXT,file_path TEXT,generated_by TEXT,margin_of_safety REAL); CREATE TABLE watchlist(ticker TEXT,intrinsic_value REAL)");
  db.prepare("INSERT INTO research_reports VALUES(1,?,?,?,?,?)").run(ticker,date,target,"sourced-model-v1",50);
  db.prepare("INSERT INTO watchlist VALUES(?, ?)").run(ticker,20);
  initialiseReportArchive(db,dir);
});
afterEach(() => { db.close();fs.rmSync(dir,{recursive:true,force:true}); });

it("backfills only identified central estimates and preserves earlier same-day revisions",() => {
  expect(db.prepare("SELECT fair_value AS fv,margin_of_safety AS mos FROM research_reports").get()).toEqual({fv:10,mos:expect.closeTo(-20,8)});
  expect(db.prepare("SELECT intrinsic_value FROM watchlist").pluck().get()).toBe(10);
  publish("first"); recoverReportExports(db,dir); publish("second"); recoverReportExports(db,dir);
  const revisions=db.prepare("SELECT id,parent_id,markdown,input_hash FROM valuation_runs ORDER BY rowid").all() as RevisionRow[];
  expect(revisions).toHaveLength(3); expect(revisions[0].markdown).toBe(old);
  expect(revisions[1].parent_id).toBe(revisions[0].id); expect(revisions[2].parent_id).toBe("first");
  expect(revisions[2].input_hash).toEqual(revisions[1].input_hash);
  expect(fs.readFileSync(target,"utf8")).toBe(makeRevision("second").markdown);
});
type RevisionRow = {id:string;parent_id:string|null;markdown:string;input_hash:string};

it("restores missing current exports after a previously successful publication", () => {
  publish("current");
  recoverReportExports(db,dir);
  fs.unlinkSync(target);
  fs.unlinkSync(target.replace(".md",".valuation.json"));
  repairMissingExports(db,dir,ticker);
  expect(fs.readFileSync(target,"utf8")).toBe(makeRevision("current").markdown);
  expect(fs.readFileSync(target.replace(".md",".valuation.json"),"utf8")).toBe(makeRevision("current").sidecar);
});

it("serializes simultaneous writers and exports the revision selected by the current pointer", async () => {
  const writers = ["writerA","writerB"].map(id => new Worker(`
    require("tsx/cjs");
    const {workerData:d,parentPort}=require("node:worker_threads");
    const db=require("better-sqlite3")(d.database);
    db.pragma("foreign_keys=ON");
    const {commitRevision,recoverReportExports}=require(d.module);
    parentPort.once("message",()=>{
      commitRevision(db,d.dir,d.target,d.revision,()=>{
        db.prepare("UPDATE research_reports SET valuation_run_id=? WHERE ticker=?").run(d.revision.id,d.revision.ticker);
      });
      recoverReportExports(db,d.dir);
      db.close();
    });
    parentPort.postMessage("ready");
  `,{eval:true,workerData:{database:path.join(dir,"archive.db"),dir,target,revision:makeRevision(id),
    module:path.resolve("src/db/report-archive.ts")}}));
  await Promise.all(writers.map(w=>new Promise((resolve,reject)=>{ w.once("message",resolve); w.once("error",reject); })));
  const exited=writers.map(w=>new Promise((resolve,reject)=>{ w.once("exit",resolve); w.once("error",reject); }));
  writers.forEach(w=>w.postMessage("publish"));
  expect(await Promise.all(exited)).toEqual([0,0]);
  const [first,second]=db.prepare("SELECT id,parent_id FROM valuation_runs WHERE build_hash='test' ORDER BY rowid").all() as RevisionRow[];
  expect(second.parent_id).toBe(first.id);
  expect(db.prepare("SELECT valuation_run_id FROM research_reports").pluck().get()).toBe(second.id);
  expect(fs.readFileSync(target,"utf8")).toBe(makeRevision(second.id).markdown);
  expect(fs.readFileSync(target.replace(".md",".valuation.json"),"utf8")).toBe(makeRevision(second.id).sidecar);
});

it("repairs both exports after a partial write and database reopen",() => {
  publish("first");
  fs.writeFileSync(target,makeRevision("first").markdown);
  fs.writeFileSync(target.replace(".md",".valuation.json"),"old sidecar");
  db.close(); db=new Database(path.join(dir,"archive.db")); db.pragma("foreign_keys=ON");
  initialiseReportArchive(db,dir); recoverReportExports(db,dir); recoverReportExports(db,dir);
  expect(fs.readFileSync(target.replace(".md",".valuation.json"),"utf8")).toBe(makeRevision("first").sidecar);
  expect(db.prepare("SELECT count(*) FROM report_exports").pluck().get()).toBe(0);
});

it("rolls back a failed metadata update with its new revision and export job",() => {
  expect(()=>commitRevision(db,dir,target,makeRevision("broken"),()=>{ throw Error("metadata failed"); })).toThrow("metadata failed");
  expect(db.prepare("SELECT count(*) FROM valuation_runs").pluck().get()).toBe(0);
  expect(db.prepare("SELECT count(*) FROM report_exports").pluck().get()).toBe(0);
  expect(fs.readFileSync(target,"utf8")).toBe(old);
});
