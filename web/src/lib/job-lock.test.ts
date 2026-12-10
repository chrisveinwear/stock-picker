import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { acquireJobLock } from "./job-lock";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "job-lock-"));
  file = path.join(dir, "data", "refresh-jobs.lock");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const heldBy = (pid: number, since = new Date()) => {
  writeFileSync(file, JSON.stringify({ pid, job: "refresh-due", since: since.toISOString() }));
};

describe("acquireJobLock", () => {
  it("takes a free lock, creating the folder, and removes it on release", async () => {
    const lock = await acquireJobLock("refresh-news", { file });
    expect(lock.locked).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ pid: process.pid, job: "refresh-news" });
    lock.release();
    lock.release(); // harmless twice
    expect(existsSync(file)).toBe(false);
  });

  it("waits for a running job, then takes over when it finishes", async () => {
    const first = await acquireJobLock("refresh-due", { file });
    const messages: string[] = [];
    const second = acquireJobLock("refresh-data", { file, pollMs: 5, log: (m) => messages.push(m) });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(JSON.parse(readFileSync(file, "utf8")).job).toBe("refresh-due");
    first.release();
    const lock = await second;
    expect(lock.locked).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).job).toBe("refresh-data");
    expect(messages).toEqual([expect.stringMatching(/waiting for refresh-due/)]);
    lock.release();
  });

  it("takes over a lock whose process is gone", async () => {
    await acquireJobLock("setup", { file }).then((lock) => lock.release()); // creates the folder
    heldBy(999_999);
    const lock = await acquireJobLock("refresh-data", { file, isAlive: () => false });
    expect(lock.locked).toBe(true);
    lock.release();
  });

  it("takes over a lock that is too old to be real, or unreadable", async () => {
    await acquireJobLock("setup", { file }).then((lock) => lock.release());
    heldBy(process.pid, new Date(Date.now() - 4 * 3_600_000));
    const old = await acquireJobLock("refresh-data", { file, isAlive: () => true });
    expect(old.locked).toBe(true);
    old.release();
    writeFileSync(file, "garbage");
    const unreadable = await acquireJobLock("refresh-data", { file });
    expect(unreadable.locked).toBe(true);
    unreadable.release();
  });

  it("runs without the lock rather than never, and leaves the holder's lock alone", async () => {
    await acquireJobLock("setup", { file }).then((lock) => lock.release());
    heldBy(424_242);
    const lock = await acquireJobLock("refresh-news", { file, isAlive: () => true, maxWaitMs: 20, pollMs: 5 });
    expect(lock.locked).toBe(false);
    lock.release();
    expect(JSON.parse(readFileSync(file, "utf8")).pid).toBe(424_242);
  });
});
