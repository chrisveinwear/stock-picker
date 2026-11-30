import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { gzipSync } from "node:zlib";
import type Database from "better-sqlite3";

type Connection = Database.Database;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const isoDay = (value: unknown) => value instanceof Date ? value.toISOString().slice(0, 10) : value;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

export function exportName(root: string, filename: string) {
  const relative = path.relative(root, path.resolve(filename));
  if (!/^[A-Z0-9][A-Z0-9_.-]*\/\d{4}-\d{2}-\d{2}\.md$/.test(relative)) throw Error("Invalid dated report export path");
  return relative;
}

function legacyFile(root: string, filename: string | null, date: string) {
  if (!filename || path.basename(filename) !== date + ".md") return null;
  const file = path.join(root, path.basename(path.dirname(filename)), path.basename(filename));
  exportName(root, file);
  return fs.existsSync(file) ? file : null;
}

export function initialiseReportArchive(db: Connection, root: string) {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS valuation_migrations (name TEXT PRIMARY KEY NOT NULL);
    CREATE TABLE IF NOT EXISTS valuation_builds (hash TEXT PRIMARY KEY NOT NULL, source_gzip TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS valuation_runs (
      id TEXT PRIMARY KEY NOT NULL, parent_id TEXT REFERENCES valuation_runs(id),
      ticker TEXT NOT NULL, report_date TEXT NOT NULL, created_at TEXT NOT NULL,
      model_version TEXT NOT NULL, build_hash TEXT NOT NULL, input_hash TEXT NOT NULL,
      content_hash TEXT NOT NULL, replay_json TEXT, markdown TEXT NOT NULL, sidecar_json TEXT
    );
    CREATE INDEX IF NOT EXISTS valuation_runs_ticker_date ON valuation_runs(ticker, report_date);
    CREATE TABLE IF NOT EXISTS report_exports (
      relative_path TEXT PRIMARY KEY NOT NULL, run_id TEXT REFERENCES valuation_runs(id)
    );`);
    const columns = db.prepare("PRAGMA table_info(research_reports)").all() as {name:string}[];
    if (!columns.length) return; // A fresh installation initializes application tables with drizzle-kit.
    const names = new Set(columns.map(c => c.name));
    if (!names.has("valuation_run_id")) db.exec("ALTER TABLE research_reports ADD COLUMN valuation_run_id TEXT REFERENCES valuation_runs(id)");
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS research_current_revision ON research_reports(ticker,report_date) WHERE valuation_run_id IS NOT NULL");
    if (!names.has("fair_value")) db.exec("ALTER TABLE research_reports ADD COLUMN fair_value REAL");
    if (db.prepare("SELECT 1 FROM valuation_migrations WHERE name='canonical-fair-value'").get()) return;
    const rows = db.prepare("SELECT id,ticker,report_date,file_path FROM research_reports WHERE generated_by='sourced-model-v1' AND valuation_run_id IS NULL AND fair_value IS NULL").all() as
      {id:number; ticker:string; report_date:string; file_path:string|null}[];
    const update = db.prepare("UPDATE research_reports SET fair_value=?, margin_of_safety=? WHERE id=?");
    const hasWatchlist = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='watchlist'").get();
    const updateWatchlist = hasWatchlist && db.prepare(`UPDATE watchlist SET intrinsic_value=? WHERE ticker=?
      AND ?=(SELECT id FROM research_reports WHERE ticker=? ORDER BY report_date DESC,id DESC LIMIT 1)`);
    for (const r of rows) {
      const file = legacyFile(root, r.file_path, r.report_date);
      if (!file) continue;
      let fm;
      try { fm = matter(fs.readFileSync(file, "utf8")).data; } catch { continue; }
      if (fm.ticker !== r.ticker || isoDay(fm.reportDate) !== r.report_date || fm.generatedBy !== "sourced-model-v1" ||
          fm.currency !== "AUD" || fm.modelCurrency !== "AUD" || !positive(fm.modelFairValue) || !positive(fm.observedPriceAUD)) continue;
      update.run(fm.modelFairValue, (1 - fm.observedPriceAUD / fm.modelFairValue) * 100, r.id);
      if (updateWatchlist && !fm.commodity) updateWatchlist.run(fm.modelFairValue, r.ticker, r.id, r.ticker);
    }
    db.exec("INSERT INTO valuation_migrations(name) VALUES ('canonical-fair-value')");
  }).immediate();
}

export type Revision = {
  id: string; ticker: string; date: string; created: string; version: string; build: string;
  replay: string | null; markdown: string; sidecar: string | null;
};

export function revisionHashes(markdown: string, sidecar: string | null, replay: string | null) {
  let inputs = sidecar ?? markdown;
  if (replay) {
    const { snapshot, assumptions } = JSON.parse(replay);
    inputs = JSON.stringify([snapshot, assumptions]);
  }
  return { inputHash: hash(inputs), contentHash: hash(JSON.stringify([markdown, sidecar, replay])) };
}

function insertRevision(db: Connection, r: Revision, parent: string | null) {
  const hashes = revisionHashes(r.markdown, r.sidecar, r.replay);
  db.prepare(`INSERT INTO valuation_runs(id,parent_id,ticker,report_date,created_at,model_version,build_hash,
    input_hash,content_hash,replay_json,markdown,sidecar_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    r.id, parent, r.ticker, r.date, r.created, r.version, r.build,
    hashes.inputHash, hashes.contentHash,
    r.replay, r.markdown, r.sidecar);
}

export function queueReportExport(db: Connection, name: string, runId: string | null) {
  db.prepare(`INSERT INTO report_exports(relative_path,run_id) VALUES (?,?)
    ON CONFLICT(relative_path) DO UPDATE SET run_id=excluded.run_id`).run(name, runId);
}

/** Capture the old same-day document before the first switch to revisioned publishing. */
function importPrevious(db: Connection, filename: string, revision: Revision, predecessor: string | null): string | null {
  if (!fs.existsSync(filename)) return null;
  const markdown = fs.readFileSync(filename, "utf8");
  const fm = matter(markdown).data;
  if (fm.ticker !== revision.ticker || isoDay(fm.reportDate ?? fm.date) !== revision.date) {
    throw Error("Existing report identity disagrees with the replacement");
  }
  const sidePath = filename.replace(/\.md$/, ".valuation.json");
  const sidecar = fs.existsSync(sidePath) ? fs.readFileSync(sidePath, "utf8") : null;
  const archived = {...revision, id: randomUUID(), version: String(fm.modelVersion ?? fm.generatedBy ?? "legacy"),
    build: "legacy-unrecorded", replay: null, markdown, sidecar};
  insertRevision(db, archived, predecessor);
  return archived.id;
}

export function commitRevision(db: Connection, root: string, filename: string, revision: Revision, saveMetadata: () => void, source?: Record<string,string>) {
  const name = exportName(root, filename);
  db.transaction(() => {
    const current = db.prepare("SELECT valuation_run_id AS id FROM research_reports WHERE ticker=? AND report_date=? ORDER BY research_reports.id DESC LIMIT 1")
      .get(revision.ticker, revision.date) as {id:string|null}|undefined;
    const predecessor = db.prepare("SELECT id FROM valuation_runs WHERE ticker=? AND report_date<? ORDER BY report_date DESC,created_at DESC,rowid DESC LIMIT 1")
      .pluck().get(revision.ticker,revision.date) as string | undefined;
    const parent = current?.id ?? importPrevious(db, filename, revision, predecessor ?? null) ?? predecessor ?? null;
    if (source && !db.prepare("SELECT 1 FROM valuation_builds WHERE hash=?").get(revision.build)) {
      const compressed = gzipSync(JSON.stringify(source)).toString("base64");
      db.prepare("INSERT INTO valuation_builds(hash,source_gzip) VALUES (?,?)").run(revision.build,compressed);
    }
    insertRevision(db, revision, parent);
    saveMetadata();
    queueReportExport(db, name, revision.id);
  }).immediate();
}

function writeExport(filename: string, content: string | null) {
  if (content === null) { fs.rmSync(filename, {force:true}); return; }
  fs.mkdirSync(path.dirname(filename), {recursive:true});
  const temp = filename + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, content, { flag: "wx" });
    fs.renameSync(temp, filename);
  } finally { fs.rmSync(temp, {force:true}); }
}

/** Recreate missing exports from the current immutable revision, including after a restore. */
export function repairMissingExports(db: Connection, root: string, ticker?: string) {
  if (db.inTransaction) return;
  const select = `SELECT r.ticker, r.report_date, r.file_path, v.sidecar_json IS NOT NULL AS needs_sidecar
    FROM research_reports AS r JOIN valuation_runs AS v ON r.valuation_run_id=v.id`;
  const rows = (ticker ? db.prepare(select + " WHERE r.ticker=?").all(ticker) : db.prepare(select).all()) as {
    ticker: string; report_date: string; file_path: string; needs_sidecar: number;
  }[];
  for (const r of rows) {
    const file = path.join(root, path.basename(path.dirname(r.file_path)), r.report_date + ".md");
    if (fs.existsSync(file) && (!r.needs_sidecar || fs.existsSync(file.replace(/\.md$/, ".valuation.json")))) continue;
    const name = exportName(root, file);
    // A newer publication can commit between the filesystem check and this write.
    // Select the current pointer atomically to avoid restoring an outdated revision.
    db.prepare(`INSERT INTO report_exports(relative_path,run_id)
      SELECT ?,valuation_run_id FROM research_reports WHERE ticker=? AND report_date=? AND valuation_run_id IS NOT NULL
      ON CONFLICT(relative_path) DO UPDATE SET run_id=excluded.run_id`).run(name, r.ticker, r.report_date);
  }
  recoverReportExports(db, root);
}

/** A killed exporter leaves the queue entry committed. The next reader repeats both writes. */
export function recoverReportExports(db: Connection, root: string) {
  if (db.inTransaction || !db.prepare("SELECT 1 FROM report_exports LIMIT 1").get()) return;
  db.transaction(() => {
    const jobs = db.prepare(`SELECT e.relative_path, e.run_id, v.markdown, v.sidecar_json, v.content_hash, v.replay_json
      FROM report_exports e LEFT JOIN valuation_runs v ON v.id=e.run_id`).all() as {
        relative_path:string; run_id:string|null; markdown:string|null; sidecar_json:string|null; content_hash:string|null; replay_json:string|null
      }[];
    const done = db.prepare("DELETE FROM report_exports WHERE relative_path=?");
    for (const job of jobs) {
      const file = path.join(root, job.relative_path);
      if (exportName(root, file) !== job.relative_path) throw Error("Invalid queued export");
      if (job.run_id && (job.markdown == null || revisionHashes(job.markdown, job.sidecar_json, job.replay_json).contentHash !== job.content_hash)) {
        throw Error("Saved valuation revision failed its content checksum");
      }
      writeExport(file, job.markdown);
      writeExport(file.replace(/\.md$/, ".valuation.json"), job.sidecar_json);
      done.run(job.relative_path);
    }
  }).immediate();
}
