import Database from "better-sqlite3";
import { revisionHashes } from "../src/db/report-archive";
import path from "node:path";
import { parseArgs } from "node:util";
import { validateForecasts, type ForecastVintage } from "../src/lib/valuation/forecast-validation";
import { filingsAsOf, validateFilings } from "../src/lib/valuation/filings";

const {values} = parseArgs({ options: {
  observations: {type:"boolean",default:false},
  db: {type:"string", default:path.join(process.cwd(),"data","stock-picker.db")},
  "as-of": {type:"string", default:new Date().toISOString().slice(0,10)},
} });
const asOf = values["as-of"];
const db = new Database(values.db, {readonly:true,fileMustExist:true});
try {
  type Row = { id:string; ticker:string; created_at:string; model_version:string; replay_json:string|null; input_hash:string; content_hash:string; markdown:string; sidecar_json:string|null };
  const hasArchive = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='valuation_runs'").get();
  const rows = hasArchive ? db.prepare(`SELECT id,ticker,created_at,model_version,replay_json,input_hash,content_hash,markdown,sidecar_json
    FROM valuation_runs WHERE substr(created_at,1,10) <= ? ORDER BY created_at,id`).all(asOf) as Row[] : [];
  const runs: ForecastVintage[] = [];
  let withoutReplay = 0;
  let otherModels = 0;
  for (const row of rows) {
    if (row.replay_json === null) { withoutReplay++; continue; }
    const hashes = revisionHashes(row.markdown,row.sidecar_json,row.replay_json);
    if (hashes.inputHash !== row.input_hash || hashes.contentHash !== row.content_hash) throw Error("Replay checksum mismatch for " + row.id);
    const replay = JSON.parse(row.replay_json) as Pick<ForecastVintage,"snapshot"|"model">;
    if (replay.model?.kind !== "equity") { otherModels++; continue; }
    validateFilings(replay.snapshot.filings);
    runs.push({ id:row.id, ticker:row.ticker, version:row.model_version, createdAt:row.created_at, ...replay });
  }
  const filings = [...new Set(runs.map(r => r.ticker))].flatMap(ticker => filingsAsOf(ticker,asOf));
  const result = validateForecasts(runs,filings,asOf,values.observations);
  console.log(JSON.stringify({archivePresent:!!hasArchive, archiveRows:rows.length, withoutReplay, otherModels, ...result,
    status:result.scoredObservations ? "Scored against filed annual outcomes" : "Insufficient matched forecast and filing vintages to measure accuracy",
  },null,2));
} finally { db.close(); }
