/**
 * Reads and writes for the filing tables. Every function takes the SQLite client so tests can
 * use an in-memory database; callers in the app pass getDb().$client.
 */
import type Database from "better-sqlite3";
import { ensureFilingsSchema } from "./schema";
import type { ExtractedFact } from "./extract";

export type FactStatus = "auto" | "confirmed" | "rejected";

export type FilingDocumentRow = {
  id: number; ticker: string; url: string; title: string; documentType: string; period: string | null;
  sourcePage: string | null; fetchedAt: string; sha256: string; filePath: string; bytes: number; pages: number | null;
  status: "downloaded" | "parsed" | "extracted" | "failed"; error: string | null; extractedAt: string | null;
};

export type FilingFactRow = {
  id: number; ticker: string; period: string; periodEnd: string | null; periodType: string | null; metric: string; label: string;
  value: number; unit: string; scale: number; documentId: number; page: number; quote: string; extractedAt: string;
  model: string | null; status: FactStatus; flag: string | null; reviewedAt: string | null;
};

export type SourceCheckRow = {
  ticker: string; checkedAt: string; ok: boolean; error: string | null; linksFound: number; newDocuments: number;
  detail: { url: string; ok: boolean; links: number; error?: string }[];
};

const DOC_COLUMNS = `id, ticker, url, title, document_type AS documentType, period, source_page AS sourcePage, fetched_at AS fetchedAt,
  sha256, file_path AS filePath, bytes, pages, status, error, extracted_at AS extractedAt`;
const FACT_COLUMNS = `f.id, f.ticker, f.period, f.period_end AS periodEnd, f.period_type AS periodType, f.metric, f.label, f.value, f.unit,
  f.scale, f.document_id AS documentId, f.page, f.quote, f.extracted_at AS extractedAt, f.model, f.status, f.flag, f.reviewed_at AS reviewedAt`;

export function recordSourceCheck(db: Database.Database, check: SourceCheckRow) {
  ensureFilingsSchema(db);
  db.prepare(`INSERT INTO filing_source_checks (ticker, checked_at, ok, error, links_found, new_documents, detail)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(ticker) DO UPDATE SET checked_at = excluded.checked_at, ok = excluded.ok,
    error = excluded.error, links_found = excluded.links_found, new_documents = excluded.new_documents, detail = excluded.detail`)
    .run(check.ticker, check.checkedAt, check.ok ? 1 : 0, check.error, check.linksFound, check.newDocuments, JSON.stringify(check.detail));
}

export function sourceChecks(db: Database.Database): Map<string, SourceCheckRow> {
  ensureFilingsSchema(db);
  const rows = db.prepare(`SELECT ticker, checked_at AS checkedAt, ok, error, links_found AS linksFound, new_documents AS newDocuments, detail
    FROM filing_source_checks`).all() as (Omit<SourceCheckRow, "ok" | "detail"> & { ok: number; detail: string | null })[];
  return new Map(rows.map(r => [r.ticker, { ...r, ok: !!r.ok, detail: r.detail ? JSON.parse(r.detail) : [] }]));
}

export function documentByUrl(db: Database.Database, url: string): FilingDocumentRow | null {
  ensureFilingsSchema(db);
  return (db.prepare(`SELECT ${DOC_COLUMNS} FROM filing_documents WHERE url = ?`).get(url) as FilingDocumentRow | undefined) ?? null;
}

export function documentBySha(db: Database.Database, ticker: string, sha256: string): FilingDocumentRow | null {
  ensureFilingsSchema(db);
  return (db.prepare(`SELECT ${DOC_COLUMNS} FROM filing_documents WHERE ticker = ? AND sha256 = ?`).get(ticker, sha256) as FilingDocumentRow | undefined) ?? null;
}

export function insertDocument(db: Database.Database, doc: Omit<FilingDocumentRow, "id" | "error" | "extractedAt" | "pages"> & { pages?: number | null }): number {
  ensureFilingsSchema(db);
  const info = db.prepare(`INSERT INTO filing_documents (ticker, url, title, document_type, period, source_page, fetched_at, sha256, file_path, bytes, pages, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(doc.ticker, doc.url, doc.title, doc.documentType, doc.period, doc.sourcePage, doc.fetchedAt, doc.sha256, doc.filePath, doc.bytes, doc.pages ?? null, doc.status);
  return Number(info.lastInsertRowid);
}

export function updateDocument(db: Database.Database, id: number, patch: Partial<Pick<FilingDocumentRow, "status" | "error" | "pages" | "extractedAt">>) {
  ensureFilingsSchema(db);
  const sets: string[] = [], values: unknown[] = [];
  const columns: Record<string, string> = { status: "status", error: "error", pages: "pages", extractedAt: "extracted_at" };
  for (const [key, value] of Object.entries(patch)) { sets.push(`${columns[key]} = ?`); values.push(value); }
  if (sets.length) db.prepare(`UPDATE filing_documents SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
}

/** Documents waiting for text extraction or figure extraction (failed ones are retried). */
export function pendingDocuments(db: Database.Database, ticker: string): FilingDocumentRow[] {
  ensureFilingsSchema(db);
  return db.prepare(`SELECT ${DOC_COLUMNS} FROM filing_documents WHERE ticker = ? AND status != 'extracted' ORDER BY fetched_at`).all(ticker) as FilingDocumentRow[];
}

export function listDocuments(db: Database.Database, ticker?: string): FilingDocumentRow[] {
  ensureFilingsSchema(db);
  return (ticker
    ? db.prepare(`SELECT ${DOC_COLUMNS} FROM filing_documents WHERE ticker = ? ORDER BY fetched_at DESC`).all(ticker)
    : db.prepare(`SELECT ${DOC_COLUMNS} FROM filing_documents ORDER BY ticker, fetched_at DESC`).all()) as FilingDocumentRow[];
}

/**
 * Store a document's figures. A re-extraction replaces machine-read figures but never a
 * figure the owner has confirmed or rejected.
 */
export function saveFacts(db: Database.Database, p: { ticker: string; documentId: number; facts: ExtractedFact[]; model: string | null; at: string }) {
  ensureFilingsSchema(db);
  const insert = db.prepare(`INSERT INTO filing_facts (ticker, period, period_end, period_type, metric, label, value, unit, scale, document_id, page, quote, extracted_at, model, status)
    VALUES (@ticker, @period, @periodEnd, @periodType, @metric, @label, @value, @unit, @scale, @documentId, @page, @quote, @at, @model, 'auto')
    ON CONFLICT(document_id, metric, label, period) DO UPDATE SET period_end = excluded.period_end, period_type = excluded.period_type,
      value = excluded.value, unit = excluded.unit, scale = excluded.scale, page = excluded.page, quote = excluded.quote,
      extracted_at = excluded.extracted_at, model = excluded.model, flag = NULL
    WHERE filing_facts.status = 'auto'`);
  db.transaction(() => {
    for (const f of p.facts) insert.run({ ...f, ticker: p.ticker, documentId: p.documentId, model: p.model, at: p.at });
  })();
}

export function listFacts(db: Database.Database, filter: { ticker?: string; documentId?: number; statuses?: FactStatus[] } = {}): (FilingFactRow & { documentTitle: string; documentUrl: string; documentType: string })[] {
  ensureFilingsSchema(db);
  const where: string[] = [], values: unknown[] = [];
  if (filter.ticker) { where.push("f.ticker = ?"); values.push(filter.ticker); }
  if (filter.documentId != null) { where.push("f.document_id = ?"); values.push(filter.documentId); }
  if (filter.statuses?.length) { where.push(`f.status IN (${filter.statuses.map(() => "?").join(", ")})`); values.push(...filter.statuses); }
  return db.prepare(`SELECT ${FACT_COLUMNS}, d.title AS documentTitle, d.url AS documentUrl, d.document_type AS documentType
    FROM filing_facts f JOIN filing_documents d ON d.id = f.document_id
    ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ORDER BY f.ticker, COALESCE(f.period_end, '') DESC, f.metric, f.label`).all(...values) as (FilingFactRow & { documentTitle: string; documentUrl: string; documentType: string })[];
}

export function setFactStatus(db: Database.Database, id: number, status: FactStatus, at = new Date().toISOString()): boolean {
  ensureFilingsSchema(db);
  return db.prepare(`UPDATE filing_facts SET status = ?, reviewed_at = ? WHERE id = ?`).run(status, status === "auto" ? null : at, id).changes > 0;
}

export function setFactFlag(db: Database.Database, id: number, flag: string | null) {
  ensureFilingsSchema(db);
  db.prepare(`UPDATE filing_facts SET flag = ? WHERE id = ?`).run(flag, id);
}
