/**
 * One ticker through the pipeline: check its investor pages for report links, download new PDFs,
 * read their text, extract figures, and cross-check statutory figures against Yahoo.
 * The network, the AI gateway and the provider are injected so every step runs in tests.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { discoverLinks, documentFileName, followLinks, type LinkCandidate } from "./discover";
import { extractFacts, type ExtractionResult } from "./extract";
import { crossCheckFact } from "./crosscheck";
import type { PoliteClient } from "./http";
import { pdfPages } from "./pdf-text";
import type { FilingSource } from "./sources";
import {
  documentBySha, documentByUrl, insertDocument, listFacts, pendingDocuments, recordSourceCheck, saveFacts, setFactFlag,
  updateDocument, type SourceCheckRow,
} from "./store";
import type { FinancialYear } from "../yahoo-finance";

/** New documents downloaded per ticker per run, newest first, so a first run does not pull an archive. */
export const MAX_NEW_PER_RUN = 4;
/** Reports for periods older than this many years are not downloaded. */
export const MAX_AGE_YEARS = 2;

export type PipelineDeps = {
  db: Database.Database;
  client: Pick<PoliteClient, "page" | "pdf">;
  /** web/ directory; PDFs go under data/filings/<CODE>/. */
  root: string;
  now: () => Date;
  extract?: (p: Parameters<typeof extractFacts>[0]) => Promise<ExtractionResult>;
  readPages?: (bytes: Uint8Array) => Promise<string[]>;
  /** Yahoo annual statements for the cross-check; may throw. */
  providerHistory?: (ticker: string) => Promise<FinancialYear[]>;
  log?: (message: string) => void;
};

export type TickerOutcome = {
  ticker: string;
  discovery: { ok: boolean; links: number; error: string | null };
  downloaded: { title: string; url: string }[];
  extracted: { documentId: number; title: string; accepted: number; rejected: number; error?: string }[];
  flagged: number;
  errors: string[];
};

const periodYear = (c: LinkCandidate) => Number(/(20\d{2})/.exec(c.period ?? "")?.[1] ?? NaN);

/** Check every page of a source. Discovery fails when a page cannot be read or no report link is found at all. */
export async function discover(source: FilingSource, deps: PipelineDeps): Promise<{ candidates: (LinkCandidate & { sourcePage: string })[]; check: SourceCheckRow }> {
  const detail: SourceCheckRow["detail"] = [];
  const candidates = new Map<string, LinkCandidate & { sourcePage: string }>();
  for (const page of source.pages) {
    const urls = [page.url];
    try {
      const { html } = await deps.client.page(page.url);
      const found = discoverLinks(html, page, source);
      for (const c of found) if (!candidates.has(c.url)) candidates.set(c.url, { ...c, sourcePage: page.url });
      if (page.follow) {
        for (const sub of followLinks(html, page)) {
          urls.push(sub);
          try {
            const { html: subHtml } = await deps.client.page(sub);
            for (const c of discoverLinks(subHtml, { ...page, url: sub }, source)) if (!candidates.has(c.url)) candidates.set(c.url, { ...c, sourcePage: sub });
          } catch (error) {
            detail.push({ url: sub, ok: false, links: 0, error: message(error) });
          }
        }
      }
      detail.push({ url: page.url, ok: true, links: [...candidates.values()].filter(c => urls.includes(c.sourcePage)).length });
    } catch (error) {
      detail.push({ url: page.url, ok: false, links: 0, error: message(error) });
    }
  }
  const failedPages = detail.filter(d => !d.ok && source.pages.some(p => p.url === d.url));
  const error = failedPages.length ? failedPages.map(d => d.error).join("; ")
    : !candidates.size ? `No report links found on ${source.pages.map(p => p.url).join(", ")}. The page layout may have changed, or the links load by script.`
    : null;
  const check: SourceCheckRow = {
    ticker: source.ticker, checkedAt: deps.now().toISOString(), ok: !error, error, linksFound: candidates.size, newDocuments: 0, detail,
  };
  return { candidates: [...candidates.values()], check };
}

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const code = (ticker: string) => ticker.replace(/\.AX$/, "");

/** Download candidates not seen before. A URL already in the table is never fetched again. */
export async function downloadNew(source: FilingSource, candidates: (LinkCandidate & { sourcePage: string })[], deps: PipelineDeps) {
  const downloaded: TickerOutcome["downloaded"] = [], errors: string[] = [];
  const thisYear = deps.now().getUTCFullYear();
  const fresh = candidates.filter(c => !documentByUrl(deps.db, c.url) && !(periodYear(c) < thisYear - MAX_AGE_YEARS));
  for (const c of fresh.slice(0, MAX_NEW_PER_RUN)) {
    try {
      const { bytes } = await deps.client.pdf(c.url);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const fetchedAt = deps.now().toISOString();
      const same = documentBySha(deps.db, source.ticker, sha256);
      if (same) {
        // The same file under another address: remember the address so it is not fetched again.
        insertDocument(deps.db, { ticker: source.ticker, url: c.url, title: c.title, documentType: c.documentType, period: c.period,
          sourcePage: c.sourcePage, fetchedAt, sha256, filePath: same.filePath, bytes: bytes.length, status: "extracted" });
        continue;
      }
      const dir = path.join("data", "filings", code(source.ticker));
      let file = path.join(dir, documentFileName(fetchedAt.slice(0, 10), c.title, c.url));
      for (let n = 2; fs.existsSync(path.join(deps.root, file)); n++) file = file.replace(/(-\d+)?\.pdf$/, `-${n}.pdf`);
      fs.mkdirSync(path.join(deps.root, dir), { recursive: true });
      fs.writeFileSync(path.join(deps.root, file + ".tmp"), bytes);
      fs.renameSync(path.join(deps.root, file + ".tmp"), path.join(deps.root, file));
      insertDocument(deps.db, { ticker: source.ticker, url: c.url, title: c.title, documentType: c.documentType, period: c.period,
        sourcePage: c.sourcePage, fetchedAt, sha256, filePath: file, bytes: bytes.length, status: "downloaded" });
      downloaded.push({ title: c.title, url: c.url });
      deps.log?.(`${source.ticker}: downloaded ${c.title}`);
    } catch (error) {
      errors.push(`${c.title}: ${message(error)}`);
    }
  }
  if (fresh.length > MAX_NEW_PER_RUN) deps.log?.(`${source.ticker}: ${fresh.length - MAX_NEW_PER_RUN} more new document(s) left for the next run`);
  return { downloaded, errors };
}

/** Read and extract every document not yet extracted (failed ones are retried). */
export async function extractPending(source: FilingSource, deps: PipelineDeps) {
  const extracted: TickerOutcome["extracted"] = [];
  const readPages = deps.readPages ?? pdfPages;
  const extract = deps.extract ?? (p => extractFacts(p));
  for (const doc of pendingDocuments(deps.db, source.ticker)) {
    try {
      const pages = await readPages(fs.readFileSync(path.join(deps.root, doc.filePath)));
      updateDocument(deps.db, doc.id, { pages: pages.length, status: "parsed", error: null });
      const result = await extract({ ticker: source.ticker, issuer: source.issuer, title: doc.title, documentType: doc.documentType, schema: source.schema, pages });
      if (result.error) throw new Error(result.error);
      const at = deps.now().toISOString();
      saveFacts(deps.db, { ticker: source.ticker, documentId: doc.id, facts: result.accepted, model: result.model, at });
      updateDocument(deps.db, doc.id, { status: "extracted", extractedAt: at, error: null });
      extracted.push({ documentId: doc.id, title: doc.title, accepted: result.accepted.length, rejected: result.rejected.length });
      deps.log?.(`${source.ticker}: ${doc.title} → ${result.accepted.length} figure(s), ${result.rejected.length} rejected`);
      for (const r of result.rejected) deps.log?.(`  rejected: ${r.reason}`);
    } catch (error) {
      updateDocument(deps.db, doc.id, { status: "failed", error: message(error) });
      extracted.push({ documentId: doc.id, title: doc.title, accepted: 0, rejected: 0, error: message(error) });
    }
  }
  return extracted;
}

/** Flag statutory figures that disagree with Yahoo by more than 2%. Returns how many are flagged. */
export async function crossCheck(ticker: string, deps: PipelineDeps): Promise<{ flagged: number; error?: string }> {
  if (!deps.providerHistory) return { flagged: 0 };
  let history: FinancialYear[];
  try { history = await deps.providerHistory(ticker); } catch (error) { return { flagged: 0, error: `Yahoo cross-check unavailable: ${message(error)}` }; }
  let flagged = 0;
  for (const fact of listFacts(deps.db, { ticker })) {
    const flag = crossCheckFact(fact, history);
    if (flag !== fact.flag) setFactFlag(deps.db, fact.id, flag);
    if (flag) flagged++;
  }
  return { flagged };
}

export async function runTicker(source: FilingSource, deps: PipelineDeps, opts: { discover: boolean } = { discover: true }): Promise<TickerOutcome> {
  const outcome: TickerOutcome = { ticker: source.ticker, discovery: { ok: true, links: 0, error: null }, downloaded: [], extracted: [], flagged: 0, errors: [] };
  if (opts.discover) {
    const { candidates, check } = await discover(source, deps);
    outcome.discovery = { ok: check.ok, links: check.linksFound, error: check.error };
    if (check.error) outcome.errors.push(`Discovery: ${check.error}`);
    const { downloaded, errors } = await downloadNew(source, candidates, deps);
    check.newDocuments = downloaded.length;
    recordSourceCheck(deps.db, check);
    outcome.downloaded = downloaded;
    outcome.errors.push(...errors.map(e => `Download: ${e}`));
  }
  outcome.extracted = await extractPending(source, deps);
  outcome.errors.push(...outcome.extracted.filter(e => e.error).map(e => `Extraction of ${e.title}: ${e.error}`));
  const cross = await crossCheck(source.ticker, deps);
  outcome.flagged = cross.flagged;
  if (cross.error) deps.log?.(`${source.ticker}: ${cross.error}`);
  return outcome;
}
