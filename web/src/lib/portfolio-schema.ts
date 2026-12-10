import { getTableColumns, getTableName, type Table } from "drizzle-orm";
import type { Db } from "@/db";
import { closedPositions, holdingFacts, portfolioCashFlows, priceMarketTimes } from "@/db/schema";

// Tables added for portfolio reporting. They are created on first use so an
// existing database needs no manual migration step.
const TABLES: { table: Table; unique?: string }[] = [
  { table: holdingFacts, unique: "ticker, account" },
  { table: closedPositions },
  { table: portfolioCashFlows, unique: "external_id" },
  { table: priceMarketTimes },
];

export function createTableSql(table: Table, unique?: string): string {
  const columns = Object.values(getTableColumns(table)).map(c => {
    const key = c.primary ? (c.getSQLType() === "integer" ? " PRIMARY KEY AUTOINCREMENT" : " PRIMARY KEY") : "";
    return `${c.name} ${c.getSQLType()}${key}${c.notNull && !c.primary ? " NOT NULL" : ""}`;
  });
  if (unique) columns.push(`UNIQUE (${unique})`);
  return `CREATE TABLE IF NOT EXISTS ${getTableName(table)} (${columns.join(", ")})`;
}

const ready = new WeakSet<object>();

/** Idempotent. Adds any column that a later version of the schema introduced. */
export function ensurePortfolioSchema(db: Db) {
  const client = db.$client;
  if (ready.has(client)) return;
  for (const { table, unique } of TABLES) {
    client.exec(createTableSql(table, unique));
    const existing = new Set((client.prepare(`PRAGMA table_info(${getTableName(table)})`).all() as { name: string }[]).map(c => c.name));
    for (const c of Object.values(getTableColumns(table))) {
      if (!existing.has(c.name)) client.exec(`ALTER TABLE ${getTableName(table)} ADD COLUMN ${c.name} ${c.getSQLType()}`);
    }
  }
  ready.add(client);
}
