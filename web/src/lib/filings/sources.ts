/**
 * Where each covered company publishes its reports: its own investor centre, or the share
 * registry / IR platform page it uses. The registry is reviewed configuration in
 * data/filings-sources.json; what happened the last time a page was checked lives in the
 * database (filing_source_checks), so a broken page shows in the job status and on /filings.
 *
 * ASX announcement pages are deliberately not a source: ASX terms forbid automated access.
 */
import fs from "node:fs";
import path from "node:path";

export const DOCUMENT_TYPES = [
  "annual-report", "results-presentation", "appendix-4d", "appendix-4e", "investor-data-pack",
  "quarterly-report", "property-compendium", "pillar-3",
] as const;
export type DocumentType = typeof DOCUMENT_TYPES[number];

export const SECTOR_SCHEMAS = ["bank", "insurer", "reit", "infrastructure", "resources", "general"] as const;
export type SectorSchema = typeof SECTOR_SCHEMAS[number];

export type SourcePage = {
  /** An investor-centre, results or registry page that links to report PDFs. */
  url: string;
  /** Which document types this page is expected to list; omitted means any. */
  documentTypes?: DocumentType[];
  /**
   * Also read same-site pages this page links to whose link text names results or reports
   * (at most four), for sites whose landing page links to a results page rather than to PDFs.
   */
  follow?: boolean;
};

export type FilingSource = {
  ticker: string;
  issuer: string;
  /** The KPI schema extracted for this company, on top of the headline statutory figures. */
  schema: SectorSchema;
  pages: SourcePage[];
  /**
   * Optional extra rules for links this site words unusually: a document type and a
   * case-insensitive regex tested against the link text and URL.
   */
  linkRules?: { documentType: DocumentType; pattern: string }[];
  /** Hosts this company serves its PDFs from besides the page's own host (CDNs, IR platforms). */
  pdfHosts?: string[];
  /**
   * Case-insensitive regex for links that serve a PDF without ending in .pdf (nib's
   * /docs/<slug>, or an IR platform's headline page that redirects to the PDF). The
   * download still checks that the bytes are a PDF.
   */
  pdfLinkPattern?: string;
  /** Days between checks outside reporting season. Default 7. */
  checkEveryDays?: number;
  /** Fiscal year end month (1–12) for period inference. Default 6 (June). */
  fiscalYearEndMonth?: number;
  notes?: string;
};

export type FilingRegistry = { version: 1; sources: FilingSource[] };

export const registryPath = (root = process.cwd()) => path.join(root, "data", "filings-sources.json");

const TICKER = /^[A-Z0-9]{2,6}\.AX$/;

export function validateRegistry(raw: unknown): FilingRegistry {
  const r = raw as FilingRegistry;
  if (!r || r.version !== 1 || !Array.isArray(r.sources)) throw new Error("filings-sources.json must be { version: 1, sources: [...] }");
  const seen = new Set<string>();
  for (const s of r.sources) {
    const where = s?.ticker ?? "(no ticker)";
    if (!s || !TICKER.test(s.ticker)) throw new Error(`Invalid filing source ticker ${where}`);
    if (seen.has(s.ticker)) throw new Error(`Duplicate filing source ${s.ticker}`);
    seen.add(s.ticker);
    if (!s.issuer?.trim()) throw new Error(`Filing source ${where} has no issuer`);
    if (!SECTOR_SCHEMAS.includes(s.schema)) throw new Error(`Filing source ${where} has unknown schema ${s.schema}`);
    if (!Array.isArray(s.pages) || !s.pages.length) throw new Error(`Filing source ${where} lists no pages`);
    for (const p of s.pages) {
      let url: URL;
      try { url = new URL(p.url); } catch { throw new Error(`Filing source ${where} has an invalid page URL`); }
      if (url.protocol !== "https:") throw new Error(`Filing source ${where} page must use https`);
      if (/(^|\.)asx\.com\.au$/i.test(url.hostname)) throw new Error(`Filing source ${where} points at asx.com.au, which forbids automated access`);
      if (p.documentTypes && p.documentTypes.some(t => !DOCUMENT_TYPES.includes(t))) throw new Error(`Filing source ${where} has an unknown document type`);
    }
    for (const rule of s.linkRules ?? []) {
      if (!DOCUMENT_TYPES.includes(rule.documentType)) throw new Error(`Filing source ${where} link rule has an unknown document type`);
      try { new RegExp(rule.pattern, "i"); } catch { throw new Error(`Filing source ${where} link rule pattern does not compile`); }
    }
    if (s.checkEveryDays != null && !(Number.isInteger(s.checkEveryDays) && s.checkEveryDays >= 1)) throw new Error(`Filing source ${where} checkEveryDays must be a whole number of days`);
    if (s.fiscalYearEndMonth != null && !(Number.isInteger(s.fiscalYearEndMonth) && s.fiscalYearEndMonth >= 1 && s.fiscalYearEndMonth <= 12)) throw new Error(`Filing source ${where} fiscalYearEndMonth must be 1–12`);
  }
  return r;
}

export function loadRegistry(root = process.cwd()): FilingRegistry {
  return validateRegistry(JSON.parse(fs.readFileSync(registryPath(root), "utf8")));
}

/** ASX reporting season: results land in February and August, quarterly reports a month after quarter end. */
export function inReportingSeason(now: Date): boolean {
  const m = now.getMonth() + 1;
  return m === 2 || m === 8 || m === 1 || m === 4 || m === 7 || m === 10;
}

/** A source is due when it was never checked, its last check failed, or its interval has passed. */
export function isDue(source: FilingSource, last: { checkedAt: string; ok: boolean } | null, now: Date): boolean {
  if (!last || !last.ok) return true;
  const days = inReportingSeason(now) ? 1 : source.checkEveryDays ?? 7;
  return now.getTime() - Date.parse(last.checkedAt) >= days * 86_400_000 - 60 * 60_000;
}
