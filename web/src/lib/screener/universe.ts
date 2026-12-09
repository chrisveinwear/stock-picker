/**
 * The ASX index universe the screener runs over. The list lives in the repo
 * (asx-universe.json) so it is versioned and works without a database;
 * scripts/refresh-universe.ts rewrites it from the iShares IOZ holdings file.
 */
import universeFile from "./asx-universe.json";

export type Constituent = { ticker: string; code: string; name: string; sector: string };
export type Universe = { index: string; asOf: string; source: string; constituents: Constituent[] };
type UniverseFile = { index: string; asOf: string; source: string; constituents: string[][] };

const ASX_CODE = /^[A-Z0-9]{3,4}$/;

export function toUniverse(file: UniverseFile): Universe {
  const seen = new Set<string>();
  const constituents = file.constituents.flatMap(([code, name, sector]) => {
    if (!ASX_CODE.test(code ?? "") || seen.has(code)) return [];
    seen.add(code);
    return [{ code, ticker: `${code}.AX`, name: name ?? code, sector: sector || "Unknown" }];
  });
  return { index: file.index, asOf: file.asOf, source: file.source, constituents };
}

export function getUniverse(): Universe {
  return toUniverse(universeFile as UniverseFile);
}

export function universeAgeDays(universe: { asOf: string }, today = new Date()): number | null {
  const at = Date.parse(universe.asOf);
  return Number.isFinite(at) ? Math.max(0, Math.floor((today.getTime() - at) / 86_400_000)) : null;
}

// ── iShares holdings CSV ────────────────────────────────────────────────────

export const IOZ_HOLDINGS_URL =
  "https://www.blackrock.com/au/products/251852/ishares-cores-and-p-asx-200-etf/1478358644060.ajax?fileType=csv&fileName=IOZ_holdings&dataType=fund";

function csvCells(line: string): string[] {
  const cells: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { cells.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "08/Dec/2026", "8 Dec 2026", "Dec 08, 2026" or ISO → ISO date. */
export function holdingsDate(text: string): string | null {
  const iso = text.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return iso[0];
  const dmy = text.match(/(\d{1,2})[\/\s-]([A-Za-z]{3})[a-z]*[\/\s-](\d{4})/);
  const mdy = text.match(/([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})/);
  const [day, mon, year] = dmy ? [dmy[1], dmy[2], dmy[3]] : mdy ? [mdy[2], mdy[1], mdy[3]] : [];
  const month = mon ? MONTHS.indexOf(mon.toLowerCase()) : -1;
  if (!day || month < 0 || !year) return null;
  return `${year}-${String(month + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/**
 * Parse an iShares fund-holdings CSV: a short preamble carrying the holdings
 * date, then a header row (Ticker, Name, Sector, Asset Class, …) and one row
 * per holding. Only equity rows with an ASX-style code are kept; cash, futures
 * and FX rows are dropped. Columns are found by header text, not position.
 */
export function parseHoldingsCsv(text: string): { asOf: string | null; constituents: string[][]; skipped: number } {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const rows = lines.map(csvCells);
  const headerIdx = rows.findIndex(r => {
    const h = r.map(c => c.toLowerCase());
    return h.includes("ticker") && h.includes("name") && h.includes("sector");
  });
  if (headerIdx < 0) throw new Error("Holdings file has no Ticker/Name/Sector header row");
  const header = rows[headerIdx].map(c => c.toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const [t, n, s, a] = [col("ticker"), col("name"), col("sector"), col("asset class")];
  const dateLine = lines.slice(0, headerIdx).find(l => /holdings as of|as of/i.test(l));
  const constituents: string[][] = [];
  let skipped = 0;
  for (const row of rows.slice(headerIdx + 1)) {
    if (row.every(c => !c)) continue;
    const code = (row[t] ?? "").toUpperCase();
    if (!ASX_CODE.test(code) || (a >= 0 && !/^equity$/i.test(row[a] ?? ""))) { skipped++; continue; }
    constituents.push([code, row[n] || code, row[s] || "Unknown"]);
  }
  constituents.sort((x, y) => x[0].localeCompare(y[0]));
  return { asOf: dateLine ? holdingsDate(dateLine) : null, constituents, skipped };
}
