/**
 * One row per model attempt in `ai_calls`: which job, which model, tokens,
 * cost, time and outcome. Also the source of today's spend for the daily cap.
 */
import type Database from "better-sqlite3";
import type { FailureClass } from "./errors";
import type { Role, Transport } from "./models";

export type CallRecord = {
  role: Role;
  profileId: string;
  transport: Transport;
  ticker?: string | null;
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
  costUsd: number;
  latencyMs: number;
  outcome: "ok" | "failed";
  failureClass?: FailureClass | null;
  error?: string | null;
};

export type CallRow = CallRecord & { id: number; ts: string };

export interface CallLog {
  record(call: CallRecord): number | null;
  spendSince(isoTimestamp: string): number;
}

const ready = new WeakSet<Database.Database>();

export function ensureCallLogTable(db: Database.Database) {
  if (ready.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS ai_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    role TEXT NOT NULL,
    profile_id TEXT NOT NULL,
    transport TEXT NOT NULL,
    ticker TEXT,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    estimated INTEGER NOT NULL DEFAULT 1,
    cost_usd REAL NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    outcome TEXT NOT NULL,
    failure_class TEXT,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS ai_calls_ts ON ai_calls(ts);`);
  ready.add(db);
}

export function sqliteCallLog(db: Database.Database): CallLog {
  ensureCallLogTable(db);
  const insert = db.prepare(`INSERT INTO ai_calls
    (role, profile_id, transport, ticker, input_tokens, output_tokens, estimated, cost_usd, latency_ms, outcome, failure_class, error)
    VALUES (@role, @profileId, @transport, @ticker, @inputTokens, @outputTokens, @estimated, @costUsd, @latencyMs, @outcome, @failureClass, @error)`);
  const spend = db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM ai_calls WHERE ts >= ?");
  return {
    record(call) {
      const info = insert.run({
        ...call, ticker: call.ticker ?? null, estimated: call.estimated ? 1 : 0,
        failureClass: call.failureClass ?? null, error: call.error ? call.error.slice(0, 500) : null,
      });
      return Number(info.lastInsertRowid);
    },
    spendSince(iso) {
      return (spend.get(iso) as { total: number }).total;
    },
  };
}

export function recentCalls(db: Database.Database, limit = 50): CallRow[] {
  ensureCallLogTable(db);
  return (db.prepare(`SELECT id, ts, role, profile_id AS profileId, transport, ticker, input_tokens AS inputTokens,
      output_tokens AS outputTokens, estimated, cost_usd AS costUsd, latency_ms AS latencyMs, outcome,
      failure_class AS failureClass, error FROM ai_calls ORDER BY id DESC LIMIT ?`).all(limit) as (Omit<CallRow, "estimated"> & { estimated: number })[])
    .map(r => ({ ...r, estimated: Boolean(r.estimated) }));
}

/** Local midnight, as an ISO timestamp, for "today's spend". */
export function startOfToday(now = new Date()): string {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

let defaultLog: CallLog | null = null;
/** The app database's call log, opened on first use. Never throws: logging must not break a call. */
export async function appCallLog(): Promise<CallLog | null> {
  if (defaultLog) return defaultLog;
  // Unit tests must never write to the real database.
  if (process.env.NODE_ENV === "test" || process.env.VITEST) return null;
  try {
    const { getDb } = await import("@/db");
    defaultLog = sqliteCallLog(getDb().$client);
    return defaultLog;
  } catch (error) {
    console.error("[ai] call log unavailable:", error instanceof Error ? error.message : error);
    return null;
  }
}
