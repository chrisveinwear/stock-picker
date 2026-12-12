/**
 * Company reports refresh.
 *
 * For each due ticker in data/filings-sources.json: read its investor-centre pages, download
 * report PDFs not seen before to data/filings/<CODE>/, extract the sector KPIs and statutory
 * figures with the AI gateway (each figure must quote the line it came from), and flag
 * statutory figures that disagree with Yahoo by more than 2%. Review them on /filings.
 *
 * Run from the web/ directory:
 *   node --import tsx scripts/refresh-filings.ts                 # due tickers
 *   node --import tsx scripts/refresh-filings.ts --all           # every ticker now
 *   node --import tsx scripts/refresh-filings.ts --ticker CBA.AX # one ticker (repeatable)
 *   node --import tsx scripts/refresh-filings.ts --no-discover   # only extract PDFs already downloaded
 *   node --import tsx scripts/refresh-filings.ts --add-file ~/Downloads/report.pdf --ticker BHP.AX \
 *       --type quarterly-report --title "BHP Operational Review Sep 2026" [--url https://…]
 *                                                               # register a PDF saved by hand
 *
 * Progress and failures go to data/filings-refresh-status.json; a page that cannot be read or
 * lists no reports fails that ticker, which shows on Refresh Status and the banner.
 */
import "@/lib/load-env";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDb } from "@/db";
import { acquireJobLock } from "@/lib/job-lock";
import { writeJobStatus } from "@/lib/job-status";
import { PoliteClient } from "@/lib/filings/http";
import { runTicker, type TickerOutcome } from "@/lib/filings/pipeline";
import { DOCUMENT_TYPES, isDue, loadRegistry, type DocumentType } from "@/lib/filings/sources";
import { documentBySha, documentByUrl, insertDocument, sourceChecks } from "@/lib/filings/store";
import { ensureFilingsSchema } from "@/lib/filings/schema";
import { getFinancialTimeSeries } from "@/lib/yahoo-finance";
import { documentFileName } from "@/lib/filings/discover";

function log(...parts: unknown[]) {
  console.log(`[refresh-filings ${new Date().toISOString()}]`, ...parts);
}

const startedAt = new Date().toISOString();
const results: Record<string, { error?: string | null }> = {};

function saveStatus(running: string | null, fatal?: string) {
  writeJobStatus("filings", { startedAt, finishedAt: running ? null : new Date().toISOString(), running, fatal: fatal ?? null, results });
}

function args() {
  const argv = process.argv.slice(2);
  const values = (flag: string) => argv.flatMap((a, i) => a === flag && argv[i + 1] ? [argv[i + 1]] : []);
  return {
    all: argv.includes("--all"), discover: !argv.includes("--no-discover"),
    tickers: values("--ticker").map(t => t.toUpperCase().endsWith(".AX") ? t.toUpperCase() : `${t.toUpperCase()}.AX`),
    addFile: values("--add-file")[0], type: values("--type")[0], title: values("--title")[0], url: values("--url")[0],
  };
}

/** Register a PDF the owner saved by hand (for sites that refuse automated downloads). */
function addFile(db: ReturnType<typeof getDb>["$client"], ticker: string, file: string, type: string, title: string, url?: string) {
  if (!DOCUMENT_TYPES.includes(type as DocumentType)) throw new Error(`--type must be one of ${DOCUMENT_TYPES.join(", ")}`);
  const bytes = fs.readFileSync(file);
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error(`${file} is not a PDF`);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (documentBySha(db, ticker, sha256)) { log(`${file} is already registered for ${ticker}`); return; }
  const address = url ?? `file:${path.basename(file)}#${sha256.slice(0, 12)}`;
  if (documentByUrl(db, address)) { log(`${address} is already registered`); return; }
  const fetchedAt = new Date().toISOString();
  const rel = path.join("data", "filings", ticker.replace(/\.AX$/, ""), documentFileName(fetchedAt.slice(0, 10), title, file));
  fs.mkdirSync(path.dirname(rel), { recursive: true });
  fs.copyFileSync(file, rel);
  insertDocument(db, { ticker, url: address, title, documentType: type, period: null, sourcePage: "added by hand", fetchedAt, sha256,
    filePath: rel, bytes: bytes.length, status: "downloaded" });
  log(`registered ${rel}`);
}

async function main() {
  const lock = await acquireJobLock("refresh-filings", { log });
  try {
    saveStatus("Reading the source registry");
    const opts = args();
    const registry = loadRegistry();
    const db = getDb().$client;
    ensureFilingsSchema(db);

    if (opts.addFile) {
      if (opts.tickers.length !== 1 || !opts.type || !opts.title) throw new Error("--add-file needs one --ticker, --type and --title");
      addFile(db, opts.tickers[0], opts.addFile, opts.type, opts.title, opts.url);
    }

    const checks = sourceChecks(db);
    const now = new Date();
    const sources = registry.sources.filter(s => opts.tickers.length ? opts.tickers.includes(s.ticker)
      : opts.all || !opts.discover || isDue(s, checks.get(s.ticker) ?? null, now));
    const unknown = opts.tickers.filter(t => !registry.sources.some(s => s.ticker === t));
    for (const t of unknown) results[t] = { error: "Not in data/filings-sources.json" };
    log(`${sources.length} of ${registry.sources.length} source(s) to check${opts.discover ? "" : " (extraction only)"}`);

    const client = new PoliteClient(path.join("data", "filings", "http-cache.json"));
    const outcomes: TickerOutcome[] = [];
    for (const source of sources) {
      saveStatus(`${source.ticker}: ${opts.discover ? "checking reports" : "extracting"}`);
      try {
        const outcome = await runTicker(source, {
          db, client, root: process.cwd(), now: () => new Date(), log,
          providerHistory: ticker => getFinancialTimeSeries(ticker),
        }, { discover: opts.discover });
        outcomes.push(outcome);
        results[source.ticker] = { error: outcome.errors.length ? outcome.errors.join(" · ") : null };
        log(`${source.ticker}: ${outcome.discovery.ok ? `${outcome.discovery.links} link(s)` : "discovery failed"}, ` +
          `${outcome.downloaded.length} new, ${outcome.extracted.length} extracted, ${outcome.flagged} flagged`);
      } catch (error) {
        results[source.ticker] = { error: error instanceof Error ? error.message : String(error) };
      }
      client.save();
    }
    saveStatus(null);
    const failed = Object.entries(results).filter(([, r]) => r.error);
    for (const [ticker, r] of failed) log(`  ! ${ticker}: ${r.error}`);
    if (failed.length) process.exitCode = 1;
    log(`done. ${client.requests} request(s).`);
  } catch (error) {
    saveStatus(null, error instanceof Error ? error.message : String(error));
    throw error;
  } finally {
    lock.release();
  }
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  error => { console.error(error); process.exit(1); },
);
