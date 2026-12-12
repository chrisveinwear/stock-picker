/**
 * Find report PDFs on an investor-centre page. Pure functions over HTML, so they are tested
 * against saved pages and never need the network.
 */
import type { DocumentType, FilingSource, SourcePage } from "./sources";

export type LinkCandidate = {
  url: string;
  title: string;
  documentType: DocumentType;
  /** Best guess from the link text or file name, e.g. "FY2026", "HY2026", "Q1 FY2027"; the extractor records the exact period. */
  period: string | null;
};

type Anchor = { href: string; text: string };

const decode = (s: string) => s
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"")
  .replace(/&#39;|&#x27;|&apos;/g, "'").replace(/&nbsp;|&#160;/g, " ")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

/** Every <a href> with its visible text (tags stripped) and any title / aria-label. */
export function parseAnchors(html: string): Anchor[] {
  const out: Anchor[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const attrs = m[1];
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!href) continue;
    const label = /\b(?:title|aria-label)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const inner = m[2].replace(/<[^>]+>/g, " ");
    const text = decode([inner, label?.[1] ?? label?.[2] ?? ""].join(" ")).replace(/\s+/g, " ").trim();
    out.push({ href: decode((href[1] ?? href[2] ?? href[3] ?? "").trim()), text });
  }
  return out;
}

/** Documents that are never sources of figures, matched on the link text. */
const SKIP = /governance statement|notice of (the )?(annual )?(general )?meeting|modern slavery|tax (contribution|transparency)|climate|sustainability (report|data)|remuneration report|proxy form|constitution|webcast|transcript|speech|letter to (share|security)holders|chair(man)?'?s address|dividend reinvestment plan rules|booklet|scheme/i;

const RULES: [DocumentType, RegExp][] = [
  ["pillar-3", /pillar\s*-?\s*3|pillar3|aps\s*330/i],
  ["appendix-4e", /appendix\s*-?\s*4e|\b4e\b/i],
  ["appendix-4d", /appendix\s*-?\s*4d|\b4d\b/i],
  ["property-compendium", /property (synopsis|compendium|portfolio)|portfolio (synopsis|compendium|data)|synopsis/i],
  ["investor-data-pack", /data\s*-?\s*pack|discussion pack|analyst pack|data\s*-?\s*book|supplementary (information|data)|financial (tables|supplement)|investor pack/i],
  ["quarterly-report", /quarterly|operational review|production (report|review)|activities report|operations review|\bq[1-4]\b.*(report|review|update)|quarter (ended|ending)/i],
  ["results-presentation", /results?\s*-?\s*(presentation|slides|briefing)|investor presentation|(half|full)[\s-]*year (results )?presentation|presentation/i],
  ["annual-report", /annual\s*-?\s*(report|review)|annual financial report/i],
];

const YEAR2 = (y: string) => y.length === 2 ? 2000 + Number(y) : Number(y);

/** Period label from text such as "FY26", "1H26", "2026 Full Year", "September 2026 quarter". */
export function inferPeriod(text: string, documentType: DocumentType): string | null {
  const t = text.replace(/[_-]+/g, " ");
  let m = /\b([1-4])Q\s?(?:FY)?\s?(\d{2,4})\b|\bQ([1-4])\s?FY\s?(\d{2,4})\b/i.exec(t);
  if (m) return `Q${m[1] ?? m[3]} FY${YEAR2(m[2] ?? m[4])}`;
  m = /\b(march|june|september|december)\s+(\d{4})\s+quarter|quarter end(?:ed|ing)\s+(?:\d{1,2}\s+)?(march|june|september|december)\s+(\d{4})/i.exec(t);
  if (m) {
    const month = (m[1] ?? m[3]).slice(0, 3).toLowerCase();
    return `Quarter to ${month[0].toUpperCase()}${month.slice(1)} ${m[2] ?? m[4]}`;
  }
  m = /\b(?:1H|H1|HY)\s?(?:FY)?\s?(\d{2,4})\b|\bhalf[\s-]*year\b.*?\b(20\d{2})\b|\b(20\d{2})\b.*?\bhalf[\s-]*year\b/i.exec(t);
  if (m) return `HY${YEAR2(m[1] ?? m[2] ?? m[3])}`;
  m = /\b(?:2H|H2)\s?(?:FY)?\s?(\d{2,4})\b/i.exec(t);
  if (m) return `FY${YEAR2(m[1])}`;
  m = /\bFY\s?(\d{2,4})\b/i.exec(t);
  if (m) return `FY${YEAR2(m[1])}`;
  m = /\b(20\d{2})\b/.exec(t);
  if (m && (documentType === "annual-report" || documentType === "appendix-4e" || /full[\s-]*year|annual/i.test(t))) return `FY${m[1]}`;
  return m ? m[1] : null;
}

export function classify(text: string, url: string, source?: Pick<FilingSource, "linkRules">): DocumentType | null {
  for (const rule of source?.linkRules ?? []) if (new RegExp(rule.pattern, "i").test(`${text} ${url}`)) return rule.documentType;
  if (SKIP.test(text)) return null;
  for (const [type, re] of RULES) if (re.test(text)) return type;
  const file = decodeURIComponent(url.split(/[?#]/)[0].split("/").pop() ?? "").replace(/[_-]+/g, " ");
  if (SKIP.test(file)) return null;
  for (const [type, re] of RULES) if (re.test(file)) return type;
  return null;
}

function isPdf(url: URL, text: string, pdfHosts: string[], pdfLinkPattern?: string): boolean {
  return /\.pdf$/i.test(url.pathname) || (!!pdfLinkPattern && new RegExp(pdfLinkPattern, "i").test(url.toString())) || /\(pdf\)|\bpdf\b\s*[\d.]+\s*[km]b/i.test(text) ||
    (pdfHosts.includes(url.hostname) && /\/(pdf|download|file|document)s?\//i.test(url.pathname));
}

/** Report PDFs linked from one page, deduplicated by URL, in page order. */
export function discoverLinks(html: string, page: SourcePage, source: Pick<FilingSource, "linkRules" | "pdfHosts" | "pdfLinkPattern">): LinkCandidate[] {
  const base = new URL(page.url);
  const out = new Map<string, LinkCandidate>();
  for (const a of parseAnchors(html)) {
    if (!a.href || /^(javascript|mailto|tel):/i.test(a.href) || a.href.startsWith("#")) continue;
    let url: URL;
    try { url = new URL(a.href, base); } catch { continue; }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    if (/(^|\.)asx\.com\.au$/i.test(url.hostname)) continue;
    if (!isPdf(url, a.text, source.pdfHosts ?? [], source.pdfLinkPattern)) continue;
    url.hash = "";
    if (url.protocol === "http:") url.protocol = "https:";
    const documentType = classify(a.text, url.toString(), source);
    if (!documentType || (page.documentTypes && !page.documentTypes.includes(documentType))) continue;
    const key = url.toString();
    if (out.has(key)) continue;
    const title = a.text.replace(/\(pdf[^)]*\)/i, "").trim() || decodeURIComponent(url.pathname.split("/").pop() ?? "document");
    out.set(key, { url: key, title, documentType, period: inferPeriod(`${a.text} ${url.pathname}`, documentType) });
  }
  return [...out.values()];
}

/** Same-site results pages to read as well, when a page is marked `follow`. */
export function followLinks(html: string, page: SourcePage, limit = 4): string[] {
  const base = new URL(page.url);
  const out: string[] = [];
  for (const a of parseAnchors(html)) {
    let url: URL;
    try { url = new URL(a.href, base); } catch { continue; }
    if (url.hostname !== base.hostname || /\.pdf$/i.test(url.pathname) || url.toString() === base.toString()) continue;
    if (!/results|reports?\b|presentations|financial (information|reports)|reporting|quarterly|annual report/i.test(a.text)) continue;
    if (SKIP.test(a.text)) continue;
    url.hash = "";
    if (!out.includes(url.toString())) out.push(url.toString());
    if (out.length >= limit) break;
  }
  return out;
}

/** File name for a download: <date>-<slug>.pdf, with the slug from the title. */
export function documentFileName(date: string, title: string, url: string): string {
  const slug = (title || url.split("/").pop() || "document").toLowerCase()
    .replace(/\.pdf$/i, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "document";
  return `${date}-${slug}.pdf`;
}
