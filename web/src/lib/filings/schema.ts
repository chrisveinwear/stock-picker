/**
 * Filing tables. Created on first use (as portfolio-schema.ts does) so an existing database
 * needs no migration step; kept out of db/schema.ts so this pipeline stays self-contained.
 */
import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { getTableColumns, getTableName, type Table } from "drizzle-orm";
import type Database from "better-sqlite3";
import { createTableSql } from "../portfolio-schema";

/** One downloaded report. The file on disk is data/filings/<TICKER>/<date>-<slug>.pdf. */
export const filingDocuments = sqliteTable("filing_documents", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  url: text("url").notNull(),
  title: text("title").notNull(),
  documentType: text("document_type").notNull(),
  /** Period guessed from the link, e.g. "FY2026"; facts carry the exact period from the document. */
  period: text("period"),
  sourcePage: text("source_page"),
  fetchedAt: text("fetched_at").notNull(),
  sha256: text("sha256").notNull(),
  /** Relative to web/. */
  filePath: text("file_path").notNull(),
  bytes: integer("bytes").notNull(),
  pages: integer("pages"),
  /** downloaded → parsed → extracted, or failed with `error`. */
  status: text("status").notNull(),
  error: text("error"),
  extractedAt: text("extracted_at"),
});

/** One figure read from a document, with the page and the verbatim line it came from. */
export const filingFacts = sqliteTable("filing_facts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ticker: text("ticker").notNull(),
  /** Label as the document states it, e.g. "FY26", "1H27", "Sep-26 quarter". */
  period: text("period").notNull(),
  /** ISO end date of the period, or of the as-at date for balances and ratios. */
  periodEnd: text("period_end"),
  /** "annual" | "half" | "quarter" | "point" (an as-at balance or ratio) | "guidance". */
  periodType: text("period_type"),
  metric: text("metric").notNull(),
  /** Asset, commodity or segment the figure belongs to; "" for the whole company. */
  label: text("label").notNull(),
  /** As printed in the quote, before scaling. */
  value: real("value").notNull(),
  /** Currency code, "%", "x", "years", "date", "t", "oz", "boe" … */
  unit: text("unit").notNull(),
  /** Multiply value by scale for base units (1, 1e3, 1e6, 1e9). */
  scale: real("scale").notNull(),
  documentId: integer("document_id").notNull(),
  page: integer("page").notNull(),
  quote: text("quote").notNull(),
  extractedAt: text("extracted_at").notNull(),
  model: text("model"),
  /** auto (machine read, unreviewed) | confirmed | rejected. Only confirmed figures reach valuations. */
  status: text("status").notNull(),
  /** Cross-check disagreement with Yahoo, e.g. "Yahoo 10,250m (2.4% lower)". */
  flag: text("flag"),
  reviewedAt: text("reviewed_at"),
});

/** The last time each registry entry was checked, and what happened. */
export const filingSourceChecks = sqliteTable("filing_source_checks", {
  ticker: text("ticker").primaryKey(),
  checkedAt: text("checked_at").notNull(),
  ok: integer("ok").notNull(),
  error: text("error"),
  linksFound: integer("links_found").notNull(),
  newDocuments: integer("new_documents").notNull(),
  /** JSON: per page URL, { ok, links, error }. */
  detail: text("detail"),
});

const TABLES: { table: Table; unique?: string }[] = [
  { table: filingDocuments, unique: "url" },
  { table: filingFacts, unique: "document_id, metric, label, period" },
  { table: filingSourceChecks },
];

const ready = new WeakSet<object>();

export function ensureFilingsSchema(client: Database.Database) {
  if (ready.has(client)) return;
  for (const { table, unique } of TABLES) {
    client.exec(createTableSql(table, unique));
    const existing = new Set((client.prepare(`PRAGMA table_info(${getTableName(table)})`).all() as { name: string }[]).map(c => c.name));
    for (const c of Object.values(getTableColumns(table))) {
      if (!existing.has(c.name)) client.exec(`ALTER TABLE ${getTableName(table)} ADD COLUMN ${c.name} ${c.getSQLType()}`);
    }
  }
  client.exec("CREATE INDEX IF NOT EXISTS filing_facts_ticker ON filing_facts (ticker, metric)");
  ready.add(client);
}
