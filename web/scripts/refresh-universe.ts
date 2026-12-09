/**
 * Refresh the screener's ASX 200 constituent list from the iShares Core
 * S&P/ASX 200 ETF (IOZ) holdings file, a keyless public download.
 *
 * Run from web/:
 *   node --import tsx scripts/refresh-universe.ts            # download and rewrite
 *   node --import tsx scripts/refresh-universe.ts --dry-run  # show the diff only
 *   node --import tsx scripts/refresh-universe.ts --file=/path/to/IOZ_holdings.csv
 *
 * The list is src/lib/screener/asx-universe.json, so a refresh shows up as a
 * normal git diff. The script refuses to write a list that looks wrong (too few
 * rows, or no holdings date).
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { IOZ_HOLDINGS_URL, parseHoldingsCsv, getUniverse } from "@/lib/screener/universe";

const TARGET = path.join(process.cwd(), "src", "lib", "screener", "asx-universe.json");

async function main() {
  const fileArg = process.argv.find(a => a.startsWith("--file="))?.slice(7);
  const dryRun = process.argv.includes("--dry-run");
  let csv: string;
  if (fileArg) csv = readFileSync(fileArg, "utf-8");
  else {
    const res = await fetch(IOZ_HOLDINGS_URL, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`BlackRock holdings download returned HTTP ${res.status}`);
    csv = await res.text();
  }
  const parsed = parseHoldingsCsv(csv);
  if (!parsed.asOf) throw new Error("Holdings file carries no 'as of' date; not writing");
  if (parsed.constituents.length < 150 || parsed.constituents.length > 320) {
    throw new Error(`Parsed ${parsed.constituents.length} equity rows; expected about 200. Not writing`);
  }
  const before = new Set(getUniverse().constituents.map(c => c.code));
  const after = new Set(parsed.constituents.map(c => c[0]));
  const added = [...after].filter(c => !before.has(c));
  const removed = [...before].filter(c => !after.has(c));
  console.log(`Holdings as of ${parsed.asOf}: ${after.size} constituents (${parsed.skipped} non-equity rows skipped)`);
  console.log(`Added: ${added.join(", ") || "none"}`);
  console.log(`Removed: ${removed.join(", ") || "none"}`);
  if (dryRun) return;
  const rows = parsed.constituents.map(c => `    ${JSON.stringify(c)}`).join(",\n");
  const head = JSON.stringify({
    index: "S&P/ASX 200", asOf: parsed.asOf,
    source: `iShares Core S&P/ASX 200 ETF (IOZ) holdings file, downloaded ${new Date().toISOString().slice(0, 10)}`,
  }, null, 2).replace(/\n}$/, "");
  writeFileSync(TARGET, `${head},\n  "constituents": [\n${rows}\n  ]\n}\n`);
  console.log(`Wrote ${TARGET}`);
}

main().catch(err => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
