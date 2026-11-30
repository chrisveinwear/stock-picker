import { drizzle } from "drizzle-orm/better-sqlite3";
import Database from "better-sqlite3";
import * as schema from "./schema";
import path from "path";
import { initialiseReportArchive, recoverReportExports, repairMissingExports } from "./report-archive";

// Singleton pattern — avoids multiple connections on Next.js hot reload
const DB_PATH = path.join(process.cwd(), "data", "stock-picker.db");

let db: ReturnType<typeof drizzle>;
const reportsRoot = path.join(process.cwd(), "reports");

function getDb(reportRead?: { ticker?: string }) {
  if (!db) {
    const sqlite = new Database(DB_PATH);
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");
    initialiseReportArchive(sqlite, reportsRoot);
    db = drizzle(sqlite, { schema });
  }
  recoverReportExports(db.$client, reportsRoot);
  if (reportRead) repairMissingExports(db.$client, reportsRoot, reportRead.ticker);
  return db;
}

export { getDb };
export type Db = ReturnType<typeof getDb>;
