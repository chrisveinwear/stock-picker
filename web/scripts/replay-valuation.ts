/** Verify an equity revision using frozen input facts, effective policy and local code. */
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { valueEquitySnapshot } from "../src/lib/valuation";
import { MODEL_VERSION } from "../src/lib/valuation/model-template";
import { revisionHashes } from "../src/db/report-archive";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { valuationBuild, sourceHash, type ValuationSource } from "../valuation-build";

const [runId, filename="data/stock-picker.db", restoreDirectory] = process.argv.slice(2);
if (!runId) throw Error("Usage: node --import tsx scripts/replay-valuation.ts RUN_ID [database] [new-source-directory]");
const db=new Database(filename,{readonly:true,fileMustExist:true});
const row=db.prepare("SELECT * FROM valuation_runs WHERE id=?").get(runId) as {
  model_version:string; build_hash:string; replay_json:string|null; markdown:string; sidecar_json:string|null; content_hash:string; input_hash:string
}|undefined;
const archive = restoreDirectory && row && db.prepare("SELECT source_gzip FROM valuation_builds WHERE hash=?").pluck().get(row.build_hash) as string|undefined;
db.close();
if (!row?.replay_json) throw Error("This revision has no replayable equity snapshot");
const hashes=revisionHashes(row.markdown,row.sidecar_json,row.replay_json);
assert.equal(hashes.contentHash,row.content_hash); assert.equal(hashes.inputHash,row.input_hash);
if (restoreDirectory) {
  if (!archive) throw Error("No original source package for this revision");
  const source: ValuationSource = JSON.parse(gunzipSync(Buffer.from(archive,"base64")).toString());
  assert.equal(sourceHash(source), row.build_hash);
  for (const name of Object.keys(source)) {
    if (path.isAbsolute(name) || name.split(/[\\/]/).some(part=>part===".." || part==="" || part===".")) throw Error("Invalid source archive path");
  }
  fs.mkdirSync(restoreDirectory); // Only export to a new directory.
  for (const [name,contents] of Object.entries(source)) {
    const file=path.join(restoreDirectory,name);
    fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,contents,{flag:"wx"});
  }
  console.log("Restored original source and package lock to",restoreDirectory);
  process.exit(0);
}
if (row.model_version!==MODEL_VERSION || row.build_hash!==valuationBuild().id) {
  throw Error(`Supply a new output directory as the third argument to restore the original model build ${row.build_hash} (${row.model_version}) to verify this revision.`);
}
const {snapshot, assumptions, model}=JSON.parse(row.replay_json);
const computed=valueEquitySnapshot(snapshot,assumptions);
assert.deepEqual(JSON.parse(JSON.stringify(computed)),model);
console.log(`${snapshot.ticker}: verified ${runId}, observation ${snapshot.asOf}, model ${row.model_version}.`);
