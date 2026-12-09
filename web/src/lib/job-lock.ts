/**
 * One scheduled job at a time.
 *
 * When the Mac wakes, launchd starts every job whose time passed while it
 * slept, all at once. They share the SQLite database, the Yahoo rate limit and
 * the Claude CLI, so each job takes this lock and the rest wait their turn.
 * A lock left by a crashed run (its process is gone, or it is very old) is
 * taken over. A job that waits too long runs anyway: late data beats none.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

type Holder = { pid: number; job: string; since: string };

export type LockOptions = {
  file?: string;
  /** Give up waiting and run unlocked after this long. */
  maxWaitMs?: number;
  /** Treat a lock older than this as abandoned. */
  staleMs?: number;
  pollMs?: number;
  log?: (message: string) => void;
  isAlive?: (pid: number) => boolean;
};

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by someone else
  }
}

function readHolder(file: string): Holder | null {
  try {
    const holder = JSON.parse(readFileSync(file, "utf8"));
    return Number.isInteger(holder?.pid) && typeof holder?.since === "string" ? holder : null;
  } catch {
    return null;
  }
}

/**
 * Take the lock for `job`. Resolves to a release function; `locked` is false
 * when the wait ran out and the job is proceeding without it.
 */
export async function acquireJobLock(job: string, options: LockOptions = {}): Promise<{ locked: boolean; release: () => void }> {
  const file = options.file ?? path.join(process.cwd(), "data", "refresh-jobs.lock");
  const maxWaitMs = options.maxWaitMs ?? 60 * 60_000;
  const staleMs = options.staleMs ?? 3 * 60 * 60_000;
  const pollMs = options.pollMs ?? 15_000;
  const isAlive = options.isAlive ?? processAlive;
  const log = options.log ?? (() => {});
  const deadline = Date.now() + maxWaitMs;
  mkdirSync(path.dirname(file), { recursive: true });

  let announced = false;
  for (;;) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, job, since: new Date().toISOString() } satisfies Holder), { flag: "wx" });
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        process.off("exit", release);
        if (readHolder(file)?.pid === process.pid) rmSync(file, { force: true });
      };
      process.on("exit", release);
      return { locked: true, release };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }

    const holder = readHolder(file);
    const abandoned = !holder || !isAlive(holder.pid) || Date.now() - Date.parse(holder.since) > staleMs;
    if (abandoned) {
      log(`taking over a lock left by ${holder ? `${holder.job} (pid ${holder.pid})` : "an unreadable lock file"}`);
      rmSync(file, { force: true });
      continue;
    }
    if (Date.now() >= deadline) {
      log(`still waiting on ${holder.job} (pid ${holder.pid}) — running without the lock`);
      return { locked: false, release: () => {} };
    }
    if (!announced) {
      log(`waiting for ${holder.job} (pid ${holder.pid}) to finish`);
      announced = true;
    }
    await delay(pollMs);
  }
}
