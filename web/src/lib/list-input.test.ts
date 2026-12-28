import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { getTableColumns, getTableName, type Table } from "drizzle-orm";
import type { NextRequest } from "next/server";
import * as schema from "@/db/schema";
import { normaliseTicker, parseNewPick, parseNewWatchlistEntry, parsePickUpdate } from "./list-input";
import { POST as postPick } from "@/app/api/picks/route";
import { PATCH as patchPick } from "@/app/api/picks/[id]/route";
import { POST as postWatch } from "@/app/api/watchlist/route";

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle<typeof schema>>;
vi.mock("@/db", () => ({ getDb: () => db }));
vi.mock("@/lib/research-alerts", () => ({ getResearchAlerts: async () => [] }));

function createTable(table: Table, extra = "") {
  const columns = Object.values(getTableColumns(table)).map((c) =>
    `${c.name} ${c.getSQLType()}${c.primary ? " PRIMARY KEY AUTOINCREMENT" : ""}${c.name === "status" ? " DEFAULT 'watching'" : ""}`);
  sqlite.exec(`CREATE TABLE ${getTableName(table)} (${columns.join(", ")}${extra})`);
}
beforeEach(() => {
  sqlite = new Database(":memory:");
  db = drizzle(sqlite, { schema });
  createTable(schema.stockPicks);
  createTable(schema.watchlist, ", UNIQUE (ticker)");
});
afterEach(() => sqlite.close());

const request = (url: string, body: unknown, method = "POST") => new Request(`http://localhost${url}`, {
  method, headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body),
}) as NextRequest;
const error = async (response: Response) => (await response.json()).error as string;

describe("field checks", () => {
  it("normalises tickers and rejects what is not one", () => {
    expect(normaliseTicker(" cba ")).toBe("CBA.AX");
    expect(normaliseTicker("bhp.ax")).toBe("BHP.AX");
    expect(normaliseTicker("AAPL.US")).toBe("AAPL.US");
    for (const bad of ["", "  ", "CBA; DROP TABLE", "A B", "../x", 42, null, undefined, {}, "TOOLONGTICKER"]) {
      expect(normaliseTicker(bad)).toBeNull();
    }
  });

  it("keeps only the fields a pick can have", () => {
    const parsed = parseNewPick({
      ticker: "wow", companyName: " Woolworths ", entryPrice: 31.5, targetPrice: null, thesis: "", status: "bought",
      id: 999, createdAt: "1999-01-01", updatedAt: "1999-01-01", isAdmin: true, __proto__: { polluted: true },
    });
    expect(parsed).toEqual({ ok: true, values: {
      ticker: "WOW.AX", companyName: "Woolworths", entryPrice: 31.5, targetPrice: null, thesis: null, status: "bought",
    } });
  });

  it("explains what is wrong with a pick", () => {
    const message = (body: unknown) => { const r = parseNewPick(body); return r.ok ? null : r.error; };
    expect(message({})).toBe("ticker required");
    expect(message({ ticker: "!!" })).toMatch(/not a valid code/);
    expect(message({ ticker: "CBA", entryPrice: "31.5" })).toBe("entryPrice must be a positive number");
    expect(message({ ticker: "CBA", targetPrice: -1 })).toBe("targetPrice must be a positive number");
    expect(message({ ticker: "CBA", soldPrice: Infinity })).toBe("soldPrice must be a positive number");
    expect(message({ ticker: "CBA", status: "owned" })).toBe("status must be one of watching, bought, sold");
    expect(message({ ticker: "CBA", boughtDate: "9/12/2026" })).toBe("boughtDate must be a date as YYYY-MM-DD");
    expect(message({ ticker: "CBA", thesis: { $ne: null } })).toBe("thesis must be text");
    expect(message({ ticker: "CBA", notes: "x".repeat(5_001) })).toMatch(/at most 5000 characters/);
    expect(message([{ ticker: "CBA" }])).toBe("Request body must be a JSON object");
    expect(message(null)).toBe("Request body must be a JSON object");
  });

  it("accepts a partial update but not an empty one", () => {
    expect(parsePickUpdate({ status: "sold", soldDate: "2026-12-09", soldPrice: 40 })).toEqual({
      ok: true, values: { status: "sold", soldDate: "2026-12-09", soldPrice: 40 },
    });
    expect(parsePickUpdate({ id: 5, updatedAt: "x" })).toEqual({ ok: false, error: "No recognised fields to update" });
    expect(parsePickUpdate({ ticker: "" })).toMatchObject({ ok: false });
  });

  it("checks watchlist fields", () => {
    expect(parseNewWatchlistEntry({ ticker: "csl", marginOfSafetyThreshold: 0.35, alertEnabled: false, addedAt: "x", id: 1 }))
      .toEqual({ ok: true, values: { ticker: "CSL.AX", marginOfSafetyThreshold: 0.35, alertEnabled: false } });
    expect(parseNewWatchlistEntry({ ticker: "csl", marginOfSafetyThreshold: 35 })).toMatchObject({ ok: false, error: expect.stringMatching(/fraction/) });
    expect(parseNewWatchlistEntry({ ticker: "csl", alertEnabled: "yes" })).toEqual({ ok: false, error: "alertEnabled must be true or false" });
    expect(parseNewWatchlistEntry({ ticker: "csl", targetBuyPrice: 0 })).toMatchObject({ ok: false });
  });
});

describe("POST /api/picks", () => {
  it("saves a valid pick and ignores extra fields", async () => {
    const response = await postPick(request("/api/picks", { ticker: "cba", companyName: "CBA", entryPrice: null, id: 77, createdAt: "1999-01-01" }));
    expect(response.status).toBe(200);
    const rows = await db.select().from(schema.stockPicks);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ticker: "CBA.AX", companyName: "CBA", status: "watching" });
    expect(rows[0].id).not.toBe(77);
    expect(rows[0].createdAt).not.toBe("1999-01-01");
  });

  it("answers 400 with a reason for bad input, including a body that is not JSON", async () => {
    const bad = await postPick(request("/api/picks", { ticker: "CBA", entryPrice: "lots" }));
    expect(bad.status).toBe(400);
    expect(await error(bad)).toBe("entryPrice must be a positive number");
    const garbage = await postPick(request("/api/picks", "{ not json"));
    expect(garbage.status).toBe(400);
    expect(await db.select().from(schema.stockPicks)).toEqual([]);
  });

  it("answers 409 for a ticker already picked, but allows a new pick after a sale", async () => {
    expect((await postPick(request("/api/picks", { ticker: "CBA" }))).status).toBe(200);
    const again = await postPick(request("/api/picks", { ticker: "cba.ax" }));
    expect(again.status).toBe(409);
    expect(await error(again)).toBe("CBA.AX is already in your picks");
    await db.update(schema.stockPicks).set({ status: "sold" });
    expect((await postPick(request("/api/picks", { ticker: "CBA" }))).status).toBe(200);
    expect(await db.select().from(schema.stockPicks)).toHaveLength(2);
  });
});

describe("PATCH /api/picks/[id]", () => {
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  it("updates only whitelisted fields", async () => {
    await postPick(request("/api/picks", { ticker: "CBA" }));
    const { id, createdAt } = (await db.select().from(schema.stockPicks).limit(1))[0]!;
    const response = await patchPick(request(`/api/picks/${id}`, { status: "bought", boughtDate: "2026-12-09", id: 500, createdAt: "1999-01-01" }, "PATCH"), params(String(id)));
    expect(response.status).toBe(200);
    expect((await db.select().from(schema.stockPicks).limit(1))[0]).toMatchObject({ id, createdAt, status: "bought", boughtDate: "2026-12-09" });
  });
  it("rejects a bad id or bad fields", async () => {
    expect((await patchPick(request("/api/picks/abc", { status: "sold" }, "PATCH"), params("abc"))).status).toBe(400);
    expect((await patchPick(request("/api/picks/1", { status: "gone" }, "PATCH"), params("1"))).status).toBe(400);
    expect((await patchPick(request("/api/picks/1", {}, "PATCH"), params("1"))).status).toBe(400);
  });
});

describe("POST /api/watchlist", () => {
  it("saves a valid entry and ignores extra fields", async () => {
    const response = await postWatch(request("/api/watchlist", { ticker: "wow", whyWatching: "Cheap", id: 9, addedAt: "1999-01-01" }));
    expect(response.status).toBe(200);
    const row = (await db.select().from(schema.watchlist).limit(1))[0]!;
    expect(row).toMatchObject({ ticker: "WOW.AX", whyWatching: "Cheap" });
    expect(row.id).not.toBe(9);
    expect(row.addedAt).not.toBe("1999-01-01");
  });

  it("answers 409, not 500, for a duplicate ticker", async () => {
    expect((await postWatch(request("/api/watchlist", { ticker: "WOW" }))).status).toBe(200);
    const again = await postWatch(request("/api/watchlist", { ticker: "wow.ax" }));
    expect(again.status).toBe(409);
    expect(await error(again)).toBe("WOW.AX is already on the watchlist");
    expect(await db.select().from(schema.watchlist)).toHaveLength(1);
  });

  it("answers 400 for bad input", async () => {
    expect((await postWatch(request("/api/watchlist", {}))).status).toBe(400);
    expect((await postWatch(request("/api/watchlist", { ticker: "WOW", marginOfSafetyThreshold: 30 }))).status).toBe(400);
    expect((await postWatch(request("/api/watchlist", "nope"))).status).toBe(400);
  });
});
