/**
 * Markdown research report file management.
 * Reports live at: web/reports/[TICKER]/[YYYY-MM-DD].md
 * DB stores metadata; this module handles the file side.
 */
import fs from "fs";
import path from "path";
import matter from "gray-matter";
import { getDb } from "@/db";

const REPORTS_DIR = path.join(process.cwd(), "reports");

export type ReportFrontmatter = {
  ticker: string;
  company?: string;
  companyName?: string;
  date?: string;
  reportDate?: string;
  verdict?: "buy" | "watch" | "avoid" | "hold";
  intrinsicValueLow?: number;
  intrinsicValueHigh?: number;
  intrinsicValueLowAUD?: number;
  intrinsicValueHighAUD?: number;
  marginOfSafety?: number;
  // Commodity fields
  commodity?: string;
  spotPrice?: number;
  spotPriceAUD?: number;
  spotPriceBrent?: number;
  spotPriceWTI?: number;
  unit?: string;
  // Price lens data (populated by newer AI-generated reports)
  priceLenses?: { name: string; buyBelow: number; fairValue?: number; sellAbove: number }[];
  consensusBuyBelow?: number;
  consensusSellAbove?: number;
  // Allow any other frontmatter fields
  [key: string]: unknown;
};

export type Report = {
  frontmatter: ReportFrontmatter;
  content: string;
  filePath: string;
};

export function validTicker(ticker: unknown): ticker is string {
  return typeof ticker === "string" && /^[A-Z0-9][A-Z0-9_-]*(?:\.[A-Z0-9]+)?$/.test(ticker);
}

export function getReportPath(ticker: string, date: string): string {
  if (!validTicker(ticker) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid report identifier");
  const filePath = path.join(REPORTS_DIR, ticker, `${date}.md`);
  if (fs.existsSync(filePath) && readReport(filePath)?.frontmatter.ticker !== ticker) {
    throw new Error(`Existing report at ${date} belongs to a different instrument`);
  }
  return filePath;
}

function reportFiles(dirName: string) {
  const dir = path.join(REPORTS_DIR, dirName);
  if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (!entry.isFile() || !/^\d{4}-\d{2}-\d{2}\.md$/.test(entry.name)) return [];
    const filePath = path.join(dir, entry.name);
    const ticker = readReport(filePath)?.frontmatter.ticker;
    if (!validTicker(ticker)) return [];
    return [{ ticker, date: entry.name.slice(0, 10), filePath }];
  });
}

export function listReports() {
  getDb({});
  if (!fs.existsSync(REPORTS_DIR)) return [];
  return fs.readdirSync(REPORTS_DIR).flatMap(reportFiles).sort((a,b) => b.date.localeCompare(a.date));
}

export function filesForTicker(ticker: string) {
  ticker = ticker.trim().toUpperCase();
  if (!validTicker(ticker)) return [];
  getDb({ticker});
  // Older equities share the bare directory with any commodity of that name.
  const dirs = new Set([ticker, ticker.replace(/\.AX$/, "")]);
  return [...dirs].flatMap(reportFiles).filter(f => f.ticker === ticker)
    .sort((a,b) => b.date.localeCompare(a.date));
}

export function readReport(filePath: string): Report | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const { data, content } = matter(fs.readFileSync(filePath, "utf-8"));
    const frontmatter = Object.fromEntries(
      Object.entries(data).map(([key, value]) => [key, value instanceof Date ? value.toISOString().slice(0, 10) : value]),
    ) as ReportFrontmatter;
    return { frontmatter, content, filePath };
  } catch {
    return null;
  }
}

export function getLatestReport(ticker: string): Report | null {
  const file = filesForTicker(ticker)[0];
  return file ? readReport(file.filePath) : null;
}

export function getReportsByTicker(ticker: string): Report[] {
  return filesForTicker(ticker).map(f => readReport(f.filePath)!).filter(Boolean);
}

// Synchronous publication keeps competing writers behind SQLite's write lock.
// Restore prior files if a rename, metadata write or SQLite commit fails.
export function changeReportFiles(
  changes: { path: string; content: string | null }[],
  transaction: (publish: () => void) => void,
) {
  const prior = new Map<string, Buffer | null>();
  try {
    transaction(() => {
      for (const change of changes) {
        const dir = path.dirname(change.path);
        fs.mkdirSync(dir, { recursive: true });
        prior.set(change.path, fs.existsSync(change.path) ? fs.readFileSync(change.path) : null);
        if (change.content === null) {
          fs.rmSync(change.path, { force: true });
          continue;
        }
        const temp = path.join(dir, `.${crypto.randomUUID()}.tmp`);
        try {
          fs.writeFileSync(temp, change.content, { flag: "wx" });
          fs.renameSync(temp, change.path);
        } finally {
          fs.rmSync(temp, { force: true });
        }
      }
    });
  } catch (error) {
    for (const [file, bytes] of prior) {
      if (bytes === null) fs.rmSync(file, { force: true });
      else fs.writeFileSync(file, bytes);
    }
    throw error;
  }
}
