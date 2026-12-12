/**
 * A polite HTTP client for company websites:
 * - one generic User-Agent with no personal details;
 * - robots.txt is read once per host per run and honoured (User-agent: * rules);
 * - at least MIN_GAP_MS between requests to the same host;
 * - pages are revalidated with ETag / Last-Modified, and an unchanged page is not downloaded again.
 * Downloads of PDFs already on disk never happen: the caller checks the document table first.
 */
import fs from "node:fs";
import path from "node:path";

export const USER_AGENT = "Mozilla/5.0 (compatible; personal-filings-reader/1.0; +reads published investor reports)";
export const MIN_GAP_MS = 5_000;
const MAX_PDF_BYTES = 80 * 1024 * 1024;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type RobotsRules = { allow: string[]; disallow: string[] };

/** The rule group for `User-agent: *`. Paths are prefixes; `*` and `$` follow the common extension. */
export function parseRobots(text: string): RobotsRules {
  const rules: RobotsRules = { allow: [], disallow: [] };
  let applies = false, inAgents = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), value = m[2].trim();
    if (key === "user-agent") {
      if (!inAgents) applies = false;
      inAgents = true;
      if (value === "*") applies = true;
      continue;
    }
    inAgents = false;
    if (!applies) continue;
    if (key === "disallow" && value) rules.disallow.push(value);
    if (key === "allow" && value) rules.allow.push(value);
  }
  return rules;
}

function matches(rule: string, target: string): boolean {
  const re = new RegExp("^" + rule.split("*").map(s => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*").replace(/\\\$$/, "$"));
  return re.test(target);
}

/** Longest matching rule wins; Allow wins a tie. */
export function robotsAllows(rules: RobotsRules, url: URL): boolean {
  const target = url.pathname + url.search;
  const longest = (list: string[]) => Math.max(-1, ...list.filter(r => matches(r, target)).map(r => r.length));
  const allow = longest(rules.allow), disallow = longest(rules.disallow);
  return disallow < 0 || allow >= disallow;
}

type CacheEntry = { etag?: string; lastModified?: string; fetchedAt: string; body: string };

export class RobotsBlocked extends Error {}

export class PoliteClient {
  private lastRequest = new Map<string, number>();
  private robots = new Map<string, RobotsRules | null>();
  private cache: Record<string, CacheEntry>;
  requests = 0;

  constructor(
    private cacheFile: string,
    private fetchImpl: FetchLike = fetch,
    private sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms)),
    private now: () => number = Date.now,
  ) {
    try { this.cache = JSON.parse(fs.readFileSync(cacheFile, "utf8")); } catch { this.cache = {}; }
  }

  private async wait(host: string) {
    const last = this.lastRequest.get(host);
    if (last != null) {
      const gap = this.now() - last;
      if (gap < MIN_GAP_MS) await this.sleep(MIN_GAP_MS - gap);
    }
    this.lastRequest.set(host, this.now());
  }

  private async request(url: URL, headers: Record<string, string> = {}) {
    await this.wait(url.hostname);
    this.requests++;
    return this.fetchImpl(url.toString(), {
      headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/pdf;q=0.9,*/*;q=0.5", ...headers },
      redirect: "follow", signal: AbortSignal.timeout(60_000),
    });
  }

  /** Robots rules for a host; a missing robots.txt allows everything, an unreachable one blocks the run for that host. */
  private async rulesFor(url: URL): Promise<RobotsRules | null> {
    if (this.robots.has(url.host)) return this.robots.get(url.host)!;
    let rules: RobotsRules | null;
    try {
      const res = await this.request(new URL("/robots.txt", url));
      rules = res.ok ? parseRobots(await res.text()) : res.status >= 400 && res.status < 500 ? { allow: [], disallow: [] } : null;
    } catch {
      rules = null;
    }
    this.robots.set(url.host, rules);
    return rules;
  }

  async assertAllowed(url: URL) {
    const rules = await this.rulesFor(url);
    if (!rules) throw new RobotsBlocked(`robots.txt for ${url.host} could not be read, so nothing was fetched from it`);
    if (!robotsAllows(rules, url)) throw new RobotsBlocked(`robots.txt for ${url.host} disallows ${url.pathname}`);
  }

  /** An HTML page, revalidated against the cached copy. */
  async page(href: string): Promise<{ html: string; changed: boolean; status: number }> {
    const url = new URL(href);
    await this.assertAllowed(url);
    const cached = this.cache[href];
    const headers: Record<string, string> = {};
    if (cached?.etag) headers["If-None-Match"] = cached.etag;
    if (cached?.lastModified) headers["If-Modified-Since"] = cached.lastModified;
    const res = await this.request(url, headers);
    if (res.status === 304 && cached) return { html: cached.body, changed: false, status: 304 };
    if (!res.ok) throw new Error(`${href} returned HTTP ${res.status}`);
    const body = await res.text();
    this.cache[href] = {
      etag: res.headers.get("etag") ?? undefined, lastModified: res.headers.get("last-modified") ?? undefined,
      fetchedAt: new Date(this.now()).toISOString(), body,
    };
    return { html: body, changed: cached?.body !== body, status: res.status };
  }

  /** A PDF's bytes. Throws when the server sends something else. */
  async pdf(href: string): Promise<{ bytes: Buffer; finalUrl: string }> {
    const url = new URL(href);
    await this.assertAllowed(url);
    const res = await this.request(url);
    if (!res.ok) throw new Error(`${href} returned HTTP ${res.status}`);
    const length = Number(res.headers.get("content-length"));
    if (length > MAX_PDF_BYTES) throw new Error(`${href} is ${Math.round(length / 1e6)} MB, over the ${MAX_PDF_BYTES / 1e6} MB limit`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error(`${href} did not return a PDF`);
    return { bytes, finalUrl: res.url || href };
  }

  save() {
    fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
    fs.writeFileSync(this.cacheFile + ".tmp", JSON.stringify(this.cache));
    fs.renameSync(this.cacheFile + ".tmp", this.cacheFile);
  }
}
